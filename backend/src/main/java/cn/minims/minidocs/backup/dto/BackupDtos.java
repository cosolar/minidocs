package cn.minims.minidocs.backup.dto;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 整站备份与还原的对外 DTO。
 */
public final class BackupDtos {

    private BackupDtos() {
    }

    /**
     * 备份策略视图。
     *
     * @param nextRunAt 下一次自动备份时间；未开启或表达式非法时为 null
     * @param running   当前是否有备份任务在执行
     */
    public record ConfigVO(boolean enabled, String cron, int keepCount,
                           LocalDateTime nextRunAt, boolean running) {
    }

    /** 保存备份策略的请求：null 表示该项不改。 */
    public record ConfigRequest(Boolean enabled, String cron, Integer keepCount) {
    }

    /** 备份文件记录。{@code exists=false} 表示文件已被手工移走，界面上不可下载 / 还原。 */
    public record BackupVO(Long id, String filename, long sizeBytes, int kbCount, int docCount,
                           String triggerType, String status, String message,
                           LocalDateTime createdAt, boolean exists) {
    }

    /** 备份任务运行状态（轮询用）。 */
    public record StatusVO(boolean running, String phase, LocalDateTime startedAt, String triggerType,
                           String lastMessage, Boolean lastSuccess, LocalDateTime finishedAt) {
    }

    /** 还原时可选的落点组织。 */
    public record TenantOptionVO(Long id, String slug, String name, boolean personal) {
    }

    /**
     * 备份内某个知识库的预览项。
     *
     * @param conflict       目标组织里是否已存在同名或同 slug 的知识库
     * @param conflictKbId   冲突的现有知识库 id；无冲突时为 null
     * @param conflictReason 冲突原因（同名 / 同链接标识）
     */
    public record KbPreviewItem(int index, String name, String slug, String originalTenantName,
                                String description, int docCount, String sourceType,
                                boolean conflict, Long conflictKbId, String conflictName,
                                String conflictReason) {
    }

    /**
     * 还原前预览。
     *
     * @param source      stored（服务器上的备份）或 upload（刚上传的备份包）
     * @param uploadToken 上传备份的临时令牌，确认还原时原样带回
     */
    public record RestorePreviewVO(String source, Long backupId, String uploadToken, String filename,
                                   String appVersion, String createdAt, String siteName,
                                   int kbCount, long docCount, Long targetTenantId, String targetTenantName,
                                   List<KbPreviewItem> items) {
    }

    /**
     * 执行还原。
     *
     * @param strategy overwrite（强制覆盖已有知识库）或 new（一律创建新知识库）；
     *                 存在冲突时必填
     */
    public record RestoreRequest(String uploadToken, Long backupId, Long targetTenantId, String strategy) {
    }

    public record RestoreItemResult(int index, String name, String action, Long kbId, String slug,
                                    boolean success, String message) {
    }

    public record RestoreResultVO(int created, int overwritten, int failed,
                                  List<RestoreItemResult> items, List<String> warnings) {
    }
}
