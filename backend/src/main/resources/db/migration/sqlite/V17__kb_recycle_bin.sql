-- MiniDocs 开发环境 DDL（SQLite 3）：V17 · 知识库回收站
-- 字段语义与注意事项见 mysql/V17__kb_recycle_bin.sql。
--
-- 删除知识库改为软删除：deleted=1 时记录保留、内容挪到 VAULT_HOME/trash/kb-{id}，
-- 原 slug 与库级配置分别暂存在 deleted_slug / deleted_config，还原时优先恢复原 slug。
-- 所有既有查询经 MyBatis-Plus 的 @TableLogic 自动带上 deleted = 0，回收站里的库对业务不可见。
ALTER TABLE knowledge_base ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE knowledge_base ADD COLUMN deleted_at TEXT;
ALTER TABLE knowledge_base ADD COLUMN deleted_slug TEXT;
ALTER TABLE knowledge_base ADD COLUMN deleted_config TEXT;

CREATE INDEX IF NOT EXISTS idx_kb_recycle ON knowledge_base (deleted, tenant_id, deleted_at);
