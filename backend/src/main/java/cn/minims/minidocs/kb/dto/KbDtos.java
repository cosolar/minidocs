package cn.minims.minidocs.kb.dto;

import cn.minims.minidocs.common.util.TimeUtil;
import cn.minims.minidocs.common.web.AppPaths;
import cn.minims.minidocs.kb.entity.KnowledgeBase;
import cn.minims.minidocs.kb.support.CoverAssets;
import cn.minims.minidocs.permission.KbAction;
import cn.minims.minidocs.share.support.SharePublicationSupport;
import cn.minims.minidocs.tenant.entity.Tenant;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.List;

/**
 * 知识库模块 DTO 集合。
 */
public final class KbDtos {

    private KbDtos() {
    }

    /**
     * 建库请求。
     *
     * <p>没有「建到哪个组织」这一项：组织只由路径 {@code /api/console/{org}/kbs} 决定，
     * 正文里再带一份会造出「路径说 A、正文说 B」的两可请求（规范 §4.2）。</p>
     *
     * <p>{@code maintainScope} 允许在建库时一次给定，是为了不逼出「建完再调一次维护档位」的两步写：
     * 第二步失败会留下一个档位与用户意图相反的库，而且没人会记得去补。省略即
     * {@code owner_only}（规范 §2.3 的保守默认）。</p>
     *
     * <p>{@code sourceType} 决定这个库的内容从哪来：{@code local}（默认）只建一个空目录，
     * {@code git} 则当场把 {@code gitUrl} 克隆成工作副本 —— 克隆失败整个建库就失败，
     * 不留一个「说好是云端、点进去却什么都没有」的半成品。凭证只在这里出现一次，
     * 之后既不入日志也不再回给前端。</p>
     */
    public record CreateRequest(
            @NotBlank(message = "知识库名称不能为空")
            @Size(max = 64, message = "名称长度不能超过 64") String name,
            @Size(max = 255, message = "描述长度不能超过 255") String description,
            @Pattern(regexp = "public|org|private", message = "可见性只能是 public / org / private") String visibility,
            @Pattern(regexp = "owner_only|members|org_all", message = "维护档位取值非法") String maintainScope,
            List<String> tags,
            String coverUrl,
            @Pattern(regexp = "local|git", message = "来源类型只能是 local / git") String sourceType,
            @Size(max = 512, message = "仓库地址过长") String gitUrl,
            @Size(max = 128, message = "分支名过长") String gitBranch,
            @Size(max = 128, message = "用户名过长") String gitUsername,
            @Size(max = 512, message = "访问令牌过长") String gitToken) {
    }

    /**
     * 改库请求。
     *
     * <p>四个 git 字段是后加的：原先「来源在建库时确定，之后不可更改」，编辑态那一栏是只读的。
     * 但仓库迁地址（组织改名、从 GitHub 挪到自建 GitLab、换一个镜像仓库）是真实会发生的事，
     * 而当时的出路只有「删库重建」—— 那会把文档数、标签、分享链接、维护名单全部丢掉，
     * 为了换一行 URL 付这个代价不成比例。</p>
     *
     * <p>语义按「变了什么」分开，不是一锅端：</p>
     * <ul>
     *   <li><b>地址或分支变了</b> → 内容来源变了，旧工作副本作废，<b>清掉重新克隆</b>；
     *       工作区有未提交改动时直接拒绝（{@code GIT_DIRTY}），不替用户做「要不要丢」的决定。</li>
     *   <li><b>只改了用户名 / 令牌</b> → 内容没变，就地更新凭证，不重新克隆
     *       （克隆一次几十秒，纯属白等）。</li>
     * </ul>
     *
     * <p>字段留 {@code null} 表示「这一项不动」，与名称、描述那几个字段同一套约定 ——
     * 这样前端可以只发改过的那几项，不必每次把整份配置回传一遍。</p>
     */
    public record UpdateRequest(
            @Size(max = 64, message = "名称长度不能超过 64") String name,
            @Size(max = 255, message = "描述长度不能超过 255") String description,
            @Pattern(regexp = "public|org|private", message = "可见性只能是 public / org / private") String visibility,
            List<String> tags,
            String coverUrl,
            @Size(max = 512, message = "仓库地址过长") String gitUrl,
            @Size(max = 128, message = "分支名过长") String gitBranch,
            @Size(max = 128, message = "用户名过长") String gitUsername,
            @Size(max = 512, message = "访问令牌过长") String gitToken) {
    }

    /**
     * 知识库视图对象。
     *
     * <p>{@code tenantSlug} 与 {@code myPermissions} 是 v2 新增：URL 已按 {@code /kb/{org}/{slug}}
     * 组织，前端拼任何链接都要用到 org slug。{@code tenantName} 跟着一起给：门户是跨组织的
     * （规范 F10「列表标注所属组织」），只给 slug 的话两个同名库并排出现时读者分不出哪个是哪个，
     * 而让前端自己拿 slug 去猜显示名既猜不准（slug 可以是被截断过的）也得多一次请求。</p>
     *
     * <p>{@code myPermissions} 现在在<b>详情、列表、创建</b>三处都给 —— 列表页要按行决定「设置 / 删除 /
     * 新建」按钮该不该出现，只给详情就得逐行再请求一次。空数组的含义是「本次没算」而不是「什么都不能做」
     * （门户那几条链路仍走 4 参 {@link #from}，不带权限），前端据此判断，不能把空当成拒绝。
     * 判定一律经 {@code AccessService.permissionsOf}，没有第二套规则。</p>
     *
     * <p>代价说清楚：逐行裁决会为每行重查组织与名单事实（每行约 8 次主键级查询）。分页 size 上限 100、
     * 常规 20，实测在开发规模下可接受；真要压下来得让 {@code can*} 支持注入已解析事实，那是权限核心的
     * 重构，已单独记在开发计划里，不在这里偷偷复制判定。</p>
     *
     * <p>{@code maintainScope} 与 {@code visibility} 一起下发：规范 §1.2 把「谁能读」和「谁能写」定成
     * 两条正交的轴，UI 要同屏呈现两个下拉，只给一个就会让人以为改可见性也改了写权限。它是策略而不是
     * 秘密——看得到这个库的人本来就能看到自己的写权限结论。</p>
     */
    public record KbVO(Long id, Long ownerId, String ownerName, String name, String slug, String description,
                          String visibility, String maintainScope, String coverUrl, String coverSrc, List<String> tags,
                          Integer docCount, boolean favored, String shareStatus, String shareToken, String directoryPath,
                          LocalDateTime createdAt, LocalDateTime updatedAt, String updatedText,
                          String tenantSlug, String tenantName, List<String> myPermissions,
                          String sourceType, GitBindingVO git, boolean showMdSuffix) {

        public static KbVO from(KnowledgeBase kb, boolean favored, String ownerName) {
            return from(kb, favored, ownerName, null);
        }

        /**
         * @param tenant 这个库所属的组织；传实体而不是只传 slug，是为了让 {@code tenantName} 与
         *               {@code tenantSlug} 出自同一次解析。列表务必用批量查好的 map，别在这里逐行查。
         */
        public static KbVO from(KnowledgeBase kb, boolean favored, String ownerName, Tenant tenant) {
            return from(kb, favored, ownerName, tenant, List.of());
        }

        public static KbVO from(KnowledgeBase kb, boolean favored, String ownerName, Tenant tenant,
                               List<KbAction> permissions) {
            String tenantSlug = tenant == null ? null : tenant.getSlug();
            /*
             * cover_url 有三种形态（外链 / 平台文件名 / 旧版库内路径），解析口径统一交给
             * {@link CoverAssets}：上传的封面现在存在平台目录，后台与门户都走本库的
             * {@code /cover} 接口，既不再依赖库内 assets，也不会被 Git 操作波及。
             */
            String coverUrl = kb.getCoverUrl();
            String assetPrefix = tenantSlug == null ? null
                    : AppPaths.of("/kb/" + tenantSlug + "/" + kb.getSlug() + "/asset/");
            String coverPrefix = tenantSlug == null ? null
                    : AppPaths.of("/kb/" + tenantSlug + "/" + kb.getSlug() + "/cover");
            String coverSrc = CoverAssets.src(coverUrl, coverPrefix, assetPrefix);
            List<String> granted = permissions == null ? List.of()
                    : permissions.stream().map(Enum::name).toList();
            return new KbVO(kb.getId(), kb.getOwnerId(), ownerName, kb.getName(), kb.getSlug(), kb.getDescription(),
                    kb.getVisibility(), kb.getMaintainScope(), kb.getCoverUrl(), coverSrc, splitTags(kb.getTags()),
                    kb.getDocCount() == null ? 0 : kb.getDocCount(), favored,
                    // 默认「未发布」而不是 null：新建的库一定还没分享，让「没填」直接等于「未发布」，
                    // 前端就不必为 null 单开一个分支（那处一旦漏判，界面上就成了没有状态）。
                    SharePublicationSupport.PUBLISH_UNPUBLISHED, null,
                    kb.getStorageKey() == null ? null : "/vaults/" + kb.getStorageKey(),
                    kb.getCreatedAt(), kb.getUpdatedAt(), TimeUtil.display(kb.getUpdatedAt()),
                    tenantSlug, tenant == null ? null : tenant.getName(), granted,
                    kb.getSourceType() == null ? KnowledgeBase.SOURCE_LOCAL : kb.getSourceType(),
                      GitBindingVO.of(kb),
                           // 占位默认「不显示 .md 后缀」（产品默认）：真正的值在库级配置（数据库）里，
                              // 而 from() 只拿着实体。渲染目录树的两条链路各自用 withDisplay() 补上。
                               false);
                            }

                            /**
                             * 补上展示偏好（目录树是否显示 {@code .md} 后缀）。
                             *
                        * <p>与 {@link #withShareStatus} 同理：这一项要读库级配置才能知道，
                        * 而 {@link #from} 只拿到实体。放在 wither 上而不是给 from 加参数，是为了让
                             * 「不关心这个字段的调用方」（门户那几条链路）不必假装自己知道答案。</p>
                             */
                            public KbVO withDisplay(boolean showMdSuffix) {
                                return new KbVO(id, ownerId, ownerName, name, slug, description, visibility, maintainScope,
                            coverUrl, coverSrc, tags, docCount, favored, shareStatus, shareToken, directoryPath,
                              createdAt, updatedAt, updatedText, tenantSlug, tenantName, myPermissions,
                     sourceType, git, showMdSuffix);
                            }

        /**
         * 补上发布态与分享短链。
         *
         * <p>发布态三档：{@code unpublished} 未发布 / {@code public} 已发布共享 / {@code private} 已发布加密。
         * 记录是不可变的，所以两条链路都拿到 {@code from(...)} 之后再补，而不是给 {@code from} 加参数：
         * 门户按批查到的分享填，控制台按 {@code publicationSupport} 填，两处口径必须一致，
         * 否则「列表说已发布、详情说未发布」这类矛盾会出现在同一个页面上。</p>
         *
         * <p>它与 {@code visibility} 正交，不可互相推导：{@code visibility=private} 的库照样可以
         * 已发布（外面对着链接），{@code visibility=public} 的库也可能一个分享都没建（门户上查无此库）。</p>
         *
         * <p><b>关于把 token 下发给前端</b>：分享短链是「对外分享」这个动作的产物，读者拿到的
         * 本来就是它，所以这不新增任何暴露面——门户上任何人都能点进这个库，也就能拿到同一个链接。
         * 加密库更是安全：{@code /share/{token} 仍然要先过口令校验才吐正文，token 单独拿到不算凭证。
         * 反过来说，<b>不</b>下发它才是问题：用户只能去门户拼 {@code /kb/{org}/{slug}}，
         * 那条地址把组织名与库名一起暴露出去，而且改个名就失效，还没有「撤销」这个动作可用。</p>
         *
         * @param shareToken 有效整库分享的 token；未发布时为 null
         */
        public KbVO withPublication(String shareStatus, String shareToken) {
                    return new KbVO(id, ownerId, ownerName, name, slug, description, visibility, maintainScope, coverUrl,
               coverSrc, tags, docCount, favored, shareStatus, shareToken, directoryPath, createdAt, updatedAt,
           updatedText, tenantSlug, tenantName, myPermissions, sourceType, git, showMdSuffix);
                }
    }

    /**
     * 云端知识库的绑定信息。
     *
     * <p>令牌只以 {@code tokenSet} 这个布尔回给前端 —— 它已经落在库里（密文），界面需要知道的
     * 只是「配过没有」，把可用的凭证再发一遍纯属多开一条泄露面。</p>
     */
    public record GitBindingVO(String url, String branch, String username, boolean tokenSet,
                               LocalDateTime lastSyncAt, String lastSyncStatus, Boolean lastSyncOk) {

        /** 非云端库返回 null，让序列化层（{@code non_null}）直接把整块略掉。 */
        public static GitBindingVO of(KnowledgeBase kb) {
            if (!kb.isGit()) {
                return null;
            }
            String token = kb.getGitToken();
            return new GitBindingVO(kb.getGitUrl(), kb.getGitBranch(), kb.getGitUsername(),
                    token != null && !token.isEmpty(),
                    kb.getGitLastSyncAt(), kb.getGitLastSyncStatus(), kb.getGitLastSyncOk());
        }
    }

    /** 云端库同步结果（拉取 / 提交推送共用一个形状）。 */
    public record GitSyncVO(boolean success, String message, int changedCount, String commitId,
                            GitBindingVO git) {
    }

    /** 提交推送的请求体。{@code message} 留空时由服务端给一句默认说明。 */
    public record GitSyncRequest(@Size(max = 200, message = "提交说明不能超过 200") String message) {
    }

    /** 云端库工作副本状态：界面上「有 N 处改动 / 落后 M 个提交」这些提示都出自这里。 */
    public record GitStatusVO(GitBindingVO git, boolean repository, boolean clean, int changedCount,
                              int ahead, int behind, String headCommit, List<String> changedPaths) {
    }


    /**
     * 管理台统计卡片。三档可见性各自计数，不再用「总数减公开」冒充私有（规范 §2.2）。
     *
     * <p>只给知识库的「本月新增」：文档是磁盘上的 Markdown，没有逐篇创建时间，
     * 拿库的创建月份冒充文档新增会得出明显错误的数字，所以这里不提供该口径。</p>
     */
    public record StatsVO(long kbTotal, long kbPublic, long kbOrg, long kbPrivate, long publicDocTotal,
                          long docTotal, long kbTotalDelta) {
    }

    /**
     * 门户统计卡片。
     *
     * <p>分享等同于发布：门户只统计「已发布」（有效整库分享）的库，再按分享是否加密拆成
     * 公开 / 私有两档 —— 与 {@link #StatsVO} 的可见性三档不是一回事，所以另开一个形状，
     * 而不是给可见性那套硬塞两个语义不同的字段。</p>
     */
    public record PortalStatsVO(long kbTotal, long kbPublic, long kbPrivate, long docTotal,
                                long viewTotal, long viewDelta,
                                long kbTotalDelta, long docTotalDelta) {
    }

    /**
     * 维护名单授权。{@code role} 传 null 表示撤销该人的名单行。
     *
     * <p>值域只有 EDITOR / VIEWER：OWNER 不是名单里的概念，组织管理员与创建者的权限也不经名单（规范 §2.3）。</p>
     */
    public record RosterGrantRequest(
            @jakarta.validation.constraints.NotNull(message = "必须指定用户") Long userId,
            @Pattern(regexp = "EDITOR|VIEWER", message = "名单角色只能是 EDITOR / VIEWER") String role) {
    }

    /** 改维护档位。 */
    public record MaintainScopeRequest(
            @NotBlank(message = "维护档位不能为空")
            @Pattern(regexp = "owner_only|members|org_all", message = "维护档位取值非法") String maintainScope) {
    }

    /**
     * 用外链设置封面。
     *
     * <p>协议白名单在这里也做一遍（不只靠服务层）：它会进 {@code img src}，
     * {@code data:} 能塞可执行内容、{@code javascript:} 直接可点。两道校验失败原因
     * 不同 —— 这道报「格式不对」，服务层那道报「必须以 http:// 开头」。</p>
     */
    public record CoverUrlRequest(
            @Size(max = 1024, message = "封面地址过长")
            @Pattern(regexp = "https?://\\S+|^\\s*$",
                    message = "封面地址必须以 http:// 或 https:// 开头") String url) {
    }

    /**
     * 回收站条目。
     *
     * <p>{@code slug} 是删除前的原 slug（软删时库里存的是占位值）；{@code expiresAt} 到期后
     * 由定时任务彻底清除。</p>
     */
    public record RecycleKbVO(Long id, String name, String slug, String description, int docCount,
                              LocalDateTime deletedAt, LocalDateTime expiresAt) {
    }

    /** 名单条目。{@code orgMember=false} 表示这行当前不产生任何权利（§9），UI 应提示而非静默。 */
    public record RosterEntryVO(Long userId, String username, String displayName, String role,
                                Long grantedBy, boolean orgMember, LocalDateTime createdAt) {
    }

    public static List<String> splitTags(String tags) {
        if (tags == null || tags.isBlank()) {
            return List.of();
        }
        return Arrays.stream(tags.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
    }

    public static String joinTags(List<String> tags) {
        if (tags == null || tags.isEmpty()) {
            return null;
        }
        String joined = String.join(",", tags.stream().map(String::trim).filter(s -> !s.isEmpty()).toList());
        return joined.isBlank() ? null : joined;
    }
}
