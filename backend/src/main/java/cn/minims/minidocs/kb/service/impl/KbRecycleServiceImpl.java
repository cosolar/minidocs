package cn.minims.minidocs.kb.service.impl;

import cn.minims.minidocs.common.context.LoginUser;
import cn.minims.minidocs.common.event.KnowledgeBaseDeletedEvent;
import cn.minims.minidocs.common.exception.BizException;
import cn.minims.minidocs.common.util.JsonUtil;
import cn.minims.minidocs.common.util.SlugUtil;
import cn.minims.minidocs.common.util.StorageKey;
import cn.minims.minidocs.common.util.TimeUtil;
import cn.minims.minidocs.config.properties.MiniDocsProperties;
import cn.minims.minidocs.doc.service.KbConfigStore;
import cn.minims.minidocs.doc.service.VaultFileService;
import cn.minims.minidocs.kb.dto.KbDtos.RecycleKbVO;
import cn.minims.minidocs.kb.entity.KbFavorite;
import cn.minims.minidocs.kb.entity.KbMember;
import cn.minims.minidocs.kb.entity.KnowledgeBase;
import cn.minims.minidocs.kb.mapper.KbFavoriteMapper;
import cn.minims.minidocs.kb.mapper.KbMemberMapper;
import cn.minims.minidocs.kb.mapper.KnowledgeBaseMapper;
import cn.minims.minidocs.kb.service.KbRecycleService;
import cn.minims.minidocs.markdown.MarkdownService;
import cn.minims.minidocs.permission.AccessService;
import cn.minims.minidocs.tenant.entity.Tenant;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.LocalDateTime;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Stream;

/**
 * 回收站实现。
 *
 * <p>磁盘布局：软删除后知识库目录在 {@code VAULT_HOME/trash/kb-{id}}；还原时挪回
 * {@code VAULT_HOME/vaults/o{tenantId}/{slug}}（优先原 slug）。彻底删除时清掉回收站目录，
 * 并通过 {@link KnowledgeBaseDeletedEvent} 联动清理封面与分享。</p>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class KbRecycleServiceImpl implements KbRecycleService {

    private final KnowledgeBaseMapper kbMapper;
    private final KbFavoriteMapper favoriteMapper;
    private final KbMemberMapper kbMemberMapper;
    private final VaultFileService vaultFileService;
    private final KbConfigStore kbConfigStore;
    private final AccessService accessService;
    private final ApplicationEventPublisher eventPublisher;
    private final MiniDocsProperties properties;
    private final MarkdownService markdownService;

    @Override
    public List<RecycleKbVO> list(Tenant tenant, LoginUser actor) {
        accessService.requireOrgAdmin(tenant, actor);
        return kbMapper.selectRecycleByTenant(tenant.getId()).stream().map(this::toVO).toList();
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public RecycleKbVO restore(Tenant tenant, Long kbId, LoginUser actor) {
        accessService.requireOrgAdmin(tenant, actor);
        KnowledgeBase kb = requireDeleted(tenant, kbId);

        String preferred = kb.getDeletedSlug() != null && !kb.getDeletedSlug().isBlank()
                ? kb.getDeletedSlug() : kb.getSlug();
        String slug = uniqueSlug(tenant.getId(), preferred, kb.getName());
        String storageKey = StorageKey.of(tenant.getId(), slug);
        Path target = vaultFileService.rootOf(storageKey);
        Path trash = trashDirOf(kbId);

        Path source = Files.isDirectory(trash) ? trash : fallbackSource(kb);
        // 目标目录若残留（无主目录），先清掉再搬入，避免 merge 出混合内容
        if (Files.exists(target) && !target.equals(source)) {
            deleteRecursivelyQuietly(target);
        }
        boolean moved = false;
        if (source != null) {
            try {
                Files.createDirectories(target.getParent());
                moveDirectory(source, target);
                moved = true;
            } catch (IOException e) {
                throw BizException.of(cn.minims.minidocs.common.api.ErrorCode.SERVER_ERROR, "还原知识库目录失败，请重试");
            }
        } else {
            vaultFileService.ensureRoot(storageKey);
        }
        if (moved) {
            // 事务回滚时把目录搬回回收站，避免「库还在回收站、目录却在 vaults 里」
            registerRollback(() -> moveBackToTrash(target, trash));
        }

        int docCount = countDocs(target);
        int updated = kbMapper.restoreFromRecycle(kbId, slug, storageKey, docCount, TimeUtil.now());
        if (updated == 0) {
            if (moved) {
                moveBackToTrash(target, trash);
            }
            throw BizException.notFound("知识库不存在或已不在回收站");
        }
        if (kb.getDeletedConfig() != null && !kb.getDeletedConfig().isBlank()) {
            try {
                @SuppressWarnings("unchecked")
                Map<String, Object> config = JsonUtil.mapper().readValue(kb.getDeletedConfig(), Map.class);
                kbConfigStore.restore(target, config);
            } catch (Exception e) {
                log.warn("还原库级配置失败 kbId={}", kbId, e);
            }
        }
        vaultFileService.invalidateTree(target);
        markdownService.invalidateKnowledgeBase(kbId);
        log.info("回收站还原知识库 id={} name={} slug={}", kbId, kb.getName(), slug);
        return new RecycleKbVO(kb.getId(), kb.getName(), slug, kb.getDescription(), docCount, null, null);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void purge(Tenant tenant, Long kbId, LoginUser actor) {
        accessService.requireOrgAdmin(tenant, actor);
        purgeInternal(requireDeleted(tenant, kbId));
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public int empty(Tenant tenant, LoginUser actor) {
        accessService.requireOrgAdmin(tenant, actor);
        List<KnowledgeBase> deleted = kbMapper.selectRecycleByTenant(tenant.getId());
        deleted.forEach(this::purgeInternal);
        return deleted.size();
    }

    @Override
    public int purgeExpired() {
        LocalDateTime cutoff = TimeUtil.now().minusDays(Math.max(1, properties.getRecycleRetentionDays()));
        List<KnowledgeBase> expired = kbMapper.selectDeletedBefore(cutoff);
        expired.forEach(kb -> {
            try {
                purgeInternal(kb);
            } catch (Exception e) {
                log.warn("清理过期回收站条目失败 id={}", kb.getId(), e);
            }
        });
        return expired.size();
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public int purgeTenant(Long tenantId) {
        if (tenantId == null) {
            return 0;
        }
        List<KnowledgeBase> deleted = kbMapper.selectRecycleByTenant(tenantId);
        deleted.forEach(this::purgeInternal);
        return deleted.size();
    }

    // ------------------------------------------------------------------ 内部

    private KnowledgeBase requireDeleted(Tenant tenant, Long kbId) {
        KnowledgeBase kb = kbId == null ? null : kbMapper.selectDeletedById(kbId);
        if (kb == null || !Objects.equals(kb.getTenantId(), tenant.getId())) {
            throw BizException.notFound("回收站中没有这个知识库");
        }
        return kb;
    }

    private RecycleKbVO toVO(KnowledgeBase kb) {
        String originalSlug = kb.getDeletedSlug() != null && !kb.getDeletedSlug().isBlank()
                ? kb.getDeletedSlug() : kb.getSlug();
        LocalDateTime deletedAt = kb.getDeletedAt();
        LocalDateTime expiresAt = deletedAt == null ? null
                : deletedAt.plusDays(Math.max(1, properties.getRecycleRetentionDays()));
        return new RecycleKbVO(kb.getId(), kb.getName(), originalSlug, kb.getDescription(),
                kb.getDocCount() == null ? 0 : kb.getDocCount(), deletedAt, expiresAt);
    }

    /**
     * 回收站目录缺失时的兜底来源：软删后搬移在提交后执行，若进程在提交与搬移之间被杀，
     * 目录仍留在原 storageKey 下。仅当该路径没有被新的活库占用时才认。
     */
    private Path fallbackSource(KnowledgeBase kb) {
        if (kb.getStorageKey() == null) {
            return null;
        }
        boolean occupied = kbMapper.selectCount(Wrappers.<KnowledgeBase>lambdaQuery()
                .eq(KnowledgeBase::getStorageKey, kb.getStorageKey())) > 0;
        if (occupied) {
            return null;
        }
        Path original = vaultFileService.rootOf(kb.getStorageKey());
        return Files.isDirectory(original) ? original : null;
    }

    private void purgeInternal(KnowledgeBase kb) {
        kbMapper.hardDeleteById(kb.getId());
        favoriteMapper.delete(Wrappers.<KbFavorite>lambdaQuery().eq(KbFavorite::getKbId, kb.getId()));
        kbMemberMapper.delete(Wrappers.<KbMember>lambdaQuery().eq(KbMember::getKbId, kb.getId()));
        vaultFileService.deleteConfig(kb.getStorageKey());
        eventPublisher.publishEvent(new KnowledgeBaseDeletedEvent(kb.getId()));
        deleteTrashWhenCommitted(kb.getId());
        log.info("彻底删除回收站知识库 id={} name={}", kb.getId(), kb.getName());
    }

    /** 提交之后才删回收站目录：事务回滚时内容还得在，才能继续还原。 */
    private void deleteTrashWhenCommitted(Long kbId) {
        Runnable task = () -> deleteRecursivelyQuietly(trashDirOf(kbId));
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    task.run();
                }
            });
        } else {
            task.run();
        }
    }

    private void registerRollback(Runnable action) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCompletion(int status) {
                if (status != STATUS_COMMITTED) {
                    action.run();
                }
            }
        });
    }

    private Path trashDirOf(Long kbId) {
        return properties.trashDir().resolve("kb-" + kbId);
    }

    private String uniqueSlug(Long tenantId, String preferred, String name) {
        String raw = preferred != null && !preferred.isBlank() ? preferred : name;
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

    private void moveBackToTrash(Path target, Path trash) {
        try {
            if (!Files.exists(target)) {
                return;
            }
            Files.createDirectories(trash.getParent());
            moveDirectory(target, trash);
        } catch (IOException e) {
            log.warn("回滚还原目录失败 target={} trash={}", target, trash, e);
        }
    }

    private static void moveDirectory(Path source, Path target) throws IOException {
        try {
            Files.move(source, target, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException moveFailed) {
            copyRecursively(source, target);
            deleteRecursively(source);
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

    private static void deleteRecursivelyQuietly(Path target) {
        try {
            deleteRecursively(target);
        } catch (IOException ignored) {
            // 清理失败只占磁盘，不影响业务结果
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
}
