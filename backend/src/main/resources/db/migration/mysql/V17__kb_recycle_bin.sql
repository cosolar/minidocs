-- V17 · 知识库回收站
--
-- deleted=1 表示知识库已移入回收站：数据库行保留，磁盘目录挪到 VAULT_HOME/trash/kb-{id}。
-- 移入时会把 slug 改成占位值（__deleted-{id}）以释放组织内唯一索引，原 slug 存进 deleted_slug；
-- 库级配置行随软删删除，内容暂存在 deleted_config，避免同 slug 新建的库继承旧配置。
-- 还原时优先恢复原 slug（被占用则生成新 slug），并把目录与配置搬回去。
--
-- 应用层用 MyBatis-Plus 的 @TableLogic 自动在查询上补 deleted = 0，回收站里的库对业务不可见。
ALTER TABLE knowledge_base
    ADD COLUMN deleted        TINYINT(1)  NOT NULL DEFAULT 0 COMMENT '1=在回收站',
    ADD COLUMN deleted_at     DATETIME    NULL COMMENT '移入回收站时间',
    ADD COLUMN deleted_slug   VARCHAR(255) NULL COMMENT '移入回收站前的 slug',
    ADD COLUMN deleted_config TEXT        NULL COMMENT '移入回收站时的库级配置 JSON',
    ADD KEY idx_kb_recycle (deleted, tenant_id, deleted_at);
