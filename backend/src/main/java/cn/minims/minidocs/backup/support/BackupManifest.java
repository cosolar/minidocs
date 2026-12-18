package cn.minims.minidocs.backup.support;

import lombok.Data;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * 备份包内的 {@code manifest.json} 结构。
 *
 * <p>这是备份包与站点之间唯一的契约：新站点只认这个文件，不依赖源站点的数据库。
 * 因此知识库的元数据、库级配置与封面引用都记录在这里；正文与资源在
 * {@code kbs/{storageKey}/} 下原样保存。</p>
 *
 * <p>云端 Git 知识库只备份工作副本（不含 {@code .git}），也不保存访问令牌：
 * 还原后统一按本地知识库处理，避免把凭证带进备份包。</p>
 */
@Data
public class BackupManifest {

    /** 格式标识，用来区分「我们的备份」与随便一个 zip */
    public static final String FORMAT = "minidocs-backup";
    /** 当前格式版本；读取时拒绝高于此值的备份包 */
    public static final int FORMAT_VERSION = 1;

    private String format;
    private Integer formatVersion;
    private String appVersion;
    /** ISO8601 字符串，避免跨站点时区 / Jackson 配置差异 */
    private String createdAt;
    private String siteName;
    private Integer kbCount;
    private Long docCount;
    private List<KbEntry> knowledgeBases = new ArrayList<>();

    @Data
    public static class KbEntry {
        private String name;
        private String slug;
        /** 源站点物理目录标识 o{tenantId}/{slug}，只用于在包内定位目录 */
        private String storageKey;
        private Long originalTenantId;
        private String originalTenantName;
        private String originalTenantSlug;
        private String description;
        private String visibility;
        private String maintainScope;
        private String tags;
        /** 源站点的来源类型；还原时统一按 local 处理 */
        private String sourceType;
        private String gitUrl;
        private String gitBranch;
        private String gitUsername;
        private String coverUrl;
        /** 平台封面目录下的文件名；备份包内位于 covers/{coverFile} */
        private String coverFile;
        private Integer docCount;
        /** 库级配置（order / hidden / display）的原始 JSON 对象 */
        private Map<String, Object> config;
    }
}
