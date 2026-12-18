-- V16 · 整站备份
--
-- backup_config：单行配置表（id 固定为 1），存定时开关、Cron 表达式与保留份数。
-- 缺行时应用层按默认值处理（关闭 / 每天凌晨 3 点 / 保留 7 份），因此无需预置种子数据。
--
-- backup_record：每个成功的备份文件一行。备份文件本身落在 VAULT_HOME/backups 下，
-- 这里只存展示与下载所需的元数据；失败的任务不写记录（原因由运行状态接口回显），
-- 避免失败日志无限增长。
--
-- trigger_type 取值 manual / scheduled；status 目前只写 success，保留列以便后续扩展。
CREATE TABLE IF NOT EXISTS backup_config (
    id          INT          NOT NULL,
    enabled     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否开启定时备份',
    cron_expr   VARCHAR(128) NOT NULL COMMENT 'Cron 表达式（5 位或 6 位，Spring 格式）',
    keep_count  INT          NOT NULL DEFAULT 7 COMMENT '保留最近几个备份文件',
    updated_at  DATETIME     NOT NULL,
    PRIMARY KEY (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS backup_record (
    id           BIGINT       NOT NULL AUTO_INCREMENT,
    filename     VARCHAR(255) NOT NULL COMMENT 'VAULT_HOME/backups 下的文件名',
    size_bytes   BIGINT       NOT NULL DEFAULT 0 COMMENT '压缩包大小（字节）',
    kb_count     INT          NOT NULL DEFAULT 0 COMMENT '包含的知识库数量',
    doc_count    INT          NOT NULL DEFAULT 0 COMMENT '包含的 Markdown 文档数量',
    trigger_type VARCHAR(16)  NOT NULL COMMENT 'manual / scheduled',
    status       VARCHAR(16)  NOT NULL DEFAULT 'success',
    message      VARCHAR(500) NULL,
    created_at   DATETIME     NOT NULL,
    PRIMARY KEY (id),
    KEY idx_backup_record_created (created_at)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;
