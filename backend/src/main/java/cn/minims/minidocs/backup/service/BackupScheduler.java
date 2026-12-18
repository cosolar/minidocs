package cn.minims.minidocs.backup.service;

import cn.minims.minidocs.backup.dto.BackupDtos.ConfigVO;
import cn.minims.minidocs.backup.event.BackupConfigChangedEvent;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.scheduling.support.CronTrigger;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import java.util.concurrent.ScheduledFuture;

/**
 * 备份定时调度器：按 {@code backup_config} 里的 Cron 表达式动态装载触发器。
 *
 * <p>应用就绪与策略保存后各重新装载一次（策略保存通过 {@link BackupConfigChangedEvent} 广播）。
 * 触发器每次只调度下一次执行，因此改 Cron 只需要取消旧 future、按新表达式重新 schedule。</p>
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class BackupScheduler {

    private final BackupService backupService;

    private ThreadPoolTaskScheduler scheduler;
    private ScheduledFuture<?> future;

    @PostConstruct
    void init() {
        scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(1);
        scheduler.setThreadNamePrefix("minidocs-backup-sched-");
        scheduler.initialize();
    }

    @PreDestroy
    void shutdown() {
        if (future != null) {
            future.cancel(false);
        }
        if (scheduler != null) {
            scheduler.shutdown();
        }
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        reschedule();
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onConfigChanged(BackupConfigChangedEvent event) {
        reschedule();
    }

    /** 按当前配置重新装载触发器；关闭状态或表达式非法时不调度。 */
    public synchronized void reschedule() {
        if (future != null) {
            future.cancel(false);
            future = null;
        }
        if (scheduler == null) {
            return;
        }
        try {
            ConfigVO config = backupService.getConfig();
            if (!config.enabled()) {
                return;
            }
            // 解析一次确认表达式有效；CronTrigger 内部会再解析一次
            CronExpression.parse(config.cron());
            future = scheduler.schedule(() -> {
                try {
                    backupService.runScheduledBackup();
                } catch (Exception e) {
                    log.error("定时备份执行异常", e);
                }
            }, new CronTrigger(config.cron()));
            log.info("定时备份已启用 cron={} next={}", config.cron(), config.nextRunAt());
        } catch (Exception e) {
            log.warn("定时备份表达式无效，已跳过调度：{}", e.getMessage());
        }
    }
}
