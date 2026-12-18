import { request, TOKEN_KEY } from './http'
import { kbPath, kbUrl, orgPath } from './context'
import { API_BASE } from '@/shared/appBase'
import type {
  AdminUserVO, ApiTokenCreatedVO, ApiTokenVO, AuditVO, DiscoverOrgVO, DocContentVO, DocNode, DocSaveVO,
  GitStatusVO, GitSyncVO, ImportResult,
  KbConfigVO, KbDisplay, KbRosterVO, KbVO, LockVO,
  LoginResponse, MeVO, OrgMemberVO, OrgVO, PageResult, PathChangeVO, JoinRequestVO, RenderVO,
  ShareVO, SiteConfig, SiteMailVO, CaptchaChallengeVO, CaptchaPickVO, StatsVO, UserVO,
  BackupConfigVO, BackupVO, BackupStatusVO, BackupTenantVO, BackupPreviewVO, BackupRestoreResultVO,
  RecycleKbVO
} from '@/shared/api/types'
import type { ThemePack } from '@/shared/readerTheme'

/* ------------------------------------------------------------------ 认证 */
export const authApi = {
  /**
   * 登录。
   *
   * <p>{@code silentError} 是必需的：全局 onError 故意不弹 401（那套语义是「登录态失效，
   * 交给 onUnauthorized 跳转」），而后端「用户名或密码错误」也正好返回 401，于是密码敲错时
   * 全链路一声不吭。所以这个请求自己处理提示，由登录页 catch 后弹。</p>
   */
  login: (data: { username: string; password: string; captchaTicket: string }) =>
    request<LoginResponse>({ url: '/auth/login', method: 'post', data, silentError: true }),
  /**
   * 发送登录邮箱验证码。
   *
   * <p>密码连续输错 3 次后登录页才会出现这个入口。同步发信：失败必须当场让填表的人看到原因，
   * 所以同样关掉全局提示，由登录页自己弹。</p>
   */
  sendLoginCode: (account: string) =>
    request<{ maskedEmail: string; cooldownSeconds: number; validMinutes: number }>({
      url: '/auth/login/code', method: 'post', data: { account }, silentError: true
    }),
  /** 邮箱验证码登录：验证通过直接进入平台，返回里带 {@code passwordResetRequired}。 */
  loginByCode: (data: { account: string; code: string }) =>
    request<LoginResponse>({ url: '/auth/login/code/verify', method: 'post', data, silentError: true }),
  /**
   * 重设密码（不要求原密码）。
   *
   * <p>授权来自服务端在「验证码登录」时写下的会话标记；普通登录的会话调它会被 403 拒绝。</p>
   */
  resetPassword: (newPassword: string) =>
    request<void>({ url: '/auth/password/reset', method: 'post', data: { newPassword }, silentError: true }),
  /**
   * 自助注册。后端**不回 token**（它只建账号 + 个人组织），所以注册成功后要用同一组
   * 凭据再走一次 {@link login}，别在这里猜一个「注册即登录」的行为。
   *
   * <p>同样关掉全局提示：注册失败（用户名已占用等）由注册页自己呈现，那边要展示得更具体。</p>
   */
  register: (data: { username: string; password: string; displayName?: string; email?: string; emailCode?: string }) =>
    request<UserVO>({ url: '/auth/register', method: 'post', data, silentError: true }),
  /**
   * 获取注册邮箱验证码。站点开启邮箱验证时注册页才会用到。
   *
   * <p>同步发信：失败必须当场让填表的人看到原因，所以关掉全局提示，由注册页自己弹。</p>
   */
  sendRegisterCode: (email: string) =>
    request<{ cooldownSeconds: number; validMinutes: number }>({
      url: '/auth/register/code', method: 'post', data: { email }, silentError: true
    }),
  /**
   * 用邮件链接里的 token 完成验证。
   *
   * <p>POST 而不是 GET 打开：邮件安全扫描会预取链接里的地址，GET 一次就等於把链接用掉，
   * 用户点开时只会收到「链接无效」。后端只认 POST body，这里跟着走。</p>
   */
  verifyEmail: (token: string) =>
    request<{ email?: string }>({ url: '/auth/verify-email', method: 'post', data: { token } }),
  /** 公开重发：按用户名或邮箱找回账号。返回值恒为一句不区分账号是否存在的话，别指望它报错来判身份。 */
  resendVerification: (account: string) =>
    request<void>({ url: '/auth/resend-verification', method: 'post', data: { account } }),
  /** 登录后补验证：收件地址只取当前登录账号自己填的那个，不接受前端传地址。 */
  resendOwnVerification: () =>
    request<void>({ url: '/auth/verification/resend', method: 'post' }),
  me: () => request<UserVO>({ url: '/auth/me' }),
  updateAccount: (data: { username?: string; displayName?: string; email?: string }) =>
    request<UserVO>({ url: '/auth/account', method: 'put', data }),
  updatePassword: (data: { oldPassword: string; newPassword: string }) =>
    request<void>({ url: '/auth/password', method: 'put', data }),
  logout: () => request<void>({ url: '/auth/logout', method: 'post' })
}

/* ------------------------------------------------------------------ 头像 */
/**
 * 账号头像：属于「人」而非组织，故不带组织段（{@code /api/avatar}）。
 * 上传与移除都回吐更新后的 {@link UserVO}，前端直接替换会话里的 user 即可。
 */
export const avatarApi = {
  upload: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<UserVO>({
      url: '/avatar', method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  remove: () => request<UserVO>({ url: '/avatar', method: 'delete' })
}

/* ------------------------------------------------------------------ 组织上下文 */
/**
 * 外壳装载：账号 + 我的组织 + 上次所在组织。
 *
 * <p>与 {@code authApi.me} 的分工是后端 {@code /api/auth/me} 与 {@code /api/me} 的分工：
 * 前者只管登录态，后者才管顶栏。登录后的落地组织由这里决定。</p>
 */
export const meApi = {
  me: () => request<MeVO>({ url: '/me' })
}

/* ------------------------------------------------------------------ 知识库 */
/** 地址里的知识库段就是 slug（规范 §4.2），因此下列方法的第一个参数一律是 kbSlug。 */
export const kbApi = {
  page: (params: Record<string, unknown>) => request<PageResult<KbVO>>({ url: `${orgPath()}/kbs`, params }),
  /** 门户统计卡：跨组织口径，不经组织门（规范 §4.4） */
  stats: () => request<StatsVO>({ url: '/portal/stats' }),
  detail: (kbSlug: string) => request<KbVO>({ url: `${orgPath()}/kbs/${encodeURIComponent(kbSlug)}` }),
  create: (data: Record<string, unknown>) =>
    request<KbVO>({ url: `${orgPath()}/kbs`, method: 'post', data }),
  update: (kbSlug: string, data: Record<string, unknown>) =>
    request<KbVO>({ url: `${kbPath(kbSlug)}`, method: 'put', data }),
  /**
   * 库级配置：隐藏规则 + **未过滤**的完整树。
   *
   * <p>与 {@link page} 的目录树分开是因为两者要的正好相反：那边给「读者该看到的」（已过滤），
   * 这边给「作者该配置的」（未过滤）。合成一个就会出现「已隐藏的项无法取消隐藏」。</p>
   */
  config: (kbSlug: string) => request<KbConfigVO>({ url: `${kbPath(kbSlug)}/config` }),
  /** 保存隐藏规则（整份覆盖，不是增量）。展示偏好走独立的即时端点，两者互不牵连 */
  saveConfig: (kbSlug: string, hidden: string[]) =>
    request<string[]>({ url: `${kbPath(kbSlug)}/config`, method: 'put', data: { hidden } }),
  /** 保存展示偏好（即时生效，不影响隐藏规则） */
  saveDisplay: (kbSlug: string, showMdSuffix: boolean) =>
    request<KbDisplay>({ url: `${kbPath(kbSlug)}/config/display`, method: 'put', data: { showMdSuffix } }),
  remove: (kbSlug: string) => request<void>({ url: `${kbPath(kbSlug)}`, method: 'delete' }),
  /** 导出单库压缩包（正文与资源，不含 .git）：原生 fetch 下载，见 downloadKbExport */
  exportUrl: (kbSlug: string) => kbUrl(kbSlug, '/export'),
  favorite: (kbSlug: string, favored: boolean) =>
    request<{ favored: boolean }>({ url: `${kbPath(kbSlug)}/favorite`, method: favored ? 'delete' : 'post' }),
  uploadCover: (kbSlug: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ coverUrl: string }>({
      url: `${kbPath(kbSlug)}/cover`, method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  /**
   * 用外链设置封面（与上传二选一）。
   *
   * <p>传空串等价于清空 —— 外链是手输的，粘错之后没有上传按钮可以用来「覆盖掉」它。</p>
   */
  setCoverUrl: (kbSlug: string, url: string) =>
    request<{ coverUrl: string }>({ url: `${kbPath(kbSlug)}/cover`, method: 'put', data: { url } }),
  /** 清空封面 */
  clearCover: (kbSlug: string) => request<void>({ url: `${kbPath(kbSlug)}/cover`, method: 'delete' }),
  /** 库内图片等资源都要过的组织门代理（后端 coverSrc 已是绝对到 org 的地址） */
  assetUrl: (kbSlug: string, relativePath: string) => kbUrl(kbSlug, `/asset/${encodePath(relativePath)}`),
  /**
   * 库内资源的地址前缀，供脱离 axios 的 {@code <img src>} 自己拼地址。
   *
   * <p>存在的理由是**别在视图里手拼这段前缀**。{@code /api/console/...} 看着对，却少了
   * {@code /minidocs} 这一层后端 context-path：浏览器会把它解析到上下文之外，撞上 Nginx 的
   * SPA 兜底，拿回一份 {@code index.html}（200、{@code text/html}）—— 图片静默裂开，控制台
   * 连报错都没有，只剩 alt 文本。后端有 {@code AppPaths} 统一补这一段，前端就靠这里与
   * {@link assetUrl} 同源，谁也不必再自己记一遍前缀。</p>
   */
  assetPrefix: (kbSlug: string) => kbUrl(kbSlug, '/asset/'),
  /** 维护名单（写轴的 members 档看这张表，规范 §2.3） */
  roster: (kbSlug: string) => request<KbRosterVO[]>({ url: `${kbPath(kbSlug)}/members` }),
  /** 授权 / 改角色 / 撤销：{@code role} 传 null 就是撤销这一行 */
  grantRoster: (kbSlug: string, userId: number, role: 'EDITOR' | 'VIEWER' | null) =>
    request<KbRosterVO>({ url: `${kbPath(kbSlug)}/members`, method: 'put', data: { userId, role } }),
  /** 改维护档位（owner_only / members / org_all）—— 与 visibility 是两条正交的轴 */
  setMaintainScope: (kbSlug: string, maintainScope: 'owner_only' | 'members' | 'org_all') =>
    request<{ maintainScope: string }>({ url: `${kbPath(kbSlug)}/maintain`, method: 'put', data: { maintainScope } }),
  /** 云端库工作副本状态（改动数 / 领先落后 / HEAD） */
  gitStatus: (kbSlug: string) => request<GitStatusVO>({ url: `${kbPath(kbSlug)}/git` }),
  /** 拉取远程更新到工作副本。本地脏或远程冲突时后端给 409，由调用方提示 */
  /**
   * 拉取远程更新。
   *
   * @param force true = 先 hard reset 丢弃本地未提交改动（含未跟踪文件）再拉。
   *   走 query 而非 body：这个动作没有请求体，而「丢弃本地改动」这种不可逆的选择
   *   用 URL 能一眼看出这次调用带了什么。
   */
  gitPull: (kbSlug: string, force = false) =>
    request<GitSyncVO>({ url: `${kbPath(kbSlug)}/git/pull?force=${force}`, method: 'post' }),
  /** 提交并推送工作副本的改动 */
  gitCommit: (kbSlug: string, message?: string) =>
    request<GitSyncVO>({ url: `${kbPath(kbSlug)}/git/commit`, method: 'post', data: { message } })
}

/* ------------------------------------------------------------------ 文档 */
export const docApi = {
  tree: (kbSlug: string) => request<DocNode[]>({ url: `${kbPath(kbSlug)}/tree` }),
  /**
   * 丢弃后端目录树缓存后重扫磁盘，直接返回最新目录树。
   *
   * <p>与 {@link tree} 的区别是「强制」：tree 命中的是后端进程内的缓存，作者在系统里
   * 直接增删文件时它不会失效，所以刷新按钮必须走这一条。</p>
   */
  refreshTree: (kbSlug: string) =>
    request<DocNode[]>({ url: `${kbPath(kbSlug)}/tree/refresh`, method: 'post' }),
  read: (kbSlug: string, path: string) =>
    request<DocContentVO>({ url: `${kbPath(kbSlug)}/doc`, params: { path } }),
  create: (kbSlug: string, data: { path: string; content?: string }) =>
    request<PathChangeVO>({ url: `${kbPath(kbSlug)}/doc`, method: 'post', data }),
  /** 保存：带磁盘基线（缺列或不符 → 412）；响应回传新的 size / modifiedAt，下一次保存直接用它 */
  save: (kbSlug: string, data: { path: string; content: string; baseSize?: number; baseMtime?: string }) =>
    request<DocSaveVO>({ url: `${kbPath(kbSlug)}/doc`, method: 'put', data, silentError: true }),
  /** 获取或续期编辑锁（幂等）。他人持有 → 409 + LockVO，因此静默交给调用方处理 */
  acquireLock: (kbSlug: string, path: string) =>
    request<LockVO>({ url: `${kbPath(kbSlug)}/lock`, method: 'post', params: { path }, silentError: true }),
  /** 释放锁：只在切换文档 / 卸载时触发，失败由锁自身的 TTL 收尾，不值得打断用户 */
  releaseLock: (kbSlug: string, path: string) =>
    request<void>({ url: `${kbPath(kbSlug)}/lock`, method: 'delete', params: { path }, silentError: true }),
  /** 探测锁：后台每 10s 一次，网络抖动时弹吐司会变成刷屏 */
  lockState: (kbSlug: string, path: string) =>
    request<LockVO>({ url: `${kbPath(kbSlug)}/lock`, params: { path }, silentError: true }),
  /** 页面卸载时归还锁要走 {@code fetch keepalive}，到不了 axios，只能给出完整地址 */
  lockUrl: (kbSlug: string, path: string) =>
    kbUrl(kbSlug, `/lock?path=${encodeURIComponent(path)}`),
  remove: (kbSlug: string, path: string) =>
    request<void>({ url: `${kbPath(kbSlug)}/doc`, method: 'delete', params: { path } }),
  /**
   * 批量删除。
   *
   * <p>走 POST 而不是 DELETE：要带路径清单，而 DELETE + body 在部分代理与浏览器上
   * 行为不一致。</p>
   *
   * <p>返回实际删除的项数：目录算一项但它底下可能有很多篇，前端要显示「已删除 N 项」，
   * 而这个数只有后端数得准。</p>
   */
  batchRemove: (kbSlug: string, paths: string[]) =>
    request<number>({ url: `${kbPath(kbSlug)}/doc/batch-delete`, method: 'post', data: { paths } }),
  rename: (kbSlug: string, data: { path: string; name: string }) =>
    request<PathChangeVO>({ url: `${kbPath(kbSlug)}/doc/rename`, method: 'post', data }),
  move: (kbSlug: string, data: { path: string; targetDir: string }) =>
    request<PathChangeVO>({ url: `${kbPath(kbSlug)}/doc/move`, method: 'post', data }),
  /** 同目录内自定义排序：把 path 排到 targetPath 之前/之后 */
  reorder: (kbSlug: string, data: { path: string; targetPath: string; position: 'before' | 'after' }) =>
    request<void>({ url: `${kbPath(kbSlug)}/doc/reorder`, method: 'post', data }),
  createDir: (kbSlug: string, path: string) =>
    request<PathChangeVO>({ url: `${kbPath(kbSlug)}/dir`, method: 'post', data: { path } }),
  render: (kbSlug: string, path: string) =>
    request<RenderVO>({ url: `${kbPath(kbSlug)}/render`, params: { path } }),
  uploadImage: (kbSlug: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ path: string }>({
      url: `${kbPath(kbSlug)}/upload`, method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  /**
   * 导入 Markdown / ZIP。
   *
   * <p>目录导入要还原子树，但 multipart 的 filename 只有基名，浏览器不会把
   * {@code webkitRelativePath} 塞进去，所以另发一份与 {@code files} 同序的
   * {@code paths}，由后端按下标对上号。{@code relativeOf} 省略时该字段不发，
   * 后端退回「按文件名平铺」的老口径。</p>
   */
  import: (kbSlug: string, targetDir: string, files: File[], relativeOf?: (file: File) => string) => {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    if (relativeOf) {
      const paths = files.map((file) => relativeOf(file))
      if (paths.some((path) => path)) form.append('paths', JSON.stringify(paths))
    }
    return request<ImportResult>({
      url: `${kbPath(kbSlug)}/import`, method: 'post', params: { targetDir },
      data: form, headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  downloadUrl: (kbSlug: string, path: string) =>
    kbUrl(kbSlug, `/doc/download?path=${encodeURIComponent(path)}`)
}

/* ------------------------------------------------------------------ 分享 */
/**
 * 组织内分享管理。
 *
 * <p>目标是 {@code kbSlug} 而不是库 id：地址栏只带组织 + slug（规范 §4.2），传 id 会逼前端再存一份
 * id↔slug 映射。匿名入口 {@code /api/share/{token}} 不在此列，token 自身就是寻址手段。</p>
 */
export const shareApi = {
  create: (data: Record<string, unknown>) =>
    request<ShareVO>({ url: `${orgPath()}/shares`, method: 'post', data }),
  page: (params: Record<string, unknown>) => request<PageResult<ShareVO>>({ url: `${orgPath()}/shares`, params }),
  info: (kbSlug: string, docPath?: string) =>
    request<ShareVO | null>({ url: `${orgPath()}/shares/info`, params: { kbSlug, docPath } }),
  update: (token: string, data: Record<string, unknown>) =>
    request<ShareVO>({ url: `${orgPath()}/shares/${encodeURIComponent(token)}`, method: 'put', data }),
  revoke: (token: string) => request<void>({ url: `${orgPath()}/shares/${encodeURIComponent(token)}`, method: 'delete' })
}

/* ------------------------------------------------------------------ 组织与成员 */
/**
 * 组织内治理（{@code /api/console/{org}/**}，全部经成员门）。
 *
 * <p>没有组织参数的方法都依赖 {@link orgPath}，也就是依赖地址栏 —— 组件不要把这些调用
 * 挪到脱离 {@code /console/{org}} 的地方去。</p>
 */
export const orgApi = {
  /** 组织详情；路由守卫用旧别名探测规范 slug 时静默失败，避免和页面自己的 404 提示重复。 */
  detail: (silentError = false) => request<OrgVO>({ url: orgPath(), silentError }),
  update: (data: Record<string, unknown>) => request<OrgVO>({ url: orgPath(), method: 'put', data }),
  remove: () => request<void>({ url: orgPath(), method: 'delete' }),
  members: () => request<OrgMemberVO[]>({ url: `${orgPath()}/members` }),
  addMember: (username: string, role: 'ADMIN' | 'MEMBER') =>
    request<OrgMemberVO>({ url: `${orgPath()}/members`, method: 'post', data: { username, role } }),
  setRole: (userId: number, role: 'ADMIN' | 'MEMBER') =>
    request<OrgMemberVO>({ url: `${orgPath()}/members/${userId}/role`, method: 'put', data: { role } }),
  removeMember: (userId: number) => request<void>({ url: `${orgPath()}/members/${userId}`, method: 'delete' }),
  transferOwner: (userId: number) =>
    request<void>({ url: `${orgPath()}/transfer-owner`, method: 'post', data: { userId } }),
  leave: () => request<void>({ url: `${orgPath()}/leave`, method: 'post' }),
  joinRequests: () => request<JoinRequestVO[]>({ url: `${orgPath()}/join-requests` }),
  reviewJoinRequest: (id: number, approve: boolean) =>
    request<JoinRequestVO>({ url: `${orgPath()}/join-requests/${id}/${approve ? 'approve' : 'reject'}`, method: 'post' }),
  audit: (params: Record<string, unknown>) => request<PageResult<AuditVO>>({ url: `${orgPath()}/audit`, params })
}

/* ------------------------------------------------------------------ 组织级（不经成员门） */
/**
 * 建组织与发现列表：入口不带组织段，所以它们不走 {@link orgPath}。
 *
 * <p>{@code applyJoin} 是成员门的唯一例外（申请人按定义还不是成员），后端对它单独放行。</p>
 */
export const tenantApi = {
  create: (data: Record<string, unknown>) => request<OrgVO>({ url: '/tenants', method: 'post', data }),
  discover: (keyword?: string) =>
    request<PageResult<DiscoverOrgVO>>({
      url: '/tenants/discover',
      params: { keyword, page: 1, size: 50 }
    }),
  applyJoin: (slug: string, message?: string) =>
    request<void>({ url: `/console/${encodeURIComponent(slug)}/join-request`, method: 'post', data: { message } })
}

/* ------------------------------------------------------------------ 用户 / 设置 / 搜索 */
/**
 * 平台侧账号治理：列用户、审核历史 pending 账号、启停、重置密码、删除。
 *
 * <p>地址在 {@code /api/platform/**} 而非 {@code /api/admin/**}：这条通道的门槛是**平台角色**，
 * 与任何组织的 OWNER/ADMIN 无关（规范 §3.4 把「组织管理台」和「平台超管后台」分成两处）。</p>
 */
export const userApi = {
  page: (params: Record<string, unknown>) => request<PageResult<AdminUserVO>>({ url: '/platform/users', params }),
  update: (id: number, data: Record<string, unknown>) =>
    request<AdminUserVO>({ url: `/platform/users/${id}`, method: 'put', data }),
  status: (id: number, action: 'approve' | 'reject' | 'pending' | 'disable' | 'enable') =>
    request<AdminUserVO>({ url: `/platform/users/${id}/${action}`, method: 'post' }),
  resetPassword: (id: number, newPassword: string) =>
    request<void>({ url: `/platform/users/${id}/password`, method: 'post', data: { newPassword } }),
  remove: (id: number) => request<void>({ url: `/platform/users/${id}`, method: 'delete' })
}

export const settingsApi = {
  get: () => request<Record<string, unknown>>({ url: '/settings' }),
  update: (patch: Record<string, unknown>) =>
    request<Record<string, unknown>>({ url: '/settings', method: 'put', data: patch })
}

/* ------------------------------------------------------------------ 站点配置 */
/**
 * 站点品牌（名称 / 副标题 / Logo / 图标）。
 *
 * <p>读走公开的 {@code /portal/site}，写走 {@code /platform/site} —— 门槛是平台管理员，
 * 与组织角色无关：站点是全部署一份的东西，不能由某个组织的管理员改掉。</p>
 */
export const siteApi = {
  get: () => request<SiteConfig>({ url: '/portal/site' }),
  update: (patch: Record<string, unknown>) =>
    request<SiteConfig>({ url: '/platform/site', method: 'put', data: patch }),
  uploadLogo: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<SiteConfig>({
      url: '/platform/site/logo', method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  removeLogo: () => request<SiteConfig>({ url: '/platform/site/logo', method: 'delete' }),
  uploadIcon: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<SiteConfig>({
      url: '/platform/site/icon', method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  removeIcon: () => request<SiteConfig>({ url: '/platform/site/icon', method: 'delete' }),
  /**
   * 邮件配置：读脱敏视图、存补丁、发测试信。
   *
   * <p>单独一条通道（{@code /platform/site/mail}）而不是并进品牌配置：公开接口也要读站点信息，
   * 混在一起等于把「这台机器的发件凭据存在不在」交给一个无关的公开响应。
   * 保存返回的仍是脱敏视图 —— 归一化后的主机、端口、以及这次存完到底生不生效。</p>
   *
   * <p>patch 语义与 {@link update} 一致：不带键 = 不动，带空串 = 清除。口令要额外说明：
   * 空串是「保持原口令」（因为回显里根本没有口令可保留），显式清除要发
   * {@code smtpPasswordClear: true}。</p>
   */
  getMail: () => request<SiteMailVO>({ url: '/platform/site/mail' }),
  updateMail: (patch: Record<string, unknown>) =>
    request<SiteMailVO>({ url: '/platform/site/mail', method: 'put', data: patch }),
  /** 测试发信：用**已存**的参数真发一封，同步返回；失败原因由后端带着 SMTP 的原文弹出。 */
  testMail: (to: string) =>
    request<void>({ url: '/platform/site/mail/test', method: 'post', data: { to } })
}

/* ------------------------------------------------------------------ 阅读主题 */
/**
 * 主题包管理：安装 / 卸载 / 恢复内置。
 *
 * <p>读也走平台接口而不是 {@code /portal/themes}：管理端要看到 {@code builtin} 标记与
 * 已卸载前的原始信息，公开接口面向读者、没有必要暴露这些管理语义。两者返回的令牌结构相同。</p>
 */
export const themeApi = {
  list: () => request<ThemePack[]>({ url: '/platform/site/themes' }),
  install: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<ThemePack>({
      url: '/platform/site/themes', method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  uninstall: (id: string) =>
    request<void>({ url: `/platform/site/themes/${encodeURIComponent(id)}`, method: 'delete' }),
  reseed: () => request<ThemePack[]>({ url: '/platform/site/themes/reseed', method: 'post' })
}

/* ------------------------------------------------------------------ 回收站 */
/** 组织回收站：列表 / 还原 / 彻底删除 / 清空（仅组织管理员，后端 requireOrgAdmin）。 */
export const recycleApi = {
  list: () => request<RecycleKbVO[]>({ url: `${orgPath()}/recycle-bin` }),
  restore: (id: number) => request<RecycleKbVO>({ url: `${orgPath()}/recycle-bin/${id}/restore`, method: 'post' }),
  remove: (id: number) => request<void>({ url: `${orgPath()}/recycle-bin/${id}`, method: 'delete' }),
  empty: () => request<{ removed: number }>({ url: `${orgPath()}/recycle-bin`, method: 'delete' })
}

/* ------------------------------------------------------------------ 整站备份 */
/**
 * 整站备份：策略读写、手动备份、列表 / 下载 / 删除、还原预览与执行。
 *
 * <p>全部挂在 {@code /platform/backups}（平台管理员）。下载走原生 fetch 而不是 axios：
 * 接口返回的是压缩包二进制，axios 拦截器按 {@code {code,message,data}} 解包会把文件体吃掉；
 * 用 fetch 才能自己带 Authorization 头、自己处理错误提示与 blob 保存。</p>
 */
export const backupApi = {
  getConfig: () => request<BackupConfigVO>({ url: '/platform/backups/config' }),
  updateConfig: (patch: { enabled?: boolean; cron?: string; keepCount?: number }) =>
    request<BackupConfigVO>({ url: '/platform/backups/config', method: 'put', data: patch }),
  list: () => request<BackupVO[]>({ url: '/platform/backups' }),
  status: () => request<BackupStatusVO>({ url: '/platform/backups/status' }),
  run: () => request<BackupStatusVO>({ url: '/platform/backups/run', method: 'post' }),
  remove: (id: number) => request<void>({ url: `/platform/backups/${id}`, method: 'delete' }),
  tenants: () => request<BackupTenantVO[]>({ url: '/platform/backups/tenants' }),
  inspectStored: (id: number, targetTenantId: number) =>
    request<BackupPreviewVO>({
      url: `/platform/backups/${id}/inspect?targetTenantId=${targetTenantId}`, method: 'post'
    }),
  inspectUpload: (file: File, targetTenantId: number) => {
    const form = new FormData()
    form.append('file', file)
    form.append('targetTenantId', String(targetTenantId))
    return request<BackupPreviewVO>({
      url: '/platform/backups/inspect', method: 'post', data: form,
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  restore: (data: { uploadToken?: string; backupId?: number; targetTenantId: number; strategy: string }) =>
    request<BackupRestoreResultVO>({ url: '/platform/backups/restore', method: 'post', data })
}

/** 下载备份文件：原生 fetch + blob，成功后由浏览器保存到本地。 */
export async function downloadBackup(id: number, filename: string): Promise<void> {
  await downloadWithAuth(`${API_BASE}/platform/backups/${id}/download`, filename, '备份下载失败')
}

/** 导出单个知识库压缩包：与下载备份同一套 fetch + blob 逻辑。 */
export async function downloadKbExport(kbSlug: string, filename: string): Promise<void> {
  await downloadWithAuth(kbUrl(kbSlug, '/export'), filename, '导出知识库失败')
}

/** 带登录态下载二进制文件（axios 拦截器会把二进制当 JSON 解包，所以这里直接用 fetch）。 */
async function downloadWithAuth(url: string, filename: string, fallbackMessage: string): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY)
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  })
  if (!response.ok) {
    let message = fallbackMessage
    try {
      const body = await response.json()
      if (body?.message) message = body.message
    } catch {
      /* 非 JSON 错误体：保留默认文案 */
    }
    throw new Error(message)
  }
  const blob = await response.blob()
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(objectUrl)
}

/* 全局搜索面板（Ctrl/⌘+K）在门户与管理台共用同一份，走 {@code user/api} 的 searchApi：
   两点都在 {@code /api/search*}，复制一份只会让「哪边接了全文检索」变成两份漂移的账。 */

/* ------------------------------------------------------------------ 第三方应用授权 */
/**
 * 访问令牌：给第三方应用签发的一枚长期凭证（GitHub Personal Access Token 的做法）。
 *
 * <p>令牌原文<b>只在签发那一次</b>回吐，服务端只留摘要，所以列表里拿不到原文 ——
 * 前端不要设计「再次查看令牌」的入口。</p>
 */
export const tokenApi = {
  list: () => request<ApiTokenVO[]>({ url: '/tokens' }),
  create: (data: { name: string; scopes?: string; expiresInDays?: number }) =>
    request<ApiTokenCreatedVO>({ url: '/tokens', method: 'post', data }),
  revoke: (id: number) => request<void>({ url: `/tokens/${id}`, method: 'delete' }),
  /** 删除已吊销 / 已过期的令牌记录（生效中的令牌只能先吊销） */
  purge: (id: number) => request<void>({ url: `/tokens/${id}/purge`, method: 'delete' })
}

export function encodePath(path: string) {
  return (path || '')
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/%20/g, '%20'))
    .join('/')
}

/**
 * 登录人机验证（依次点选图形）。
 *
 * <p>两步：{@code slider} 取图，{@code check} 交轨迹换票据，登录时带上票据。
 * 两条都关掉全局错误提示 —— 滑歪了属于正常操作，用组件内的抖动与文案反馈，
 * 不该在屏幕角落再弹一个 toast。</p>
 */
export const captchaApi = {
  challenge: () => request<CaptchaChallengeVO>({ url: '/captcha/challenge', silentError: true }),
  pick: (data: { id: string; x: number; y: number }) =>
    request<CaptchaPickVO>({ url: '/captcha/pick', method: 'post', data, silentError: true })
}
