package cn.minims.minidocs.kb;

import cn.minims.minidocs.common.api.ErrorCode;
import cn.minims.minidocs.common.context.LoginUser;
import cn.minims.minidocs.config.properties.MiniDocsProperties;
import cn.minims.minidocs.doc.service.VaultFileService;
import cn.minims.minidocs.kb.dto.KbDtos.KbVO;
import cn.minims.minidocs.kb.dto.KbDtos.RecycleKbVO;
import cn.minims.minidocs.kb.entity.KnowledgeBase;
import cn.minims.minidocs.kb.service.KbRecycleService;
import cn.minims.minidocs.kb.service.KnowledgeBaseService;
import cn.minims.minidocs.support.MiniDocsTestBase;
import cn.minims.minidocs.tenant.entity.Tenant;
import cn.minims.minidocs.tenant.service.TenantService;
import cn.minims.minidocs.user.entity.User;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("知识库回收站与单库导出")
class KbRecycleFlowTest extends MiniDocsTestBase {

    private static final AtomicInteger SEQ = new AtomicInteger();

    @Autowired
    private KnowledgeBaseService kbService;
    @Autowired
    private KbRecycleService recycleService;
    @Autowired
    private TenantService tenantService;
    @Autowired
    private VaultFileService vaultFileService;
    @Autowired
    private MiniDocsProperties properties;

    private LoginUser alice;
    private Tenant aliceTenant;

    @BeforeEach
    void seed() {
        int n = SEQ.incrementAndGet();
        User user = saveUser("recycle-user-" + n, "回收站用户", User.ROLE_USER);
        alice = as(user);
        aliceTenant = tenantService.ensurePersonalTenant(user.getId());
    }

    private KnowledgeBase createKb(String name) {
        KbVO vo = kbService.create(null, createKb(name, "回收站测试", "org", null, null, null), alice);
        return kbService.getById(vo.id());
    }

    @Test
    @DisplayName("删除进回收站：业务不可见、目录移到 trash、原 slug 释放；还原恢复内容与配置")
    void softDeleteThenRestore() throws Exception {
        KnowledgeBase kb = createKb("回收测试库");
        String originalSlug = kb.getSlug();
        Path root = vaultFileService.rootOf(kb.getStorageKey());
        vaultFileService.write(root, "a.md", "# 内容");
        vaultFileService.saveHiddenRules(root, List.of("drafts"));

        kbService.deleteKnowledgeBase(kb.getId(), alice);
        runAfterCommitHooks();

        assertThat(kbService.getById(kb.getId())).isNull();
        assertBizError(ErrorCode.NOT_FOUND, () -> kbService.requireBySlug(aliceTenant.getId(), originalSlug));
        List<RecycleKbVO> bin = recycleService.list(aliceTenant, alice);
        assertThat(bin).anyMatch(item -> item.id().equals(kb.getId())
                && originalSlug.equals(item.slug())
                && item.deletedAt() != null && item.expiresAt() != null);
        Path trash = properties.trashDir().resolve("kb-" + kb.getId());
        assertThat(trash).isDirectory();
        assertThat(Files.exists(root)).isFalse();

        // 原 slug 已释放，同名新建不会撞唯一索引
        KbVO replacement = kbService.create(null, createKb("回收测试库", null, "org", null, null, null), alice);
        assertThat(replacement.slug()).isEqualTo(originalSlug);

        RecycleKbVO restored = recycleService.restore(aliceTenant, kb.getId(), alice);
        assertThat(restored.slug()).isNotEqualTo(originalSlug);
        assertThat(restored.name()).isEqualTo("回收测试库");
        KnowledgeBase after = kbService.getById(kb.getId());
        assertThat(after).isNotNull();
        assertThat(after.getDeleted()).isZero();
        Path restoredRoot = vaultFileService.rootOf(after.getStorageKey());
        assertThat(vaultFileService.read(restoredRoot, "a.md")).contains("# 内容");
        assertThat(vaultFileService.hiddenRules(restoredRoot)).contains("drafts");
    }

    @Test
    @DisplayName("原 slug 空闲时还原优先恢复原 slug")
    void restoreKeepsOriginalSlugWhenFree() throws Exception {
        KnowledgeBase kb = createKb("原链接测试库");
        String originalSlug = kb.getSlug();
        Path root = vaultFileService.rootOf(kb.getStorageKey());
        vaultFileService.write(root, "b.md", "# B");

        kbService.deleteKnowledgeBase(kb.getId(), alice);
        runAfterCommitHooks();
        RecycleKbVO restored = recycleService.restore(aliceTenant, kb.getId(), alice);

        assertThat(restored.slug()).isEqualTo(originalSlug);
        KnowledgeBase after = kbService.getById(kb.getId());
        assertThat(after.getSlug()).isEqualTo(originalSlug);
        assertThat(after.getStorageKey()).isEqualTo(kb.getStorageKey());
        assertThat(vaultFileService.read(vaultFileService.rootOf(after.getStorageKey()), "b.md")).contains("# B");
    }

    @Test
    @DisplayName("彻底删除与到期清理会移除记录和回收站目录")
    void purgeAndExpireCleanUp() throws Exception {
        KnowledgeBase kb = createKb("彻底删除库");
        Path root = vaultFileService.rootOf(kb.getStorageKey());
        vaultFileService.write(root, "c.md", "# C");
        kbService.deleteKnowledgeBase(kb.getId(), alice);
        runAfterCommitHooks();
        Path trash = properties.trashDir().resolve("kb-" + kb.getId());
        assertThat(trash).isDirectory();

        recycleService.purge(aliceTenant, kb.getId(), alice);
        runAfterCommitHooks();
        assertThat(recycleService.list(aliceTenant, alice)).noneMatch(item -> item.id().equals(kb.getId()));
        assertThat(Files.exists(trash)).isFalse();
    }

    @Test
    @DisplayName("普通成员无权查看或操作回收站")
    void memberCannotManageRecycleBin() {
        KnowledgeBase kb = createKb("权限测试库");
        kbService.deleteKnowledgeBase(kb.getId(), alice);
        runAfterCommitHooks();

        User other = saveUser("recycle-other-" + SEQ.incrementAndGet(), "路人", User.ROLE_USER);
        LoginUser stranger = as(other);
        assertBizError(ErrorCode.NOT_FOUND, () -> recycleService.list(aliceTenant, stranger));
        assertBizError(ErrorCode.NOT_FOUND, () -> recycleService.restore(aliceTenant, kb.getId(), stranger));
    }

    @Test
    @DisplayName("单库导出 zip 包含正文与资源，排除 .git")
    void exportZipContainsVaultContentWithoutGit() throws Exception {
        KnowledgeBase kb = createKb("导出测试库");
        Path root = vaultFileService.rootOf(kb.getStorageKey());
        vaultFileService.write(root, "docs/guide.md", "# 指南");
        vaultFileService.writeBytes(root, "docs/img/pic.png", new byte[]{1, 2, 3});
        Path gitDir = root.resolve(".git");
        Files.createDirectories(gitDir);
        Files.writeString(gitDir.resolve("config"), "secret", StandardCharsets.UTF_8);

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        kbService.exportZip(kb.getId(), alice, out);

        List<String> names = new java.util.ArrayList<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(out.toByteArray()), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                names.add(entry.getName());
            }
        }
        assertThat(names).contains("docs/guide.md", "docs/img/pic.png");
        assertThat(names).noneMatch(name -> name.startsWith(".git"));
    }
}
