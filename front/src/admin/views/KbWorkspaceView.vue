<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Editor } from '@bytemd/vue-next'
import gfm from '@bytemd/plugin-gfm'
import zhHans from 'bytemd/locales/zh_Hans.json'
import gfmZhHans from '@bytemd/plugin-gfm/locales/zh_Hans.json'
import 'bytemd/dist/index.css'
import DocTreeNode from '@/admin/components/DocTreeNode.vue'
import MdIcon from '@/admin/components/MdIcon.vue'
import ShareDialog from '@/admin/components/ShareDialog.vue'
import KbSettingsDialog from '@/admin/components/KbSettingsDialog.vue'
import GitCommitDialog from '@/admin/components/GitCommitDialog.vue'
import GitPullDialog from '@/admin/components/GitPullDialog.vue'
import ImagePreview from '@/user/components/ImagePreview.vue'
import { draggingPath } from '@/admin/components/docDrag'
import { docApi, kbApi } from '@/admin/api'
import { TOKEN_KEY } from '@/admin/api/http'
import { toApiErrorInfo, type ApiErrorInfo } from '@/shared/api/http'
import { can } from '@/shared/api/caps'
import { portalKbUrl } from '@/shared/portal'
import { appHref } from '@/shared/appBase'
import KbGlyph from '@/shared/components/KbGlyph.vue'
import { maintainScopeHint, maintainScopeLabel, publishStatusChipClass, publishStatusHint, publishStatusLabel, visibilityChipClass, visibilityHint, visibilityLabel } from '@/shared/visibility'
import { enhanceMarkdown } from '@/shared/enhanceMarkdown'
import { frontmatterStrip } from '@/shared/bytemdFrontmatter'
// 只用解析期：预览不往回序列化，parseOnly 的依赖面小一圈
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import { useIsMobile } from '@/admin/composables/useIsMobile'
import { useOverflowRow } from '@/admin/composables/useOverflowRow'
import type { DocContentVO, DocNode, GitStatusVO, KbActionName, KbVO, LockVO } from '@/shared/api/types'

/** 编辑区展示形态：仅编辑 / 仅预览 */
type PaneMode = 'edit' | 'preview'
interface OutlineItem {
  key: string
  id: string
  text: string
  level: number
}

/**
 * 插件与后端渲染管线保持同一口径：flexmark 只注册了表格 / 删除线 / 任务列表 / 自动链接，
 * 因此这里只挂 gfm，代码高亮交给与阅读页同一条 {@code enhanceMarkdown} 流水线。
 *
 * <p>不再挂 {@code @bytemd/plugin-highlight}：它在每轮 viewerEffect 里对**已经高亮过**的
 * {@code pre > code} 反复调 {@code hljs.highlightElement}，对带子节点的代码块刷
 * 「unescaped HTML」安全告警，对 mermaid 围栏刷「找不到语言」。高亮本身由下面
 * {@code enhanceMarkdown → enhanceCodeBlocks} 负责（阅读页与预览区同一份实现），
 * 这里再挂一遍只是噪音。</p>
 *
 * <p>frontmatterStrip 只影响预览：frontmatter 是文档属性，不该出现在正文里。</p>
 */
const plugins = [
  gfm({ locale: gfmZhHans }),
  frontmatterStrip(),
  /*
   * CJK 紧邻加粗：`把**加粗**弄好` 这种写法，CommonMark 的左右侧规则判定不出来
   *（收尾的 ** 前后都是汉字，既算左也算右，于是既不能开也不能合），会原样显示 ** 字面量。
   *
   * <p>后端 flexmark 0.64 对这条做了宽松处理（实测能渲染），预览这条链走 remark、
   * 严格按 CommonMark 来，于是**预览不渲染、门户却渲染** —— 同一篇文档两个入口两副样子。
   * 这个插件把 micromark 的 CJK 友好扩展接进来，两条链的判定就对齐了。</p>
   */
  { remark: (p: unknown) => (p as { use: (x: unknown) => unknown }).use(remarkCjkFriendly) },
]

/* ------------------------------------------------------------------ 编辑锁常量 */
/** 锁 TTL 由后端下发（60s），心跳取 TTL/3：连续两次续期失败也还没过期 */
const LOCK_HEARTBEAT_MS = 20000
/** 没锁的人每 10s 探一次，对方一保存完就恢复可编辑 */
const LOCK_POLL_MS = 10000
const CODE_LOCKED = 40902
const CODE_STALE_WRITE = 41200
/** 后端 FORBIDDEN：没有维护权，锁接口与保存接口给的是同一个码 */
const CODE_FORBIDDEN = 40300

const route = useRoute()
const router = useRouter()
/** 地址栏是组织与库的唯一来源：{@code /console/{org}/kbs/{slug}} */
const org = computed(() => String(route.params.org || ''))
const kbSlug = computed(() => String(route.params.slug || ''))

/**
 * 窄屏（≤900，与 admin.css 里工作区那组媒体查询一致）把左右两栏收成抽屉。
 *
 * <p>三栏并排在手机上每栏只剩百来像素：编辑区写不了字、目录看不出层级。所以窄屏默认
 * 只留中间的编辑区，目录与大纲改成浮层，由工具条上的按钮开关。</p>
 */
const isMobile = useIsMobile('(max-width: 900px)')

/* ------------------------------------------------------------------ 状态 */
const kb = ref<KbVO | null>(null)
const tree = ref<DocNode[]>([])
const loading = ref(true)
const treeLoading = ref(false)
/**
 * 「刷新」是否正在跑。
 *
 * <p>与 {@link treeLoading} 分开：后者会在切换库、保存后重取树时也亮起来（整块树蒙一层 loading），
 * 而刷新是用户主动点的一次动作，只需要按钮自己转起来 —— 蒙住整棵树反而看不清它在变。</p>
 */
const treeRefreshing = ref(false)
const keyword = ref('')
/**
 * 目录树的统一展开状态。
 *
 * <p>三态：{@code default} 是「没点过那两个按钮」，只让第一个顶层目录展开；
 * {@code collapsed} / {@code expanded} 是用户点过「折叠全部 / 展开全部」。
 * 不能用一个布尔：子节点按需渲染后，后挂载的目录要从这里读出自己该展开还是收起，
 * 而初始的 {@code false} 与「展开全部」必须区分开。</p>
 */
const treeExpandMode = ref<'default' | 'expanded' | 'collapsed'>('default')

/**
 * 多选（批量删除）模式。
 *
 * <p>做成显式开关而不是「Ctrl 点击多选」：后者在触屏上完全没有对应物，
 * 而这个工作区是给非技术作者用的。开关放在面板头部，与刷新/折叠并排。</p>
 */
const selectMode = ref(false)

/**
 * 已勾选的路径集合。
 *
 * <p>只存被显式勾中的项，不展开成「所有叶子」：勾一个父目录时集合里就一条记录，
 * 否则勾一下顶层目录会往集合里灌进几百个路径，界面要显示「已选 N 项」时还得
 * 再数一遍真实文件数 —— 那个数只有树知道。</p>
 */
const checkedPaths = ref<Set<string>>(new Set())

/**
 * 勾选集合的派生视图：勾中的项 + 半选（自身没勾但有后代被勾）的项。
 *
 * <p>半选要单独算：折叠着的目录不会渲染子节点，但用户仍应看到「这个目录底下
 * 有东西被选中了」—— 否则他会以为选区只包含看得见的那几个。</p>
 */
const mixedPaths = computed(() => {
  const out = new Set<string>()
  if (checkedPaths.value.size === 0) return out
  const all = new Set<string>()
  const walk = (nodes: DocNode[]) => {
    for (const n of nodes) {
      all.add(n.path)
      if (n.children?.length) walk(n.children)
    }
  }
  walk(tree.value)
  for (const p of checkedPaths.value) {
    // 每个祖先都算半选；path 里的 / 分隔足够定位层级
    let idx = p.lastIndexOf('/')
    while (idx > 0) {
      const parent = p.slice(0, idx)
      out.add(parent)
      idx = parent.lastIndexOf('/')
    }
  }
  // 只保留真实存在的目录：勾中的可能是图片，它的「祖先」未必在树里
  for (const p of Array.from(out)) {
    if (!all.has(p)) out.delete(p)
  }
  return out
})
// 窄屏初始收起两栏：抽屉默认开着会直接盖住编辑区
const showTree = ref(!isMobile.value)
const showToc = ref(!isMobile.value)

const currentPath = ref('')
const docInfo = ref<DocContentVO | null>(null)
const content = ref('')
/** 最近一次「已落盘」的正文：用它与编辑区比对得出未保存状态 */
const savedText = ref('')

/**
 * 两份正文是否「实质相同」—— 比对前先把行尾归一化。
 *
 * <p><b>不这么做就会一直误报未保存。</b>CodeMirror 在 {@code setValue} 时把 CRLF 折成 LF，
 * 而 bytemd 紧接着把编辑器里的值原样外发（{@code editor.on("change", () => dispatch("change",
 * { value: editor.getValue() }))}，见 {@code bytemd/dist/index.mjs}）—— 于是打开一篇 CRLF 文档时，
 * {@code content} 已经是 LF，{@code savedText} 还是磁盘上那份 CRLF，两者永不相等，
 * {@code dirty} 恒为 true。表现正是用户报的「文件没有任何修改，却一直弹未保存」，
 * 而且**只发生在 CRLF 的文件上**（库里两种行尾都有，混在一起时最难看出规律）。</p>
 *
 * <p>只用于比对，不写回 {@code savedText}：磁盘上确实是 CRLF，抹平它会让「已落盘内容」
 * 名不副实。真正的落盘形态由 {@link #loadedCrlf} 在保存时还原。</p>
 */
function sameText(a: string, b: string) {
  return a === b || a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n')
}

/**
 * 打开这篇文档时，磁盘上的原文是不是 CRLF。
 *
 * <p>编辑器只会给出 LF（见 {@link #sameText}），保存时若原样写回，用户「只改一个字」
 * 也会让整个文件的行尾翻掉 —— 而这个库是 Git 托管的，那会变成一整篇的 diff。
 * 所以记下原风格，写盘时还原；新建的文档没有原风格，按 LF 走。</p>
 */
const loadedCrlf = ref(false)

/**
 * 未保存状态：正文与「最近一次落盘的内容」实时比对。
 *
 * <p><b>做成 computed 而不是手工维护的 ref。</b>手工版要在「输入」「加载新文档」
 * 「保存成功」三处各自赋值，任何一处漏掉、或多触发一次 {@code onContentChange}，
 * 就与真实状态脱钩 —— 而脱钩的表现正是用户看到的「已经点过保存，切换文档时
 * 还弹未保存提示」：{@code savedText} 已经换成新内容，{@code dirty} 却还是 true。</p>
 *
 * <p>computed 顺带保留了原本想要的那个语义：保存请求往返期间用户又敲了字，
 * 那几个字没进这次请求，{@code dirty} 依然是 true，下一次自动保存会重新排队
 * （写成「保存成功就无条件清零」会把那几个字悄悄悬住）。</p>
 */
const dirty = computed(() => !sameText(content.value, savedText.value))
const saving = ref(false)
const savedAt = ref('')
/** 最近一次落盘是自动保存还是手动点的：两者文案要分开，不然「自动保存」这四个字站不住 */
const savedAuto = ref(false)

/** 最近一次锁状态；null 表示还没拿到答复（正在获取，或获取被别的错误挡住） */
const lock = ref<LockVO | null>(null)
/** 获取锁失败且不是「他人持有」时的原因，例如本人没有写权 */
const lockDenied = ref('')
/** 与 {@link lockDenied} 同行的错误码：只有 403 才配那段「怎么拿到写权限」的指引 */
const lockDeniedCode = ref(0)
/**
 * 拿到锁那一刻的知识库 slug。
 *
 * <p>还锁时不能读 {@link kbSlug}：它取自路由参数，而组件卸载时路由早已换成下一个页面
 * （退回知识库列表后 {@code /console/{org}/kbs} 根本没有 slug 段），算出来是空串，
 * 请求会打到 {@code /kbs//lock} 上——被 Tomcat 归一成 {@code /kbs/lock} 之后正好撞上
 * 「删除知识库」的 {@code DELETE /{slug}}，拿 404 收场，锁也就没还掉。这里存一份快照。</p>
 */
const lockedKbSlug = ref('')

const editorRef = ref<HTMLDivElement | null>(null)
/**
 * 编辑区展示形态，默认「预览」。
 *
 * <p>工作区多数时候是「先读一眼」，改是显式动作；每打开一篇都回到这一档，
 * 免得上一篇停在编辑态，换一篇后又对着 Markdown 源码看。</p>
 */
const paneMode = ref<PaneMode>('preview')
const outline = ref<OutlineItem[]>([])
const activeOutlineKey = ref('')
/**
 * 大纲手风琴的手工展开状态（key → 是否展开）。
 *
 * <p>默认只展开「当前正在读的那条标题链」，这里存读者点过箭头的覆盖值，优先级更高 ——
 * 点了就该照做，否则「点收起却没反应」比收错了更让人困惑。</p>
 */
const outlineOverrides = reactive(new Map<string, boolean>())
const words = ref(0)
const lines = ref(0)

const importInput = ref<HTMLInputElement | null>(null)
/**
 * 锁倒计时的走字时刻。
 *
 * <p>只做「现在几点」这一件事的响应式来源：锁的剩余时间由 {@code expiresAt} 减出来，
 * 不推进时刻的话横幅会一直停在打开文档那一刻的秒数上，看起来像卡住了。</p>
 */
const now = ref(Date.now())
let autoSaveTimer: number | undefined
let heartbeatTimer: number | undefined
let pollTimer: number | undefined
let tickTimer: number | undefined
/** 组件是否还活着：卸载后不能再安排锁定时器 */
let alive = true
let outlineTimer: number | undefined
let spyTimer: number | undefined
let readyTimer: number | undefined
let previewBound: HTMLElement | null = null

const paneOptions: Array<{ key: PaneMode; label: string; icon: string }> = [
  { key: 'preview', label: '预览', icon: 'eye' },
  { key: 'edit', label: '编辑', icon: 'edit' }
]

/* ------------------------------------------------------------------ 派生 */
const flatDocs = computed(() => {
  const result: DocNode[] = []
  const walk = (nodes: DocNode[]) => {
    nodes.forEach((node) => {
      if (node.type === 'doc') result.push(node)
      else walk(node.children || [])
    })
  }
  walk(tree.value)
  return result
})

/** 按关键字裁剪目录树（保留命中节点及其祖先） */
const visibleTree = computed(() => {
  const key = keyword.value.trim().toLowerCase()
  if (!key) return tree.value
  const prune = (nodes: DocNode[]): DocNode[] =>
    nodes
      .map((node) => {
        if (node.type === 'doc') {
          return node.name.toLowerCase().includes(key) ? node : null
        }
        const children = prune(node.children || [])
        return children.length > 0 || node.name.toLowerCase().includes(key) ? { ...node, children } : null
      })
      .filter((node): node is DocNode => node !== null)
  return prune(tree.value)
})

const visibilityText = computed(() => (kb.value ? visibilityLabel(kb.value.visibility) : ''))

/**
 * 手机顶栏那颗状态点上的两个字。
 *
 * <p>完整说法是「已发布 · 共享」—— 六七个字在一行 390px 的顶栏里会先把库名挤没。
 * 这里只留动作性最强的一档（共享 / 加密 / 未发布），三条轴的完整说法放在点开的浮层里。</p>
 */
const mobileStatusText = computed(() => {
  const status = kb.value?.shareStatus
  if (status === 'public') return '共享'
  if (status === 'private') return '加密'
  return '未发布'
})
const crumbs = computed(() => (currentPath.value ? currentPath.value.split('/') : []))
const displayTitle = computed(() => docInfo.value?.title || crumbs.value[crumbs.value.length - 1] || '')
const authorLabel = computed(() => frontmatterValue(content.value, 'author') || kb.value?.ownerName || '—')
// 桌面编辑态用 bytemd 自带的大纲；窄屏把它藏掉、改用自己的抽屉，所以两种形态都放行
const tocVisible = computed(() => showToc.value && (isMobile.value || paneMode.value !== 'edit'))
const paneClass = computed(() => `is-${paneMode.value}`)
/**
 * 保存状态文案。
 *
 * <p>自动保存与手动保存分开说：只写「已保存」，用户没法解释「我没点过保存，它怎么自己保存了」。</p>
 */
const saveStateText = computed(() => {
  if (saving.value) return '保存中…'
  if (dirty.value) return '未保存'
  if (!savedAt.value) return ''
  return `${savedAuto.value ? '自动保存' : '已保存'} ${savedAt.value}`
})

/* ------------------------------------------------------------------ 编辑锁派生 */
const haveLock = computed(() => lock.value?.mine === true)
/**
 * 这个库上我能不能做某件事 —— 只看后端下发的动作向量（规范 §2.6），不在前端重抄档位规则。
 *
 * <p>空向量按「本次没算」放行（与列表页同一口径，判定在 {@code shared/api/caps}）：漏给值是
 * 后端的 bug，代价应当是多显示一个按钮并被后端 403 挡下，而不是把编辑功能整片藏起来。</p>
 */
const kbCan = (action: KbActionName) => can(kb.value?.myPermissions, action)
/** 写轴：编辑、新建、保存都看这一条（DOC_WRITE 一个动作覆盖整条维护通道） */
const canWriteKb = computed(() => kbCan('DOC_WRITE'))
/** 没有写权限（不是「锁在别人手里」）：这一条不需要请求锁就成立。 */
const writeDenied = computed(() => !!currentPath.value && !canWriteKb.value)
/**
 * 编辑区是否只读。
 *
 * <p>预览是只读行为，本身就不该持锁，因此非编辑模式恒为只读：编辑器在预览态是隐藏的，
 * 这一条同时兜住「刚点进编辑、锁请求还没回来」的瞬间，避免那一刻 CodeMirror 短暂可写。</p>
 *
 * <p>编辑模式下锁状态未知（刚打开、正在获取）时**不**只读：那一瞬间闪一层灰底，
 * 会让人以为文档被锁住，而实际只是请求还没回来。</p>
 */
const readOnly = computed(
  () =>
    !!currentPath.value &&
    (paneMode.value !== 'edit' ||
      writeDenied.value ||
      !!lockDenied.value ||
      (lock.value !== null && lock.value.mine !== true))
)
const lockText = computed(() => {
  if (writeDenied.value) return '你在这个库上是只读成员'
  if (lockDenied.value) return lockDenied.value
  const state = lock.value
  if (!state) return '正在获取编辑锁…'
  const left = lockSecondsLeft(state)
  if (state.mine) return `已获得编辑锁${left ? ` · 剩余约 ${left}s（自动续期）` : ''}`
  const who = state.nickname || state.holder || '他人'
  return `${who} 正在编辑该文档${left ? ` · 约 ${left}s 后可接管` : ''}`
})
/**
 * 只读时的下一步（U2：说清「谁 / 为什么 / 怎么办」，不能只说「失败」）。
 *
 * <p>两种只读共用这段：一是权限向量里就没有 DOC_WRITE（进页面即知），二是硬去要锁被后端 403
 * 挡住（权限向量没给、但服务端判你没有写权）。网络错误与服务端 5xx 不给 —— 对那种原因讲
 * 「去找创建者要权限」是把用户的注意力往错方向引。档位与创建者都取自 {@code kb} 详情。</p>
 */
const lockHint = computed(() => {
  const forbidden = lockDeniedCode.value === CODE_FORBIDDEN
  if ((!writeDenied.value && !forbidden) || !kb.value) return ''
  const who = kb.value.ownerName ? `创建者 ${kb.value.ownerName}` : '创建者'
  return (
    `当前维护档位为「${maintainScopeLabel(kb.value.maintainScope)}」，你不在可写范围内。` +
    `想让某人可写，请由${who}或组织管理员在该库的「权限」里把对方加入维护名单，或把档位改为「全组织可写」。`
  )
})

const kbMetaRows = computed(() => [
  { label: '文档数量', value: `${kb.value?.docCount ?? 0}` },
  // 两条轴分开列，不写「权限状态」这种一句话糊过去的行：读与写在这里本来就是两回事
  { label: '谁能读', value: visibilityText.value },
  { label: '谁能写', value: maintainScopeLabel(kb.value?.maintainScope) },
  { label: '创建人', value: kb.value?.ownerName || '—' },
  { label: '创建时间', value: formatDate(kb.value?.createdAt) }
])

/* ------------------------------------------------------------------ 工具 */
function formatDate(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => `${n}`.padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatClock(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => `${n}`.padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 锁还剩几秒。用 {@code expiresAt} 而不是 {@code ttlSeconds}：后者是下发那一刻的余量，
 * 页面停一会儿就成了假数字。{@code now} 每秒推一次，倒计时才会走字。
 */
function lockSecondsLeft(state: LockVO | null): number {
  if (!state?.expiresAt) return 0
  const left = Math.round((new Date(state.expiresAt).getTime() - now.value) / 1000)
  return left > 0 ? left : 0
}

/** 读取正文头部 YAML frontmatter 的扁平字段（与后端 FrontMatterParser 的约定一致） */
function frontmatterValue(text: string, key: string) {
  if (!text || !text.startsWith('---')) return ''
  const end = text.indexOf('\n---', 3)
  if (end === -1) return ''
  const block = text.slice(3, end)
  const matched = block.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm'))
  return matched ? matched[1].trim().replace(/^['"]|['"]$/g, '') : ''
}

/** 与后端 MarkdownService.countWords 口径一致：CJK 逐字计，拉丁/数字按词计 */
function countWords(text: string) {
  let count = 0
  let inLatin = false
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    if (isCjk) {
      count += 1
      inLatin = false
    } else if (/[0-9A-Za-z]/.test(char)) {
      if (!inLatin) count += 1
      inLatin = true
    } else {
      inLatin = false
    }
  }
  return count
}

function updateStats(text: string) {
  const value = text || ''
  words.value = countWords(value)
  lines.value = value ? value.split('\n').length : 0
}

/* ------------------------------------------------------------------ 数据加载 */
async function loadKb() {
  kb.value = await kbApi.detail(kbSlug.value)
}

async function loadTree() {
  treeLoading.value = true
  try {
    tree.value = await docApi.tree(kbSlug.value)
  } finally {
    treeLoading.value = false
  }
}

/** 树里是否存在这个路径（含子节点）。刷新后用它判断「当前打开的这篇还在不在磁盘上」。 */
function treeHasPath(nodes: DocNode[], path: string): boolean {
  for (const node of nodes) {
    if (node.path === path) return true
    if (node.children?.length && treeHasPath(node.children, path)) return true
  }
  return false
}

/**
 * 左栏那颗「刷新」：让后端作废目录树缓存后重扫磁盘。
 *
 * <p>不能只重发 {@code GET /tree} —— 目录树是后端进程内缓存的，普通读请求命中的还是那份旧树，
 * 于是「在系统里删了文件，点刷新还在」。必须走会清缓存的 refresh 接口。</p>
 *
 * <p>顺带重取库详情：头部那颗「N 篇文档」是后端实时扫盘算出来的，与树同源，一起刷新
 * 才不会出现「列表是新的、篇数还是旧的」。</p>
 */
async function refreshTree() {
  if (treeRefreshing.value) return
  treeRefreshing.value = true
  try {
    tree.value = await docApi.refreshTree(kbSlug.value)
    await loadKb()
    /*
     * 当前打开的这篇可能刚被外部删掉。只提示、不强制关掉编辑区：
     * 手里可能还有没落盘的改动，替他关掉就等于替他丢掉。保存时会由基线校验兜住。
     */
    if (currentPath.value && !treeHasPath(tree.value, currentPath.value)) {
      ElMessage.warning('已重新读取磁盘：当前打开的文档不在磁盘上了')
    } else {
      ElMessage.success('已重新读取磁盘')
    }
  } finally {
    treeRefreshing.value = false
  }
}

async function openDoc(path: string, discard = false, force = false) {
  if (!path) return
  const sameDoc = path === currentPath.value
  // force：同一篇文档也要重取正文（拉取远端更新后用），此时不能因为「还是这一篇」就提前返回
  if (sameDoc && !dirty.value && !force) return
  // 下面会重置正文与大纲，先把这篇的阅读位置落盘，否则切走一次就忘了
  flushWsMemo()
  cancelWsRestore()
  if (dirty.value && !discard) {
    try {
      await ElMessageBox.confirm('当前文档有未保存的修改，是否保存？', '未保存的修改', {
        confirmButtonText: '保存并切换',
        cancelButtonText: '放弃修改',
        distinguishCancelAndClose: true,
        type: 'warning'
      })
      // 预览模式不持锁（也可能锁已被他人接管）：要保存先把锁拿回来。拿不到就明说，
      // 不能静默 return —— 那一下弹窗关了、文档没切、改动也没存，用户只会看到
      // 「又弹了一次」，无从判断是保存成功还是失败。
      if (!haveLock.value && !(await acquireLock(currentPath.value))) {
        ElMessage.error('没能拿回编辑锁，这篇还没保存，先留在当前文档')
        return
      }
      // 保存失败就留在本篇：save 内部不抛错（冲突由它自己的弹窗接手），
      // 不看返回值继续往下走，会把没落盘的改动丢在上一篇里
      if (!(await save(true))) return
    } catch (action) {
      if (action === 'close') return
    }
  }
  // 换一篇就回到预览：编辑是显式动作，不该跟着上一篇的选择漂到下一篇。
  // 同一篇的重载（拉取后刷新正文）不动视图模式，否则用户正编辑着就被弹回预览。
  // 这一步必须排在还锁之前：syncLockTimers 只在编辑模式下安排心跳/轮询，模式不先切走，
  // 还锁瞬间会起一个轮询，10s 后又在预览态把锁抢回来。
  if (!sameDoc) paneMode.value = 'preview'
  // 一锁一文档：换页面前先把上一页的锁还掉，否则别人要等 60s TTL 才进得来
  await releaseLock()
  lock.value = null
  lockDenied.value = ''
  lockDeniedCode.value = 0
  // 上一篇遗留的自动保存计时器得掐掉：等它到点，dirty 已经归到新文档头上，会存错地方
  window.clearTimeout(autoSaveTimer)
  try {
    const doc = await docApi.read(kbSlug.value, path)
    docInfo.value = doc
    currentPath.value = doc.path
    // 窄屏选完文档就把抽屉收起来，否则用户看不到自己刚点开的正文
    if (isMobile.value) showTree.value = false
    content.value = doc.content
    savedText.value = doc.content
    // 记下磁盘上的行尾风格：编辑器只给 LF，保存时按它还原（见 loadedCrlf）
    loadedCrlf.value = doc.content.includes('\r\n')
    activeOutlineKey.value = ''
    outline.value = []
    updateStats(doc.content)
    // dirty 不再需要在这里清零：savedText 刚被赋成同一份正文，computed 自然为 false
    savedAt.value = ''
    savedAuto.value = false
    await nextTick()
    bindPreviewHost()
    refreshPreview()
    // bytemd 渲染完再钉回上次的阅读位置（换文档则回到顶部）
    scheduleWsRestore()
    syncRoutePath(doc.path)
    // 预览是只读行为：不抢锁、不续期、不轮询，同事不会被一篇「只是在看」的文档挡在外面。
    // 只有显式进入编辑模式才要锁；没有写权限也不去要——那条 403 只会把「你进不来」变成
    // 一次请求失败，横幅上该有的「只读成员 + 怎么拿到写权」不请求也能讲清楚。
    if (paneMode.value === 'edit' && canWriteKb.value) await acquireLock(doc.path)
  } catch {
    /* 拦截器已提示 */
  }
}

/**
 * 进入编辑模式后确保锁在手里。
 *
 * <p>有写权才发请求；锁被他人持有时后端回 409，{@link acquireLock} 会把横幅切成
 * 「谁在写 + 轮询等待接管」；无写权时不请求，{@code writeDenied} 已足够说明问题。</p>
 */
async function ensureLockForEdit() {
  if (!currentPath.value || !canWriteKb.value || haveLock.value) return
  await acquireLock(currentPath.value)
}

/** 把当前文档写进地址栏，便于刷新 / 分享定位（后端渲染出的文档链接同样用 ?path=） */
function syncRoutePath(path: string) {
  if (route.query.path === path) return
  void router.replace({
    name: 'kb-workspace',
    params: { org: org.value, slug: kbSlug.value },
    query: { path }
  })
}

/* ------------------------------------------------------------------ 编辑区 */
/** 停手多久算「这一段写完了」：太短会在敲到一半时落盘，太长又让自动保存名不副实 */
const AUTO_SAVE_IDLE_MS = 2500

/**
 * 打字停手后再落盘。
 *
 * <p>不用定时轮询：轮询会在「正敲到一半」的时刻保存，既费请求，也可能把半截句子写进磁盘。
 * 每次输入都把计时器推倒重来，直到用户停手满 {@code AUTO_SAVE_IDLE_MS} 才真正保存。</p>
 */
function scheduleAutoSave() {
  window.clearTimeout(autoSaveTimer)
  if (readOnly.value || !currentPath.value || !dirty.value) return
  autoSaveTimer = window.setTimeout(() => {
    if (dirty.value && currentPath.value) void save(true)
  }, AUTO_SAVE_IDLE_MS)
}

function onContentChange(value: string) {
  const text = value ?? ''
  // 只更新正文：dirty 是 computed，会自己跟着 content 与 savedText 的比对变
  content.value = text
  updateStats(text)
  scheduleOutline()
  scheduleAutoSave()
}

async function uploadImages(files: File[]) {
  const results: Array<{ url: string; alt?: string; title?: string }> = []
  for (const file of files) {
    try {
      const res = await docApi.uploadImage(kbSlug.value, file)
      results.push({ url: res.path, alt: file.name, title: file.name })
    } catch {
      /* 拦截器已提示 */
    }
  }
  return results
}

/**
 * 唤醒 CodeMirror。
 *
 * <p>默认落在预览态，此时编辑区是 {@code display:none}，CodeMirror 初始化量到的全是零尺寸，
 * 视口里一行都不渲染（所以左栏看着是整片空白，而拉一下窗口它又会自己好）。切到编辑态时
 * 必须让它重新量一次。</p>
 */
function refreshEditor() {
  const host = editorRef.value?.querySelector<HTMLElement & { CodeMirror?: { refresh?: () => void } }>(
    '.CodeMirror'
  )
  host?.CodeMirror?.refresh?.()
}

async function setPaneMode(next: PaneMode) {
  if (next === paneMode.value) return
  // 离开预览前把最后这段滚动落盘（编辑态里量不到预览容器，也就不该再写）
  flushWsMemo()
  paneMode.value = next
  if (next === 'edit') {
    // 显式进入编辑才拿锁：先让 CodeMirror 在可见状态下重新量尺寸，锁请求与之并行即可
    await nextTick(() => {
      refreshPreview()
      refreshEditor()
    })
    await ensureLockForEdit()
    return
  }
  // 回到预览立即还锁：读不需要锁，别人不必等这一篇的 60s TTL，本地也不再续期/轮询
  await releaseLock()
  // releaseLock 只在「锁在我手里」时清状态；409（他人持有）/403（被拒）会早退，这里一并清掉
  lock.value = null
  lockDenied.value = ''
  lockDeniedCode.value = 0
  syncLockTimers()
  await nextTick(refreshPreview)
  // 预览容器刚从 display:none 里出来，滚动在 0 附近；按快照钉回去
  scheduleWsRestore()
}

/* ------------------------------------------------------------------ 预览区后处理 */
function previewHost(): HTMLElement | null {
  return editorRef.value?.querySelector<HTMLElement>('.bytemd-preview') || null
}

function tocBodyEl(): HTMLElement | null {
  return tocPanelRef.value?.querySelector<HTMLElement>('.md-ws__toc-body') || null
}

function markdownBody(): HTMLElement | null {
  const host = previewHost()
  return host?.querySelector<HTMLElement>('.markdown-body') || host
}

function collectHeadings(): HTMLElement[] {
  const body = markdownBody()
  if (!body) return []
  return Array.from(body.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'))
}

/**
 * bytemd 的预览不生成标题锚点，也不认识知识库内的相对图片路径，
 * 这里在渲染完成后统一补 id、补全图片地址（顺带带上资产接口鉴权路径）。
 */
/**
 * 标题锚点 slug —— 必须与后端 flexmark 的算法一致。
 *
 * <p>工作区预览（bytemd）不生成标题锚点，得由前端补；而作者在正文里写的目录是
 * GitHub 风格锚点（`[一、Java 基础](#一java-基础语法与面向对象)`）。两边算法不一致时，
 * 浏览器找不到对应 id，点击就「没反应」—— 而阅读页/分享页是好的，所以看起来像预览独有的
 * bug。</p>
 *
 * <p>算法（小写 → 空白转连字符 → 拉丁接中文处补连字符 → 去掉标点），与 flexmark 的
 * flexmark 的 GitHub 风格 slugger 逐条对齐。两条容易漏：
 *
 * <p>补连字符那条只认「紧邻」—— 中间有空格时空白已经变成连字符，再补就成了
 * {@code 11--基本}。</p>
 *
 * <p>折叠连续连字符是必需的：{@code 2.5 LinkedHashMap & LRU} 里的 {@code & } 去掉后会留下
 * 两个连字符，而 flexmark 的是一个。本篇 129 个标题里有 10 个栽在这条上
 * （全是 {@code /}、{@code ·} 这类被标点隔开的分隔符）。</p>
 *
 * <p>样本：小写 → 空白转连字符 → 拉丁接中文处补连字符 → 去标点 → 折叠连续连字符。
 * {@code Java核心面试知识点} → {@code java-核心面试知识点}。补连字符那条只认「紧邻」：
 * 中间有空格时空白已经变成连字符了，再补就变成 {@code 11--基本}。</p>
 */
/**
 * 标题锚点 slug —— 必须与后端 {@code MarkdownService#uniqueId} 逐条一致。
 *
 * <p>同一篇文档在编辑页与阅读页会各算一次 id：这里少一条规则，作者写的
 * {@code [见第 2 节](#第-2-节)} 在预览里能跳、发出去就跳不到；带重复标题时
 * 两侧的 {@code -2} 序号也会错开，第二条永远指到第一条。</p>
 */
function slugifyHeading(text: string): string {
  let base = text
    .trim()
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, '-')
    .replace(/[^\p{L}\p{N}\-_]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!base) base = 'section'
  return base.length > 64 ? base.slice(0, 64) : base
}

function postProcessPreview() {
  const headings = collectHeadings()
  /*
   * 同名标题要错开，且序号规则必须与后端一致：后端从 -2 起（x、x-2、x-3），
   * 这里以前从 -1 起，预览与阅读页的第二条同名标题就会指向两个不同的 id。
   */
  const used = new Set<string>()
  headings.forEach((heading) => {
    const base = slugifyHeading(heading.textContent || '')
    let id = base
    let index = 2
    while (used.has(id)) id = `${base}-${index++}`
    used.add(id)
    if (heading.id !== id) heading.id = id
  })
  const host = previewHost()
  if (!host) return
  host.querySelectorAll<HTMLImageElement>('img[src]').forEach((img) => {
    const src = (img.getAttribute('src') || '').trim()
    /*
     * 已经是我们拼好的地址就不再动它。
     *
     * <p>这个后处理**本来就会被调用多次**（{@link #refreshPreview} 的 nextTick + 260ms 兜底、
     * {@link #scheduleOutline} 的 400ms），而改写 src <b>不是幂等的</b>：第二遍会把第一遍的产物
     * 当成「文档相对路径」再解析一次，拼出
     * {@code /minidocs/api/console/…/asset/场景设计题/minidocs/api/console/…/asset/场景设计题/image/01/x.png}
     * 这种双重前缀，后端 404，刚显示出来的图又裂回去。</p>
     *
     * <p>nginx 日志里这一对是挨着的：同一秒先一条 200（正确地址，大小与磁盘上一致），
     * 紧接着一条 404（双重前缀）—— 图其实「加载成功过」，只是随即被改坏了。</p>
     */
    if (src.startsWith(assetPrefix.value)) return
    /*
     * 库内图片要把地址补成走组织门的代理；外链与 data: 原样留着。
     *
     * <p><b>以前导 `/` 一律跳过，那是个错</b>：作者写库内图片时最自然的两种形式是
     * {@code image/a.png}（不带斜杠）和 {@code /image/a.png}（带斜杠）。
     * 那条判断把后者也当成「已经是绝对地址」放过去，于是这类图片在预览里永远是坏的 ——
     * 而 Markdown 源码里看着完全正常。</p>
     *
     * <p>真正该跳过的是 {@code data:}、{@code http(s)://} 与 {@code //} 这三类：
     * 它们要么没有路径可补，要么本来就指向别处。所以这里改成「只要不是这三类，就补」，
     * 并且补之前把开头的 `/` 去掉 —— 否则 {@code /asset/} 后面再拼一个 {@code /image/...}
     * 会变成双斜杠，后端按相对路径解析不出来。</p>
     *
     * <p>补的规则必须与后端 {@code MarkdownService.rewriteImages} 完全一致，顺序也一样：
     * 砍锚点 → 解码 → 按<b>当前文档所在目录</b>解析 → 编码。少了「按文档目录解析」这一步，
     * {@code image/01/x.png} 会被当成库根下的路径去取，子目录里的文档图片全裂；而阅读页
     * 走的是后端那套，显示正常 —— 同一份源码两边不一致，最难查。</p>
     */
    if (!src || src.startsWith('data:') || /^([a-z][a-z0-9+.-]*:)?\/\//i.test(src)) return
    /*
     * 前导 `/` 只剥掉一层，**不代表库根**：剥完照样按当前文档所在目录解析，与后端一致
     * （{@code src.substring(1)} 之后同样进 resolveRelative）。这里别自作主张把它当站内
     * 绝对地址，那会让子目录里的 `/image/x.png` 与阅读页显示出两张不同的图。
     */
    const candidate = src.startsWith('/') ? src.replace(/^\/+/, '') : src
    const resolved = resolveRelativePath(safeDecode(stripAnchorAndQuery(candidate)))
    img.setAttribute('src', kbApi.assetUrl(kbSlug.value, resolved))
  })
  // 预览区跑的是与阅读页**完全相同**的那条增强流水线：Admonition、代码块工具条、公式、
  // 图表、灯箱一个不少 —— 预览的全部意义就是「看到读者会看到的东西」。
  // bytemd 自己只挂了 gfm + 代码高亮，其余全靠这一步补。
  void enhanceMarkdown(markdownBody())
}

/** 预览区（含标题 id、图片地址）与大纲一起刷新 */
function refreshPreview() {
  window.clearTimeout(readyTimer)
  const run = () => {
    postProcessPreview()
    refreshOutline()
  }
  void nextTick(run)
  // Viewer 是异步渲染管线，稍后再兜一次，避免拿到上一次的 DOM
  readyTimer = window.setTimeout(run, 260)
}

function bindPreviewHost() {
  const wrap = editorRef.value
  if (!wrap || wrap === previewBound) return
  unbindPreviewHost()
  previewBound = wrap
  // 滚动事件不冒泡，用捕获阶段统一监听编辑区内部的滚动
  wrap.addEventListener('scroll', onPreviewScroll, true)
  wrap.addEventListener('click', onPreviewClick, true)
}

function unbindPreviewHost() {
  if (!previewBound) return
  previewBound.removeEventListener('scroll', onPreviewScroll, true)
  previewBound.removeEventListener('click', onPreviewClick, true)
  previewBound = null
}

/* ------------------------------------------------------------------ 预览阅读状态快照 */

/**
 * 预览态的「阅读位置」：正文滚动 + 右侧大纲滚动（以及大纲手风琴的手工展开状态）。
 *
 * <p>工作区刷新后 {@link openDoc} 会重新拉正文，bytemd 重新渲染，滚动容器回到 0 —— 读者
 * 要从头再翻一遍。这里按「库 + 文档」记一份快照，刷新 / 切走再回来时把两处滚动都还原。
 * 存在 sessionStorage：与阅读页同一口径，关掉标签页即失效，不会长期积累。</p>
 *
 * <p>展开状态按大纲结构指纹存：正文改标题后指纹对不上就丢掉，免得把旧结构的下标套到新标题上。</p>
 */
const WS_MEMO_KEY = 'md-ws-memo'
const WS_MEMO_MAX = 80
const WS_RESTORE_MS = 5000

interface WsMemo {
  main: number
  outline: number
  /** 存这份展开状态时的大纲结构指纹（{@link outlineSignature}） */
  sig?: string
  /** 手工展开状态，只有读者点过箭头的 key 才会出现 */
  open?: Record<string, boolean>
}

const wsMemos = new Map<string, WsMemo>()
let wsMemosLoaded = false
let wsSaveTimer: number | undefined
let wsRestoreRun = 0
let wsRestoring = false
let wsRestoreCleanup: (() => void) | null = null

function loadWsMemos() {
  if (wsMemosLoaded) return
  wsMemosLoaded = true
  try {
    const raw = JSON.parse(sessionStorage.getItem(WS_MEMO_KEY) || '{}') as Record<string, WsMemo>
    Object.entries(raw).forEach(([key, memo]) => {
      if (memo && typeof memo.main === 'number') wsMemos.set(key, memo)
    })
  } catch {
    /* 存坏了就当没有 */
  }
}

function persistWsMemos() {
  const raw: Record<string, WsMemo> = {}
  wsMemos.forEach((memo, key) => {
    raw[key] = memo
  })
  try {
    sessionStorage.setItem(WS_MEMO_KEY, JSON.stringify(raw))
  } catch {
    /* 隐私模式 / 配额满：记不住阅读位置不影响读 */
  }
}

function wsMemoId(): string {
  return currentPath.value ? `${kbSlug.value}|${currentPath.value}` : ''
}

/** 取当前文档的快照并挪到 LRU 队尾；超过上限时丢最久没碰的那份 */
function touchWsMemo(): WsMemo | null {
  const id = wsMemoId()
  if (!id) return null
  loadWsMemos()
  const memo = wsMemos.get(id) || { main: 0, outline: 0 }
  wsMemos.delete(id)
  wsMemos.set(id, memo)
  while (wsMemos.size > WS_MEMO_MAX) {
    const oldest = wsMemos.keys().next().value
    if (oldest === undefined) break
    wsMemos.delete(oldest)
  }
  return memo
}

function saveWsMemo() {
  // 编辑态预览是隐藏的，量到的滚动永远是 0；此时落盘会把读者上次的阅读位置抹掉
  if (wsRestoring || paneMode.value !== 'preview') return
  const memo = touchWsMemo()
  if (!memo) return
  const host = previewHost()
  const box = tocBodyEl()
  if (host) memo.main = host.scrollTop
  if (box) memo.outline = box.scrollTop
  memo.sig = outlineMemoSig
  memo.open = Object.fromEntries(outlineOverrides)
  persistWsMemos()
}

function scheduleWsSave() {
  window.clearTimeout(wsSaveTimer)
  wsSaveTimer = window.setTimeout(() => {
    wsSaveTimer = undefined
    saveWsMemo()
  }, 200)
}

/** 立刻落盘：页面要没了、或者马上要换文档，不能等 200ms 防抖 */
function flushWsMemo() {
  window.clearTimeout(wsSaveTimer)
  wsSaveTimer = undefined
  saveWsMemo()
}

function cancelWsRestore() {
  if (wsRestoreCleanup) {
    wsRestoreCleanup()
    wsRestoreCleanup = null
  }
  wsRestoreRun += 1
  wsRestoring = false
}

/**
 * 把快照里的两处滚动还原回去。
 *
 * <p>不能在 {@link openDoc} 里同步设一次：bytemd 的渲染是异步的，260ms 后还会再刷一遍
 * 标题与图片，容器高度那时才定下来，先设的值会被夹回 0。这里在 {@link WS_RESTORE_MS}
 * 内逐帧钉住，高度什么时候长够，位置就什么时候落到位。</p>
 *
 * <p>钉住期间大纲自动跟随要让位，否则两边抢同一根滚动条。任何真实输入（滚轮 / 触摸 /
 * 点击 / 按键）都会立刻停掉还原：读者的手比快照优先。</p>
 */
function scheduleWsRestore() {
  cancelWsRestore()
  if (!currentPath.value || paneMode.value !== 'preview') return
  loadWsMemos()
  const id = wsMemoId()
  const target = id ? wsMemos.get(id) : undefined
  const run = (wsRestoreRun += 1)
  wsRestoring = true
  const onUserInput = () => {
    if (run !== wsRestoreRun) return
    cancelWsRestore()
    scheduleWsSave()
  }
  window.addEventListener('wheel', onUserInput, { capture: true, passive: true })
  window.addEventListener('touchstart', onUserInput, { capture: true, passive: true })
  window.addEventListener('pointerdown', onUserInput, { capture: true, passive: true })
  window.addEventListener('keydown', onUserInput, { capture: true })
  wsRestoreCleanup = () => {
    window.removeEventListener('wheel', onUserInput, { capture: true })
    window.removeEventListener('touchstart', onUserInput, { capture: true })
    window.removeEventListener('pointerdown', onUserInput, { capture: true })
    window.removeEventListener('keydown', onUserInput, { capture: true })
  }
  const mainTarget = target?.main ?? 0
  const outlineTarget = target?.outline ?? 0
  const deadline = performance.now() + WS_RESTORE_MS
  const tick = () => {
    if (run !== wsRestoreRun) return
    const host = previewHost()
    if (host) host.scrollTop = mainTarget
    const box = tocBodyEl()
    if (box) box.scrollTop = outlineTarget
    if (performance.now() >= deadline) {
      cancelWsRestore()
      scheduleWsSave()
      return
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function onOutlineScroll() {
  scheduleWsSave()
}

/* ------------------------------------------------------------------ 大纲 */
function scheduleOutline() {
  window.clearTimeout(outlineTimer)
  outlineTimer = window.setTimeout(() => {
    postProcessPreview()
    refreshOutline()
  }, 400)
}

function refreshOutline() {
  if (!currentPath.value) {
    outline.value = []
    return
  }
  const items = collectHeadings()
    .map((heading, index) => ({
      key: `${index}`,
      // 读 DOM 里已设好的 id，不自己再算一遍 —— 两处各算一次，slug 规则一旦不同步就会错位
      id: heading.id,
      level: Number(heading.tagName.substring(1)),
      text: (heading.textContent || '').replace(/\s+/g, ' ').trim()
    }))
    .filter((item) => item.text)
  outline.value = items
  if (!items.some((item) => item.key === activeOutlineKey.value)) {
    activeOutlineKey.value = items[0]?.key || ''
  }
}

/** 哪些标题底下还有子标题：只有它们才配一个展开箭头 */
const outlineParentKeys = computed(() => {
  const parents = new Set<string>()
  const items = outline.value
  for (let i = 0; i < items.length - 1; i += 1) {
    if (items[i + 1].level > items[i].level) parents.add(items[i].key)
  }
  return parents
})

/** 从根到当前阅读标题的 key 链：只有这条链默认展开 */
const activeOutlineChain = computed(() => {
  const chain = new Set<string>()
  const items = outline.value
  const index = items.findIndex((item) => item.key === activeOutlineKey.value)
  if (index < 0) return chain
  chain.add(items[index].key)
  let level = items[index].level
  for (let i = index - 1; i >= 0 && level > 1; i -= 1) {
    if (items[i].level < level) {
      chain.add(items[i].key)
      level = items[i].level
    }
  }
  return chain
})

function isOutlineExpanded(key: string) {
  return outlineOverrides.get(key) ?? activeOutlineChain.value.has(key)
}

function toggleOutline(key: string) {
  outlineOverrides.set(key, !isOutlineExpanded(key))
  // 读者摊开 / 收起的状态也算阅读状态，跟着滚动位置一起记
  scheduleWsSave()
}

/**
 * 折叠后真正要渲染的行。
 *
 * <p>大纲本身是「按 level 排好的扁平数组」，所以这里不建树：一遍扫描，遇到收起的分支就把
 * 它后面所有更深的标题跳过，直到回到同级或更浅为止 —— 比递归组件少一层抽象。</p>
 */
const visibleOutline = computed(() => {
  const rows: OutlineItem[] = []
  let hiddenBelow = Number.POSITIVE_INFINITY
  for (const item of outline.value) {
    if (item.level > hiddenBelow) continue
    hiddenBelow = Number.POSITIVE_INFINITY
    rows.push(item)
    if (outlineParentKeys.value.has(item.key) && !isOutlineExpanded(item.key)) hiddenBelow = item.level
  }
  return rows
})

/**
 * 大纲的「结构指纹」：标题增删改都会变。
 *
 * <p>刷新大纲是每次改动后都会跑的（防抖 400ms），所以不能拿数组身份当「换文档」的信号。
 * 指纹兜住这件事：结构一变先丢掉旧的手工展开状态，新结构与这篇文档存下的指纹一致时再恢复
 * 回来（刷新后读者摊开的枝还是摊开的）；只改正文段落时指纹不变，读者摊开的枝不会莫名其妙合上。</p>
 */
const outlineSignature = computed(() => outline.value.map((item) => `${item.level}:${item.text}`).join('\n'))

let outlineMemoDoc = ''
let outlineMemoSig = ''

/**
 * 结构一变就丢掉手工展开状态，回到默认的「只展开当前阅读链」；顺便把换文档也认出来。
 *
 * <p>换文档同样会换指纹（甚至可能一模一样），所以先比文档：新文档先清空，再按它自己存下的
 * 指纹决定要不要恢复 —— 否则两篇同名标题的文档会互相套用展开状态。</p>
 */
watch(outlineSignature, (sig) => {
  const doc = wsMemoId()
  if (doc !== outlineMemoDoc) {
    outlineMemoDoc = doc
    outlineMemoSig = ''
    outlineOverrides.clear()
  }
  if (!sig || sig === outlineMemoSig) return
  outlineMemoSig = sig
  outlineOverrides.clear()
  loadWsMemos()
  const memo = wsMemos.get(doc)
  if (memo?.sig === sig && memo.open) {
    Object.entries(memo.open).forEach(([key, open]) => outlineOverrides.set(key, open))
  }
})

function scrollToHeading(item: OutlineItem) {
  activeOutlineKey.value = item.key
  const target = collectHeadings()[Number(item.key)] || document.getElementById(item.id)
  target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function onPreviewScroll() {
  scheduleWsSave()
  if (spyTimer) return
  spyTimer = window.setTimeout(() => {
    spyTimer = undefined
    syncActiveHeading()
  }, 120)
}

/** 滚动联动：取最后一条越过预览区顶部的标题作为当前章节 */
function syncActiveHeading() {
  const host = previewHost()
  if (!host || !outline.value.length) return
  const headings = collectHeadings()
  if (!headings.length) return
  const threshold = host.getBoundingClientRect().top + 96
  let current = 0
  headings.forEach((heading, index) => {
    if (heading.getBoundingClientRect().top <= threshold) current = index
  })
  /*
   * 文末的最后一节没有「下文」可以继续滚，顶边永远越不过判定线：
   * 滚到底时高亮会一直卡在上一节（例如停在「怎么用」，眼前却是「小结」）。
   * 真正到底就把最后一节认作当前章节 —— 此时读者眼前的内容正是它。
   */
  if (
    host.scrollHeight > host.clientHeight + 2 &&
    host.scrollHeight - host.clientHeight - host.scrollTop <= 2
  ) {
    current = headings.length - 1
  }
  if (`${current}` !== activeOutlineKey.value) activeOutlineKey.value = `${current}`
}

/**
 * 让当前章节在大纲里可见。
 *
 * <p>大纲是独立滚动容器：正文翻到第 100 节时，右侧还停在开头的第 1 节，高亮选了也看不见。
 * 这里用「最近对齐」只挪够用的距离，不把用户自己拖出来的位置整段抢走。</p>
 */
function revealActiveOutline() {
  const box = tocBodyEl()
  const key = activeOutlineKey.value
  if (!box || !key) return
  const row = Array.from(box.querySelectorAll<HTMLElement>('[data-outline-key]')).find(
    (el) => el.dataset.outlineKey === key
  )
  if (!row) return
  const boxRect = box.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  if (rowRect.top < boxRect.top) box.scrollTop -= boxRect.top - rowRect.top
  else if (rowRect.bottom > boxRect.bottom) box.scrollTop += rowRect.bottom - boxRect.bottom
}

// 还原期间逐帧钉住的位置由快照决定，同时动会打架；恢复结束后下一次章节变化再自然跟随
watch(activeOutlineKey, () => {
  if (wsRestoring) return
  void nextTick(revealActiveOutline)
})

// 手机上大纲是抽屉：打开时抽屉尺寸才从 0 变成真实高度，得等一帧再对齐
watch(showToc, (open) => {
  if (open) void nextTick(revealActiveOutline)
})

/** 预览区里的站内 .md 链接直接在工作区切换文档，避免跳出到无效地址 */
function onPreviewClick(event: MouseEvent) {
  const anchor = (event.target as HTMLElement | null)?.closest?.('a')
  if (!anchor) return
  const href = anchor.getAttribute('href') || ''
  if (!href) return
  /*
   * 同页锚点：自己滚，不交给浏览器默认行为。
   *
   * <p>默认行为是给「页面」用的，而预览区是 bytemd 自己的滚动容器，页面级的
   * {@code location.hash} 跳转不一定能把它滚到位 —— 结果就是点了没反应。这里显式
   * scrollIntoView，与大纲跳转走同一套逻辑，两个入口行为一致。</p>
   *
   * <p>hash 读的是解码后的值：作者可能写中文或带空格的锚点，getAttribute 拿到的是
   * 百分号编码形态，而标题 id 是原文。</p>
   */
  if (href.startsWith('#')) {
    const id = safeDecode(href.slice(1))
    if (!id) return
    const target = document.getElementById(id) || markdownBody()?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
    if (!target) return
    event.preventDefault()
    target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return
  }
  if (href.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return
  const [filePart] = href.split('#')
  if (!/\.(md|markdown)$/i.test(filePart)) return
  event.preventDefault()
  event.stopPropagation()
  void openDoc(resolveRelativePath(decodeURIComponent(filePart)))
}

/** 砍掉 `#锚点` 与 `?查询串`：两者都不属于路径，带进去后端会拿整串当文件名去找 */
function stripAnchorAndQuery(value: string): string {
  const cuts = [value.indexOf('#'), value.indexOf('?')].filter((index) => index >= 0)
  return cuts.length ? value.slice(0, Math.min(...cuts)) : value
}

/** decodeURIComponent 对畸形百分号序列会抛，锚点里什么字符都可能有 */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function resolveRelativePath(href: string) {
  const base = currentPath.value.includes('/')
    ? currentPath.value.slice(0, currentPath.value.lastIndexOf('/'))
    : ''
  const stack: string[] = []
  ;(base ? `${base}/${href}` : href).split('/').forEach((segment) => {
    if (!segment || segment === '.') return
    if (segment === '..') stack.pop()
    else stack.push(segment)
  })
  return stack.join('/')
}

/* ------------------------------------------------------------------ 编辑锁（§4.3 / F8） */

/**
 * 这一版 @bytemd/vue-next 没有 readOnly 属性，editorConfig 也只在初始化时生效，
 * 因此直接取 CodeMirror 实例改选项。bytemd 1.x 内嵌 CodeMirror 5，实例挂在 .CodeMirror 元素上。
 */
function setEditorReadOnly(next: boolean) {
  const host = editorRef.value?.querySelector<HTMLElement & { CodeMirror?: { setOption?: (k: string, v: unknown) => void } }>(
    '.CodeMirror'
  )
  host?.CodeMirror?.setOption?.('readOnly', next ? 'nocursor' : false)
}

function applyLock(state: LockVO | null, reason = '', reasonCode = 0) {
  const lost = haveLock.value && !!state && state.mine !== true
  lock.value = state
  lockDenied.value = state ? '' : reason
  lockDeniedCode.value = state ? 0 : reasonCode
  syncLockTimers()
  if (lost) ElMessage.warning('编辑锁已不在手里，已转为只读')
}

/** 获取或续期，幂等。quiet 给心跳用：后台续期失败不该每 20s 弹一次吐司。 */
async function acquireLock(path: string, quiet = false) {
  try {
    const slug = kbSlug.value
    applyLock(await docApi.acquireLock(slug, path))
    lockedKbSlug.value = slug
    return true
  } catch (error) {
    const info = toApiErrorInfo(error)
    if (info.code === CODE_LOCKED) {
      // 409 的 data 就是持有者的锁状态：横幅要显示的是「谁在写」，不是「请求失败了」
      applyLock({ path, locked: true, ttlSeconds: 0, mine: false, ...(info.data as LockVO | undefined) })
    } else if (!quiet || !lock.value) {
      /*
       * 403 单独认出来：这一条不是「稍后再试」的失败，而是「你没有写权限」，
       * 横幅要换成 who/why/how 的说明，且不能再让轮询每 10s 去撞一次墙。
       */
      applyLock(null, info.message, info.code)
      if (!quiet) ElMessage.error(info.message)
    }
    return false
  }
}

async function pollLock() {
  if (!currentPath.value) return
  try {
    const state = await docApi.lockState(kbSlug.value, currentPath.value)
    if (!state.locked) {
      await acquireLock(currentPath.value, true)
      return
    }
    // 换人了（管理员强制解锁后第三人抢到）也要如实反映到横幅上
    if (state.holderUserId !== lock.value?.holderUserId) applyLock(state)
  } catch {
    /* 轮询失败维持现状：网络抖动不该把编辑器变灰 */
  }
}

/** keepalive 给页面卸载用：sendBeacon 带不上 Authorization 头，keepalive fetch 能在卸载后发完 */
async function releaseLock(keepalive = false) {
  const path = currentPath.value
  // 库 slug 只认拿到锁时存下的快照：卸载路径上 kbSlug 已经跟着路由切走了
  const slug = lockedKbSlug.value
  if (!path || !slug || !haveLock.value) return
  lock.value = null
  lockedKbSlug.value = ''
  syncLockTimers()
  if (keepalive) {
    const token = localStorage.getItem(TOKEN_KEY)
    /*
     * 文档销毁时浏览器会把这条请求标记成 net::ERR_ABORTED（请求该不该发出去由 keepalive 兜底），
     * 没有 catch 就会变成一条 unhandled rejection 刷在控制台里，而这里对失败本就无能为力。
     */
    void fetch(docApi.lockUrl(slug, path), {
      method: 'DELETE',
      keepalive: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    }).catch(() => {
      /* 静默：还锁失败由 TTL 收尾 */
    })
    return
  }
  try {
    await docApi.releaseLock(slug, path)
  } catch {
    /* 静默：没还得掉锁由 TTL 收尾，切换文档不该为此弹错误 */
  }
}

/**
 * 心跳与轮询不会同时存在：有锁就续期，没锁才等它空出来。
 *
 * <p>两者都只属于编辑模式：预览不持锁，起心跳是给一篇「在看」的文档无谓续命，
 * 起轮询更糟——{@link pollLock} 探到锁空出会直接抢回来，等于预览又把锁拿了。
 */
function syncLockTimers() {
  window.clearInterval(heartbeatTimer)
  window.clearInterval(pollTimer)
  window.clearInterval(tickTimer)
  heartbeatTimer = undefined
  pollTimer = undefined
  tickTimer = undefined
  // 卸载后 currentPath 还在，不还锁就会留下一个每 10s 打一次接口的后台定时器
  if (!alive || !currentPath.value || paneMode.value !== 'edit') return
  if (lock.value?.expiresAt) {
    // 只有横幅上要显示倒计时时才走字，空闲页面不该白占一个 1s 定时器
    tickTimer = window.setInterval(() => {
      now.value = Date.now()
    }, 1000)
  }
  if (haveLock.value) {
    heartbeatTimer = window.setInterval(() => void acquireLock(currentPath.value, true), LOCK_HEARTBEAT_MS)
  } else if (!lockDenied.value && canWriteKb.value) {
    // 没有写权限时不轮询：锁迟早会空出来，但抢到也只是让人反复看见一个编辑不了的编辑器
    pollTimer = window.setInterval(() => void pollLock(), LOCK_POLL_MS)
  }
}

/* ------------------------------------------------------------------ 保存 */
/**
 * 保存当前文档。
 *
 * @param silent 自动保存 / 「保存并切换」这类不主动打扰的场景
 * @returns 是否真的落盘了。**调用方必须看这个返回值**：保存失败时 {@link #save} 自己不抛，
 *   失败只体现在返回 false 上。{@link #openDoc} 靠它决定「还该不该切走」——
 *   不看就会把没落盘的改动丢在上一篇里。
 */
async function save(silent = false): Promise<boolean> {
  if (!currentPath.value) return false
  if (!haveLock.value) {
    if (!silent) ElMessage.warning(lockText.value)
    return false
  }
  const path = currentPath.value
  /*
   * 编辑器给的是 LF，但原文可能是 CRLF。按载入时的风格还原再写盘：
   * 不还原的话，用户只改一个字，整个文件的行尾就翻了，在 Git 里是一整篇的 diff。
   * savedText 记「刚写进去的那份」（即还原后的形态），比对由 sameText 归一化行尾，
   * 所以这里不必也不该把 savedText 折成 LF。
   */
  const value = loadedCrlf.value ? content.value.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n') : content.value
  saving.value = true
  try {
    const result = await docApi.save(kbSlug.value, {
      path,
      content: value,
      baseSize: docInfo.value?.size,
      baseMtime: docInfo.value?.modifiedAt
    })
    savedText.value = value
    /*
     * dirty 不再在这里赋值：它是 computed，savedText 一换就会自己重算。
     * 原本想要的那个语义（写请求往返期间用户又敲了字，那几个字不算已保存）由
     * computed 天然保证 —— content 与 savedText 不相等，dirty 就是 true，
     * 下一次自动保存也会照常排队。
     */
    savedAt.value = formatClock(new Date().toISOString())
    savedAuto.value = silent
    /*
     * 换基线只用响应里带回的读数：保存不改变树的结构，没必要为此重取整棵目录树。
     * 在几千篇的库上，那次重取要重扫磁盘、传一份大 JSON，还会让左栏闪一次加载遮罩。
     */
    if (docInfo.value) {
      docInfo.value = { ...docInfo.value, size: result.size, modifiedAt: result.modifiedAt }
    }
    if (dirty.value) scheduleAutoSave()
    if (!silent) ElMessage.success('已保存')
    refreshPreview()
    return true
  } catch (error) {
    await onSaveError(error, silent)
    return false
  } finally {
    saving.value = false
  }
}

async function onSaveError(error: unknown, silent: boolean) {
  const info: ApiErrorInfo = toApiErrorInfo(error)
  if (info.code === CODE_LOCKED) {
    applyLock({ path: currentPath.value, locked: true, ttlSeconds: 0, mine: false, ...(info.data as LockVO | undefined) })
    if (!silent) ElMessage.warning(info.message)
    return
  }
  if (info.code === CODE_STALE_WRITE) {
    await resolveConflict(silent)
    return
  }
  if (!silent) ElMessage.error(info.message)
}

/**
 * 412：磁盘上的内容已经不是读到那份了（锁过期后仍在编辑，或有人绕过应用直接改盘）。
 * 不自动合并（§4.3）—— 把我们的版本送进剪贴板再载最新版，两版都不丢，也不必新存储。
 */
async function resolveConflict(silent: boolean) {
  if (silent) {
    ElMessage.warning('文档已被他人修改，自动保存已跳过')
    return
  }
  try {
    await ElMessageBox.confirm(
      '这篇文档在你编辑期间被改动过。重新载入会拿到最新版；你正在写的内容会先复制到剪贴板，两边都不会丢。',
      '保存基线已过期',
      { confirmButtonText: '复制我的并载入最新', cancelButtonText: '继续编辑', type: 'warning' }
    )
  } catch {
    return
  }
  await copyText(content.value, '我的版本已复制到剪贴板')
  await openDoc(currentPath.value, true)
}

/* ------------------------------------------------------------------ 目录操作 */
function promptInput(title: string, message: string, preset: string): Promise<string | null> {
  return ElMessageBox.prompt(message, title, {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    inputValue: preset,
    inputValidator: (value: string) => (value && value.trim() ? true : '名称不能为空')
  })
    .then(({ value }) => value.trim())
    .catch(() => null)
}

async function createDoc(parentDir = '') {
  const name = await promptInput('新建文档', '请输入文档名称（可省略 .md）', '新文档')
  if (!name) return
  const path = parentDir ? `${parentDir}/${name}` : name
  const result = await docApi.create(kbSlug.value, { path })
  ElMessage.success('文档已创建')
  await loadTree()
  await openDoc(result.path)
}

async function createDir(parentDir = '') {
  const name = await promptInput('新建目录', '请输入目录名称', '新目录')
  if (!name) return
  const path = parentDir ? `${parentDir}/${name}` : name
  await docApi.createDir(kbSlug.value, path)
  ElMessage.success('目录已创建')
  await loadTree()
}

async function renameNode(node: DocNode) {
  const name = await promptInput('重命名', '请输入新的名称', node.name)
  if (!name) return
  const result = await docApi.rename(kbSlug.value, { path: node.path, name })
  ElMessage.success('已重命名')
  await loadTree()
  if (currentPath.value === node.path) {
    currentPath.value = result.path
    void syncRoutePath(result.path)
  }
}

async function moveNode(node: DocNode) {
  const dirs = ['', ...collectDirs(tree.value)]
  const targetDir = await ElMessageBox.prompt(
    `输入目标目录（相对知识库根，留空表示根目录）：\n可选：${dirs.slice(0, 12).join(' / ') || '根目录'}`,
    '移动到…',
    { confirmButtonText: '移动', cancelButtonText: '取消', inputValue: '' }
  )
    .then(({ value }) => value.trim())
    .catch(() => null)
  if (targetDir === null) return
  const result = await docApi.move(kbSlug.value, { path: node.path, targetDir })
  ElMessage.success('已移动')
  await loadTree()
  if (currentPath.value === node.path) {
    currentPath.value = result.path
    void syncRoutePath(result.path)
  }
}

async function deleteNode(node: DocNode) {
  await ElMessageBox.confirm(`确认删除「${node.name}」？目录将连同其中的文档一并删除。`, '删除确认', {
    type: 'warning',
    confirmButtonText: '删除',
    cancelButtonText: '取消'
  })
  await docApi.remove(kbSlug.value, node.path)
  ElMessage.success('已删除')
  if (currentPath.value === node.path || currentPath.value.startsWith(`${node.path}/`)) {
    // 文档已经没了：继续心跳等于每 20s 对不存在的路径打一次接口，必须先摘锁再清页面
    await releaseLock()
    currentPath.value = ''
    docInfo.value = null
    content.value = ''
    savedText.value = ''
    outline.value = []
    lock.value = null
    lockDenied.value = ''
    syncLockTimers()
    updateStats('')
  }
  await loadTree()
  await loadKb()
}

function collectDirs(nodes: DocNode[]): string[] {
  const result: string[] = []
  const walk = (list: DocNode[]) => {
    list.forEach((node) => {
      if (node.type === 'dir') {
        result.push(node.path)
        walk(node.children || [])
      }
    })
  }
  walk(nodes)
  return result
}

async function onTreeAction(payload: { action: string; node: DocNode }) {
  const { action, node } = payload
  if (action === 'new-doc') return createDoc(node.path)
  if (action === 'new-dir') return createDir(node.path)
  if (action === 'rename') return renameNode(node)
  if (action === 'move') return moveNode(node)
  if (action === 'delete') return deleteNode(node)
  if (action === 'download') {
    window.open(docApi.downloadUrl(kbSlug.value, node.path), '_blank')
    return
  }
  if (action === 'share') openSharePanel(node.path)
}

function toggleCollapseAll() {
  treeExpandMode.value = treeExpandMode.value === 'collapsed' ? 'expanded' : 'collapsed'
}

/* ------------------------------------------------------------------ 多选 / 批量删除 */

/** 面板头部那个勾选开关：进入或退出多选模式 */
function toggleSelectMode() {
  selectMode.value = !selectMode.value
  checkedPaths.value = new Set()
}

/**
 * 勾选 / 取消勾选某一项。
 *
 * <p>勾父目录连带勾全部子孙，取消父目录连带取消全部子孙 —— 这是所有文件树的
 * 一致行为（VS Code、Finder、GitHub 都是）。只勾中自己、不动子孙的话，
 * 用户看到「父目录勾上了」会以为整个目录都在选区里，删的时候才发现只剩一篇。</p>
 */
function onTreeCheck(payload: { path: string; checked: boolean; node: DocNode }) {
  const next = new Set(checkedPaths.value)
  const affected = [payload.path]
  // 先收集全部子孙，再统一增删：边遍历边改集合会让递归判断失效
  const walk = (nodes: DocNode[]) => {
    for (const n of nodes) {
      affected.push(n.path)
      if (n.children?.length) walk(n.children)
    }
  }
  if (payload.node.children?.length) walk(payload.node.children)
  if (payload.checked) {
    affected.forEach((p) => next.add(p))
  } else {
    affected.forEach((p) => next.delete(p))
  }
  checkedPaths.value = next
}

/**
 * 全选 / 取消全选。
 *
 * <p>用未过滤的 {@link tree} 而不是 {@link visibleTree}：后者被关键字裁剪过，
 * 搜索状态下「全选」会漏掉一批，而用户以为选的是全部。</p>
 *
 * <p>折叠状态不参与判断：它只影响渲染，勾选集合本身与折叠无关。折叠着的目录
 * 照样进选区 —— 这也正是半选标记要存在的原因。</p>
 */
function toggleSelectAll() {
  const all: string[] = []
  const walk = (nodes: DocNode[]) => {
    for (const n of nodes) {
      all.push(n.path)
      if (n.children?.length) walk(n.children)
    }
  }
  walk(tree.value)
  const allOn = all.length > 0 && all.every((p) => checkedPaths.value.has(p))
  const next = new Set(checkedPaths.value)
  if (allOn) all.forEach((p) => next.delete(p))
  else all.forEach((p) => next.add(p))
  checkedPaths.value = next
}

/** 退出多选模式（删除完成后调用，避免选区指向已不存在的路径） */
function exitSelectMode() {
  selectMode.value = false
  checkedPaths.value = new Set()
}

/**
 * 批量删除。二次确认放在这里，且把后果说清楚。
 *
 * <p>「确定要删除 12 项吗」不够：勾选里可能有目录，而一个目录底下是几十篇。
 * 所以这里数出真实的文件总量，写「将删除 47 个文件（含 3 个目录）」——
 * 用户点下确定前必须知道这个数。</p>
 */
async function batchDelete() {
  const picked = Array.from(checkedPaths.value)
  if (picked.length === 0) {
    ElMessage.warning('先勾选要删除的文件或目录')
    return
  }
  // 只数「文档与图片」，目录单独计：把目录也数成文件会让数字虚高
  let files = 0
  let dirs = 0
  const walk = (nodes: DocNode[]) => {
    for (const n of nodes) {
      if (!checkedPaths.value.has(n.path)) continue
      if (n.type === 'dir') {
        dirs++
        if (n.children?.length) walk(n.children)
      } else {
        files++
      }
    }
  }
  walk(tree.value)
  const detail = dirs > 0 ? `（含 ${dirs} 个目录）` : ''
  try {
    await ElMessageBox.confirm(
      `将删除 ${files} 个文件${detail}，删除后无法恢复。`,
      '批量删除',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    const removed = await docApi.batchRemove(kbSlug.value, picked)
    ElMessage.success(`已删除 ${removed} 项`)
    // 当前打开的那篇如果也在选区里，先清掉再重取目录：否则正文区还显示着已删除的内容，
    if (currentPath.value && checkedPaths.value.has(currentPath.value)) {
      currentPath.value = ''
    }
    exitSelectMode()
    await loadTree()
    await loadKb()
  } catch {
    /* 拦截器已提示 */
  }
}

/* ------------------------------------------------------------------ 拖拽移动 */
/** 拖到树的空白处＝移到根目录 */
const rootDropActive = ref(false)

/**
 * 树里拖完的落点处理。
 *
 * <p>与「移动到…」共用同一个接口，只是把「输入目标目录」换成了「拖到哪个目录上」。
 * 落点合法性（自己、子目录、同名冲突）在 {@code DocTreeNode} 与后端各挡一道，
 * 这里只管发起与收尾。</p>
 */
async function onTreeMove(payload: { path: string; targetDir: string }) {
  const { path, targetDir } = payload
  if (!path) return
  const result = await docApi.move(kbSlug.value, { path, targetDir })
  if (result.path === path) return
  ElMessage.success('已移动')
  await loadTree()
  // 被拖的正是当前打开的那篇：路径变了，路由与锁都得跟着走，否则下次保存会写回老位置
  if (currentPath.value === path) {
    currentPath.value = result.path
    void syncRoutePath(result.path)
  } else if (currentPath.value.startsWith(`${path}/`)) {
    currentPath.value = result.path + currentPath.value.slice(path.length)
    void syncRoutePath(currentPath.value)
  }
}

/**
 * 同目录内排序：把被拖的项排到锚点行的前/后。
 *
 * <p>跨目录的拖拽走 {@code onTreeMove}（落点是目录行），这里只处理同目录的相对位置。</p>
 */
async function onTreeReorder(payload: { path: string; targetPath: string; position: 'before' | 'after' }) {
  const { path, targetPath, position } = payload
  if (!path || !targetPath) return
  await docApi.reorder(kbSlug.value, { path, targetPath, position })
  await loadTree()
}

function onRootDragOver(event: DragEvent) {
  // 只接树内部拖出来的节点：外部文件拖进左栏不该被当成「移到根目录」
  if (!kbCan('DOC_MOVE') || !draggingPath.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  rootDropActive.value = true
}

function onRootDragLeave(event: DragEvent) {
  // 容器里全是行，指针在行之间移动也会触发 dragleave，不排掉高亮就会闪
  const next = event.relatedTarget as Node | null
  if (next && (event.currentTarget as HTMLElement).contains(next)) return
  rootDropActive.value = false
}

function onRootDrop(event: DragEvent) {
  rootDropActive.value = false
  const path = draggingPath.value
  if (!kbCan('DOC_MOVE') || !path) return
  event.preventDefault()
  draggingPath.value = ''
  void onTreeMove({ path, targetDir: '' })
}

/**
 * 导入落点：跟在当前打开的文档走，它在哪个目录就导到哪个目录。
 */
const importBaseDir = () =>
  currentPath.value.includes('/')
    ? currentPath.value.slice(0, currentPath.value.lastIndexOf('/'))
    : ''

/* ------------------------------------------------------------------ 左栏头部动作条 */

/**
 * 头部动作按钮的声明式清单。
 *
 * <p>以前这些按钮是直接写死在模板里的，好坏都直白；但「放不下就收进『更多』」要求
 * 同一批按钮<b>渲染两遍</b>（行内一遍、量宽镜像一遍），写死就会出现两份必然走样的副本。
 * 收成数据后，行内与镜像共用同一个 {@code v-for}，宽度天然一致。</p>
 *
 * <p>{@code kind} 决定行内形态：{@code icon} 是无底色的方形图标钮（实测 28px，窄屏 34px），
 * {@code tool} 是带底色的小按钮（实测 32px）。两者宽度不同，镜像必须按真实形态渲染，
 * 否则量出来的可用项数会偏。</p>
 */
interface HeadAction {
  key: string
  kind: 'icon' | 'tool'
  icon: string
  /** 图标尺寸：图标钮 15、工具钮 14（CSS 里工具钮会再压到 13） */
  size?: number
  /** 溢出菜单里的文字 */
  label: string
  /** 行内悬停提示，不写就退回 label */
  title?: string
  variant?: 'primary' | 'danger'
  /** 激活态（多选开关），菜单里会打一个勾 */
  active?: boolean
  disabled?: boolean
  /** 转圈（刷新中） */
  spin?: boolean
  run?: () => void
}

const headActions = computed<HeadAction[]>(() => {
  const list: HeadAction[] = [
    {
      key: 'refresh',
      kind: 'icon',
      icon: 'refresh',
      size: 15,
      label: '刷新目录',
      title: '刷新目录（清缓存后重扫磁盘）',
      disabled: treeRefreshing.value,
      spin: treeRefreshing.value,
      run: () => void refreshTree(),
    },
    {
      key: 'select',
      kind: 'icon',
      icon: 'checkbox',
      size: 15,
      label: selectMode.value ? '退出多选' : '多选',
      title: selectMode.value ? '退出多选' : '多选（批量删除）',
      active: selectMode.value,
      run: toggleSelectMode,
    },
    {
      key: 'collapse',
      kind: 'icon',
      icon: treeExpandMode.value === 'collapsed' ? 'chevron-right' : 'chevron-down',
      size: 15,
      label: treeExpandMode.value === 'collapsed' ? '展开全部' : '折叠全部',
      run: toggleCollapseAll,
    },
  ]
  // 多选模式下的批量动作：只在多选时出现，与三个写操作同一行
  if (selectMode.value) {
    list.push(
      { key: 'select-all', kind: 'tool', icon: 'checklist', label: '全选', run: toggleSelectAll },
      {
        key: 'delete-selected',
        kind: 'tool',
        icon: 'trash',
        label: '删除所选',
        variant: 'danger',
        run: () => void batchDelete(),
      },
    )
  }
  if (canWriteKb.value) {
    list.push(
      {
        key: 'new-doc',
        kind: 'tool',
        icon: 'plus',
        label: '新建文档',
        variant: 'primary',
        run: () => void createDoc(''),
      },
      { key: 'new-dir', kind: 'tool', icon: 'folder', label: '新建目录', run: () => void createDir('') },
      {
        /*
         * 导入：一次点击直接开系统选择器，不套下拉。
         *
         * <p>原先这里有两条（「选择文件 / 压缩包」与「选择目录」），因为那是两个不同的系统选择器，
         * 技术上只能分两个入口。但多一层下拉意味着每次导入都要多点一下，而「选整个目录」这条
         * 完全可以由压缩包覆盖（把文件夹打成 zip 再导入，目录结构照样还原）——
         * 为一条低频路径让高频路径多一跳，不划算。</p>
         */
        key: 'import',
        kind: 'tool',
        icon: 'upload',
        label: '导入',
        title: '导入文档、图片或压缩包',
        run: () => importInput.value?.click(),
      },
    )
  }
  return list
})

/**
 * 与 CSS 里 .md-ws__side-acts 的 gap 严格一致，对不上就会差几个像素。
 *
 * <p>「更多」按钮的宽度不在这里写死：窄屏（≤900px）图标钮会从 28px 长到 34px，
 * 写死就会少预留 6px，那一行右端会被裁掉一截。镜像里连「更多」一起渲染，
 * 由 {@link useOverflowRow} 量出来。</p>
 */
const HEAD_ACTS_GAP = 6

const sideActsRef = ref<HTMLElement | null>(null)
const sideActsMirrorRef = ref<HTMLElement | null>(null)

const { visibleCount: headVisibleCount, overflowing: headOverflowing } = useOverflowRow({
  rowRef: sideActsRef,
  mirrorRef: sideActsMirrorRef,
  count: () => headActions.value.length,
  gap: HEAD_ACTS_GAP,
})

/** 行内真正渲染的那几项 */
const headRowActions = computed(() => headActions.value.slice(0, headVisibleCount.value))
/** 收进「更多」的项 */
const headMoreActions = computed(() => headActions.value.slice(headVisibleCount.value))

/**
 * 溢出菜单的条目。
 *
 * <p>以前这里还要把「导入」摊成「选择文件 / 选择目录」两条（行内是下拉）。导入改成一次点击
 * 直接开选择器之后，所有动作都是同一种形状，这里就退化成一对一映射。</p>
 */
const headMoreItems = computed(() =>
  headMoreActions.value.map((action) => ({
    key: action.key,
    icon: action.icon,
    label: action.label,
    active: !!action.active,
    // 行内被禁用的（刷新进行中），菜单里也要禁用 —— 否则「更多」成了绕过禁用态的后门
    disabled: !!action.disabled,
    run: action.run,
  }))
)

function onMoreCommand(key: string) {
  headMoreItems.value.find((item) => item.key === key)?.run?.()
}

/** 行内按钮的 class：图标钮 / 工具钮，外加激活态与语义色 */
function headActionClass(action: HeadAction) {
  return [
    action.kind === 'icon' ? 'md-ws__icon-btn' : 'md-ws__tool',
    action.active ? 'is-on' : '',
    action.variant ? `md-ws__tool--${action.variant}` : '',
  ]
}

/**
 * 每个文件在知识库内的相对路径。
 *
 * <p>现在只剩「选文件」一个入口，而它给出的 {@code webkitRelativePath} 恒为空串 ——
 * 所以这个函数实际上总是返回空串，导入按文件名平铺到当前目录。</p>
 *
 * <p>仍然保留并照旧传给接口，而不是直接删掉：{@code paths} 是后端 {@code subDirOf} 的输入，
 * 留着它，将来若要恢复「选整个目录导入」（需要另起一个 {@code webkitdirectory} 的 input），
 * 接口这一侧不用再动。</p>
 */
function relativeOf(file: File) {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || ''
}

/**
 * 选择器的 {@code accept}：Markdown / 图片 / 压缩包。
 *
 * <p>与后端白名单对齐（{@code DOC_EXTENSIONS} / {@code IMAGE_EXTENSIONS} / zip）——
 * 多列一种在这里，用户选了却被服务端跳过，比一开始就选不到更让人困惑。</p>
 */
const IMPORT_ACCEPT = '.md,.markdown,.zip,.png,.jpg,.jpeg,.gif,.webp,.svg,.avif,.bmp,.ico'

/** 前端先筛一遍再传，规则与上面的 accept、以及后端白名单保持一致 */
const IMPORTABLE_FILE = /\.(md|markdown|zip|png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i

async function onImportChange(event: Event) {
  const input = event.target as HTMLInputElement
  const picked = Array.from(input.files || [])
  if (picked.length === 0) return
  /*
   * 先筛再传：多选时用户很容易顺手带进别的文件，后端拿到只会逐条跳过，
   * 白占带宽，还容易把请求顶过服务端的体积闸门换来一个 413。
   */
  const files = picked.filter((file) => IMPORTABLE_FILE.test(file.name))
  const ignored = picked.length - files.length
  if (files.length === 0) {
    input.value = ''
    ElMessage.warning('所选内容里没有可导入的文档、图片或压缩包')
    return
  }
  const baseDir = importBaseDir()
  try {
    const result = await docApi.import(kbSlug.value, baseDir, files, relativeOf)
    ElMessage.success(`导入完成：成功 ${result.imported}，跳过 ${result.skipped}，失败 ${result.failed}`)
    if (result.messages?.length) {
      ElMessageBox.alert(result.messages.join('\n'), '导入明细', { confirmButtonText: '知道了' })
    }
    if (ignored > 0) ElMessage.info(`已忽略 ${ignored} 个不支持的文件`)
  } finally {
    input.value = ''
  }
  await loadTree()
  await loadKb()
}

/* ------------------------------------------------------------------ 顶部动作 */
async function copyText(text: string, tip: string) {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(tip)
  } catch {
    ElMessageBox.alert(text, tip, { confirmButtonText: '知道了' })
  }
}

/* ------------------------------------------------------------------ 分享面板 */
const shareVisible = ref(false)
/** 面板当前的目标文档：工作区只分享单篇，整库分享在列表页那一行上（规范 §2.4 同一入口） */
const sharePath = ref('')
const shareTitle = computed(() => sharePath.value.split('/').pop() || '')

function openSharePanel(path?: string) {
  const target = path ?? currentPath.value
  if (!target) {
    ElMessage.warning('请先选择要分享的文档')
    return
  }
  sharePath.value = target
  shareVisible.value = true
}

function downloadCurrent() {
  if (!currentPath.value) return
  window.open(docApi.downloadUrl(kbSlug.value, currentPath.value), '_blank')
}

function openPortal() {
  window.open(appHref(portalKbUrl(org.value, kbSlug.value)), '_blank')
}

function onExportCommand(command: string) {
  if (command === 'markdown') downloadCurrent()
  else if (command === 'copy') void copyText(content.value, '正文已复制到剪贴板')
}

/**
 * 手机顶栏「更多」里的一堆动作。
 *
 * <p>与桌面那排按钮走同一批函数，只是换了个入口：不复制逻辑，也就不会出现
 * 「菜单里的导出和工具条上的导出行为不一样」。</p>
 */
function onMobileMore(command: string) {
  if (command === 'settings') openSettings()
  else if (command === 'share') openSharePanel()
  else if (command === 'preview') openPortal()
  else if (command === 'pull') openPullDialog()
  else if (command === 'commit') openCommitDialog()
  else onExportCommand(command)
}

function backToTop() {
  previewHost()?.scrollTo({ top: 0, behavior: 'smooth' })
  const scroller = editorRef.value?.querySelector<HTMLElement>('.CodeMirror-scroll')
  scroller?.scrollTo({ top: 0, behavior: 'smooth' })
}

function backToList() {
  router.push({ name: 'kbs', params: { org: org.value } })
}

/* ------------------------------------------------------------------ 云端库同步 */
/** 只有云端库才显示拉取 / 推送：本地库没有远端，摆出来纯是噪音 */
const isCloudKb = computed(() => kb.value?.sourceType === 'git')
const gitStatus = ref<GitStatusVO | null>(null)
const gitBusy = ref(false)
/** 提交推送面板：动作本身在面板里，这里只持有开关与它要用的状态 */
const commitVisible = ref(false)
/** 拉取方式选择面板：动作在面板里，这里只持有开关 */
const pullVisible = ref(false)

/* ---------------------------------------------------------------- 库设置面板 */
const settingsVisible = ref(false)

/* ---------------------------------------------------------------- 图片预览 */
/** 当前预览的库内图片；非 null 时编辑区让位给预览面板 */
const previewAsset = ref<DocNode | null>(null)

/**
 * 目录树点选：文档照旧打开，图片改成预览。
 *
 * <p>图片节点不能走 openDoc —— 它不是 markdown，{@code listDocPaths} 里根本没有它，
 * 真去读只会拿到 404。</p>
 */
function onTreeSelect(item: DocNode) {
  if (item.type === 'doc') {
    previewAsset.value = null
    void openDoc(item.path)
    return
  }
  if (item.type === 'image') {
    previewAsset.value = item
  }
}

/**
 * 后台的资源端点与门户同形，只是前缀挂在 /api/console 下。
 *
 * <p>交给 {@code kbApi.assetPrefix} 而不是自己拼字符串：这段前缀里含后端 context-path
 * （{@code /minidocs}），漏掉它浏览器就会去请求上下文之外的 {@code /api/console/...}，
 * 被 Nginx 的 SPA 兜底接住、回一份 index.html —— 目录树里点开的图片于是永远裂着。</p>
 */
const assetPrefix = computed(() => kbApi.assetPrefix(kbSlug.value))
/** 打开时顺带把文档树与库信息重取一次：隐藏规则一改，左栏与计数都会变 */
async function onSettingsSaved(payload: { kb?: KbVO }) {
  if (payload.kb) kb.value = payload.kb
  await loadTree()
  await loadKb()
}
function openSettings() {
  settingsVisible.value = true
}

/**
 * 后台克隆进行中。
 *
 * <p>建云端库时克隆已改成异步（后端提交事务后才拉代码），所以进到工作区可能什么都还没有 ——
 * 这时必须让用户看见「正在拉取」而不是「未就绪」，否则他会以为功能坏了，并去点「拉取」，
 * 而那时克隆还在跑，重复触发只会互相踩。</p>
 *
 * <p>判据是 {@code lastSyncOk == null}：后端只在「已排队 / 进行中」时把它留空，
 * 成功或失败都会写成 true / false。</p>
 */
const cloning = computed(() => !!kb.value?.git && kb.value.git.lastSyncOk === null
  && !!kb.value.git.lastSyncStatus)

/** 状态胶囊：把「有改动 / 落后 / 领先」合成一句话，一眼看出该点哪个按钮 */
const gitStateText = computed(() => {
  if (cloning.value) return '正在同步内容…'
  if (cloningFailed.value) return '同步失败'
  const status = gitStatus.value
  // 「读取中」与「未就绪」必须分开：状态现在是异步补的，两者混用会让用户
  // 在结果到达前就以为这个库没有远端，然后去检查绑定、去看文档
  if (!status) return '读取中…'
  if (!status.repository) return '未就绪'
  const parts: string[] = []
  if (status.changedCount) parts.push(`${status.changedCount} 处改动`)
  if (status.behind) parts.push(`落后 ${status.behind}`)
  if (status.ahead) parts.push(`领先 ${status.ahead}`)
  return parts.length ? parts.join(' · ') : '已同步'
})

const cloningFailed = computed(() => kb.value?.git?.lastSyncOk === false)

const gitStateTitle = computed(() => {
  const git = kb.value?.git
  const status = gitStatus.value
  if (cloningFailed.value) {
    return git?.lastSyncStatus || '同步失败，可在下方「拉取」重试'
  }
  return [
    git?.branch ? `分支 ${git.branch}` : '',
    git?.url || '',
    status?.headCommit ? `HEAD ${status.headCommit}` : '',
    git?.lastSyncAt ? `上次同步 ${git.lastSyncAt}` : '尚未同步过',
    git?.lastSyncStatus || ''
  ].filter(Boolean).join(' · ')
})

async function loadGitStatus() {
  if (!isCloudKb.value) {
    gitStatus.value = null
    return
  }
  try {
    gitStatus.value = await kbApi.gitStatus(kbSlug.value)
  } catch {
    /* 状态拿不到只是少一个提示，不影响读写文档 */
    gitStatus.value = null
  }
}

/**
 * 非阻塞地补一次工作副本状态。
 *
 * <p>git 状态是纯本地扫描（{@code git status} 把工作区跟索引逐个比对），
 * 实测 189 篇的库要 260ms、冷缓存能到 4s。它只驱动顶栏那颗胶囊
 * （「有 N 处改动 / 落后 M 个提交」），却曾被 await 在首屏 loading 里 ——
 * 于是目录树、编辑器、首篇文档全在等它，而它一慢整个工作区就打不开。
 *
 * <p>改成不 await：胶囊晚几百毫秒出现毫无影响，工作区先可用才是要紧的。
 * 顺带把请求挪到首屏渲染之后发出，避免与 loadTree / openDoc 抢带宽。</p>
 */
function refreshGitStatusSoon() {
  if (!isCloudKb.value) return
  void loadGitStatus()
}

/**
 * 轮询后台克隆进度，直到落终态。
 *
 * <p>只在「进行中」时启动：克隆是一次性的事件，不是需要盯着的实时状态，
 * 终态之后继续轮询就是纯浪费（而且会把接口日志刷满）。</p>
 *
 * <p>间隔 3s、上限 5 分钟：JGit 侧超时是 120s，留出余量足够覆盖慢仓库与重试；
 * 超时后停止并提示，不再无限轮询下去。</p>
 */
const CLONE_POLL_MS = 3000
const CLONE_POLL_LIMIT = 100
let clonePollTimer: number | undefined
let clonePollTicks = 0

function stopClonePolling() {
  if (clonePollTimer !== undefined) {
    window.clearTimeout(clonePollTimer)
    clonePollTimer = undefined
  }
  clonePollTicks = 0
}

function startClonePolling() {
  stopClonePolling()
  if (!cloning.value) return
  clonePollTimer = window.setTimeout(async () => {
    clonePollTimer = undefined
    clonePollTicks++
    await loadKb()
    // 这里刻意不再拉 git 状态：克隆进度由 kb.git.lastSyncOk 驱动（cloning 由它算出），
    // 而 status() 是本地全量扫描，每 3s 扫一遍 189 个文件纯属浪费。
    // 轮询到终态后由下面的分支补一次即可。
    if (cloning.value && clonePollTicks < CLONE_POLL_LIMIT) {
      startClonePolling()
    } else if (cloning.value) {
      ElMessage.warning('同步耗时较长，已停止自动刷新，请手动刷新页面查看结果')
    } else if (cloningFailed.value) {
      ElMessage.error(kb.value?.git?.lastSyncStatus || '内容同步失败，可在下方「拉取」重试')
    } else {
      ElMessage.success('内容同步完成')
      // 终态这一次才补 git 状态：之前每轮都拉是纯浪费，此刻才是真有结果可读的时候
      refreshGitStatusSoon()
    }
  }, CLONE_POLL_MS)
}

// 状态从「进行中」翻到终态的那一刻起轮询；反向（重试后再次排队）同样要接上
watch(cloning, (now, before) => {
  if (now) {
    startClonePolling()
  } else if (before) {
    stopClonePolling()
  }
}, { immediate: true })

/**
 * 「拉取」只负责开面板，真正的拉取在 {@link GitPullDialog} 选完方式之后。
 *
 * <p>为什么不直接拉：工作区有未提交改动时，后端会拒绝（本地脏）。而作者此刻有两条路 ——
 * 先提交，或者丢掉改动直接更新。这两条后果完全不同，藏在一个 tooltip 里说不清，
 * 所以摆成一次显式选择。</p>
 */
function openPullDialog() {
  pullVisible.value = true
}

/**
 * 按面板选的方式拉取。
 *
 * @param force true = 丢弃本地未提交改动（hard reset）后再拉。走的是不可逆路径，
 *   面板里已经把会丢哪些文件列出来，这里不再二次确认 —— 一次动作对应一次确认，
 *   连着弹两次「你确定吗」只会让人机械地点掉。
 */
async function doPull(force: boolean) {
  pullVisible.value = false
  gitBusy.value = true
  try {
    const result = await kbApi.gitPull(kbSlug.value, force)
    ElMessage.success(result.message)
    // 拉进来的提交可能新增 / 改写了正文：目录与当前文档都得重取，否则看到的还是旧内容
    await loadKb()
    await loadTree()
    if (currentPath.value && !dirty.value) await openDoc(currentPath.value, true, true)
    else if (currentPath.value) ElMessage.warning('当前文档有未保存的修改，没有自动重载，请自行确认内容')
  } catch {
    /* 拦截器已提示（本地脏 / 冲突 / 认证失败） */
  } finally {
    await loadGitStatus()
    gitBusy.value = false
  }
}

/**
 * 「提交推送」只负责开面板，提交动作在 {@link GitCommitDialog} 里。
 *
 * <p>用户点它时最想知道的不是「成没成功」，而是「会提交哪些文件」——
 * 这个信息只有面板里有，所以这里不再直接打接口。</p>
 */
function openCommitDialog() {
  commitVisible.value = true
}

/** 面板提交成功后回到工作区：正文可能被这次推送带走了新提交，目录与计数都要重取 */
async function onCommitted() {
  await loadKb()
  await loadTree()
  await loadGitStatus()
}

/* ------------------------------------------------------------------ 面板宽度拖拽 */
/** 宽度下限：再窄就装不下「序号 + 一级标题」，也就不值得常驻了 */
const PANEL_MIN_W = 220
/** 上限跟着视口走：大纲是配角，不该把正文挤没 */
const panelMaxWidth = () => Math.min(560, Math.max(PANEL_MIN_W, window.innerWidth - 720))

/**
 * 拖动面板的一条竖边调宽。
 *
 * <p>三处面板共用这一套手法，差别只在把手贴哪条边、以及往哪边拖算变宽：
 * 左侧文档目录的把手在右沿（往右拖＝变宽），右栏大纲与 bytemd 自带大纲的把手在左沿
 * （往左拖＝变宽）。松手落盘。宽度只在拖过之后才由内联样式接管，没拖过时仍归样式表管，
 * 各档响应式断点照常生效。</p>
 *
 * @param edge 把手所在的边：{@code 'right'} 表示面板居左、往右拖变宽；{@code 'left'} 反之
 */
function createColumnResizer(
  panel: () => HTMLElement | null,
  options: { min: number; storageKey: string; edge?: 'left' | 'right' }
) {
  const width = ref(0)
  let startX = 0
  let startWidth = 0

  const clamp = (value: number) => Math.round(Math.min(panelMaxWidth(), Math.max(options.min, value)))

  function stop() {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    document.body.classList.remove('is-col-resizing')
  }

  function onMove(event: MouseEvent) {
    // 把手在右沿＝面板居左，指针往右拖变宽（起点加到当前）；把手在左沿则反过来减
    const delta = event.clientX - startX
    width.value = clamp(startWidth + (options.edge === 'right' ? delta : -delta))
  }

  function onUp() {
    stop()
    localStorage.setItem(options.storageKey, String(width.value))
  }

  function start(event: MouseEvent) {
    event.preventDefault()
    startX = event.clientX
    // 从实际渲染宽度起算，这样「样式表给的默认宽度」也能被无缝接管
    startWidth = panel()?.offsetWidth || width.value || options.min
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    document.body.classList.add('is-col-resizing')
  }

  return {
    width,
    start,
    stop,
    /** 从本地偏好里恢复上次拖出来的宽度 */
    restore() {
      const saved = Number(localStorage.getItem(options.storageKey))
      if (saved > 0) width.value = clamp(saved)
    },
    /** 视口变了要重新夹一次：拖过之后内联宽度会盖掉媒体查询给的上限 */
    reflow() {
      if (width.value) width.value = clamp(width.value)
    }
  }
}

/** 工作区左栏：文档目录 */
const sidePanelRef = ref<HTMLElement | null>(null)
const sideResizer = createColumnResizer(() => sidePanelRef.value, {
  min: PANEL_MIN_W,
  storageKey: 'minidocs.ws.sideWidth',
  edge: 'right'
})
const sideWidth = sideResizer.width

const tocPanelRef = ref<HTMLElement | null>(null)
/** 工作区右栏大纲 */
const tocResizer = createColumnResizer(() => tocPanelRef.value, {
  min: PANEL_MIN_W,
  storageKey: 'minidocs.ws.tocWidth'
})
const tocWidth = tocResizer.width
/**
 * bytemd 自带的大纲侧栏（编辑态）。
 *
 * <p>宽度没法从外部塞给它，只能下一条 CSS 变量；把手也不是它的子节点，是盖在左沿上的一层。</p>
 */
const bytemdTocResizer = createColumnResizer(
  () => editorRef.value?.querySelector<HTMLElement>('.bytemd-sidebar') || null,
  { min: PANEL_MIN_W, storageKey: 'minidocs.ws.bytemdTocWidth' }
)
const bytemdTocWidth = bytemdTocResizer.width
/** 拖过才下发变量，没拖过仍用样式表里的默认宽度 */
const editorStyle = computed(() =>
  bytemdTocWidth.value ? { '--md-bytemd-toc-w': `${bytemdTocWidth.value}px` } : undefined
)

function onWindowResize() {
  sideResizer.reflow()
  tocResizer.reflow()
  bytemdTocResizer.reflow()
}

/* ------------------------------------------------------------------ 生命周期 */
function onKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    // 预览模式没有保存入口、也不持锁：拦下浏览器保存页即可，别再弹一句「正在获取编辑锁…」
    if (paneMode.value === 'edit') void save()
  }
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  // 刷新前把阅读位置落盘：防抖计时器多半等不到，这一下是最后一次机会
  flushWsMemo()
  // 页面要没了就先还锁：不还得让人干等 TTL
  if (haveLock.value) void releaseLock(true)
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}

/**
 * 只读态与编辑器之间的唯一连线。
 *
 * <p>@bytemd/vue-next 没有 readOnly 属性，只能在实例上改选项，因此「什么时候该改」必须有一个
 * 说得清的地方：跟着 {@code readOnly} 与 {@code currentPath} 走 —— 前者覆盖锁换手与权限变化，
 * 后者覆盖编辑器刚被创建出来的那一瞬（那时 {@code readOnly} 的值可能根本没变过）。</p>
 */
watch(
  [readOnly, currentPath],
  () => {
    void nextTick(() => setEditorReadOnly(readOnly.value))
  },
  { immediate: true }
)

onMounted(async () => {
  loading.value = true
  try {
    await loadKb()
    await loadTree()
    await nextTick()
    const requested = (route.query.path as string) || ''
    const first = flatDocs.value[0]
    const target = requested && flatDocs.value.some((doc) => doc.path === requested) ? requested : first?.path || ''
    if (target) await openDoc(target)
  } finally {
    loading.value = false
  }
  // 工作区已可用之后再补 git 状态：胶囊是次要信息，不该拖住首屏（该接口本地扫描要 260ms~4s）
  refreshGitStatusSoon()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
  // beforeunload 在手机 / 部分浏览器的返回手势下不一定来，pagehide 兜一层
  window.addEventListener('pagehide', flushWsMemo)
  window.addEventListener('resize', onWindowResize)
  sideResizer.restore()
  tocResizer.restore()
  bytemdTocResizer.restore()
})

watch(
  () => route.query.path,
  (value) => {
    const path = (value as string) || ''
    if (path && path !== currentPath.value) void openDoc(path)
  }
)

onBeforeUnmount(() => {
  alive = false
  stopClonePolling()
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('pagehide', flushWsMemo)
  window.removeEventListener('resize', onWindowResize)
  sideResizer.stop()
  tocResizer.stop()
  bytemdTocResizer.stop()
  window.clearTimeout(autoSaveTimer)
  window.clearTimeout(outlineTimer)
  window.clearTimeout(spyTimer)
  window.clearTimeout(readyTimer)
  window.clearTimeout(wsSaveTimer)
  cancelWsRestore()
  flushWsMemo()
  unbindPreviewHost()
  // 路由切走也要还锁，否则同事得干等 TTL；组件已卸载，发出去就不管结果了
  void releaseLock(true)
})
</script>

<template>
  <div v-loading="loading" class="md-ws">
    <!-- 顶部操作区 -->
    <header class="md-ws__top">
      <!--
        手机上的返回键。桌面端它排在右侧动作区里（与设置 / 分享同类），
        手机整条动作区收进了「⋯」，导航要留在最左 —— 那是它在移动端的固定位置。
      -->
      <button
        type="button"
        class="md-ws__back md-ws__back--mobile"
        title="返回知识库列表"
        aria-label="返回知识库列表"
        @click="backToList"
      >
        <MdIcon name="back" :size="16" />
      </button>
      <div class="md-ws__identity">
        <span class="md-ws__logo"><KbGlyph :size="19" /></span>
        <div class="md-ws__identity-text">
          <div class="md-ws__name">
            <span class="md-ws__name-text">{{ kb?.name || '知识库' }}</span>
            <!--
              手机上的状态点：三枚胶囊（登录范围 / 可写 / 发布态）在 390px 里排不下，
              合并成一颗带色点的胶囊，点开看三条详情。桌面仍是三枚并排 —— 那边一眼看全。
            -->
            <el-popover
              placement="bottom-start"
              :width="252"
              trigger="click"
              popper-class="md-ws-status-pop"
            >
              <template #reference>
                <button
                  type="button"
                  class="md-ws__status-dot"
                  :class="`is-${kb?.shareStatus || 'unpublished'}`"
                  :title="publishStatusHint(kb?.shareStatus)"
                >
                  <i aria-hidden="true" />
                  <span>{{ mobileStatusText }}</span>
                </button>
              </template>
              <div class="md-ws-status-pop__head">这个库的权限与发布状态</div>
              <div class="md-ws-status-pop__row">
                <span>登录范围</span><strong>{{ visibilityText }}</strong>
              </div>
              <div class="md-ws-status-pop__row">
                <span>可写</span><strong>{{ maintainScopeLabel(kb?.maintainScope) }}</strong>
              </div>
              <div class="md-ws-status-pop__row">
                <span>发布态</span><strong>{{ publishStatusLabel(kb?.shareStatus) }}</strong>
              </div>
            </el-popover>
            <span class="md-ad-chip" :class="visibilityChipClass(kb?.visibility)" :title="visibilityHint(kb?.visibility)">
              {{ visibilityText }}
            </span>
            <!-- 两条轴并排放：只看到「本组织」的人容易以为「能看到就能改」 -->
            <span class="md-ad-chip md-ad-chip--private" :title="maintainScopeHint(kb?.maintainScope)">
              可写：{{ maintainScopeLabel(kb?.maintainScope) }}
            </span>
            <!--
              发布态与上面两条轴正交，所以单列一颗而不是并进「可写」里：
              在工作区里改文档的人经常同时是那个要决定「要不要对外发布」的人，
              让他不用切回列表页就知道这个库目前门户上是什么状态。
            -->
            <span
              class="md-ad-chip"
              :class="publishStatusChipClass(kb?.shareStatus)"
              :title="publishStatusHint(kb?.shareStatus)"
            >{{ publishStatusLabel(kb?.shareStatus) }}</span>
            <span v-if="isCloudKb" class="md-ad-chip md-ad-chip--cloud" :title="kb?.git?.url || '云端知识库'">
              云端
            </span>
          </div>
          <div class="md-ws__sub">
            {{ kb?.docCount ?? 0 }} 篇文档 · 更新于 {{ kb?.updatedText || formatDate(kb?.updatedAt) }}
          </div>
        </div>
      </div>

      <span class="md-spacer" />

      <div class="md-ws__actions">
        <!--
          工具条的配色分三类，不是八个按钮八种颜色：

          1. 主操作 —— 保存（md-ws__btn--primary，实心主色）。一个工具条里只能有一个实心块，
             否则「最要紧的动作是哪个」这个问题就没有答案了。
          2. 状态胶囊 —— 「N 处改动」用琥珀、「已同步 / 读取中」用中性色。状态色与动作色必须
             分开：琥珀在别处是警示，在这里是「有未提交内容」，混用会让人以为出了故障。
          3. 功能入口 —— 设置 / 分享 / 拉取 / 提交推送 / 预览 / 导出，各给一个色相的**极淡底**
             （该色相 8%）+ 实色图标。底色只做身份识别，不抢焦点；图标继承按钮文字色，
             所以暗色主题下图标跟着变浅，不存在深底压深色的问题。

          提交推送在云端库里是频次最高的写操作，给实心主色；保存只出现在编辑态，
          两者不同时在一个视图里争焦点。
        -->
        <button
          v-if="paneMode === 'edit'"
          type="button"
          class="md-ws__btn md-ws__btn--primary"
          :disabled="!currentPath || !haveLock || saving"
          :title="haveLock ? '保存当前文档（Ctrl / ⌘ + S）' : lockText"
          @click="() => save()"
        >
          <MdIcon :name="saving ? 'refresh' : 'check'" :size="14" :class="{ 'is-spin': saving }" />
          {{ saving ? '保存中' : '保存' }}
        </button>

        <span
          v-if="currentPath && saveStateText"
          class="md-ws__save-state"
          :class="{ 'is-dirty': dirty, 'is-busy': saving }"
        >
          <MdIcon
            :name="saving ? 'refresh' : dirty ? 'edit' : savedAuto ? 'clock' : 'check'"
            :size="13"
            :class="{ 'is-spin': saving }"
          />
          {{ saveStateText }}
        </span>

        <!--
          返回：放在右侧操作区而不是顶栏最左。左侧那一段是「库名 + 状态徽章」的
          身份区，把导航控件塞进去会打断它；而返回与设置 / 分享这些动作同属「对
          当前库的操作」，并排才读得出来。
        -->
        <button
          type="button"
          class="md-ws__back"
          title="返回知识库列表"
          aria-label="返回知识库列表"
          @click="backToList"
        >
          <MdIcon name="back" :size="14" />
          <span>返回</span>
        </button>

        <!--
          设置放在顶栏而不是左栏底部：它管的是「这个库是什么、哪些内容不给人看」，
          属于库级治理而不是文档级操作，和「分享」并排放在一起才说得通。
          v-if 用 kbCan 而不是常量 true——只读成员进来时按钮整个消失比灰着更好：
          那一栏可点的东西本来就都不能做。
        -->
        <button
          v-if="kbCan('KB_EDIT_META') || kbCan('KB_SET_VISIBILITY')"
          type="button"
          class="md-ws__btn md-ws__btn--indigo"
          title="知识库设置：基本信息与隐藏内容"
          @click="openSettings"
        >
          <MdIcon name="settings" :size="14" />
          设置
        </button>

        <button
          v-if="kbCan('SHARE_CREATE')"
          type="button"
          class="md-ws__btn md-ws__btn--violet"
          :disabled="!currentPath"
          @click="() => openSharePanel()"
        >
          <MdIcon name="share" :size="14" />
          分享
        </button>

        <!--
          云端库的同步动作与「保存」是两件事：保存写的是磁盘工作副本，这里才是与远程仓库的收发。
          所以胶囊和按钮跟在保存状态之后，用独立配色，避免被读成同一个保存流程的两步。
        -->
        <template v-if="isCloudKb">
          <span
            class="md-ws__git-state"
            :class="{ 'is-dirty': gitStatus && !gitStatus.clean }"
            :title="gitStateTitle"
          >
            <MdIcon name="branch" :size="13" />
            {{ gitStateText }}
          </span>
          <button
            v-if="canWriteKb"
            type="button"
            class="md-ws__btn md-ws__btn--teal"
            :disabled="gitBusy || cloning"
            :title="cloning
              ? '内容正在后台同步，完成后才能再次拉取'
              : '把线上仓库的最新内容同步过来；有未保存的改动时会先拒绝'"
            @click="openPullDialog"
          >
            <MdIcon name="cloud" :size="14" />
            拉取
          </button>
          <button
            v-if="canWriteKb"
            type="button"
            class="md-ws__btn md-ws__btn--primary"
            :disabled="gitBusy || cloning"
            title="查看本次改动的文件，填写说明后提交并上传"
            @click="openCommitDialog"
          >
            <MdIcon name="arrow-up" :size="14" />
            提交推送
          </button>
        </template>

        <button type="button" class="md-ws__btn md-ws__btn--sky" @click="openPortal">
          <MdIcon name="external" :size="14" />
          预览
        </button>

        <el-dropdown trigger="click" @command="onExportCommand">
          <button type="button" class="md-ws__btn md-ws__btn--green">
            <MdIcon name="download" :size="14" />
            导出
            <MdIcon name="chevron-down" :size="13" class="md-ws__btn-caret" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="markdown">
                <MdIcon name="download" :size="14" />下载原文
              </el-dropdown-item>
              <el-dropdown-item command="copy" divided>
                <MdIcon name="copy" :size="14" />复制正文
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <!--
          手机上的「更多」：桌面动作区在这一档整条收起，设置 / 分享 / 预览 / 导出 /
          云端同步都从这里进。保存留在外面 —— 它是编辑态唯一的主操作，不该藏进菜单。
        -->
        <el-dropdown
          trigger="click"
          placement="bottom-end"
          class="md-ws__more"
          @command="onMobileMore"
        >
          <button type="button" class="md-ws__icon-btn md-ws__icon-btn--lg" title="更多" aria-label="更多操作">
            <MdIcon name="more" :size="18" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                v-if="kbCan('KB_EDIT_META') || kbCan('KB_SET_VISIBILITY')"
                command="settings"
              >
                <MdIcon name="settings" :size="14" />知识库设置
              </el-dropdown-item>
              <el-dropdown-item v-if="kbCan('SHARE_CREATE')" command="share" :disabled="!currentPath">
                <MdIcon name="share" :size="14" />分享
              </el-dropdown-item>
              <el-dropdown-item command="preview">
                <MdIcon name="external" :size="14" />预览门户页
              </el-dropdown-item>
              <el-dropdown-item command="download" :disabled="!currentPath" divided>
                <MdIcon name="download" :size="14" />下载原文
              </el-dropdown-item>
              <el-dropdown-item command="copy" :disabled="!currentPath">
                <MdIcon name="copy" :size="14" />复制正文
              </el-dropdown-item>
              <template v-if="isCloudKb && canWriteKb">
                <el-dropdown-item command="pull" :disabled="gitBusy || cloning" divided>
                  <MdIcon name="cloud" :size="14" />拉取
                </el-dropdown-item>
                <el-dropdown-item command="commit" :disabled="gitBusy || cloning">
                  <MdIcon name="arrow-up" :size="14" />提交推送
                </el-dropdown-item>
              </template>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <div class="md-ws__body">
      <!-- 窄屏抽屉的遮罩：点一下收起左右两栏，避免「浮层开着却不知道关在哪」 -->
      <div
        v-if="isMobile && (showTree || tocVisible)"
        class="md-ws__mask"
        @click="showTree = false; showToc = false"
      />
      <!-- 左：文档目录 + 知识库信息 -->
      <aside
        v-show="showTree"
        ref="sidePanelRef"
        class="md-ws__side"
        :style="sideWidth ? { width: `${sideWidth}px` } : undefined"
      >
        <!-- 拖拽把手压在面板右沿：这一栏在左，往右拖才是变宽 -->
        <div
          class="md-ws__side-resizer"
          title="拖动调整目录宽度"
          @mousedown="sideResizer.start"
        />
        <!--
          面板头部一行装完：标题、动作条、搜索框。

          <p>按钮排在头部而不是单独一行：原先它们在搜索框下面自己占一排，226px 的
          侧栏里三颗按钮贴满一行、上下还各留一道空隙，竖向净增 40px 左右 —— 而左栏
          本来就是三栏里最窄的一栏，每多一排都在挤目录树。现在并进头部，竖向省一排。</p>

          <p><b>动作条放不下时自动收进「更多」。</b>换行要多占一整行高度（目录树最该省的
          就是高度），横向滚动又把「有按钮被藏住了」彻底隐形 —— 滚动条在这里通常还被
          刻意隐藏，用户只会以为按钮没了。收进「更多」是唯一能把「还有几个动作」说清楚的
          做法。切分逻辑见 {@code @/admin/composables/useOverflowRow.ts}。</p>

          <p>行内只给图标不给字：226px 的面头上，「文档目录」四个字加几颗图标钮已经占了
          大半，再塞带文字的按钮必然折行。完整说法交给 title；而<b>「更多」菜单里是
          图标 + 文字</b> —— 那里是用户主动展开来找动作的地方，只有图标反而要逐个悬停去猜。</p>
        -->
        <div class="md-ws__side-head">
          <span class="md-ws__side-title">文档目录</span>
          <div ref="sideActsRef" class="md-ws__side-acts">
            <!--
              量宽镜像：绝对定位 + visibility:hidden，只为逐项量出天然宽度。
              它用同一套 class 渲染，所以「图标钮 28px / 工具钮 32px」的差异自动被量进去；
              既不参与排版，也不接受点击。
              末尾固定多一颗「更多」按钮：它的宽度也要量（窄屏会变成 34px），
              写死就会少预留。
            -->
            <div ref="sideActsMirrorRef" class="md-ws__side-acts-mirror" aria-hidden="true">
              <button
                v-for="action in headActions"
                :key="action.key"
                type="button"
                :class="headActionClass(action)"
                tabindex="-1"
              >
                <MdIcon :name="action.icon" :size="action.size ?? 14" />
              </button>
              <button type="button" class="md-ws__icon-btn" tabindex="-1">
                <MdIcon name="more" :size="15" />
              </button>
            </div>

            <!-- 行内动作条：每项都是一颗按钮。导入也不再是下拉，点一下直接开系统选择器 -->
            <template v-for="action in headRowActions" :key="action.key">
              <button
                type="button"
                :class="headActionClass(action)"
                :title="action.title ?? action.label"
                :aria-label="action.label"
                :aria-pressed="action.active"
                :disabled="action.disabled"
                @click="action.run"
              >
                <MdIcon :name="action.icon" :size="action.size ?? 14" :class="{ 'is-spin': action.spin }" />
              </button>
            </template>

            <!--
              溢出菜单：图标 + 文字。
              <p>导入改成一次点击直接开选择器之后，所有动作都是同一种形状，菜单里一对一列出来即可
              —— 不再有需要摊平的子项。</p>
              <p>激活项（多选开关）在右侧打勾：进菜单之前它是一颗会变色的图标钮，
              进菜单后只剩文字，不给标记就看不出当前是开还是关。</p>
            -->
            <el-dropdown
              v-if="headOverflowing"
              trigger="click"
              placement="bottom-end"
              @command="onMoreCommand"
            >
              <button type="button" class="md-ws__icon-btn" title="更多" aria-label="更多操作">
                <MdIcon name="more" :size="15" />
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item
                    v-for="item in headMoreItems"
                    :key="item.key"
                    :command="item.key"
                    :disabled="item.disabled"
                  >
                    <MdIcon :name="item.icon" :size="14" />
                    <span class="md-ws__more-label">{{ item.label }}</span>
                    <MdIcon v-if="item.active" name="check" :size="13" class="md-ws__more-check" />
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>

          <div class="md-ws__side-search">
            <el-input v-model="keyword" size="small" placeholder="搜索文档" clearable>
              <template #prefix>
                <MdIcon name="search" :size="14" />
              </template>
            </el-input>
          </div>
        </div>


        <!-- 树容器的空白处就是「移到根目录」的落点 -->
        <div
          v-loading="treeLoading"
          class="md-ws__tree"
          :class="{ 'is-root-drop': rootDropActive }"
          @dragover="onRootDragOver"
          @dragleave="onRootDragLeave"
          @drop="onRootDrop"
        >
          <p v-if="visibleTree.length === 0" class="md-ws__tree-empty">
            {{ keyword ? '没有匹配的文档' : '还没有文档，先新建一篇吧' }}
          </p>
          <ul v-else class="md-ad-tree">
            <DocTreeNode
              v-for="(node, index) in visibleTree"
              :key="node.path"
              :node="node"
              :active-path="currentPath"
              :depth="0"
              :init-collapsed="!(index === 0 && node.type === 'dir')"
              :expand-mode="treeExpandMode"
                  :perms="kb?.myPermissions"
                   :show-md-suffix="kb?.showMdSuffix"
                     :select-mode="selectMode"
                     :checked="checkedPaths.has(node.path)"
                     :indeterminate="mixedPaths.has(node.path)"
                     :checked-set="checkedPaths"
                     :mixed-set="mixedPaths"
              @select="onTreeSelect"
              @action="onTreeAction"
              @move="onTreeMove"
              @reorder="onTreeReorder"
              @check="onTreeCheck"
            />
          </ul>
        </div>

        <div class="md-ws__kbinfo">
          <div class="md-ws__kbinfo-title">知识库信息</div>
          <div v-for="row in kbMetaRows" :key="row.label" class="md-ws__kbinfo-row">
            <span>{{ row.label }}</span>
            <span>{{ row.value }}</span>
          </div>
        </div>
      </aside>

      <!-- 中：编辑器 -->
      <main class="md-ws__main">
        <div class="md-ws__bar">
          <button
            type="button"
            class="md-ws__icon-btn"
            :title="showTree ? '收起文档目录' : '展开文档目录'"
            @click="showTree = !showTree"
          >
            <MdIcon name="panel-left" :size="15" />
          </button>

          <div class="md-ws__seg">
            <button
              v-for="item in paneOptions"
              :key="item.key"
              type="button"
              class="md-ws__seg-item"
              :class="{ 'is-active': paneMode === item.key }"
              @click="setPaneMode(item.key)"
            >
              <MdIcon :name="item.icon" :size="14" />
              <span>{{ item.label }}</span>
            </button>
          </div>

          <span class="md-ws__bar-sep" />

          <nav class="md-ws__crumbs">
            <template v-if="crumbs.length">
              <template v-for="(segment, index) in crumbs" :key="`${segment}-${index}`">
                <MdIcon v-if="index > 0" name="chevron-right" :size="12" class="md-ws__crumb-sep" />
                <span class="md-ws__crumb" :class="{ 'is-last': index === crumbs.length - 1 }">
                  {{ segment }}
                </span>
              </template>
            </template>
            <span v-else class="md-ws__crumb">未选择文档</span>
          </nav>

          <span class="md-spacer" />

          <span v-if="haveLock" class="md-ws__lock" :title="`锁 ${lock?.ttlSeconds ?? 0} 秒过期，编辑器会自动续期`">
            <MdIcon name="lock" :size="13" />{{ lockText }}
          </span>

          <button
            type="button"
            class="md-ws__icon-btn"
            :title="showToc ? '隐藏文章大纲' : '显示文章大纲'"
            :class="{ 'is-on': showToc }"
            @click="showToc = !showToc"
          >
            <MdIcon name="list" :size="15" />
          </button>
        </div>

        <div
          v-if="paneMode === 'edit' && readOnly && currentPath"
          class="md-ws__lockbar"
          :class="{ 'is-denied': !!lockDenied || writeDenied }"
        >
          <MdIcon name="lock" :size="14" />
          <span class="md-ws__lockbar-text">
            {{ lockText }}
            <template v-if="lockHint"> · {{ lockHint }}</template>
          </span>
          <button
            type="button"
            class="md-ws__lockbar-btn"
            :disabled="!!lockDenied || writeDenied"
            @click="() => acquireLock(currentPath)"
          >
            <MdIcon name="refresh" :size="13" />
            重新获取编辑锁
          </button>
        </div>

        <div ref="editorRef" class="md-ws__editor" :class="paneClass" :style="editorStyle">
          <!--
            选中库内图片时，编辑区让位给预览面板。
            放在 bytemd 之前而不是之后：预览态下不该还挂着一份编辑器实例（锁、光标心跳、
            未保存提示全都不该继续跑），而 v-if 天然把这两件事一起停掉。
          -->
          <ImagePreview
            v-if="previewAsset"
            :path="previewAsset.path"
            :name="previewAsset.name"
            :asset-prefix="assetPrefix"
            @close="previewAsset = null"
          />
          <div v-else-if="!currentPath && !loading" class="md-ws__blank">
            <div class="md-ws__blank-card">
              <span class="md-ws__blank-icon"><MdIcon name="file" :size="22" /></span>
              <h3>选择一篇文档开始编辑</h3>
              <p>从左侧目录选择文档，或新建一篇文档。</p>
              <el-button type="primary" @click="() => createDoc('')">
                <MdIcon name="plus" :size="14" />新建文档
              </el-button>
            </div>
          </div>

          <!-- @bytemd/vue-next 的根节点是无样式的 div，这里补一层 host 保证编辑器拿到确定高度 -->
          <div v-if="!!currentPath && !previewAsset" class="md-ws__editor-host">
            <Editor
              :value="content"
              :plugins="plugins"
              :locale="zhHans"
              :upload-images="uploadImages"
              :preview-debounce="200"
              mode="split"
              @change="onContentChange"
            />
          </div>

          <!-- bytemd 自带大纲的左沿把手：编辑态且侧栏真的展开时才由样式放出来 -->
          <div
            class="md-ws__bytemd-resizer"
            title="拖动调整目录宽度"
            @mousedown="bytemdTocResizer.start"
          />
        </div>

        <footer class="md-ws__status">
          <span class="md-ws__status-title">{{ displayTitle || '未选择文档' }}</span>
          <span class="md-spacer" />
          <span class="md-ws__metric">{{ words }} 字</span>
          <span class="md-ws__metric">{{ lines }} 行</span>
          <span class="md-ws__metric">{{ authorLabel }}</span>
          <span class="md-ws__metric">更新于 {{ formatDate(docInfo?.modifiedAt) }}</span>
          <button type="button" class="md-ws__icon-btn" title="回到顶部" @click="backToTop">
            <MdIcon name="arrow-up" :size="15" />
          </button>
        </footer>
      </main>

      <!-- 右：文章大纲 -->
      <aside
        v-if="tocVisible"
        ref="tocPanelRef"
        class="md-ws__toc"
        :style="tocWidth ? { width: `${tocWidth}px` } : undefined"
      >
        <!-- 拖拽把手压在面板左沿：面板越窄越需要一条明确的抓手 -->
        <div
          class="md-ws__toc-resizer"
          title="拖动调整目录宽度"
          @mousedown="tocResizer.start"
        />
        <div class="md-ws__toc-head">
          <span>目录</span>
          <span class="md-ws__count">{{ outline.length }}</span>
          <span class="md-spacer" />
          <button type="button" class="md-ws__icon-btn" title="关闭大纲" @click="showToc = false">
            <MdIcon name="close" :size="14" />
          </button>
        </div>
        <div class="md-ws__toc-body" @scroll.passive="onOutlineScroll">
          <p v-if="outline.length === 0" class="md-ws__toc-empty">正文还没有标题</p>
          <ul v-else class="md-ad-outline__list">
            <li
              v-for="node in visibleOutline"
              :key="node.key"
              class="md-ad-outline__item"
              :data-level="node.level"
            >
              <div
                class="md-ad-outline__row"
                :class="{ 'is-active': activeOutlineKey === node.key }"
                :data-outline-key="node.key"
              >
                <span class="md-ad-outline__link" :title="node.text" @click="scrollToHeading(node)">
                  {{ node.text }}
                </span>
                <!-- 有子标题才配箭头；点标题是跳转，点箭头才是展开 / 收起 -->
                <button
                  v-if="outlineParentKeys.has(node.key)"
                  type="button"
                  class="md-ad-outline__toggle"
                  :aria-expanded="isOutlineExpanded(node.key)"
                  :title="isOutlineExpanded(node.key) ? '收起' : '展开'"
                  @click="toggleOutline(node.key)"
                >
                  <MdIcon name="chevron-down" :size="13" />
                </button>
              </div>
            </li>
          </ul>
        </div>
      </aside>
    </div>

    <!--
      导入：一次点击直接开系统选择器，收 Markdown / 图片 / 压缩包。
      不再有「选目录」那个入口（那条要靠 webkitdirectory，与 multiple 互斥、只能另起一个 input）；
      整棵目录仍然可以导入 —— 打成 zip 就行，压缩包内的相对路径会原样还原成目录结构。
    -->
    <input
      ref="importInput"
      type="file"
      multiple
      :accept="IMPORT_ACCEPT"
      style="display: none"
      @change="onImportChange"
    />

    <ShareDialog v-model="shareVisible" :kb-slug="kbSlug" :doc-path="sharePath" :title="shareTitle" />

    <KbSettingsDialog
      v-model="settingsVisible"
      :kb="kb"
      :can-edit-meta="kbCan('KB_EDIT_META')"
      :can-edit-config="kbCan('KB_EDIT_META')"
      @saved="onSettingsSaved"
    />

    <GitCommitDialog
      v-if="isCloudKb"
      v-model="commitVisible"
      :kb-slug="kbSlug"
      :status="gitStatus"
      @committed="onCommitted"
    />

    <GitPullDialog
      v-if="pullVisible"
      :status="gitStatus"
      @close="pullVisible = false"
      @pick="doPull"
    />
  </div>
</template>
