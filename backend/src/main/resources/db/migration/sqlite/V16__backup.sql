-- MiniDocs 开发环境 DDL（SQLite 3）：V16 · 整站备份
-- 字段语义与注意事项见 mysql/V16__backup.sql。
--
-- backup_config 是单行表（id 固定为 1）：定时开关、Cron 表达式与保留份数。
-- 没有行时读出来就是默认值（关闭 / 每天凌晨 3 点 / 保留 7 份），不预先插空记录。
--
-- backup_record 只记成功的备份文件；失败原因通过任务状态接口回显，不落一张永远在长的失败日志表。
CREATE TABLE IF NOT EXISTS backup_config (
    id          INTEGER PRIMARY KEY,
    enabled     INTEGER NOT NULL DEFAULT 0,
    cron_expr   TEXT    NOT NULL,
    keep_count  INTEGER NOT NULL DEFAULT 7,
    updated_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS backup_record (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    filename     TEXT    NOT NULL,
    size_bytes   INTEGER NOT NULL DEFAULT 0,
    kb_count     INTEGER NOT NULL DEFAULT 0,
    doc_count    INTEGER NOT NULL DEFAULT 0,
    trigger_type TEXT    NOT NULL,
    status       TEXT    NOT NULL DEFAULT 'success',
    message      TEXT,
    created_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_backup_record_created ON backup_record (created_at);
