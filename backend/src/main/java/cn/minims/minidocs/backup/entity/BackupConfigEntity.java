package cn.minims.minidocs.backup.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 备份策略（单行表，主键固定为 {@link #SINGLETON_ID}）。
 *
 * <p>没有记录时按默认值处理（关闭 / 每天凌晨 3 点 / 保留 7 份），不预插空行。</p>
 */
@Data
@TableName("backup_config")
public class BackupConfigEntity {

    /** 单行表的固定主键 */
    public static final int SINGLETON_ID = 1;

    @TableId(type = IdType.INPUT)
    private Integer id;

    private Boolean enabled;

    /** Cron 表达式（5 位或 6 位，Spring 格式）。列名避开可能的保留字 */
    @TableField("cron_expr")
    private String cron;

    private Integer keepCount;

    private LocalDateTime updatedAt;
}
