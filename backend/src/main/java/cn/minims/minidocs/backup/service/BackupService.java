package cn.minims.minidocs.backup.service;

import cn.minims.minidocs.backup.dto.BackupDtos.BackupVO;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigRequest;
import cn.minims.minidocs.backup.dto.BackupDtos.ConfigVO;
import cn.minims.minidocs.backup.dto.BackupDtos.StatusVO;
import cn.minims.minidocs.backup.entity.BackupRecordEntity;

import java.nio.file.Path;
import java.util.List;

/**
 * 整站备份：定时策略、打包、保留清理、列表 / 下载 / 删除。
 */
public interface BackupService {

    ConfigVO getConfig();

    /** 保存备份策略并立即生效（重新装载定时触发器 + 按新份数清理旧备份）。 */
    ConfigVO updateConfig(ConfigRequest request);

    /** 备份文件列表，新的在前。 */
    List<BackupVO> list();

    /** 当前 / 最近一次备份任务的状态。 */
    StatusVO status();

    /** 触发一次手动备份（异步执行，立即返回运行状态）。 */
    StatusVO startManualBackup();

    /** 定时任务入口：同步执行一次备份；已有任务在跑时跳过。 */
    void runScheduledBackup();

    BackupRecordEntity requireRecord(Long id);

    /** 解析备份文件路径；文件不存在抛 404。 */
    Path requireFile(BackupRecordEntity record);

    /** 删除一条备份记录及其文件。 */
    void delete(Long id);
}
