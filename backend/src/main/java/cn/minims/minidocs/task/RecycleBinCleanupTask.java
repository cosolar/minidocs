package cn.minims.minidocs.task;

import cn.minims.minidocs.kb.service.KbRecycleService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 回收站到期清理：每天凌晨清掉超过保留期的条目。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class RecycleBinCleanupTask {

    private final KbRecycleService recycleService;

    @Scheduled(cron = "0 20 3 * * *", zone = "Asia/Shanghai")
    public void cleanup() {
        try {
            int removed = recycleService.purgeExpired();
            if (removed > 0) {
                log.info("回收站到期清理完成，共彻底删除 {} 个知识库", removed);
            }
        } catch (Exception e) {
            log.error("回收站到期清理失败", e);
        }
    }
}
