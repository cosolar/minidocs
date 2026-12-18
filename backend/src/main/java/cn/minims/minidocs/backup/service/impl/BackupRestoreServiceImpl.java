package cn.minims.minidocs.backup.service.impl;

import cn.minims.minidocs.backup.dto.BackupDtos.KbPreviewItem;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreItemResult;
import cn.minims.minidocs.backup.dto.BackupDtos.RestorePreviewVO;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreResultVO;
import cn.minims.minidocs.backup.dto.BackupDtos.TenantOptionVO;
import cn.minims.minidocs.backup.entity.BackupRecordEntity;
import cn.minims.minidocs.backup.service.BackupRestoreService;
import cn.minims.minidocs.backup.service.BackupService;
import cn.minims.minidocs.backup.support.BackupManifest;
import cn.minims.minidocs.common.api.ErrorCode;
import cn.minims.minidocs.common.context.LoginUser;
import cn.minims.minidocs.common.exception.BizException;
import cn.minims.minidocs.common.util.FileNameUtil;
import cn.minims.minidocs.common.util.JsonUtil;
import cn.minims.minidocs.common.util.PathGuard;
import cn.minims.minidocs.common.util.SlugUtil;
import cn.minims.minidocs.common.util.StorageKey;
import cn.minims.minidocs.common.util.TimeUtil;
import cn.minims.minidocs.config.properties.MiniDocsProperties;
import cn.minims.minidocs.doc.service.KbConfigStore;
import cn.minims.minidocs.doc.service.VaultFileService;
import cn.minims.minidocs.kb.entity.KnowledgeBase;
import cn.minims.minidocs.kb.mapper.KnowledgeBaseMapper;
import cn.minims.minidocs.kb.support.CoverAssets;
import cn.minims.minidocs.markdown.MarkdownService;
import cn.minims.minidocs.tenant.entity.Tenant;
import cn.minims.minidocs.tenant.service.TenantService;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 备份还原实现。
 *
 * <p>还原分两步：先解析清单做冲突检测（同名 / 同 slug），由管理员选择「强制覆盖」或
 * 「创建新知识库」后再执行。上传的外部备份包先落在 {@code backups/.staging} 下暂存，
 * 凭一次性 token 还原，避免大文件重复上传。</p>
 *
 * <p>安全边界：备份包来自管理员上传，仍按不可信输入处理 —— 条目路径经
 * {@link PathGuard} 校验防目录穿越，限制条目数与解压后总字节数防压缩炸弹；
 * 云端 Git 知识库只还原工作副本，不携带也不恢复访问令牌。</p>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class BackupRestoreServiceImpl implements BackupRestoreService {

    private static final String STAGING_DIR = ".staging";
    private static final Pattern TOKEN_SHAPE =
            Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$");
    private static final int MAX_ZIP_ENTRIES = 50_000;
    private static final long MAX_MANIFEST_BYTES = 8L * 1024 * 1024;
    private static final Duration STAGING_TTL = Duration.ofHours(24);

    private static final String STRATEGY_OVERWRITE = "overwrite";
    private static final String STRATEGY_NEW = "new";

    private final MiniDocsProperties properties;
    private final BackupService backupService;
    private final TenantService tenantService;
    private final KnowledgeBaseMapper kbMapper;
    private final KbConfigStore kbConfigStore;
    private final VaultFileService vaultFileService;
    private final MarkdownService markdownService;

    // ------------------------------------------------------------------ 组织

    @Override
    public List<TenantOptionVO> targetTenants() {
        return tenantService.list(Wrappers.<Tenant>lambdaQuery().orderByAsc(Tenant::getId))
                .stream()
                .map(t -> new TenantOptionVO(t.getId(), t.getSlug(), t.getName(), t.isPersonal()))
                .toList();
    }

    private Tenant resolveTargetTenant(Long targetTenantId, LoginUser actor) {
        if (targetTenantId == null) {
            return tenantService.ensurePersonalTenant(actor.id());
        }
        Tenant tenant = tenantService.getById(targetTenantId);
        if (tenant == null) {
            throw BizException.notFound("目标组织不存在");
        }
        if (!tenant.isActive()) {
            throw BizException.param("目标组织已停用，无法还原到该组织");
        }
        return tenant;
    }

    // ------------------------------------------------------------------ 预览

    @Override
    public RestorePreviewVO inspectStored(Long backupId, Long targetTenantId, LoginUser actor) {
        BackupRecordEntity record = backupService.requireRecord(backupId);
        Path zipPath = backupService.requireFile(record);
        BackupManifest manifest = readManifest(zipPath);
        Tenant target = resolveTargetTenant(targetTenantId, actor);
        return buildPreview(manifest, "stored", record.getId(), null, record.getFilename(), target);
    }

    @Override
    public RestorePreviewVO inspectUpload(MultipartFile file, Long targetTenantId, LoginUser actor) {
        if (file == null || file.isEmpty()) {
            throw BizException.param("请选择要还原的备份文件");
        }
        if (file.getSize() > properties.getBackupMaxUploadSize()) {
            throw BizException.of(ErrorCode.FILE_TOO_LARGE,
                    "备份包超过 " + humanSize(properties.getBackupMaxUploadSize()) + " 限制");
        }
        cleanupExpiredStaging();
        Path staging = ensureStagingDir();
        String token = UUID.randomUUID().toString();
        Path staged = staging.resolve(token + ".zip");
        try {
            file.transferTo(staged);
        } catch (IOException e) {
            throw BizException.of(ErrorCode.SERVER_ERROR, "备份包保存失败，请重试");
        }
        try {
            BackupManifest manifest = readManifest(staged);
            Tenant target = resolveTargetTenant(targetTenantId, actor);
            String displayName = safeDisplayName(file.getOriginalFilename());
            return buildPreview(manifest, "upload", null, token, displayName, target);
        } catch (RuntimeException e) {
            deleteQuietly(staged);
            throw e;
        }
    }

    private static String safeDisplayName(String originalFilename) {
        if (originalFilename == null || originalFilename.isBlank()) {
            return "backup.zip";
        }
        String normalized = originalFilename.replace('\\', '/');
        int slash = normalized.lastIndexOf('/');
        String name = slash >= 0 ? normalized.substring(slash + 1) : normalized;
        return name.length() > 120 ? name.substring(0, 120) : name;
    }

    private RestorePreviewVO buildPreview(BackupManifest manifest, String source, Long backupId,
                                          String uploadToken, String filename, Tenant target) {
        List<KnowledgeBase> existing = kbMapper.selectList(Wrappers.<KnowledgeBase>lambdaQuery()
                .eq(KnowledgeBase::getTenantId, target.getId()));
        List<KbPreviewItem> items = new ArrayList<>();
        int index = 0;
        for (BackupManifest.KbEntry entry : manifest.getKnowledgeBases()) {
            KnowledgeBase conflict = findConflict(existing, entry.getSlug(), entry.getName());
            String reason = null;
            if (conflict != null) {
                reason = entry.getSlug() != null && entry.getSlug().equalsIgnoreCase(conflict.getSlug())
                        ? "链接标识（slug）相同" : "名称相同";
            }
            items.add(new KbPreviewItem(index++, safeName(entry.getName()),
                    entry.getSlug(), entry.getOriginalTenantName(), entry.getDescription(),
                    entry.getDocCount() == null ? 0 : entry.getDocCount(),
                    entry.getSourceType() == null ? KnowledgeBase.SOURCE_LOCAL : entry.getSourceType(),
                    conflict != null,
                    conflict == null ? null : conflict.getId(),
                    conflict == null ? null : conflict.getName(),
                    reason));
        }
        long docCount = manifest.getDocCount() == null ? 0L : manifest.getDocCount();
        return new RestorePreviewVO(source, backupId, uploadToken, filename,
                manifest.getAppVersion(), manifest.getCreatedAt(), manifest.getSiteName(),
                items.size(), docCount, target.getId(), target.getName(), items);
    }

    private static KnowledgeBase findConflict(List<KnowledgeBase> existing, String slug, String name) {
        if (slug != null && !slug.isBlank()) {
            for (KnowledgeBase kb : existing) {
                if (slug.equalsIgnoreCase(kb.getSlug())) {
                    return kb;
                }
            }
        }
        if (name != null && !name.isBlank()) {
            String trimmed = name.trim();
            for (KnowledgeBase kb : existing) {
                if (trimmed.equals(kb.getName())) {
                    return kb;
                }
            }
        }
        return null;
    }

    // ------------------------------------------------------------------ 执行还原

    @Override
    public RestoreResultVO restore(RestoreRequest request, LoginUser actor) {
        String strategy = request.strategy() == null ? "" : request.strategy().trim().toLowerCase(Locale.ROOT);
        if (!strategy.isEmpty() && !STRATEGY_OVERWRITE.equals(strategy) && !STRATEGY_NEW.equals(strategy)) {
            throw BizException.param("还原方式只能是 overwrite（强制覆盖）或 new（创建新知识库）");
        }
        Path zipPath = resolveSourceZip(request);
        BackupManifest manifest = readManifest(zipPath);
        Tenant target = resolveTargetTenant(request.targetTenantId(), actor);
        // 存在冲突却没选方式时整单拒绝，不进入逐库还原把错误吞成「部分失败」
        if (strategy.isEmpty()) {
            List<KnowledgeBase> existing = kbMapper.selectList(Wrappers.<KnowledgeBase>lambdaQuery()
                    .eq(KnowledgeBase::getTenantId, target.getId()));
            for (BackupManifest.KbEntry entry : manifest.getKnowledgeBases()) {
                KnowledgeBase conflict = findConflict(existing, entry.getSlug(), entry.getName());
                if (conflict != null) {
                    throw BizException.param("目标组织已存在同名知识库「" + conflict.getName()
                            + "」，请选择「强制覆盖」或「创建新知识库」");
                }
            }
        }

        Path extractDir = null;
        try {
            cleanupExpiredStaging();
            extractDir = ensureStagingDir().resolve("extract-" + UUID.randomUUID());
            extractZip(zipPath, extractDir);

            List<RestoreItemResult> results = new ArrayList<>();
            List<String> warnings = new ArrayList<>();
            Set<Long> overwrittenIds = new HashSet<>();
            int created = 0;
            int overwritten = 0;
            int failed = 0;
            int index = 0;
            for (BackupManifest.KbEntry entry : manifest.getKnowledgeBases()) {
                try {
                    RestoreItemResult result = restoreOne(entry, index, extractDir, target, strategy,
                            actor, overwrittenIds, warnings);
                    results.add(result);
                    if ("overwritten".equals(result.action())) {
                        overwritten++;
                    } else {
                        created++;
                    }
                } catch (Exception e) {
                    log.warn("还原知识库失败 index={} name={}", index, entry.getName(), e);
                    failed++;
                    results.add(new RestoreItemResult(index, safeName(entry.getName()), "failed",
                            null, null, false, friendlyMessage(e)));
                }
                index++;
            }

            if (failed == 0 && request.uploadToken() != null && !request.uploadToken().isBlank()) {
                // 全部还原成功才清掉暂存的上传包；有失败时保留，方便用户直接重试
                deleteQuietly(zipPath);
            }
            log.info("备份还原完成 targetTenant={} strategy={} created={} overwritten={} failed={}",
                    target.getId(), strategy.isEmpty() ? "new" : strategy, created, overwritten, failed);
            return new RestoreResultVO(created, overwritten, failed, results, warnings);
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            log.error("备份还原失败", e);
            throw BizException.of(ErrorCode.SERVER_ERROR, "还原失败：" + friendlyMessage(e));
        } finally {
            if (extractDir != null) {
                deleteRecursivelyQuietly(extractDir);
            }
        }
    }

    private Path resolveSourceZip(RestoreRequest request) {
        if (request.uploadToken() != null && !request.uploadToken().isBlank()) {
            String token = request.uploadToken().trim();
            if (!TOKEN_SHAPE.matcher(token).matches()) {
                throw BizException.param("上传的备份文件标识不合法，请重新上传");
            }
            Path staged = properties.backupsDir().resolve(STAGING_DIR).resolve(token + ".zip");
            if (!Files.isRegularFile(staged)) {
                throw BizException.param("上传的备份文件已过期或不存在，请重新上传");
            }
            return staged;
        }
        if (request.backupId() != null) {
            BackupRecordEntity record = backupService.requireRecord(request.backupId());
            return backupService.requireFile(record);
        }
        throw BizException.param("请指定要还原的备份文件");
    }

    /**
     * 还原单个知识库。
     *
     * @param overwrittenIds 本次还原里已经覆盖过的现有知识库 id：备份中多个条目命中同一个库时，
     *                       后续条目改为新建，避免互相覆盖
     */
    private RestoreItemResult restoreOne(BackupManifest.KbEntry entry, int index, Path extractDir,
                                         Tenant tenant, String strategy, LoginUser actor,
                                         Set<Long> overwrittenIds, List<String> warnings) throws IOException {
        String storageKey = entry.getStorageKey();
        try {
            StorageKey.validate(storageKey);
        } catch (IllegalStateException e) {
            throw BizException.param("备份中的知识库目录标识不合法：" + storageKey);
        }
        Path extractedVault = extractDir.resolve("kbs").resolve(storageKey).normalize();
        if (!extractedVault.startsWith(extractDir.resolve("kbs"))) {
            throw BizException.param("备份中的知识库目录越界：" + storageKey);
        }
        boolean hasContent = Files.isDirectory(extractedVault);
        if (!hasContent) {
            warnings.add("备份中未找到知识库「" + safeName(entry.getName()) + "」的文件内容，已还原为空知识库");
        }
        if (KnowledgeBase.SOURCE_GIT.equalsIgnoreCase(entry.getSourceType())) {
            warnings.add("知识库「" + safeName(entry.getName())
                    + "」原来是云端 Git 知识库，已按本地知识库还原（备份不包含访问令牌）");
        }

        List<KnowledgeBase> existing = kbMapper.selectList(Wrappers.<KnowledgeBase>lambdaQuery()
                .eq(KnowledgeBase::getTenantId, tenant.getId()));
        KnowledgeBase conflict = findConflict(existing, entry.getSlug(), entry.getName());
        boolean overwrite = conflict != null && STRATEGY_OVERWRITE.equals(strategy);
        if (overwrite && !overwrittenIds.add(conflict.getId())) {
            warnings.add("备份中有多个知识库匹配到同一个现有知识库（" + conflict.getName()
                    + "），后面的条目已按创建新知识库处理");
            overwrite = false;
        }
        if (conflict != null && !overwrite && strategy.isEmpty()) {
            throw BizException.param("目标组织已存在同名知识库「" + conflict.getName()
                    + "」，请选择「强制覆盖」或「创建新知识库」");
        }

        String name = safeName(entry.getName());
        String description = trimToNull(entry.getDescription());
        if (description != null && description.length() > 255) {
            description = description.substring(0, 255);
        }
        String visibility = normalizeVisibility(entry.getVisibility());
        String maintainScope = normalizeMaintainScope(entry.getMaintainScope());
        String tags = trimToNull(entry.getTags());
        if (tags != null && tags.length() > 255) {
            tags = tags.substring(0, 255);
        }

        if (overwrite) {
            KnowledgeBase kb = conflict;
            Path root = vaultFileService.rootOf(kb.getStorageKey());
            replaceRoot(root, hasContent ? extractedVault : null);
            String coverUrl = restoreCover(entry, extractDir, kb.getId(), root);
            int docCount = countDocs(root);
            kbMapper.update(null, Wrappers.<KnowledgeBase>lambdaUpdate()
                    .eq(KnowledgeBase::getId, kb.getId())
                    .set(KnowledgeBase::getName, name)
                    .set(KnowledgeBase::getDescription, description)
                    .set(KnowledgeBase::getVisibility, visibility)
                    .set(KnowledgeBase::getMaintainScope, maintainScope)
                    .set(KnowledgeBase::getTags, tags)
                    .set(KnowledgeBase::getCoverUrl, coverUrl)
                    .set(KnowledgeBase::getSourceType, KnowledgeBase.SOURCE_LOCAL)
                    .set(KnowledgeBase::getGitUrl, null)
                    .set(KnowledgeBase::getGitBranch, null)
                    .set(KnowledgeBase::getGitUsername, null)
                    .set(KnowledgeBase::getGitToken, null)
                    .set(KnowledgeBase::getGitLastSyncAt, null)
                    .set(KnowledgeBase::getGitLastSyncStatus, null)
                    .set(KnowledgeBase::getGitLastSyncOk, null)
                    .set(KnowledgeBase::getDocCount, docCount)
                    .set(KnowledgeBase::getUpdatedAt, TimeUtil.now()));
            restoreConfig(root, entry.getConfig());
            vaultFileService.invalidateTree(root);
            markdownService.invalidateKnowledgeBase(kb.getId());
            return new RestoreItemResult(index, name, "overwritten", kb.getId(), kb.getSlug(), true,
                    "已强制覆盖原知识库");
        }

        // 创建新知识库：slug 在目标组织内重新生成，避免与已有库冲突
        String slug = uniqueSlug(tenant.getId(), entry.getSlug(), name);
        KnowledgeBase kb = new KnowledgeBase();
        kb.setTenantId(tenant.getId());
        kb.setOwnerId(actor.id());
        kb.setName(name);
        kb.setSlug(slug);
        kb.setStorageKey(StorageKey.of(tenant.getId(), slug));
        kb.setDescription(description);
        kb.setVisibility(visibility);
        kb.setMaintainScope(maintainScope);
        kb.setTags(tags);
        kb.setDocCount(0);
        kb.setSourceType(KnowledgeBase.SOURCE_LOCAL);
        kbMapper.insert(kb);

        Path root = vaultFileService.rootOf(kb.getStorageKey());
        replaceRoot(root, hasContent ? extractedVault : null);
        String coverUrl = restoreCover(entry, extractDir, kb.getId(), root);
        int docCount = countDocs(root);
        kbMapper.update(null, Wrappers.<KnowledgeBase>lambdaUpdate()
                .eq(KnowledgeBase::getId, kb.getId())
                .set(KnowledgeBase::getCoverUrl, coverUrl)
                .set(KnowledgeBase::getDocCount, docCount));
        restoreConfig(root, entry.getConfig());
        vaultFileService.invalidateTree(root);
        markdownService.invalidateKnowledgeBase(kb.getId());
        return new RestoreItemResult(index, name, "created", kb.getId(), slug, true, "已创建新知识库");
    }

    /** 用备份内容替换知识库根目录：先删旧目录，再把暂存解压出来的目录挪进去。 */
    private void replaceRoot(Path root, Path extractedVault) throws IOException {
        if (Files.exists(root)) {
            deleteRecursively(root);
        }
        Files.createDirectories(root.getParent());
        if (extractedVault == null || !Files.isDirectory(extractedVault)) {
            Files.createDirectories(root);
            return;
        }
        try {
            Files.move(extractedVault, root, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException moveFailed) {
            // 跨分区等场景退化为复制；复制完删掉暂存目录，避免重复占用空间
            copyRecursively(extractedVault, root);
            deleteRecursively(extractedVault);
        }
    }

    private void restoreConfig(Path root, Map<String, Object> config) {
        try {
            kbConfigStore.restore(root, config == null ? Map.of() : config);
        } catch (Exception e) {
            log.warn("还原库级配置失败，按默认展示：{}", root, e);
        }
    }

    /**
     * 还原封面。
     *
     * <p>平台封面文件按新库 id 重新命名（前缀 {@code k{kbId}-} 与删库清理口径一致）；
     * 外链封面仅接受 http(s)；旧版库内封面只在文件确实存在时保留，避免留下裂图地址。</p>
     */
    private String restoreCover(BackupManifest.KbEntry entry, Path extractDir, Long kbId, Path root) {
        String coverFile = trimToNull(entry.getCoverFile());
        if (coverFile != null) {
            if (coverFile.contains("/") || coverFile.contains("\\") || coverFile.contains("..")) {
                return null;
            }
            Path coversRoot = extractDir.resolve("covers").normalize();
            Path src = coversRoot.resolve(coverFile).normalize();
            if (src.startsWith(coversRoot) && Files.isRegularFile(src)) {
                String ext = FileNameUtil.extensionOf(coverFile);
                if (ext.isBlank() || !ext.matches("[A-Za-z0-9]{1,8}")) {
                    ext = "png";
                }
                String name = "k" + kbId + "-restore-" + UUID.randomUUID().toString().replace("-", "")
                        + "." + ext.toLowerCase(Locale.ROOT);
                try {
                    Files.createDirectories(properties.coversDir());
                    Files.copy(src, properties.coversDir().resolve(name), StandardCopyOption.REPLACE_EXISTING);
                    return name;
                } catch (IOException e) {
                    log.warn("还原封面文件失败 coverFile={}", coverFile, e);
                    return null;
                }
            }
            return null;
        }
        String original = trimToNull(entry.getCoverUrl());
        if (original == null) {
            return null;
        }
        if (CoverAssets.isExternal(original)) {
            return original;
        }
        if (original.contains("/")) {
            try {
                return Files.isRegularFile(PathGuard.resolve(root, original)) ? original : null;
            } catch (Exception e) {
                return null;
            }
        }
        // 平台封面文件名但备份里没有对应文件：宁可没有封面，也不要指向不存在的文件
        return null;
    }

    // ------------------------------------------------------------------ 压缩包解析

    private BackupManifest readManifest(Path zipPath) {
        try (ZipInputStream zip = new ZipInputStream(Files.newInputStream(zipPath), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if ("manifest.json".equals(entry.getName())) {
                    byte[] bytes = readLimited(zip, MAX_MANIFEST_BYTES);
                    BackupManifest manifest = JsonUtil.mapper().readValue(bytes, BackupManifest.class);
                    validateManifest(manifest);
                    return manifest;
                }
            }
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            log.warn("解析备份清单失败 file={}", zipPath.getFileName(), e);
            throw BizException.param("备份文件无法解析，请确认上传的是 MiniDocs 导出的备份包");
        }
        throw BizException.param("备份文件缺少清单（manifest.json），不是有效的 MiniDocs 备份包");
    }

    private static void validateManifest(BackupManifest manifest) {
        if (manifest == null || !BackupManifest.FORMAT.equals(manifest.getFormat())) {
            throw BizException.param("不是有效的 MiniDocs 备份包（缺少格式标识）");
        }
        if (manifest.getFormatVersion() == null || manifest.getFormatVersion() < 1) {
            throw BizException.param("备份包格式版本不合法");
        }
        if (manifest.getFormatVersion() > BackupManifest.FORMAT_VERSION) {
            throw BizException.param("备份包来自更新版本的 MiniDocs，当前版本暂不支持还原");
        }
        if (manifest.getKnowledgeBases() == null) {
            manifest.setKnowledgeBases(new ArrayList<>());
        }
    }

    /**
     * 解压备份包到暂存目录，只接受 {@code kbs/} 与 {@code covers/} 下的条目。
     *
     * <p>条目名逐条经 {@link PathGuard#normalizeRelative} 校验：含 {@code ..}、绝对路径、
     * 盘符的条目直接拒绝（不是跳过 —— 一个带着越界条目的包本身就不该被信任）。</p>
     */
    private void extractZip(Path zipPath, Path extractDir) throws IOException {
        Files.createDirectories(extractDir);
        Path kbsRoot = extractDir.resolve("kbs").normalize();
        Path coversRoot = extractDir.resolve("covers").normalize();
        long maxUncompressed = properties.getBackupMaxUncompressedSize();
        long totalBytes = 0L;
        int entries = 0;
        byte[] buffer = new byte[8192];
        try (ZipInputStream zip = new ZipInputStream(Files.newInputStream(zipPath), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries++;
                if (entries > MAX_ZIP_ENTRIES) {
                    throw BizException.param("备份包内条目数量超过上限，无法还原");
                }
                String rawName = entry.getName();
                if (rawName == null || rawName.isBlank()) {
                    continue;
                }
                String normalized = PathGuard.normalizeRelative(rawName.replace('\\', '/'));
                if (normalized.isEmpty() || "manifest.json".equals(normalized)) {
                    continue;
                }
                boolean allowed = normalized.equals("kbs") || normalized.startsWith("kbs/")
                        || normalized.equals("covers") || normalized.startsWith("covers/");
                if (!allowed) {
                    continue;
                }
                Path target = extractDir.resolve(normalized).normalize();
                if (!target.startsWith(kbsRoot) && !target.startsWith(coversRoot)) {
                    throw BizException.param("备份包内包含越界路径：" + rawName);
                }
                if (entry.isDirectory() || rawName.endsWith("/")) {
                    Files.createDirectories(target);
                    continue;
                }
                Files.createDirectories(target.getParent());
                try (OutputStream out = Files.newOutputStream(target)) {
                    int len;
                    while ((len = zip.read(buffer)) > 0) {
                        totalBytes += len;
                        if (totalBytes > maxUncompressed) {
                            throw BizException.of(ErrorCode.FILE_TOO_LARGE, "备份包解压后的内容过大，已中止还原");
                        }
                        out.write(buffer, 0, len);
                    }
                }
            }
        }
    }

    private static byte[] readLimited(InputStream in, long max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        long total = 0;
        int len;
        while ((len = in.read(buffer)) > 0) {
            total += len;
            if (total > max) {
                throw BizException.param("备份清单过大，无法解析");
            }
            out.write(buffer, 0, len);
        }
        return out.toByteArray();
    }

    // ------------------------------------------------------------------ 工具

    private Path ensureStagingDir() {
        Path dir = properties.backupsDir().resolve(STAGING_DIR);
        try {
            Files.createDirectories(dir);
        } catch (IOException e) {
            throw BizException.of(ErrorCode.SERVER_ERROR, "无法创建备份暂存目录");
        }
        return dir;
    }

    /** 清理超过 24 小时的暂存文件与解压目录（上次还原中断留下的）。 */
    private void cleanupExpiredStaging() {
        Path dir = properties.backupsDir().resolve(STAGING_DIR);
        if (!Files.isDirectory(dir)) {
            return;
        }
        LocalDateTime cutoff = LocalDateTime.now().minus(STAGING_TTL);
        try (Stream<Path> children = Files.list(dir)) {
            children.forEach(child -> {
                try {
                    if (Files.getLastModifiedTime(child).toInstant()
                            .isBefore(cutoff.atZone(java.time.ZoneId.systemDefault()).toInstant())) {
                        deleteRecursivelyQuietly(child);
                    }
                } catch (IOException ignored) {
                    // 单个暂存项清理失败不影响本次请求
                }
            });
        } catch (IOException e) {
            log.warn("清理备份暂存目录失败", e);
        }
    }

    private String uniqueSlug(Long tenantId, String preferredSlug, String name) {
        String raw = preferredSlug != null && !preferredSlug.isBlank() ? preferredSlug : name;
        String base = SlugUtil.slugify(raw == null ? "" : raw);
        if (base.isBlank()) {
            base = "kb";
        }
        String candidate = base;
        int index = 2;
        while (kbMapper.selectCount(Wrappers.<KnowledgeBase>lambdaQuery()
                .eq(KnowledgeBase::getTenantId, tenantId)
                .eq(KnowledgeBase::getSlug, candidate)) > 0) {
            candidate = SlugUtil.withSuffix(base, index++);
        }
        return candidate;
    }

    private int countDocs(Path root) {
        try {
            return (int) vaultFileService.countDocs(root);
        } catch (Exception e) {
            return 0;
        }
    }

    private static String safeName(String name) {
        String value = name == null ? "" : name.trim();
        if (value.isEmpty()) {
            value = "还原的知识库";
        }
        return value.length() > 64 ? value.substring(0, 64) : value;
    }

    private static String normalizeVisibility(String visibility) {
        String value = visibility == null ? "" : visibility.trim().toLowerCase(Locale.ROOT);
        if (KnowledgeBase.VISIBILITY_PUBLIC.equals(value)
                || KnowledgeBase.VISIBILITY_ORG.equals(value)
                || KnowledgeBase.VISIBILITY_PRIVATE.equals(value)) {
            return value;
        }
        return KnowledgeBase.VISIBILITY_ORG;
    }

    private static String normalizeMaintainScope(String scope) {
        String value = scope == null ? "" : scope.trim().toLowerCase(Locale.ROOT);
        if (KnowledgeBase.MAINTAIN_OWNER_ONLY.equals(value)
                || KnowledgeBase.MAINTAIN_MEMBERS.equals(value)
                || KnowledgeBase.MAINTAIN_ORG_ALL.equals(value)) {
            return value;
        }
        return KnowledgeBase.MAINTAIN_OWNER_ONLY;
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String friendlyMessage(Throwable e) {
        String message = e.getMessage();
        if (message == null || message.isBlank()) {
            return e.getClass().getSimpleName();
        }
        return message.length() > 300 ? message.substring(0, 300) : message;
    }

    private static String humanSize(long bytes) {
        if (bytes >= 1024L * 1024 * 1024) {
            return (bytes / (1024L * 1024 * 1024)) + "GB";
        }
        return Math.max(1, bytes / (1024 * 1024)) + "MB";
    }

    private static void deleteQuietly(Path path) {
        try {
            Files.deleteIfExists(path);
        } catch (IOException ignored) {
            // 清理失败只占点磁盘，不影响主流程
        }
    }

    private static void deleteRecursivelyQuietly(Path target) {
        try {
            deleteRecursively(target);
        } catch (IOException ignored) {
            // 同上
        }
    }

    private static void deleteRecursively(Path target) throws IOException {
        if (!Files.exists(target)) {
            return;
        }
        if (Files.isDirectory(target)) {
            try (Stream<Path> walk = Files.walk(target)) {
                List<Path> ordered = walk.sorted(Comparator.reverseOrder()).toList();
                for (Path path : ordered) {
                    Files.deleteIfExists(path);
                }
            }
        } else {
            Files.deleteIfExists(target);
        }
    }

    private static void copyRecursively(Path source, Path target) throws IOException {
        Files.createDirectories(target);
        try (Stream<Path> walk = Files.walk(source)) {
            for (Path src : walk.toList()) {
                Path dest = target.resolve(source.relativize(src).toString());
                if (Files.isDirectory(src)) {
                    Files.createDirectories(dest);
                } else {
                    Files.createDirectories(dest.getParent());
                    Files.copy(src, dest, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
    }
}
