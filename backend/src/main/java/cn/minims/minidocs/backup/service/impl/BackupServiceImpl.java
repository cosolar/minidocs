package cn.minims.minidocs.backup.service.impl;

import cn.minims.minidocs.backup.dto.BackupDtos.BackupVO;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigVO;
import cn.minims.minidocs.backup.dto.BackupDtos.StatusVO;
import cn.minims.minidocs.backup.entity.BackupConfigEntity;
import cn.minims.minidocs.backup.entity.BackupRecordEntity;
import cn.minims.minidocs.backup.event.BackupConfigChangedEvent;
import cn.minims.minidocs.backup.mapper.BackupConfigMapper;
import cn.minims.minidocs.backup.mapper.BackupRecordMapper;
import cn.minims.minidocs.backup.service.BackupService;
import cn.minims.minidocs.backup.support.BackupManifest;
import cn.minims.minidocs.common.api.ErrorCode;
import cn.minims.minidocs.common.exception.BizException;
import cn.minims.minidocs.common.util.JsonUtil;
import cn.minims.minidocs.common.util.TimeUtil;
import cn.minims.minidocs.config.AsyncConfig;
import cn.minims.minidocs.config.properties.MiniDocsProperties;
import cn.minims.minidocs.doc.service.KbConfigStore;
import cn.minims.minidocs.doc.service.VaultFileService;
import cn.minims.minidocs.kb.entity.KnowledgeBase;
import cn.minims.minidocs.kb.mapper.KnowledgeBaseMapper;
import cn.minims.minidocs.kb.support.CoverAssets;
import cn.minims.minidocs.site.service.SiteConfigService;
import cn.minims.minidocs.tenant.entity.Tenant;
import cn.minims.minidocs.tenant.service.TenantService;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import jakarta.annotation.Resource;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 整站备份实现。
 *
 * <p>备份内容 = 全部知识库目录（不含 {@code .git}）+ 知识库元数据 / 库级配置 / 封面，
 * 打包成一个 zip 放在 {@code VAULT_HOME/backups} 下。备份包不依赖源站点数据库，
 * 新站点上传即可按知识库还原。</p>
 *
 * <p>同一时刻只允许一个备份任务（{@link #lock}）；手动与定时共用这把锁，
 * 定时撞上正在跑的手动任务时跳过本轮并记日志，不排队堆积。</p>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class BackupServiceImpl implements BackupService {

    public static final String DEFAULT_CRON = "0 0 3 * * *";
    public static final int DEFAULT_KEEP_COUNT = 7;
    private static final int MAX_KEEP_COUNT = 100;

    private static final String FILE_PREFIX = "minidocs-backup-";
    private static final DateTimeFormatter FILE_TIME = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss");

    private final MiniDocsProperties properties;
    private final BackupConfigMapper configMapper;
    private final BackupRecordMapper recordMapper;
    private final KnowledgeBaseMapper kbMapper;
    private final TenantService tenantService;
    private final KbConfigStore kbConfigStore;
    private final VaultFileService vaultFileService;
    private final SiteConfigService siteConfigService;
    private final ApplicationEventPublisher eventPublisher;

    @Resource(name = AsyncConfig.BACKUP_EXECUTOR)
    private Executor backupExecutor;

    /** 备份互斥锁：手动与定时共用 */
    private final AtomicBoolean lock = new AtomicBoolean(false);

    // 运行状态（单实例内存态；重启后自然回到空闲）
    private volatile boolean running;
    private volatile String phase;
    private volatile LocalDateTime startedAt;
    private volatile String triggerType;
    private volatile String lastMessage;
    private volatile Boolean lastSuccess;
    private volatile LocalDateTime finishedAt;

    // ------------------------------------------------------------------ 策略

    @Override
    public ConfigVO getConfig() {
        BackupConfigEntity row = configMapper.selectById(BackupConfigEntity.SINGLETON_ID);
        boolean enabled = row != null && Boolean.TRUE.equals(row.getEnabled());
        String cron = row == null || row.getCron() == null || row.getCron().isBlank() ? DEFAULT_CRON : row.getCron();
        int keepCount = row == null || row.getKeepCount() == null ? DEFAULT_KEEP_COUNT : row.getKeepCount();
        return new ConfigVO(enabled, cron, keepCount, nextRunAt(enabled, cron), running);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public ConfigVO updateConfig(ConfigRequest request) {
        ConfigVO current = getConfig();
        boolean enabled = request.enabled() == null ? current.enabled() : request.enabled();
        String cron = request.cron() == null ? current.cron() : normalizeCron(request.cron());
        int keepCount = request.keepCount() == null ? current.keepCount() : request.keepCount();
        if (keepCount < 1 || keepCount > MAX_KEEP_COUNT) {
            throw BizException.param("保留份数需在 1–" + MAX_KEEP_COUNT + " 之间");
        }
        BackupConfigEntity entity = new BackupConfigEntity();
        entity.setId(BackupConfigEntity.SINGLETON_ID);
        entity.setEnabled(enabled);
        entity.setCron(cron);
        entity.setKeepCount(keepCount);
        entity.setUpdatedAt(TimeUtil.now());
        if (configMapper.selectById(BackupConfigEntity.SINGLETON_ID) == null) {
            configMapper.insert(entity);
        } else {
            configMapper.updateById(entity);
        }
        // 份数调小后立即清理，不必等下一次备份才生效
        applyRetention(keepCount);
        eventPublisher.publishEvent(new BackupConfigChangedEvent());
        return getConfig();
    }

    /** 校验并归一化 Cron：接受 5 位（补秒位）或 6 位（Spring 格式）。 */
    static String normalizeCron(String raw) {
        String value = raw == null ? "" : raw.trim().replaceAll("\\s+", " ");
        if (value.isEmpty()) {
            throw BizException.param("定时规则不能为空");
        }
        String[] parts = value.split(" ");
        String expr;
        if (parts.length == 5) {
            expr = "0 " + value;
        } else if (parts.length == 6) {
            expr = value;
        } else {
            throw BizException.param("定时规则需要 5 位或 6 位 Cron 表达式，例如 0 0 3 * * *（每天 03:00）");
        }
        try {
            CronExpression.parse(expr);
        } catch (IllegalArgumentException e) {
            throw BizException.param("定时规则格式不正确：" + e.getMessage());
        }
        return expr;
    }

    private static LocalDateTime nextRunAt(boolean enabled, String cron) {
        if (!enabled || cron == null || cron.isBlank()) {
            return null;
        }
        try {
            return CronExpression.parse(cron).next(TimeUtil.now());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ 列表 / 下载 / 删除

    @Override
    public List<BackupVO> list() {
        return recordMapper.selectList(Wrappers.<BackupRecordEntity>lambdaQuery()
                        .orderByDesc(BackupRecordEntity::getCreatedAt)
                        .orderByDesc(BackupRecordEntity::getId))
                .stream()
                .map(this::toVO)
                .collect(Collectors.toList());
    }

    private BackupVO toVO(BackupRecordEntity record) {
        boolean exists = record.getFilename() != null
                && Files.isRegularFile(properties.backupsDir().resolve(record.getFilename()));
        return new BackupVO(record.getId(), record.getFilename(),
                record.getSizeBytes() == null ? 0L : record.getSizeBytes(),
                record.getKbCount() == null ? 0 : record.getKbCount(),
                record.getDocCount() == null ? 0 : record.getDocCount(),
                record.getTriggerType(), record.getStatus(), record.getMessage(),
                record.getCreatedAt(), exists);
    }

    @Override
    public StatusVO status() {
        return new StatusVO(running, phase, startedAt, triggerType, lastMessage, lastSuccess, finishedAt);
    }

    @Override
    public BackupRecordEntity requireRecord(Long id) {
        BackupRecordEntity record = id == null ? null : recordMapper.selectById(id);
        if (record == null) {
            throw BizException.notFound("备份不存在");
        }
        return record;
    }

    @Override
    public Path requireFile(BackupRecordEntity record) {
        Path dir = properties.backupsDir();
        Path file = dir.resolve(record.getFilename()).normalize();
        if (!file.startsWith(dir) || !Files.isRegularFile(file)) {
            throw BizException.notFound("备份文件已不存在");
        }
        return file;
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void delete(Long id) {
        BackupRecordEntity record = requireRecord(id);
        try {
            Path file = properties.backupsDir().resolve(record.getFilename()).normalize();
            if (file.startsWith(properties.backupsDir())) {
                Files.deleteIfExists(file);
            }
        } catch (IOException e) {
            log.warn("删除备份文件失败 id={} file={}", id, record.getFilename(), e);
            throw BizException.of(ErrorCode.SERVER_ERROR, "备份文件删除失败，请稍后重试");
        }
        recordMapper.deleteById(id);
    }

    // ------------------------------------------------------------------ 执行备份

    @Override
    public StatusVO startManualBackup() {
        if (!lock.compareAndSet(false, true)) {
            throw BizException.param("已有备份任务正在进行中，请稍后再试");
        }
        begin(BackupRecordEntity.TRIGGER_MANUAL);
        try {
            backupExecutor.execute(() -> {
                try {
                    doBackup(BackupRecordEntity.TRIGGER_MANUAL);
                    lastSuccess = true;
                    lastMessage = "备份完成";
                } catch (Exception e) {
                    log.error("手动备份失败", e);
                    lastSuccess = false;
                    lastMessage = "备份失败：" + safeMessage(e);
                } finally {
                    finish();
                    lock.set(false);
                }
            });
        } catch (RejectedExecutionException e) {
            finish();
            lock.set(false);
            throw BizException.param("备份任务繁忙，请稍后再试");
        }
        return status();
    }

    @Override
    public void runScheduledBackup() {
        if (!lock.compareAndSet(false, true)) {
            log.warn("定时备份跳过：已有备份任务正在进行中");
            return;
        }
        begin(BackupRecordEntity.TRIGGER_SCHEDULED);
        try {
            doBackup(BackupRecordEntity.TRIGGER_SCHEDULED);
            lastSuccess = true;
            lastMessage = "定时备份完成";
        } catch (Exception e) {
            log.error("定时备份失败", e);
            lastSuccess = false;
            lastMessage = "定时备份失败：" + safeMessage(e);
        } finally {
            finish();
            lock.set(false);
        }
    }

    private void begin(String trigger) {
        running = true;
        phase = "正在准备备份…";
        startedAt = TimeUtil.now();
        triggerType = trigger;
        lastMessage = null;
        lastSuccess = null;
        finishedAt = null;
    }

    private void finish() {
        running = false;
        phase = null;
        finishedAt = TimeUtil.now();
    }

    private void doBackup(String trigger) throws IOException {
        Path backupsDir = properties.backupsDir();
        Files.createDirectories(backupsDir);

        phase = "正在整理知识库信息…";
        List<KnowledgeBase> kbs = kbMapper.selectList(Wrappers.<KnowledgeBase>lambdaQuery()
                .orderByAsc(KnowledgeBase::getId));
        Map<Long, Tenant> tenants = tenantsOf(kbs);

        BackupManifest manifest = new BackupManifest();
        manifest.setFormat(BackupManifest.FORMAT);
        manifest.setFormatVersion(BackupManifest.FORMAT_VERSION);
        manifest.setAppVersion(appVersion());
        LocalDateTime now = TimeUtil.now();
        manifest.setCreatedAt(TimeUtil.format(now));
        manifest.setSiteName(siteConfigService.get().name());

        List<BackupManifest.KbEntry> entries = new ArrayList<>();
        long totalDocs = 0L;
        for (KnowledgeBase kb : kbs) {
            BackupManifest.KbEntry entry = new BackupManifest.KbEntry();
            entry.setName(kb.getName());
            entry.setSlug(kb.getSlug());
            entry.setStorageKey(kb.getStorageKey());
            entry.setOriginalTenantId(kb.getTenantId());
            Tenant tenant = kb.getTenantId() == null ? null : tenants.get(kb.getTenantId());
            if (tenant != null) {
                entry.setOriginalTenantName(tenant.getName());
                entry.setOriginalTenantSlug(tenant.getSlug());
            }
            entry.setDescription(kb.getDescription());
            entry.setVisibility(kb.getVisibility());
            entry.setMaintainScope(kb.getMaintainScope());
            entry.setTags(kb.getTags());
            entry.setSourceType(kb.getSourceType());
            entry.setGitUrl(kb.getGitUrl());
            entry.setGitBranch(kb.getGitBranch());
            entry.setGitUsername(kb.getGitUsername());
            entry.setCoverUrl(kb.getCoverUrl());
            if (CoverAssets.isStoredName(kb.getCoverUrl())
                    && Files.isRegularFile(properties.coversDir().resolve(kb.getCoverUrl()))) {
                entry.setCoverFile(kb.getCoverUrl());
            }
            Path root = vaultFileService.rootOf(kb.getStorageKey());
            int docCount = countDocsSafely(root, kb);
            entry.setDocCount(docCount);
            entry.setConfig(kbConfigStore.export(root));
            entries.add(entry);
            totalDocs += docCount;
        }
        manifest.setKnowledgeBases(entries);
        manifest.setKbCount(entries.size());
        manifest.setDocCount(totalDocs);

        String filename = uniqueFilename(backupsDir, now);
        Path temp = backupsDir.resolve(".tmp-" + UUID.randomUUID() + ".zip");
        try {
            phase = "正在打包 " + entries.size() + " 个知识库…";
            try (OutputStream out = Files.newOutputStream(temp);
                 ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {
                writeEntry(zip, "manifest.json", JsonUtil.toJson(manifest).getBytes(StandardCharsets.UTF_8));

                Set<String> writtenCovers = new HashSet<>();
                for (BackupManifest.KbEntry entry : entries) {
                    if (entry.getCoverFile() == null || !writtenCovers.add(entry.getCoverFile())) {
                        continue;
                    }
                    Path cover = properties.coversDir().resolve(entry.getCoverFile());
                    if (Files.isRegularFile(cover)) {
                        addFileEntry(zip, cover, "covers/" + entry.getCoverFile());
                    }
                }

                for (BackupManifest.KbEntry entry : entries) {
                    addVaultEntries(zip, entry.getStorageKey());
                }
            }
            Path target = backupsDir.resolve(filename);
            try {
                Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException atomicFailed) {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
            }

            BackupRecordEntity record = new BackupRecordEntity();
            record.setFilename(filename);
            record.setSizeBytes(Files.size(target));
            record.setKbCount(entries.size());
            record.setDocCount((int) Math.min(totalDocs, Integer.MAX_VALUE));
            record.setTriggerType(trigger);
            record.setStatus(BackupRecordEntity.STATUS_SUCCESS);
            record.setCreatedAt(now);
            recordMapper.insert(record);

            int keepCount = getConfig().keepCount();
            applyRetention(keepCount);
            log.info("整站备份完成 file={} kbs={} docs={} size={}B trigger={}",
                    filename, entries.size(), totalDocs, record.getSizeBytes(), trigger);
        } finally {
            try {
                Files.deleteIfExists(temp);
            } catch (IOException ignored) {
                // 临时文件清理失败只留个隐藏文件，不影响本次备份结果
            }
        }
    }

    private void addVaultEntries(ZipOutputStream zip, String storageKey) throws IOException {
        Path root = vaultFileService.rootOf(storageKey);
        if (!Files.isDirectory(root)) {
            return;
        }
        String base = "kbs/" + storageKey + "/";
        Files.walkFileTree(root, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) throws IOException {
                if (dir.equals(root)) {
                    return FileVisitResult.CONTINUE;
                }
                String name = dir.getFileName().toString();
                // .git 是云端库的工作副本元数据：体积大且可能带远程地址，备份不包含
                if (".git".equals(name)) {
                    return FileVisitResult.SKIP_SUBTREE;
                }
                String rel = root.relativize(dir).toString().replace('\\', '/');
                writeEntry(zip, base + rel + "/", new byte[0]);
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                if (attrs.isSymbolicLink() || !attrs.isRegularFile()) {
                    return FileVisitResult.CONTINUE;
                }
                String rel = root.relativize(file).toString().replace('\\', '/');
                addFileEntry(zip, file, base + rel);
                return FileVisitResult.CONTINUE;
            }
        });
    }

    private static void addFileEntry(ZipOutputStream zip, Path file, String entryName) throws IOException {
        zip.putNextEntry(new ZipEntry(entryName));
        Files.copy(file, zip);
        zip.closeEntry();
    }

    private static void writeEntry(ZipOutputStream zip, String entryName, byte[] bytes) throws IOException {
        zip.putNextEntry(new ZipEntry(entryName));
        if (bytes.length > 0) {
            zip.write(bytes);
        }
        zip.closeEntry();
    }

    private int countDocsSafely(Path root, KnowledgeBase kb) {
        try {
            return (int) vaultFileService.countDocs(root);
        } catch (Exception e) {
            log.warn("备份时统计文档数失败 kbId={}", kb.getId(), e);
            return kb.getDocCount() == null ? 0 : kb.getDocCount();
        }
    }

    private Map<Long, Tenant> tenantsOf(List<KnowledgeBase> kbs) {
        List<Long> ids = kbs.stream().map(KnowledgeBase::getTenantId)
                .filter(java.util.Objects::nonNull).distinct().toList();
        Map<Long, Tenant> map = new HashMap<>();
        if (!ids.isEmpty()) {
            tenantService.listByIds(ids).forEach(t -> map.put(t.getId(), t));
        }
        return map;
    }

    private static String uniqueFilename(Path dir, LocalDateTime now) {
        String base = FILE_PREFIX + FILE_TIME.format(now);
        String candidate = base + ".zip";
        int index = 2;
        while (Files.exists(dir.resolve(candidate))) {
            candidate = base + "-" + index++ + ".zip";
        }
        return candidate;
    }

    private static String appVersion() {
        String version = BackupServiceImpl.class.getPackage().getImplementationVersion();
        return version == null || version.isBlank() ? "dev" : version;
    }

    /** 只保留最近 keepCount 个成功备份，其余文件与记录一并删除。 */
    private void applyRetention(int keepCount) {
        List<BackupRecordEntity> records = recordMapper.selectList(Wrappers.<BackupRecordEntity>lambdaQuery()
                .eq(BackupRecordEntity::getStatus, BackupRecordEntity.STATUS_SUCCESS)
                .orderByDesc(BackupRecordEntity::getCreatedAt)
                .orderByDesc(BackupRecordEntity::getId));
        if (records.size() <= keepCount) {
            return;
        }
        for (BackupRecordEntity stale : records.subList(keepCount, records.size())) {
            try {
                if (stale.getFilename() != null) {
                    Files.deleteIfExists(properties.backupsDir().resolve(stale.getFilename()));
                }
            } catch (IOException e) {
                log.warn("清理旧备份文件失败 file={}", stale.getFilename(), e);
            }
            recordMapper.deleteById(stale.getId());
        }
    }

    private static String safeMessage(Throwable e) {
        String message = e.getMessage();
        if (message == null || message.isBlank()) {
            return e.getClass().getSimpleName();
        }
        return message.length() > 300 ? message.substring(0, 300) : message;
    }
}
