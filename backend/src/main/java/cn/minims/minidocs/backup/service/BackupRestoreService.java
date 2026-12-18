package cn.minims.minidocs.backup.service;

import cn.minims.minidocs.backup.dto.BackupDtos.RestorePreviewVO;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.RestoreResultVO;
import cn.minims.minidocs.backup.dto.BackupDtos.TenantOptionVO;
import cn.minims.minidocs.common.context.LoginUser;
import org.springframework.web.multipart.MultipartFile;

import java.util.List;

/**
 * 备份还原：解析预览（冲突检测）与执行还原。
 */
public interface BackupRestoreService {

    /** 可作为还原落点的组织列表。 */
    List<TenantOptionVO> targetTenants();

    /** 预览服务器上已有的备份。 */
    RestorePreviewVO inspectStored(Long backupId, Long targetTenantId, LoginUser actor);

    /** 上传外部备份包并预览（文件先落到暂存区，确认后凭 token 还原）。 */
    RestorePreviewVO inspectUpload(MultipartFile file, Long targetTenantId, LoginUser actor);

    /** 执行还原。 */
    RestoreResultVO restore(RestoreRequest request, LoginUser actor);
}
