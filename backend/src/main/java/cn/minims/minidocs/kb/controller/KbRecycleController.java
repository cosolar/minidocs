package cn.minims.minidocs.kb.controller;

import cn.minims.minidocs.common.api.ApiResponse;
import cn.minims.minidocs.common.context.TenantContext;
import cn.minims.minidocs.common.context.UserContext;
import cn.minims.minidocs.kb.dto.KbDtos.RecycleKbVO;
import cn.minims.minidocs.kb.service.KbRecycleService;
import cn.minims.minidocs.tenant.entity.Tenant;
import cn.minims.minidocs.tenant.service.TenantService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 组织回收站（仅组织管理员 / 平台管理员）。
 *
 * <p>挂在组织路径下，成员门由 {@code TenantInterceptor} 负责；管理员门在
 * {@code KbRecycleService} 内经 {@code AccessService.requireOrgAdmin} 裁决。</p>
 */
@Tag(name = "知识库回收站")
@RestController
@RequestMapping("/api/console/{org}/recycle-bin")
@RequiredArgsConstructor
public class KbRecycleController {

    private final KbRecycleService recycleService;
    private final TenantService tenantService;

    @Operation(summary = "回收站列表")
    @GetMapping
    public ApiResponse<List<RecycleKbVO>> list() {
        return ApiResponse.ok(recycleService.list(tenant(), UserContext.require()));
    }

    @Operation(summary = "还原知识库")
    @PostMapping("/{id}/restore")
    public ApiResponse<RecycleKbVO> restore(@PathVariable Long id) {
        return ApiResponse.ok(recycleService.restore(tenant(), id, UserContext.require()));
    }

    @Operation(summary = "彻底删除一个回收站条目")
    @DeleteMapping("/{id}")
    public ApiResponse<Void> purge(@PathVariable Long id) {
        recycleService.purge(tenant(), id, UserContext.require());
        return ApiResponse.ok();
    }

    @Operation(summary = "清空回收站")
    @DeleteMapping
    public ApiResponse<Map<String, Integer>> empty() {
        int removed = recycleService.empty(tenant(), UserContext.require());
        return ApiResponse.ok(Map.of("removed", removed));
    }

    private Tenant tenant() {
        return tenantService.getById(TenantContext.requireId());
    }
}
