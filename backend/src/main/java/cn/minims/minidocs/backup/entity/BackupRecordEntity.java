package cn.minims.minidocs.backup.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 一次成功备份的元数据；备份压缩包本身落在 {@code VAULT_HOME/backups/{filename}}。
 */
@Data
@TableName("backup_record")
public class BackupRecordEntity {

    public static final String TRIGGER_MANUAL = "manual";
    public static final String TRIGGER_SCHEDULED = "scheduled";

    public static final String STATUS_SUCCESS = "success";

    @TableId(type = IdType.AUTO)
    private Long id;

    private String filename;

    private Long sizeBytes;

    private Integer kbCount;

    private Integer docCount;

    /** manual / scheduled */
    private String triggerType;

    private String status;

    private String message;

    private LocalDateTime createdAt;
}
