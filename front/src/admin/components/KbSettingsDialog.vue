<script setup lang="ts">
/**
 * 知识库设置面板：基础信息 + 隐藏内容。
 *
 * <p>隐藏内容那块刻意做成<b>已隐藏项照样列出、可以取消勾选</b>：树若是过滤后的，
 * 用户就只能加规则没法取消，配置就成了只写。接口因此单独给了一份未过滤的树。</p>
 */
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import MdIcon from '@/admin/components/MdIcon.vue'
import HelpTip from '@/shared/components/HelpTip.vue'
import { kbApi, shareApi } from '@/admin/api'
import { can } from '@/shared/api/caps'
import { maintainScopeHint, maintainScopeLabel, visibilityHint } from '@/shared/visibility'
import type { DocNode, KbConfigVO, KbVO } from '@/shared/api/types'

/**
 * 知识库设置的唯一弹窗真源，列表页（新建 / 行内编辑）与工作区（库设置）共用：
 * - create：单页分组长表单（基本信息 / 内容来源 / 可见范围与维护权限 / 展示 / 分享设置）；
 * - edit：页签结构，「基础信息」是同一套分组的编辑态，另加「隐藏内容」与后缀偏好。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /** create=新建；edit=设置（默认，兼容工作区调用） */
    mode?: 'create' | 'edit'
    kb?: KbVO | null
    /** 不传时按 kb.myPermissions 自行判定；新建（kb 为 null）按空向量放行 */
    canEditMeta?: boolean
    canEditConfig?: boolean
  }>(),
  {
    mode: 'edit',
    kb: null,
    canEditMeta: undefined,
    canEditConfig: undefined
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'saved', payload: { kb?: KbVO }): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v)
})

const isCreateMode = computed(() => props.mode === 'create' || !props.kb)
const dialogTitle = computed(() =>
  isCreateMode.value ? '新建知识库' : `知识库设置 · ${props.kb?.name || ''}`
)
/** 权限向量由后端下发；调用方（工作区）也可显式传入，两处口径一致 */
const metaAllowed = computed(() => props.canEditMeta ?? can(props.kb?.myPermissions, 'KB_EDIT_META'))
const configAllowed = computed(() => props.canEditConfig ?? metaAllowed.value)

const activeTab = ref<'basic' | 'hidden'>('basic')
const savingMain = ref(false)

/* ------------------------------------------------------- 基础表单（超集字段） */

const form = reactive({
  slug: '',
  name: '',
  description: '',
  visibility: 'org' as KbVO['visibility'],
  maintainScope: 'owner_only' as NonNullable<KbVO['maintainScope']>,
  tags: [] as string[],
  coverFile: null as File | null,
  coverPreview: '',
  /** 外链封面地址。与 coverFile 二选一：填了它就优先用链接，不再上传 */
  coverUrl: '',
  /** 作者点了「移除封面」。只有这个为真、或原本的外链被清空时，保存才真的清封面 */
  coverCleared: false,
  encrypted: false,
  password: '',
  expiresIn: 'forever',
  /** 内容来源：本地目录 / 云端 Git 仓库。只在新建时可选，建成后不再改（换来源等于换内容） */
  sourceType: 'local' as 'local' | 'git',
  gitUrl: '',
  gitBranch: 'main',
  gitUsername: '',
  gitToken: '',
  /** 编辑态回显用：库里是否已有令牌（后端只回布尔，不回明文） */
  gitTokenSet: false
})

/**
 * 打开编辑弹窗时已有封面的来源。
 *
 * <p>上传的封面只回显预览图、不回填输入框，所以「输入框为空」不等于「作者要删封面」。
 * 只有作者明确点了移除、或原本的外链被清空，保存时才发清空请求。</p>
 */
const coverOriginExternal = ref(false)
/** 预览图加载失败：只提示不阻止提交（外链可能只是对方防盗链，访客那边未必挂） */
const coverBroken = ref(false)

/**
 * 打开编辑弹窗时的仓库地址与分支，只决定保存成功后的那句提示：
 * 地址 / 分支真变了，后端会清空工作副本重新克隆。判定本身仍以后端为准。
 */
const gitOrigin = ref({ url: '', branch: '' })

/* 标签编辑器的临时状态：草稿、聚焦、错误都不进 form，跟着弹窗开关走 */
const tagDraft = ref('')
const tagFocused = ref(false)
const tagError = ref('')
/** 中文输入法组字中：此时回车是「确认候选词」，不能当收标签用 */
const tagComposing = ref(false)
const tagInputRef = ref<HTMLInputElement | null>(null)
const TAG_MAX = 5
const TAG_LEN_MAX = 12

function resetTagEditor() {
  tagDraft.value = ''
  tagError.value = ''
  tagFocused.value = false
  tagComposing.value = false
}

/** 新建：全部字段回到初始值（与列表页旧弹窗 openCreate 同口径） */
function initCreate() {
  Object.assign(form, {
    slug: '',
    name: '',
    description: '',
    visibility: 'org',
    maintainScope: 'owner_only',
    tags: [],
    coverFile: null,
    coverPreview: '',
    coverUrl: '',
    coverCleared: false,
    encrypted: false,
    password: '',
    expiresIn: 'forever',
    sourceType: 'local',
    gitUrl: '',
    gitBranch: 'main',
    gitUsername: '',
    gitToken: '',
    gitTokenSet: false
  })
  coverOriginExternal.value = false
  coverBroken.value = false
  gitOrigin.value = { url: '', branch: 'main' }
  activeTab.value = 'basic'
  resetTagEditor()
}

/** 已存封面是不是外链（上传的存的是库内相对路径，形如 assets/cover-xxx.png） */
function isExternalCover(src?: string): boolean {
  return Boolean(src && /^https?:\/\//i.test(src))
}

/**
 * 编辑：用列表行 / 工作区库详情回填。
 * 可见性照常显示与提交：后端只在值真的变了时才追加 KB_SET_VISIBILITY 判定，
 * 名单里的 EDITOR 保存改名不会撞墙，试图放大可见范围则会被拒。
 */
function initEdit(kb: KbVO) {
  Object.assign(form, {
    slug: kb.slug,
    name: kb.name,
    description: kb.description || '',
    visibility: kb.visibility,
    maintainScope: kb.maintainScope || 'owner_only',
    tags: [...(kb.tags || [])],
    coverFile: null,
    coverPreview: kb.coverSrc || '',
    // 已存的外链回填进输入框：只回填预览图的话，作者看不到那条链接、也没法改
    coverUrl: isExternalCover(kb.coverSrc) ? kb.coverSrc : '',
    coverCleared: false,
    encrypted: false,
    password: '',
    expiresIn: 'forever',
    sourceType: kb.sourceType === 'git' ? 'git' : 'local',
    gitUrl: kb.git?.url || '',
    gitBranch: kb.git?.branch || 'main',
    gitUsername: kb.git?.username || '',
    gitToken: '',
    gitTokenSet: Boolean(kb.git?.tokenSet)
  })
  gitOrigin.value = { url: kb.git?.url || '', branch: kb.git?.branch || 'main' }
  coverOriginExternal.value = isExternalCover(kb.coverSrc)
  coverBroken.value = false
  activeTab.value = 'basic'
  resetTagEditor()
}

function onCoverChange(file: { raw: File }) {
  form.coverFile = file.raw
  form.coverPreview = URL.createObjectURL(file.raw)
  // 上传与外链互斥：选了文件就把链接清掉，否则保存时两套都发、后写的赢
  form.coverUrl = ''
}

function onCoverPreviewError() {
  coverBroken.value = true
}

function clearCover() {
  form.coverFile = null
  form.coverUrl = ''
  form.coverPreview = ''
  // 这是作者明确按下的「移除封面」，保存时才允许发清空请求
  form.coverCleared = true
  coverBroken.value = false
}

/**
 * 外链地址变化时同步预览。
 * 不校验图片能不能真的加载：跨域防盗链会让外链图在本地能显示、访客那边 404，
 * 提交前预检反而给出假的失败结论。这里只挡明显的非 http/https。
 */
function onCoverUrlInput() {
  const v = form.coverUrl.trim()
  if (!v) {
    form.coverPreview = ''
  } else if (/^https?:\/\/\S+$/i.test(v)) {
    form.coverPreview = v
    form.coverFile = null
  }
}

/** 点容器任意处都落到输入框上，省得用户非得戳中那根细线 */
function focusTagInput() {
  if (!metaAllowed.value) return
  tagInputRef.value?.focus()
}

function removeTag(index: number) {
  if (!metaAllowed.value) return
  form.tags.splice(index, 1)
  tagError.value = ''
}

/**
 * 把草稿串收成一个标签。
 * 长度与数量都由控件本身挡掉了（maxlength、满 5 个不渲染输入框），
 * 这里只剩「重复」一种需要出言提醒 —— 不然用户会以为回车坏了。
 */
function commitTag() {
  const value = tagDraft.value.trim()
  if (!value) return
  if (form.tags.includes(value)) {
    tagError.value = `「${value}」已经在列表里了`
    tagDraft.value = ''
    return
  }
  form.tags.push(value)
  tagDraft.value = ''
  tagError.value = ''
}

/**
 * 中文输入法组字中敲回车是在选候选词，只有组字结束后才该收标签 ——
 * 否则「并发」还没上屏就先被收成拼音串了。
 */
function onTagEnter(event: KeyboardEvent) {
  if (event.isComposing || tagComposing.value) return
  event.preventDefault()
  commitTag()
}

/** 粘「a, b, c」这类串时按分隔符拆开一次收完，省得一个个敲 */
function onTagPaste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text') ?? ''
  if (!/[,，;；\s]/.test(text)) return
  event.preventDefault()
  for (const piece of text.split(/[,，;；\s]+/)) {
    if (form.tags.length >= TAG_MAX) break
    const value = piece.trim().slice(0, TAG_LEN_MAX)
    if (!value || form.tags.includes(value)) continue
    form.tags.push(value)
  }
  tagDraft.value = ''
  tagError.value = ''
}

/** 输入框空着时按退格删掉最后一个标签：标签编辑器的通用手感 */
function onTagBackspace() {
  if (tagComposing.value) return
  if (tagDraft.value) return
  if (tagError.value) {
    tagError.value = ''
    return
  }
  if (form.tags.length) form.tags.pop()
}

/* ---------------------------------------------------------------- 隐藏内容 */

const config = ref<KbConfigVO | null>(null)
const loadingConfig = ref(false)
const savingConfig = ref(false)
/** 勾选中的路径。语义是「勾 = 隐藏」，所以面板文案必须反着说，否则用户会点反 */
const checked = ref<string[]>([])
/**
 * 目录树是否显示 {@code .md} 后缀。
 *
 * <p>单独一个 ref 而不是塞进 {@link #config}：它是「待保存的编辑态」，
 * 而 config 是服务端读回来的那份。两者混在一起就没法判断「改没改」（保存按钮的禁用
 * 依赖这个判断），也没法在取消时干净地丢掉未保存的改动。</p>
 *
 * <p>产品默认是「不显示」：库里没有显式偏好时按 false 处理（与后端
 * {@code KbConfigStore.Display.defaults()} 保持一致），只有服务端明确下发 true 才打开。</p>
 */
const showMdSuffix = ref(false)

/** 开关行内的实时预览样例：拨动后立刻看到目录树里的名字形态，不必关弹窗确认。 */
const suffixExample = computed(() => (showMdSuffix.value ? '记忆碎片.md' : '记忆碎片'))

const treeData = computed(() => (config.value?.tree || []).map(toTreeNode))

function toTreeNode(node: DocNode): Record<string, unknown> {
  return {
    id: node.path,
    label: node.name,
    nodeType: node.type,
    children: (node.children || []).map(toTreeNode)
  }
}

/**
 * 勾选变化。
 *
 * <p>el-tree 的 {@code check} 事件签名是 {@code (data, checkedInfo)}：第一个参数是
 * <b>被点的那个节点的数据对象</b>，第二个才是 {@code { checkedKeys, ... }}。
 * 早先这里取的是第一个参数，{@code checked} 于是变成节点对象；下一次渲染时
 * {@code checked.includes(...)} 抛 TypeError，整个自定义节点内容（图标 + 名称）渲染失败 ——
 * 表现就是「只剩复选框和折叠箭头，标签全没了」，而那两者是 el-tree 自己画的，所以还在。</p>
 *
 * <p>取 {@code checkedKeys} 而非 {@code checkedNodes}：前者是 {@code node-key}（这里就是路径），
 * 与库级配置里 {@code hidden} 的元素类型一致，可以直接回写。</p>
 */
function onCheck(_data: unknown, info: { checkedKeys: (string | number)[] }) {
  checked.value = info.checkedKeys.map(String)
}

/** 目录 / 文档 / 图片三种节点给不同图标：图片是相框，混用 file 会让人以为是篇 Markdown。 */
function nodeIcon(nodeType: unknown): string {
  return nodeType === 'dir' ? 'folder' : nodeType === 'image' ? 'image' : 'file'
}

const hiddenCount = computed(() => checked.value.length)

/* ---------------------------------------------------------------- 取数与提交 */

async function loadConfig() {
  if (!props.kb) return
  loadingConfig.value = true
  try {
    config.value = await kbApi.config(props.kb.slug)
    checked.value = [...(config.value.hidden || [])]
    showMdSuffix.value = config.value.display?.showMdSuffix === true
  } catch {
    ElMessage.error('读取库配置失败')
  } finally {
    loadingConfig.value = false
  }
}

watch(visible, (open) => {
  if (!open) return
  // 同一个弹窗承担两个入口：每次打开都按当前 mode/kb 重置编辑态，避免串库、串模式
  if (isCreateMode.value || !props.kb) {
    initCreate()
  } else {
    initEdit(props.kb)
    void loadConfig()
  }
})

/**
 * 主表单统一提交：元信息 + 封面 + Git 凭证 + 可选的整库加密分享。
 * 口径与列表页旧弹窗的 submitForm 完全一致（合并弹窗时整体迁入）。
 */
async function submitMain() {
  if (!form.name.trim()) {
    ElMessage.warning('请输入知识库名称')
    return
  }
  const create = isCreateMode.value
  const cloud = form.sourceType === 'git'
  if (cloud && !form.gitUrl.trim()) {
    ElMessage.warning('请填写仓库地址')
    return
  }
  const payload: Record<string, unknown> = {
    name: form.name.trim(),
    description: form.description.trim() || undefined,
    visibility: form.visibility,
    tags: form.tags.filter((tag) => tag && tag.trim())
  }
  // 档位是建库时一次给定的（否则要两步写，第二步失败会留下档位与意图相反的库）；
  // 已存在的库改档位走「权限」面板的专用接口，那里才有 KB_MEMBER_MANAGE 的判定与留痕
  if (create) {
    payload.maintainScope = form.maintainScope
    payload.sourceType = form.sourceType
    if (cloud) {
      payload.gitUrl = form.gitUrl.trim()
      payload.gitBranch = form.gitBranch.trim() || undefined
      payload.gitUsername = form.gitUsername.trim() || undefined
      // 空令牌不发：后端把「没填」与「填了空串」都当没配，多发空字段只会让请求看起来像要清空凭证
      payload.gitToken = form.gitToken.trim() || undefined
    }
  } else if (cloud) {
    /*
     * 编辑态也把 git 这几项带上：地址 / 分支变了后端会重新克隆，只改凭证则就地更新。
     * 令牌留空**不发** —— 语义是「沿用原来那个」，而不是「清空」。
     * 地址与分支无条件发：后端自己比对，值没变就不会触发重克隆。
     */
    payload.gitUrl = form.gitUrl.trim()
    payload.gitBranch = form.gitBranch.trim() || undefined
    payload.gitUsername = form.gitUsername.trim() || undefined
    payload.gitToken = form.gitToken.trim() || undefined
  }
  // 只影响下面那句提示；真正的判定在后端 rebindGit 里
  const repoRebound =
    !create && cloud &&
    (form.gitUrl.trim() !== gitOrigin.value.url ||
      (form.gitBranch.trim() || 'main') !== gitOrigin.value.branch)
  savingMain.value = true
  try {
    const kb = create ? await kbApi.create(payload) : await kbApi.update(form.slug, payload)
    if (form.coverFile) {
      await kbApi.uploadCover(kb.slug, form.coverFile)
    } else if (form.coverUrl.trim()) {
      // 外链封面单独一次调用：它落在 knowledge_base.cover_url，与库元信息 payload 是两条路
      await kbApi.setCoverUrl(kb.slug, form.coverUrl.trim())
    } else if (!create && (form.coverCleared || coverOriginExternal.value)) {
      /*
       * 只在两种情况下清封面：作者按了「移除封面」，或原本挂的是外链而这次把地址清空了。
       * 上传的封面不回显到外链输入框，所以「输入框为空」不代表要删图。
       */
      await kbApi.clearCover(kb.slug)
    }
    if (form.encrypted || form.password) {
      await shareApi.create({
        kbSlug: kb.slug,
        scope: 'kb',
        encrypted: form.encrypted,
        password: form.password || undefined,
        expiresIn: form.expiresIn
      })
    }
    ElMessage.success(
      repoRebound
        ? '已保存，正在按新地址重新同步内容，进度可在「工作区」查看'
        : create && form.sourceType === 'git'
          ? '云端知识库已创建，正在后台同步内容，可在工作区查看进度'
          : create && form.maintainScope === 'members'
            ? '知识库已创建。维护名单还是空的，记得在「权限」里添加可写的人。'
            : create
              ? '知识库已创建，尚未公开到首页 —— 需要对外分享请点这一行的「分享」'
              : '已保存'
    )
    visible.value = false
    // 列表页据此 reload 列表；工作区据此替换 kb 并重取目录树 / 库详情
    emit('saved', { kb })
  } catch {
    /* 拦截器已提示 */
  } finally {
    savingMain.value = false
  }
}

async function saveHidden() {
  if (!props.kb || !config.value) return
  const next = [...checked.value]
  const same = JSON.stringify([...next].sort()) === JSON.stringify([...(config.value.hidden || [])].sort())
  if (same) {
    ElMessage.info('隐藏内容没有变化')
    return
  }
  savingConfig.value = true
  try {
    await kbApi.saveConfig(props.kb.slug, next)
    ElMessage.success(next.length ? `已隐藏 ${next.length} 项` : '已取消全部隐藏')
    // 规则一改，左栏与文档计数都会变；让工作区自己重取，面板不替它算
    emit('saved', {})
  } finally {
    savingConfig.value = false
  }
}

/**
 * 后缀开关拨动即保存。
 *
 * <p>它没有「填完一整份再提交」的形态，走隐藏规则那个整份覆盖的接口就得把当前勾选
 * 一并带上 —— 会把用户在另一页签还没保存的勾选一起提交出去。所以走独立端点，
 * 拨一下只动这一项。</p>
 *
 * <p>失败时把开关拨回去：全局拦截器会弹错误提示，但本地 ref 已经变了，
 * 不回拨的话界面显示的偏好与服务端实际生效的就不一致，用户以为改成了其实没有。</p>
 */
async function onDisplayChange(value: boolean) {
  if (!props.kb) return
  const previous = config.value?.display?.showMdSuffix === true
  try {
    await kbApi.saveDisplay(props.kb.slug, value)
    if (config.value) {
      config.value = { ...config.value, display: { showMdSuffix: value } }
    }
    // 工作区重取库信息与目录，树立刻按新偏好渲染（面板挡着看不见，关掉就是对的）
    emit('saved', {})
  } catch {
    showMdSuffix.value = previous
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="dialogTitle"
    width="720px"
    class="md-kb-dialog md-settings-dialog"
    align-center
    :close-on-click-modal="false"
  >
    <!--
      新建模式只有一个页签，用 .md-settings__tabs--single 藏掉页签头，
      呈现为普通分组长表单；编辑模式才显示「基础信息 / 隐藏内容」两个页签。
    -->
    <el-tabs v-model="activeTab" :class="{ 'md-settings__tabs--single': isCreateMode }">
      <!-- ============================================ 基础信息（新建时为整页表单） -->
      <el-tab-pane name="basic">
        <template #label>{{ isCreateMode ? '新建知识库' : '基础信息' }}</template>

        <el-form label-position="top" class="md-kb-form" :disabled="!metaAllowed" @submit.prevent>
          <!-- 基本信息 -->
          <section class="md-kb-group">
            <h4 class="md-kb-group__title">基本信息</h4>
            <el-form-item label="名称" required>
              <el-input v-model="form.name" maxlength="64" show-word-limit placeholder="例如：产品手册" />
            </el-form-item>
            <el-form-item label="描述">
              <el-input v-model="form.description" type="textarea" :rows="2" maxlength="255" show-word-limit />
            </el-form-item>
          </section>

          <!-- 新建：内容来源。来源类型只在此时可选，建成后换来源等于换整个内容基底 -->
          <section v-if="isCreateMode" class="md-kb-group">
            <h4 class="md-kb-group__title">内容来源</h4>
            <el-form-item>
              <el-radio-group v-model="form.sourceType">
                <el-radio-button value="local">直接创建</el-radio-button>
                <el-radio-button value="git">从线上仓库同步</el-radio-button>
              </el-radio-group>
              <div class="md-form-hint">
                {{ form.sourceType === 'git'
                  ? '从线上仓库同步内容（后台进行，创建后即可进入）；之后可以随时「拉取」最新内容，或把修改「提交并推送」回仓库。'
                  : '在平台上直接创建一个空知识库，内容全部在平台内管理。' }}
              </div>
            </el-form-item>
            <template v-if="form.sourceType === 'git'">
              <el-form-item label="仓库地址" required>
                <el-input v-model="form.gitUrl" maxlength="512" placeholder="https://github.com/your-org/your-repo.git" />
              </el-form-item>
              <div class="md-kb-cols">
                <el-form-item label="分支">
                  <el-input v-model="form.gitBranch" maxlength="128" placeholder="main" />
                </el-form-item>
                <el-form-item label="用户名">
                  <el-input v-model="form.gitUsername" maxlength="128" placeholder="公开仓库可留空" />
                </el-form-item>
              </div>
              <el-form-item>
                <template #label>访问令牌<HelpTip text="私有仓库才需要填写。保存后不再显示；如果仓库地址里带了账号和令牌，保存时会自动去掉。" /></template>
                <el-input v-model="form.gitToken" type="password" show-password maxlength="512" placeholder="私有仓库必填" />
              </el-form-item>
              <el-alert
                type="info"
                :closable="false"
                show-icon
                style="margin-bottom: 4px"
                title="创建后会立即完成，内容在后台同步；地址或分支填错时库仍会建好，失败原因显示在工作区顶部，点「拉取」可以重试。"
              />
            </template>
          </section>

          <!-- 编辑 git 库：仓库地址 / 分支 / 凭证可改；本地库不显示这一组 -->
          <section v-else-if="form.sourceType === 'git'" class="md-kb-group">
            <h4 class="md-kb-group__title">线上仓库</h4>
            <el-form-item label="仓库地址">
              <el-input v-model="form.gitUrl" maxlength="512" placeholder="https://github.com/your-org/your-repo.git" />
            </el-form-item>
            <div class="md-kb-cols">
              <el-form-item label="分支">
                <el-input v-model="form.gitBranch" maxlength="128" placeholder="main" />
              </el-form-item>
              <el-form-item label="用户名">
                <el-input v-model="form.gitUsername" maxlength="128" placeholder="公开仓库可留空" />
              </el-form-item>
            </div>
            <el-form-item>
              <template #label>访问令牌<HelpTip text="保存后不再显示；留空表示继续使用原来的令牌。" /></template>
              <el-input
                v-model="form.gitToken"
                type="password"
                show-password
                maxlength="512"
                :placeholder="form.gitTokenSet ? '已配置，留空则不修改' : '私有仓库必填'"
              />
            </el-form-item>
            <el-alert
              type="warning"
              :closable="false"
              show-icon
              title="修改地址或分支后，会按新地址重新同步内容；有未保存的改动时会先拒绝。只改用户名或令牌不会重新同步。"
            />
          </section>

          <!-- 可见范围（读轴）与维护档位（写轴）正交，同屏分两列 -->
          <section class="md-kb-group">
            <h4 class="md-kb-group__title">
              可见范围与维护权限
              <HelpTip :width="340">
                以上两项只决定平台内谁能访问。如果希望不登录的人也能打开，需要在卡片的「分享」里另外创建整库分享链接；是否为链接设置访问密码，决定它在首页显示为「共享」还是「加密」。两层设置互不影响。
              </HelpTip>
            </h4>
            <div class="md-kb-cols">
              <el-form-item label="可见范围（平台内谁能读）">
                <el-radio-group v-model="form.visibility">
                  <el-radio-button value="org">本组织成员</el-radio-button>
                  <el-radio-button value="private">仅维护名单</el-radio-button>
                  <el-radio-button value="public">所有登录用户</el-radio-button>
                </el-radio-group>
                <div class="md-form-hint">{{ visibilityHint(form.visibility) }}</div>
              </el-form-item>
              <el-form-item>
                <template #label>
                  {{ isCreateMode ? '维护档位（谁能改）' : '维护档位' }}
                  <HelpTip
                    v-if="!isCreateMode"
                    text="修改维护档位与名单请到列表行的「权限」，那里会单独记录操作。"
                  />
                </template>
                <el-radio-group v-if="isCreateMode" v-model="form.maintainScope">
                  <el-radio-button value="owner_only">仅我自己</el-radio-button>
                  <el-radio-button value="members">维护名单</el-radio-button>
                  <el-radio-button value="org_all">全组织可写</el-radio-button>
                </el-radio-group>
                <el-input v-else :model-value="maintainScopeLabel(form.maintainScope)" disabled />
                <div v-if="isCreateMode" class="md-form-hint">{{ maintainScopeHint(form.maintainScope) }}</div>
              </el-form-item>
            </div>
          </section>

          <!-- 展示：标签富编辑器 + 封面图 -->
          <section class="md-kb-group">
            <h4 class="md-kb-group__title">展示</h4>
            <div class="md-kb-cols">
              <el-form-item label="标签（最多 5 个，单个 ≤ 12 字）">
                <!-- 标签与输入框同处一个边框：视觉上是一根「标签输入框」；点容器任意处落焦 -->
                <div
                  class="md-tag-field"
                  :class="{ 'is-focus': tagFocused, 'is-error': !!tagError, 'is-readonly': !metaAllowed }"
                  @click="focusTagInput"
                >
                  <span v-for="(tag, index) in form.tags" :key="`${tag}-${index}`" class="md-tag-chip">
                    <span class="md-tag-chip__text">{{ tag }}</span>
                    <button
                      v-if="metaAllowed"
                      type="button"
                      class="md-tag-chip__del"
                      :title="`移除「${tag}」`"
                      @mousedown.prevent
                      @click.stop="removeTag(index)"
                    >
                      <MdIcon name="close" :size="10" />
                    </button>
                  </span>
                  <input
                    v-if="form.tags.length < TAG_MAX"
                    ref="tagInputRef"
                    v-model="tagDraft"
                    class="md-tag-field__input"
                    :placeholder="form.tags.length ? '继续添加…' : '输入后回车添加'"
                    :maxlength="TAG_LEN_MAX"
                    :readonly="!metaAllowed"
                    @focus="tagFocused = true"
                    @blur="tagFocused = false"
                    @compositionstart="tagComposing = true"
                    @compositionend="tagComposing = false"
                    @keydown.enter="onTagEnter"
                    @keydown.backspace="onTagBackspace"
                    @paste="onTagPaste"
                  />
                  <span v-else class="md-tag-field__full">已满，删一个再加</span>
                  <span class="md-tag-field__count">{{ form.tags.length }}/{{ TAG_MAX }}</span>
                </div>
                <div v-if="tagError" class="md-form-hint is-error">{{ tagError }}</div>
              </el-form-item>
              <el-form-item label="封面图（≤ 2MB）">
                <!-- 上传与外链二选一，并排放表达「二选一」；外链不预检能不能加载 -->
                <div class="md-kb-cover-row">
                  <el-upload :auto-upload="false" :show-file-list="false" accept="image/*" :on-change="onCoverChange">
                    <el-button><MdIcon name="image" :size="14" />选择图片</el-button>
                  </el-upload>
                  <span class="md-kb-cover-or">或</span>
                  <el-input
                    v-model="form.coverUrl"
                    class="md-kb-cover-url"
                    placeholder="图片外链，如 https://.../cover.png"
                    maxlength="1024"
                    clearable
                    @input="onCoverUrlInput"
                  />
                  <el-button
                    v-if="form.coverPreview"
                    class="md-kb-cover-clear"
                    title="移除封面"
                    @click="clearCover"
                  >
                    <MdIcon name="close" :size="14" />
                  </el-button>
                </div>
                <div v-if="form.coverPreview" class="md-kb-cover-tip">
                  <img :src="form.coverPreview" alt="封面预览" class="md-kb-cover" @error="onCoverPreviewError" />
                  <span v-if="coverBroken" class="md-form-hint is-error">
                    这张图加载不出来 —— 地址可能拼错了，或对方站点有防盗链（跨站防盗链会拦掉不来的图片）
                  </span>
                </div>
              </el-form-item>
            </div>
          </section>

          <!-- 分享设置：这里是「新建一条整库加密分享」的快捷入口，不回显已有分享 -->
          <section class="md-kb-group">
            <h4 class="md-kb-group__title">
              分享设置
              <span class="md-kb-group__opt">可选</span>
            </h4>
            <div class="md-kb-cols">
              <el-form-item label="启用访问密码">
                <el-switch v-model="form.encrypted" />
              </el-form-item>
              <el-form-item label="有效期">
                <el-select v-model="form.expiresIn" style="width: 100%">
                  <el-option label="永久有效" value="forever" />
                  <el-option label="1 天" value="1d" />
                  <el-option label="7 天" value="7d" />
                  <el-option label="30 天" value="30d" />
                </el-select>
              </el-form-item>
            </div>
            <el-form-item v-if="form.encrypted" label="访问密码">
              <el-input v-model="form.password" maxlength="64" show-password placeholder="4-64 位" />
            </el-form-item>
          </section>
        </el-form>

        <!--
          展示偏好（后缀）。与可见范围是两件不相干的事，单独一个 form：
          它走独立端点拨动即保存，不能被主表单的「保存修改」一起提交，也不受其禁用态牵连。
          说明收进问号气泡，行内只留实时预览与开关，避免长句把开关文字挤成竖排。
        -->
        <el-form
          v-if="!isCreateMode"
          label-position="top"
          class="md-settings__suffix-form"
          :disabled="!configAllowed"
        >
          <el-form-item class="md-settings__suffix-item">
            <template #label>
              显示文件名后缀
              <HelpTip
                :width="340"
                text="控制左侧目录树里的文档名是否带 .md 扩展名。关闭后只显示标题，例如「记忆碎片」；下载、搜索与重命名仍按磁盘上的真实文件名处理，不会丢失扩展名。开关拨动后立即生效并长期保留，更新知识库内容也不会重置。"
              />
            </template>
            <div class="md-settings__pref">
              <div class="md-settings__pref-preview">
                <MdIcon name="file" :size="15" />
                <span class="md-settings__pref-name" :title="suffixExample">{{ suffixExample }}</span>
              </div>
              <div class="md-settings__pref-control">
                <span class="md-settings__pref-state" :class="showMdSuffix ? 'is-on' : 'is-off'">
                  {{ showMdSuffix ? '显示后缀' : '不显示后缀' }}
                </span>
                <el-switch
                  v-model="showMdSuffix"
                  :disabled="!configAllowed"
                  @change="onDisplayChange"
                />
              </div>
            </div>
          </el-form-item>
        </el-form>

        <div class="md-settings__actions">
          <el-button @click="visible = false">
            <MdIcon name="close" :size="14" />取消
          </el-button>
          <el-button type="primary" :loading="savingMain" :disabled="!metaAllowed" @click="submitMain">
            <MdIcon name="check" :size="14" />{{ isCreateMode ? '创建知识库' : '保存修改' }}
          </el-button>
        </div>
      </el-tab-pane>

      <!-- ------------------------------------------------------ 隐藏内容 -->
      <el-tab-pane name="hidden">
        <template #label>
          隐藏内容
          <span v-if="hiddenCount" class="md-settings__badge">{{ hiddenCount }}</span>
          <HelpTip :width="360">
            勾选的目录与文件不会出现在目录树、搜索和文档数量里，也不会随公开分享对外展示。
            勾一个目录会藏掉它下面的全部内容；规则会一直保留，更新知识库也不会重置。
          </HelpTip>
        </template>

        <div v-loading="loadingConfig" class="md-settings__hidden">
          <!--
            勾 = 隐藏。el-tree 的勾选语义天然是「选中」，所以这里把标签写成
            「不显示」而不是「隐藏」，否则用户很容易按成「显示」。
          -->

          <!--
            check-strictly：勾选互不级联。这是「规则编辑器」不是「全选」，
            级联会把目录的每个后代都写成一条独立规则（189 篇的库就是 189 条规则），
            而且级联只对勾选那一刻已存在的文件生效 —— 之后往已隐藏目录里新增的文档反而会露出来。
            目录规则本身就覆盖整棵子树（后端 scan 遇到被隐藏的目录直接跳过），
            所以「勾目录 = 藏整棵」是免费的，不必靠级联凑。
          -->
          <el-tree
            v-if="config"
            :data="treeData"
            :props="{ label: 'label', children: 'children' }"
            node-key="id"
            show-checkbox
            check-strictly
            class="md-settings__tree"
            :default-checked-keys="checked"
            @check="onCheck"
          >
            <template #default="{ data }">
              <span class="md-settings__node">
                <MdIcon :name="nodeIcon(data.nodeType)" :size="13" />
                <span :class="{ 'is-hidden-now': checked.includes(data.id) }">{{ data.label }}</span>
                <em v-if="data.nodeType === 'dir'" class="md-settings__count">{{ data.children?.length || 0 }}</em>
              </span>
            </template>
          </el-tree>

          <el-empty v-else-if="!loadingConfig" description="库里还没有可配置的内容" />
        </div>

        <div class="md-settings__actions">
          <el-button type="primary" :loading="savingConfig" :disabled="!configAllowed" @click="saveHidden">
            保存隐藏内容
          </el-button>
          <el-button :disabled="loadingConfig" @click="loadConfig">重新载入</el-button>
        </div>
      </el-tab-pane>
    </el-tabs>
  </el-dialog>
</template>

<style scoped>
/*
 * 新建模式只有一个页签（基础信息），页签头是冗余的：直接藏掉，
 * 让弹窗呈现为普通的分组长表单；编辑模式保留「基础信息 / 隐藏内容」页签头。
 */
.md-settings__tabs--single :deep(.el-tabs__header) {
  display: none;
}
/* 后缀卡片单独放在一个 form 里，收紧它与上方主表单的间距 */
.md-settings__suffix-form {
  margin-top: 2px;
}
/* 无编辑权限时标签编辑器表现为只读容器（原生 input 不受 el-form disabled 管控，需手动补态） */
.md-tag-field.is-readonly {
  cursor: default;
  background: var(--md-surface-2);
}
.md-tag-field.is-readonly .md-tag-field__input {
  cursor: default;
}

/*
 * 后缀偏好：整张卡片独占一行。
 * 左侧实时预览目录树里的名字，右侧是状态文案 + 开关；
 * 不再把「显示 / 不显示」作为开关两侧的内联文字 —— 弹窗宽度紧张时它们会被压成逐字竖排。
 */
.md-settings__pref {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 9px 14px;
  border: 1px solid var(--md-border);
  border-radius: var(--md-radius-sm);
  background: var(--md-surface-2);
}
.md-settings__pref-preview {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--md-text-2);
  font-size: 13px;
}
.md-settings__pref-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-settings__pref-control {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
/* 定宽右对齐：状态从五个字切到四个字时，开关位置不左右跳 */
.md-settings__pref-state {
  width: 64px;
  text-align: right;
  font-size: 12.5px;
  line-height: 1;
  white-space: nowrap;
  color: var(--md-text-3);
}
.md-settings__pref-state.is-on {
  color: var(--md-primary);
  font-weight: 600;
}
.md-settings__tree {
  max-height: 46vh;
  overflow: auto;
  border: 1px solid var(--md-border);
  border-radius: 8px;
  padding: 8px;
}
.md-settings__node {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
/* 已勾（即已隐藏）的项压暗并划线：这一栏叫「隐藏内容」，勾 = 不给人看 */
.md-settings__node .is-hidden-now {
  color: var(--md-text-3);
  text-decoration: line-through;
}
/* 弹窗内操作统一居中成组，主次按钮严格在同一基线上 */
.md-settings__actions {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  padding-bottom: 14px;
}
.md-settings__badge {
  margin-left: 4px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--md-primary-soft);
  color: var(--md-primary);
  font-size: 11px;
  line-height: 16px;
}
</style>
