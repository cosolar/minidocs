package cn.minims.minidocs.backup;

import cn.minims.minidocs.backup.dto.BackupDtos.BackupVO;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigVO;
import cn.minims.minidocs.backup.dto.BackupDtos.RestorePreviewVO;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreResultVO;
import cn.minims.minidocs.backup.service.BackupRestoreService;
import cn.minims.minidocs.backup.service.BackupService;
import cn.minims.minidocs.common.api.ErrorCode;
import cn.minims.minidocs.common.context.LoginUser;
import cn.minims.minidocs.doc.service.VaultFileService;
import cn.minims.minidocs.kb.dto.KbDtos.KbVO;
import cn.minims.minidocs.kb.entity.KnowledgeBase;
import cn.minims.minidocs.kb.mapper.KnowledgeBaseMapper;
import cn.minims.minidocs.kb.service.KnowledgeBaseService;
import cn.minims.minidocs.support.MiniDocsTestBase;
import cn.minims.minidocs.tenant.entity.Tenant;
import cn.minims.minidocs.tenant.service.TenantService;
import cn.minims.minidocs.user.entity.User;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("整站备份与还原")
class BackupFlowTest extends MiniDocsTestBase {

    private static final AtomicInteger SEQ = new AtomicInteger();

    @Autowired
    private BackupService backupService;
    @Autowired
    private BackupRestoreService restoreService;
    @Autowired
    private KnowledgeBaseService kbService;
    @Autowired
    private KnowledgeBaseMapper kbMapper;
    @Autowired
    private VaultFileService vaultFileService;
    @Autowired
    private TenantService tenantService;

    private LoginUser alice;
    private Tenant aliceTenant;
    private LoginUser bob;
    private Tenant bobTenant;

    @BeforeEach
    void seed() {
        int n = SEQ.incrementAndGet();
        User aliceUser = saveUser("bk-alice-" + n, "爱丽丝", User.ROLE_USER);
        alice = as(aliceUser);
        aliceTenant = tenantService.ensurePersonalTenant(aliceUser.getId());
        User bobUser = saveUser("bk-bob-" + n, "鲍勃", User.ROLE_USER);
        bob = as(bobUser);
        bobTenant = tenantService.ensurePersonalTenant(bobUser.getId());
    }

    private KnowledgeBase createKb(LoginUser actor, String name) {
        KbVO vo = kbService.create(null, createKb(name, "备份测试", "org", null, null, null), actor);
        return kbService.getById(vo.id());
    }

    @Test
    @DisplayName("备份生成压缩包，可在另一个组织按新知识库还原（正文、资源、库级配置一并还原）")
    void backupAndRestoreAsNewKb() throws Exception {
        KnowledgeBase source = createKb(alice, "还原测试库");
        Path root = vaultFileService.rootOf(source.getStorageKey());
        vaultFileService.write(root, "notes/a.md", "# 标题\n\n正文");
        vaultFileService.writeBytes(root, "notes/img/pic.png", new byte[]{1, 2, 3});
        vaultFileService.saveHiddenRules(root, List.of("notes/img"));

        backupService.runScheduledBackup();
        List<BackupVO> backups = backupService.list();
        assertThat(backups).isNotEmpty();
        BackupVO backup = backups.get(0);
        assertThat(backup.exists()).isTrue();
        assertThat(backup.kbCount()).isGreaterThanOrEqualTo(1);
        assertThat(backup.sizeBytes()).isGreaterThan(0);

        RestorePreviewVO preview = restoreService.inspectStored(backup.id(), bobTenant.getId(), bob);
        assertThat(preview.items()).anyMatch(item -> "还原测试库".equals(item.name()) && !item.conflict());

        RestoreResultVO result = restoreService.restore(
                new RestoreRequest(null, backup.id(), bobTenant.getId(), null), bob);
        assertThat(result.failed()).isZero();
        assertThat(result.created()).isEqualTo(preview.items().size());

        List<KnowledgeBase> restored = kbMapper.selectList(Wrappers.<KnowledgeBase>lambdaQuery()
                .eq(KnowledgeBase::getTenantId, bobTenant.getId()));
        KnowledgeBase copy = restored.stream()
                .filter(kb -> "还原测试库".equals(kb.getName()))
                .findFirst().orElseThrow();
        Path copyRoot = vaultFileService.rootOf(copy.getStorageKey());
        assertThat(vaultFileService.read(copyRoot, "notes/a.md")).contains("正文");
        assertThat(Files.readAllBytes(copyRoot.resolve("notes/img/pic.png"))).containsExactly(1, 2, 3);
        assertThat(vaultFileService.hiddenRules(copyRoot)).contains("notes/img");
    }

    @Test
    @DisplayName("冲突时支持「创建新知识库」与「强制覆盖」两种方式")
    void conflictStrategies() throws Exception {
        KnowledgeBase source = createKb(alice, "冲突测试库");
        Path sourceRoot = vaultFileService.rootOf(source.getStorageKey());
        vaultFileService.write(sourceRoot, "new.md", "# 新内容");

        backupService.runScheduledBackup();
        BackupVO backup = backupService.list().get(0);

        // 目标组织里先放一个同名知识库
        KnowledgeBase existing = createKb(bob, "冲突测试库");
        Path existingRoot = vaultFileService.rootOf(existing.getStorageKey());
        vaultFileService.write(existingRoot, "old.md", "# 旧内容");

        RestorePreviewVO preview = restoreService.inspectStored(backup.id(), bobTenant.getId(), bob);
        assertThat(preview.items()).anyMatch(item -> "冲突测试库".equals(item.name())
                && item.conflict() && existing.getId().equals(item.conflictKbId()));

        // 未选方式直接还原：拒绝
        assertBizError(ErrorCode.PARAM_INVALID, () -> restoreService.restore(
                new RestoreRequest(null, backup.id(), bobTenant.getId(), null), bob));

        // 方式一：创建新知识库，原库不动
        RestoreResultVO created = restoreService.restore(
                new RestoreRequest(null, backup.id(), bobTenant.getId(), "new"), bob);
        assertThat(created.failed()).isZero();
        assertThat(created.created()).isGreaterThanOrEqualTo(1);
        assertThat(Files.exists(existingRoot.resolve("old.md"))).isTrue();
        long sameNameCount = kbMapper.selectCount(Wrappers.<KnowledgeBase>lambdaQuery()
                .eq(KnowledgeBase::getTenantId, bobTenant.getId())
                .eq(KnowledgeBase::getName, "冲突测试库"));
        assertThat(sameNameCount).isGreaterThanOrEqualTo(2);

        // 方式二：强制覆盖，原库 id 保留、旧内容被替换
        RestoreResultVO overwritten = restoreService.restore(
                new RestoreRequest(null, backup.id(), bobTenant.getId(), "overwrite"), bob);
        assertThat(overwritten.failed()).isZero();
        assertThat(overwritten.overwritten()).isGreaterThanOrEqualTo(1);
        KnowledgeBase after = kbMapper.selectById(existing.getId());
        assertThat(after).isNotNull();
        Path afterRoot = vaultFileService.rootOf(after.getStorageKey());
        assertThat(Files.exists(afterRoot.resolve("old.md"))).isFalse();
        assertThat(vaultFileService.read(afterRoot, "new.md")).contains("新内容");
    }

    @Test
    @DisplayName("保留份数：超出份数的旧备份文件与记录会被清理")
    void retentionKeepsConfiguredCount() throws Exception {
        createKb(alice, "保留份数库");
        ConfigVO saved = backupService.updateConfig(new ConfigRequest(false, "0 0 3 * * *", 2));
        assertThat(saved.keepCount()).isEqualTo(2);
        assertThat(saved.enabled()).isFalse();
        assertThat(saved.nextRunAt()).isNull();

        backupService.runScheduledBackup();
        backupService.runScheduledBackup();
        backupService.runScheduledBackup();

        List<BackupVO> backups = backupService.list();
        assertThat(backups).hasSize(2);
        for (BackupVO backup : backups) {
            assertThat(backup.exists()).isTrue();
        }
        long files = 0;
        Path dir = vaultRoot().getParent().resolve("backups");
        if (Files.isDirectory(dir)) {
            try (var stream = Files.list(dir)) {
                files = stream.filter(p -> p.getFileName().toString().endsWith(".zip")).count();
            }
        }
        assertThat(files).isGreaterThanOrEqualTo(2);
    }

    @Test
    @DisplayName("Cron 校验与下次执行时间")
    void cronValidation() {
        ConfigVO saved = backupService.updateConfig(new ConfigRequest(true, "0 30 2 * * *", 5));
        assertThat(saved.enabled()).isTrue();
        assertThat(saved.cron()).isEqualTo("0 30 2 * * *");
        assertThat(saved.nextRunAt()).isNotNull();

        assertBizError(ErrorCode.PARAM_INVALID,
                () -> backupService.updateConfig(new ConfigRequest(true, "not a cron", 5)));
        assertBizError(ErrorCode.PARAM_INVALID,
                () -> backupService.updateConfig(new ConfigRequest(true, "0 0 3 * * *", 0)));
    }

    @Test
    @DisplayName("非备份文件与越界路径的备份包会被拒绝")
    void rejectsInvalidAndTraversalZips() throws Exception {
        MockMultipartFile junk = new MockMultipartFile("file", "junk.zip", "application/zip",
                "not a zip".getBytes(StandardCharsets.UTF_8));
        assertBizError(ErrorCode.PARAM_INVALID,
                () -> restoreService.inspectUpload(junk, bobTenant.getId(), bob));

        // 清单合法但带越界路径条目：还原阶段必须拒绝
        createKb(alice, "越界测试库");
        backupService.runScheduledBackup();
        BackupVO backup = backupService.list().get(0);
        byte[] manifest;
        try (var zip = new ZipInputStream(Files.newInputStream(
                backupService.requireFile(backupService.requireRecord(backup.id()))), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            manifest = null;
            while ((entry = zip.getNextEntry()) != null) {
                if ("manifest.json".equals(entry.getName())) {
                    manifest = zip.readAllBytes();
                    break;
                }
            }
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {
            zip.putNextEntry(new ZipEntry("manifest.json"));
            zip.write(manifest);
            zip.closeEntry();
            zip.putNextEntry(new ZipEntry("kbs/o1/evil/../../escape.md"));
            zip.write("bad".getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        MockMultipartFile evil = new MockMultipartFile("file", "evil.zip", "application/zip", out.toByteArray());
        RestorePreviewVO preview = restoreService.inspectUpload(evil, bobTenant.getId(), bob);
        assertBizError(ErrorCode.PATH_INVALID, () -> restoreService.restore(
                new RestoreRequest(preview.uploadToken(), null, bobTenant.getId(), null), bob));
    }
}
