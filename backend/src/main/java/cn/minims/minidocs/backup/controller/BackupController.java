package cn.minims.minidocs.backup.controller;

import cn.minims.minidocs.backup.dto.BackupDtos.BackupVO;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigVO;
import cn.minims.minidocs.backup.dto.BackupDtos.RestorePreviewVO;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreResultVO;
import cn.minims.minidocs.backup.dto.BackupDtos.StatusVO;
import cn.minims.minidocs.backup.dto.BackupDtos.TenantOptionVO;
import cn.minims.minidocs.backup.entity.BackupRecordEntity;
import cn.minims.minidocs.backup.service.BackupRestoreService;
import cn.minims.minidocs.backup.service.BackupService;
import cn.minims.minidocs.common.api.ApiResponse;
import cn.minims.minidocs.common.context.UserContext;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;

/**
 * 整站备份与还原（平台管理员）。
 *
 * <p>挂在 {@code /api/platform/**} 下：备份包含全站所有组织的内容，不属于任何单个组织，
 * 门槛由 {@code AdminInterceptor} 按平台角色判定。</p>
 */
@Tag(name = "整站备份（平台）")
@RestController
@RequestMapping("/api/platform/backups")
@RequiredArgsConstructor
public class BackupController {

    private final BackupService backupService;
    private final BackupRestoreService backupRestoreService;

    @Operation(summary = "读取备份策略")
    @GetMapping("/config")
    public ApiResponse<ConfigVO> getConfig() {
        return ApiResponse.ok(backupService.getConfig());
    }

    @Operation(summary = "保存备份策略")
    @PutMapping("/config")
    public ApiResponse<ConfigVO> updateConfig(@RequestBody ConfigRequest request) {
        return ApiResponse.ok(backupService.updateConfig(request));
    }

    @Operation(summary = "备份文件列表")
    @GetMapping
    public ApiResponse<List<BackupVO>> list() {
        return ApiResponse.ok(backupService.list());
    }

    @Operation(summary = "备份任务状态")
    @GetMapping("/status")
    public ApiResponse<StatusVO> status() {
        return ApiResponse.ok(backupService.status());
    }

    @Operation(summary = "立即备份（异步）")
    @PostMapping("/run")
    public ApiResponse<StatusVO> run() {
        return ApiResponse.ok(backupService.startManualBackup());
    }

    @Operation(summary = "删除备份文件")
    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable Long id) {
        backupService.delete(id);
        return ApiResponse.ok();
    }

    @Operation(summary = "下载备份文件")
    @GetMapping("/{id}/download")
    public ResponseEntity<Resource> download(@PathVariable Long id) {
        BackupRecordEntity record = backupService.requireRecord(id);
        Path file = backupService.requireFile(record);
        ContentDisposition disposition = ContentDisposition.attachment()
                .filename(record.getFilename(), StandardCharsets.UTF_8)
                .build();
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
                .contentType(MediaType.parseMediaType("application/zip"))
                .body(new FileSystemResource(file));
    }

    @Operation(summary = "还原可选的目标组织")
    @GetMapping("/tenants")
    public ApiResponse<List<TenantOptionVO>> tenants() {
        return ApiResponse.ok(backupRestoreService.targetTenants());
    }

    @Operation(summary = "预览已有备份的还原内容与冲突")
    @PostMapping("/{id}/inspect")
    public ApiResponse<RestorePreviewVO> inspectStored(@PathVariable Long id,
                                                       @RequestParam(required = false) Long targetTenantId) {
        return ApiResponse.ok(backupRestoreService.inspectStored(id, targetTenantId, UserContext.require()));
    }

    @Operation(summary = "上传备份包并预览还原内容与冲突")
    @PostMapping("/inspect")
    public ApiResponse<RestorePreviewVO> inspectUpload(@RequestParam("file") MultipartFile file,
                                                       @RequestParam(required = false) Long targetTenantId) {
        return ApiResponse.ok(backupRestoreService.inspectUpload(file, targetTenantId, UserContext.require()));
    }

    @Operation(summary = "执行还原")
    @PostMapping("/restore")
    public ApiResponse<RestoreResultVO> restore(@RequestBody RestoreRequest request) {
        return ApiResponse.ok(backupRestoreService.restore(request, UserContext.require()));
    }
}
