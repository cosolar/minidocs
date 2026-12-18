package cn.minims.minidocs.kb.service;

import cn.minims.minidocs.common.context.LoginUser;
import cn.minims.minidocs.kb.dto.KbDtos.RecycleKbVO;
import cn.minims.minidocs.tenant.entity.Tenant;

import java.util.List;

/**
 * 知识库回收站：列出已软删除的库、还原、彻底删除与到期清理。
 *
 * <p>删除知识库的动作（软删）仍由 {@link KnowledgeBaseService#deleteKnowledgeBase} 负责；
 * 这里只处理「已经进了回收站」的条目。所有对外方法都以组织管理员为门槛
 * （{@code AccessService.requireOrgAdmin}）；{@link #purgeExpired()} 与
 * {@link #purgeTenant(Long)} 是内部清理入口，不做权限判定。</p>
 */
public interface KbRecycleService {

    /** 某组织的回收站列表，最近删除的在前。 */
    List<RecycleKbVO> list(Tenant tenant, LoginUser actor);

    /** 还原一个知识库：优先恢复原 slug，被占用时生成新 slug；内容与库级配置一并还原。 */
    RecycleKbVO restore(Tenant tenant, Long kbId, LoginUser actor);

    /** 彻底删除一个回收站条目（不可恢复）。 */
    void purge(Tenant tenant, Long kbId, LoginUser actor);

    /** 清空某组织的回收站，返回清除数量。 */
    int empty(Tenant tenant, LoginUser actor);

    /** 清理超过保留期的回收站条目（定时任务）。 */
    int purgeExpired();

    /** 组织删除时清空该组织的回收站（内部调用，不做权限判定）。 */
    int purgeTenant(Long tenantId);
}
