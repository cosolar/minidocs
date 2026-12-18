package cn.minims.minidocs.kb.mapper;

import cn.minims.minidocs.kb.entity.KnowledgeBase;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;
import java.util.List;

@Mapper
public interface KnowledgeBaseMapper extends BaseMapper<KnowledgeBase> {

    // ------------------------------------------------------------------ 回收站（自定义 SQL 不走 @TableLogic 的自动过滤）

    @Select("SELECT * FROM knowledge_base WHERE tenant_id = #{tenantId} AND deleted = 1 "
            + "ORDER BY deleted_at DESC, id DESC")
    List<KnowledgeBase> selectRecycleByTenant(@Param("tenantId") Long tenantId);

    @Select("SELECT * FROM knowledge_base WHERE id = #{id} AND deleted = 1")
    KnowledgeBase selectDeletedById(@Param("id") Long id);

    @Select("SELECT * FROM knowledge_base WHERE deleted = 1 AND deleted_at IS NOT NULL AND deleted_at < #{cutoff}")
    List<KnowledgeBase> selectDeletedBefore(@Param("cutoff") LocalDateTime cutoff);

    @Select("SELECT COUNT(*) FROM knowledge_base WHERE tenant_id = #{tenantId} AND deleted = 1")
    long countRecycleByTenant(@Param("tenantId") Long tenantId);

    /**
     * 软删除：保留行、释放原 slug（改为占位值）、暂存库级配置。
     *
     * <p>只命中未删除的行；返回 0 表示已经被别人删过 / 不存在。</p>
     */
    @Update("UPDATE knowledge_base SET deleted = 1, deleted_at = #{deletedAt}, deleted_slug = slug, "
            + "deleted_config = #{configJson}, slug = #{trashSlug}, updated_at = #{deletedAt} "
            + "WHERE id = #{id} AND deleted = 0")
    int softDelete(@Param("id") Long id, @Param("deletedAt") LocalDateTime deletedAt,
                   @Param("configJson") String configJson, @Param("trashSlug") String trashSlug);

    /** 从回收站还原：恢复 slug / storageKey 与文档数，清空回收站字段。 */
    @Update("UPDATE knowledge_base SET deleted = 0, deleted_at = NULL, deleted_slug = NULL, "
            + "deleted_config = NULL, slug = #{slug}, storage_key = #{storageKey}, "
            + "doc_count = #{docCount}, updated_at = #{now} WHERE id = #{id} AND deleted = 1")
    int restoreFromRecycle(@Param("id") Long id, @Param("slug") String slug,
                           @Param("storageKey") String storageKey, @Param("docCount") int docCount,
                           @Param("now") LocalDateTime now);

    /** 物理删除（彻底删除回收站条目 / 注销用户清理 / 组织删除清理）。 */
    @Delete("DELETE FROM knowledge_base WHERE id = #{id}")
    int hardDeleteById(@Param("id") Long id);
}
