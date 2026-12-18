package cn.minims.minidocs.backup.event;

/**
 * 备份策略保存后广播，由 {@code BackupScheduler} 重新装载 Cron 触发器。
 *
 * <p>用事件而不是直接注入调度器：调度器本身依赖备份服务，直接互指会形成循环依赖。</p>
 */
public record BackupConfigChangedEvent() {
}
