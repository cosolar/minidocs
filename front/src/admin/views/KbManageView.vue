<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { downloadKbExport, kbApi, orgApi } from '@/admin/api'
import { portalKbUrl } from '@/shared/portal'
import { appHref } from '@/shared/appBase'
import { can } from '@/shared/api/caps'
import type { KbActionName, KbRosterVO, KbVO, OrgMemberVO } from '@/shared/api/types'
import ShareDialog from '@/admin/components/ShareDialog.vue'
import KbRowActions from '@/admin/components/KbRowActions.vue'
import KbSettingsDialog from '@/admin/components/KbSettingsDialog.vue'
import ImportKbDialog from '@/admin/components/ImportKbDialog.vue'
import AdminPageHeader from '@/admin/components/AdminPageHeader.vue'
import MdIcon from '@/admin/components/MdIcon.vue'
import { useIsMobile } from '@/admin/composables/useIsMobile'
import {
  maintainScopeHint,
  maintainScopeLabel,
  publishStatusChipClass,
  publishStatusHint,
  publishStatusLabel,
  visibilityChipClass,
  visibilityHint,
  visibilityLabel
} from '@/shared/visibility'
import { useSettingsStore } from '@/shared/stores/settings'

const route = useRoute()
const router = useRouter()
const settings = useSettingsStore()

const org = computed(() => String(route.params.org || ''))

/**
 * 窄屏一律走网格（卡片）视图：列表表格的固定操作列需要约 1126px 的内容宽度，
 * 再窄就会盖住「篇数 / 更新」两列。1440 及以下用卡片，视图切换也一并藏掉。
 */
const isCompact = useIsMobile('(max-width: 1440px)')

/**
 * 手机单独一档：卡片在 375px 上每条要吃掉 260px 以上（封面带 + 描述 + 动作栏），
 * 一屏见不到三条，翻七次才看完七个库。手机改用行式列表 —— 一屏能扫到六七条，
 * 动作收进「⋯」。断点与 KbRowActions / admin.css 的 720 严格一致。
 */
const isPhone = useIsMobile('(max-width: 720px)')

const loading = ref(false)
const list = ref<KbVO[]>([])
const total = ref(0)
const query = reactive({
  page: 1,
  size: 12,
  keyword: (route.query.keyword as string) || '',
  sort: 'updated',
  visibility: '' as '' | KbVO['visibility'],
  favored: false
})

/*
 * 新建 / 编辑共用 KbSettingsDialog（与工作区里的「知识库设置」是同一个弹窗）。
 * 列表页只持有开关、模式与当前行；表单状态、封面、标签编辑器、Git 与分享编排都在弹窗内。
 */
const settingsVisible = ref(false)
const settingsMode = ref<'create' | 'edit'>('create')
const settingsKb = ref<KbVO | null>(null)

const shareVisible = ref(false)
const shareTarget = ref<KbVO | null>(null)

/* 从压缩包导入新知识库：弹窗内先建库再走现有导入接口 */
const importVisible = ref(false)

/* --------------------------------------------------------------- 权限（两条正交轴） */
const permVisible = ref(false)
const permTarget = ref<KbVO | null>(null)
const perms = reactive({ visibility: 'org' as KbVO['visibility'], maintainScope: 'owner_only' as NonNullable<KbVO['maintainScope']> })
const roster = ref<KbRosterVO[]>([])
const orgMembers = ref<OrgMemberVO[]>([])
const grant = reactive({ userId: 0, role: 'EDITOR' as KbRosterVO['role'] })
const permSaving = ref(false)
const rosterSaving = ref(false)

/** 名单只在 members 档下产生权利（规范 §2.3），org_all / owner_only 时要把这件事说明白。 */
const rosterEffective = computed(() => perms.maintainScope === 'members')
/**
 * 按钮显隐只看后端下发的动作向量（{@code shared/api/caps} 的 {@code can}），不在前端重抄判定
 * （规范 §2.6）。空向量在那里按「本次没算」放行：漏给值是后端的 bug，代价应当是多显示一个按钮
 * 并被后端 403 挡下，而不是把功能整片藏掉。
 */
const kbCan = (kb: KbVO | null | undefined, action: KbActionName) => can(kb?.myPermissions, action)
const canGovernKb = computed(() => kbCan(permTarget.value, 'KB_MEMBER_MANAGE'))
/** 可授权的人：组织成员里尚未在名单上的那些。 */
const grantCandidates = computed(() => {
  const granted = new Set(roster.value.map((row) => row.userId))
  return orgMembers.value.filter((member) => !granted.has(member.userId) && member.role !== 'OWNER')
})

const viewMode = computed(() => settings.value.kbView)
const hasFilter = computed(() => Boolean(query.keyword.trim() || query.visibility || query.favored))

/**
 * 手机上的筛选条默认折叠。
 *
 * <p>桌面是「搜索 + 可见范围 + 排序 + 收藏」并排一行；到了 375px 每一件都被撑成整行，
 * 五条控件（含计数）把首屏吃掉三分之一，还没看到第一个知识库。窄屏只留搜索与一颗开关，
 * 展开后两个下拉并排、收藏单独一行。</p>
 *
 * <p>折叠容器在宽屏用 {@code display: contents} 退化回原来的排布，两套布局共用同一份 DOM，
 * 筛选项不用两边各写一遍。</p>
 */
const filtersOpen = ref(false)
/** 收起时也得让人知道「列表为什么变短了」：把生效的筛选项数挂在开关上 */
const activeFilterCount = computed(() => {
  let count = 0
  if (query.visibility) count += 1
  if (query.sort !== 'updated') count += 1
  if (query.favored) count += 1
  return count
})

function clearFilters() {
  query.keyword = ''
  query.visibility = ''
  query.favored = false
  query.page = 1
  void load()
}

async function load() {
  loading.value = true
  try {
    const result = await kbApi.page({
      page: query.page,
      size: query.size,
      keyword: query.keyword || undefined,
      sort: query.sort,
      visibility: query.visibility || undefined,
      favored: query.favored || undefined
    })
    list.value = result.list
    total.value = result.total
  } finally {
    loading.value = false
  }
}

watch(
  () => query.keyword,
  (() => {
    let timer: number | undefined
    return () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        query.page = 1
        load()
      }, 320)
    }
  })(),
  { immediate: false }
)

watch(
  () => route.query.keyword,
  (value) => {
    query.keyword = (value as string) || ''
    query.page = 1
    load()
  }
)

/** 新建：以 create 模式打开统一弹窗（表单初始值由弹窗自己重置） */
function openCreate() {
  settingsMode.value = 'create'
  settingsKb.value = null
  settingsVisible.value = true
}

/** 行内编辑：把当前行交给统一弹窗，回填与保存编排都在弹窗内完成 */
function openEdit(kb: KbVO) {
  settingsMode.value = 'edit'
  settingsKb.value = kb
  settingsVisible.value = true
}

/** 弹窗保存成功后刷新列表（新建的库、改名 / 改封面 / 改可见性都要反映到卡片与表格） */
async function onSettingsSaved() {
  await load()
}

/*
 * 新建 / 编辑的表单状态、封面与标签编辑、Git 字段、分享编排已全部迁入
 * KbSettingsDialog，列表页只通过 openCreate / openEdit 控制弹窗。
 */

async function remove(kb: KbVO) {
  await ElMessageBox.confirm(
    `删除后知识库会移入回收站并保留 30 天，期间可随时还原；删除期间分享链接不可访问。`,
    `确认删除「${kb.name}」？`,
    { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消' }
  )
  await kbApi.remove(kb.slug)
  ElMessage.success('已移入回收站')
  await load()
}

async function exportKb(kb: KbVO) {
  try {
    await downloadKbExport(kb.slug, `${kb.name || kb.slug}.zip`)
  } catch (error) {
    ElMessage.error((error as Error).message || '导出知识库失败')
  }
}

async function onImported(kb: KbVO) {
  await load()
  router.push({ name: 'kb-workspace', params: { org: org.value, slug: kb.slug } })
}

async function toggleFavorite(kb: KbVO) {
  const result = await kbApi.favorite(kb.slug, kb.favored)
  kb.favored = result.favored
  ElMessage.success(kb.favored ? '已收藏' : '已取消收藏')
}

/** 打开权限面板：档位与名单一起看，因为名单只在 members 档下才有意义。 */
async function openPerms(kb: KbVO) {
  permTarget.value = { ...kb }
  perms.visibility = kb.visibility
  perms.maintainScope = kb.maintainScope || 'owner_only'
  roster.value = []
  orgMembers.value = []
  grant.userId = 0
  grant.role = 'EDITOR'
  permVisible.value = true
  try {
    roster.value = await kbApi.roster(kb.slug)
    if (canGovernKb.value) {
      orgMembers.value = await orgApi.members()
    }
  } catch {
    /* 拿不到名单说明这一行没有治理权，面板上的档位部分仍然可用 */
  }
}

async function savePerms() {
  const kb = permTarget.value
  if (!kb) return
  permSaving.value = true
  try {
    if (perms.maintainScope !== kb.maintainScope) {
      await kbApi.setMaintainScope(kb.slug, perms.maintainScope)
    }
    if (perms.visibility !== kb.visibility) {
      await kbApi.update(kb.slug, { visibility: perms.visibility })
    }
    ElMessage.success('权限已更新')
    permVisible.value = false
    await load()
  } finally {
    permSaving.value = false
  }
}

async function grantRoster(userId: number, role: KbRosterVO['role'] | null) {
  const kb = permTarget.value
  if (!kb) return
  if (!userId) {
    ElMessage.warning('请选择要授权的人')
    return
  }
  rosterSaving.value = true
  try {
    const row = await kbApi.grantRoster(kb.slug, userId, role)
    if (role === null) {
      roster.value = roster.value.filter((item) => item.userId !== userId)
      grant.userId = 0
      ElMessage.success('已撤销该人的名单授权')
    } else {
      const index = roster.value.findIndex((item) => item.userId === row.userId)
      if (index === -1) roster.value.push(row)
      else roster.value.splice(index, 1, row)
      grant.userId = 0
      ElMessage.success(role === 'EDITOR' ? '已授予编辑权' : '已改为只读')
    }
    /* 档位与名单共同决定这一行的权限向量，列表上的按钮显隐要跟着重取 */
    await load()
  } finally {
    rosterSaving.value = false
  }
}

async function revokeRoster(row: KbRosterVO) {
  await ElMessageBox.confirm(
    `撤销 ${row.displayName || row.username} 在这个库上的维护授权？他仍是组织成员，其它库不受影响。`,
    '撤销授权',
    { type: 'warning', confirmButtonText: '撤销', cancelButtonText: '取消' }
  )
  await grantRoster(row.userId, null)
}

/** 打开面板就完了：现有链接与设置由 ShareDialog 自己按目标键读，两个入口共用一份逻辑 */
function openShare(kb: KbVO) {
  shareTarget.value = kb
  shareVisible.value = true
}

async function copyUrl(url?: string) {
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    ElMessage.success('链接已复制')
  } catch {
    ElMessage.warning('复制失败，请手动选择链接')
  }
}

async function setView(mode: 'grid' | 'list') {
  await settings.patch({ kbView: mode })
}

function portalUrl(kb: KbVO) {
  // 门户阅读页按 /kb/{org}/{slug} 定位：slug 只在组织内唯一，少一段就可能撞到别人的库
  return `${window.location.origin}${appHref(portalKbUrl(kb.tenantSlug, kb.slug))}`
}

function openWorkspace(kb: KbVO) {
  router.push({ name: 'kb-workspace', params: { org: org.value, slug: kb.slug } })
}

function openUrl(url?: string) {
  if (url) window.open(url, '_blank')
}

function hideBrokenImage(event: Event) {
  ;(event.target as HTMLImageElement).style.display = 'none'
}

/** 列表里的「更新」拆成日期 / 时分两行，与分享、审计两页的时间列保持同一读法 */
function splitTime(value?: string) {
  const [date, time] = (value || '').split(' ')
  return { date: date || '—', time: time || '' }
}

/**
 * 行式列表的状态只用两三个字。
 *
 * <p>{@link publishStatusLabel} 给的是「已发布 · 共享」—— 在卡片封面上单独一行读着清楚，
 * 挤进 375px 的第二行就会把「篇数 / 时间」顶出去。口径不变（仍是那一档），只是缩写。</p>
 */
const PUBLISH_SHORT: Record<string, string> = {
  unpublished: '未发布',
  public: '已共享',
  private: '已加密'
}
function publishShortLabel(value?: string) {
  return PUBLISH_SHORT[value || 'unpublished'] || PUBLISH_SHORT.unpublished
}

/** "2026-11-05" → "11-05"：行内只关心近况，年份挤在 375px 里没有信息量 */
function shortDate(value?: string) {
  const { date } = splitTime(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(5) : date
}

/** 行首方块里的那一个字：中文取首字，英文取首字母大写（"AI Agent" → "A"） */
function initialOf(name?: string) {
  const first = (name || '').trim().charAt(0)
  return first ? first.toUpperCase() : '·'
}

/** 知识库的身份色：按 slug 固定，列表里同一个库每次都是同一块颜色 */
function tileTone(kb: KbVO) {
  const key = kb.slug || kb.name || ''
  let hash = 0
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return hash % 6
}

const pageCount = computed(() => Math.max(1, Math.ceil(total.value / query.size)))

onMounted(async () => {
  await load()
  /*
   * 门户顶栏的「新建知识库」以 ?new=1 直达（组织只能从地址栏来，见 EntryView 的改写）。
   * 弹窗开完就把标记擦掉，否则刷新一次就再弹一次。
   */
  if (route.query.new) {
    openCreate()
    void router.replace({ query: {} })
  }
})

/** 顶栏切换组织时组件被复用，参数变了必须重查：否则会看到上一个组织的库。 */
watch(org, () => {
  query.page = 1
  void load()
})
</script>

<template>
  <div class="md-page">
    <AdminPageHeader
      hero
      icon="books"
      eyebrow="组织管理"
      title="知识库管理"
      description="集中管理组织内的知识库：建库、调整可见范围、维护名单，以及把内容公开到首页。"
    >
      <template #actions>
        <el-button @click="importVisible = true">
          <MdIcon name="upload" :size="14" />导入压缩包
        </el-button>
        <el-button type="primary" @click="openCreate">
          <MdIcon name="plus" :size="14" />新建知识库
        </el-button>
      </template>
    </AdminPageHeader>

    <div class="md-toolbar">
      <el-input
        v-model="query.keyword"
        class="md-toolbar__search"
        placeholder="搜索名称 / 描述 / 标签"
        clearable
        style="width: 240px"
      />
      <!-- 只在窄屏出现：把三个筛选项收进抽屉，换来一整屏的内容 -->
      <button
        type="button"
        class="md-toolbar__filter-btn"
        :class="{ 'is-on': activeFilterCount > 0 }"
        :aria-expanded="filtersOpen"
        aria-controls="md-kb-filters"
        @click="filtersOpen = !filtersOpen"
      >
        <MdIcon name="checklist" :size="15" />
        <span>筛选</span>
        <span v-if="activeFilterCount" class="md-toolbar__filter-count">{{ activeFilterCount }}</span>
      </button>
      <div id="md-kb-filters" class="md-toolbar__filters" :class="{ 'is-open': filtersOpen }">
        <el-select v-model="query.visibility" placeholder="全部可见范围" clearable style="width: 160px" @change="load">
          <el-option label="所有登录用户" value="public" />
          <el-option label="本组织成员" value="org" />
          <el-option label="仅维护名单" value="private" />
        </el-select>
        <el-select v-model="query.sort" style="width: 140px" @change="load">
          <el-option label="最近更新" value="updated" />
          <el-option label="创建时间" value="created" />
          <el-option label="名称" value="name" />
        </el-select>
        <el-checkbox v-model="query.favored" @change="load">仅看收藏</el-checkbox>
      </div>
      <span class="md-toolbar__spacer" />
      <span class="md-toolbar__hint">共 {{ total }} 个知识库</span>
      <el-radio-group
        v-if="!isCompact"
        :model-value="viewMode"
        size="small"
        @change="(value) => setView(value as 'grid' | 'list')"
      >
        <el-radio-button value="grid">网格</el-radio-button>
        <el-radio-button value="list">列表</el-radio-button>
      </el-radio-group>
    </div>

    <section class="md-card-panel md-kb-panel" :class="{ 'md-table-card': viewMode === 'list' && !isCompact }">
    <div class="md-panel-body" v-loading="loading">
      <div v-if="!loading && list.length === 0" class="md-empty">
        <span class="md-empty__icon"><MdIcon name="books" :size="22" /></span>
        <div class="md-empty__title">{{ hasFilter ? '没有匹配的知识库' : '还没有知识库' }}</div>
        <p class="md-empty__desc">
          {{ hasFilter
            ? '换个关键字，或清除可见范围 / 收藏筛选后再试。'
            : '直接新建一个知识库，或从线上仓库同步内容；内容和权限都在这里集中管理。' }}
        </p>
        <el-button v-if="hasFilter" @click="clearFilters">
          <MdIcon name="close" :size="14" />清除筛选
        </el-button>
        <el-button v-else type="primary" @click="openCreate">
          <MdIcon name="plus" :size="14" />新建知识库
        </el-button>
      </div>

      <!--
        列表：一行一个库，把「谁能读 / 谁能改 / 多少篇」并排成列，扫一眼就能比对。
        这是网格的另一种读法，不是另一套功能，所以动作列直接复用 KbRowActions。
      -->
      <!--
        列宽是按「固定列之和 + 弹性列下限 ≤ 容器」配的，别随手加宽：
        el-table 用的是 table-layout: fixed，一旦列之和超过容器宽度就变成内部横向滚动，
        而「操作」列是 fixed="right" 的浮层——它会正好盖住「更新」那一格，
        日期看着像被截成了「2026-」。

        「操作」列用紧凑胶囊按钮：进入 / 分享 / 编辑 / 权限 + 图标式「更多」，
        320px 足够一行排完；再加文字标签就会折行，也会把「更新」挤成半截日期。
      -->
      <el-table v-else-if="viewMode === 'list' && !isCompact" :data="list" style="width: 100%">
        <el-table-column min-width="190">
          <template #header>
            <span class="md-th"><MdIcon name="books" :size="14" />名称</span>
          </template>
          <template #default="{ row }">
            <div class="md-kb-cell__name">
              <span class="md-kb-cell__thumb md-tile" :class="`md-tile--t${tileTone(row)}`">
                <MdIcon v-if="!row.coverSrc" name="bookOpen" :size="20" />
                <img v-if="row.coverSrc" :src="row.coverSrc" alt="" loading="lazy" @error="hideBrokenImage">
              </span>
              <span class="md-kb-cell__text">
                <strong>
                  {{ row.name }}
                  <MdIcon v-if="row.favored" name="star" :size="13" class="md-kb-cell__star" title="已收藏" />
                  <span v-if="row.sourceType === 'git'" class="md-ad-chip md-ad-chip--cloud" title="云端知识库">云端</span>
                </strong>
                <small v-if="row.directoryPath">{{ row.directoryPath }}</small>
              </span>
            </div>
          </template>
        </el-table-column>
        <el-table-column width="124">
          <template #header>
            <span class="md-th"><MdIcon name="eye" :size="14" />可见范围</span>
          </template>
          <template #default="{ row }">
            <span
              class="md-ad-chip"
              :class="visibilityChipClass(row.visibility)"
              :title="visibilityHint(row.visibility)"
            >
              {{ visibilityLabel(row.visibility) }}
            </span>
          </template>
        </el-table-column>
        <!--
          发布状态独立成列，不与「可见范围」合并成一列「公开/私有」：
          前者答的是「平台内谁能读」，后者答的是「门户上出去了没有、要不要口令」，
          两者正交（私有库可以已发布，公开库也可以没发布）。合成一列就回到老问题上去了。
        -->
        <el-table-column width="116">
          <template #header>
            <span class="md-th"><MdIcon name="globe" :size="14" />发布状态</span>
          </template>
          <template #default="{ row }">
            <span
              class="md-ad-chip"
              :class="publishStatusChipClass(row.shareStatus)"
              :title="publishStatusHint(row.shareStatus)"
            >
              {{ publishStatusLabel(row.shareStatus) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column width="92">
          <template #header>
            <span class="md-th"><MdIcon name="key" :size="14" />可写</span>
          </template>
          <template #default="{ row }">
            <span :title="maintainScopeHint(row.maintainScope)">{{ maintainScopeLabel(row.maintainScope) }}</span>
          </template>
        </el-table-column>
        <el-table-column min-width="120" show-overflow-tooltip>
          <template #header>
            <span class="md-th"><MdIcon name="file" :size="14" />描述</span>
          </template>
          <template #default="{ row }">{{ row.description || '—' }}</template>
        </el-table-column>
        <el-table-column width="72" align="center">
          <template #header>
            <span class="md-th md-th--center"><MdIcon name="list" :size="14" />篇数</span>
          </template>
          <template #default="{ row }"><span class="md-tbl-num">{{ row.docCount }}</span></template>
        </el-table-column>
        <el-table-column width="140">
          <template #header>
            <span class="md-th"><MdIcon name="clock" :size="14" />更新</span>
          </template>
          <template #default="{ row }">
            <span class="md-tbl-time">
              <strong>{{ splitTime(row.updatedText).date }}</strong>
              <small>{{ splitTime(row.updatedText).time }}</small>
            </span>
          </template>
        </el-table-column>
        <el-table-column width="320" fixed="right" align="right">
          <template #header>
            <span class="md-th"><MdIcon name="gear" :size="14" />操作</span>
          </template>
          <template #default="{ row }">
            <KbRowActions
              :kb="row"
              dense
              @workspace="openWorkspace(row)"
              @share="openShare(row)"
              @edit="openEdit(row)"
              @perms="openPerms(row)"
              @favorite="toggleFavorite(row)"
              @copy="copyUrl(portalUrl(row))"
              @export="exportKb(row)"
              @remove="remove(row)"
            />
          </template>
        </el-table-column>
      </el-table>

      <!--
        手机：行式列表，一条一行。

        卡片那套规矩在 375px 上是纯支出：封面带 84px 只负责氛围、描述长度不可控会把行撑到
        三行、底部整条动作栏再占 40px —— 一条就吃掉 260px 以上，一屏见不到三条。
        这里只留「缩略块 + 名称 + 一行事实 + ⋯」，整行可点进工作区，动作收进菜单。
        仍然用一个整体容器装所有行（内部靠分隔线分开），不是一库一卡。
      -->
      <div v-else-if="isPhone" class="md-kb-rows">
        <article
          v-for="kb in list"
          :key="kb.id"
          class="md-kb-row"
          tabindex="0"
          @click="openWorkspace(kb)"
          @keydown.enter="openWorkspace(kb)"
        >
          <!--
            首字色块，不是封面缩略：这里的封面几乎都是竖版海报（标题 + 副标题），
            压到 30px 只剩一团糊字，认不出库、还要多发 7 个图片请求。
            首字 + 按 slug 固定的身份色，一眼能区分，也不依赖 /cover 接口。
          -->
          <span class="md-kb-row__thumb md-tile" :class="`md-tile--t${tileTone(kb)}`" aria-hidden="true">
            {{ initialOf(kb.name) }}
          </span>

          <div class="md-kb-row__main">
            <div class="md-kb-row__title">
              <span class="md-kb-row__name">{{ kb.name }}</span>
              <MdIcon v-if="kb.favored" name="star" :size="12" class="md-kb-row__fav" title="已收藏" />
              <MdIcon
                v-if="kb.sourceType === 'git'"
                name="cloud"
                :size="13"
                class="md-kb-row__cloud"
                title="云端知识库"
              />
            </div>
            <div class="md-kb-row__meta">
              <span
                class="md-kb-row__state"
                :class="`is-${kb.shareStatus || 'unpublished'}`"
                :title="publishStatusHint(kb.shareStatus)"
              >
                <i />{{ publishShortLabel(kb.shareStatus) }}
              </span>
              <span :title="visibilityHint(kb.visibility)">{{ visibilityLabel(kb.visibility) }}</span>
              <span>{{ kb.docCount }} 篇</span>
              <span class="md-kb-row__time">{{ shortDate(kb.updatedText) }}</span>
            </div>
          </div>

          <KbRowActions
            :kb="kb"
            sheet
            @workspace="openWorkspace(kb)"
            @share="openShare(kb)"
            @edit="openEdit(kb)"
            @perms="openPerms(kb)"
            @favorite="toggleFavorite(kb)"
            @copy="copyUrl(portalUrl(kb))"
            @export="exportKb(kb)"
            @remove="remove(kb)"
          />
        </article>

        <button type="button" class="md-kb-rows__create" @click="openCreate">
          <MdIcon name="plus" :size="16" />新建知识库
        </button>
      </div>

      <div v-else class="md-kb-grid">
        <article v-for="kb in list" :key="kb.id" class="md-kb-card">
          <!-- 封面只当氛围带：来源与发布状态压在右上角，正文就不必再挤一行状态章 -->
          <div class="md-kb-card__cover">
            <span class="md-kb-card__cover-mark" aria-hidden="true"><MdIcon name="bookOpen" :size="21" /></span>
            <img v-if="kb.coverSrc" :src="kb.coverSrc" alt="" loading="lazy" @error="hideBrokenImage" />
            <div class="md-kb-card__badges">
              <span v-if="kb.sourceType === 'git'" class="md-kb-card__badge" title="云端知识库">
                <MdIcon name="cloud" :size="11" />云端
              </span>
              <span
                class="md-kb-card__badge md-kb-card__badge--status"
                :class="`is-${kb.shareStatus || 'unpublished'}`"
                :title="publishStatusHint(kb.shareStatus)"
              >
                <i class="md-kb-card__dot" />{{ publishStatusLabel(kb.shareStatus) }}
              </span>
            </div>
          </div>
          <div class="md-kb-card__body">
            <div class="md-kb-card__title">
              <span class="md-kb-card__name" :title="kb.name">{{ kb.name }}</span>
              <MdIcon v-if="kb.favored" name="star" :size="13" class="md-kb-card__fav" title="已收藏" />
            </div>
            <!-- 两条权限轴各占一章：谁能读（着色）+ 谁能写（中性），与封面上的对外发布态分开 -->
            <div class="md-kb-card__chips">
              <span class="md-ad-chip" :class="visibilityChipClass(kb.visibility)" :title="visibilityHint(kb.visibility)">
                {{ visibilityLabel(kb.visibility) }}
              </span>
              <span class="md-ad-chip md-ad-chip--meta" :title="maintainScopeHint(kb.maintainScope)">
                <MdIcon name="key" :size="11" />可写：{{ maintainScopeLabel(kb.maintainScope) }}
              </span>
            </div>
            <p class="md-kb-card__desc">{{ kb.description || '暂无描述' }}</p>
            <div v-if="kb.tags.length" class="md-kb-card__tags">
              <span v-for="tag in kb.tags" :key="tag" class="md-ad-chip md-ad-chip--tag">{{ tag }}</span>
            </div>
            <div class="md-kb-card__meta">
              <span><MdIcon name="file" :size="12" />{{ kb.docCount }} 篇</span>
              <span><MdIcon name="clock" :size="12" />{{ kb.updatedText }}</span>
            </div>
          </div>
          <div class="md-kb-card__actions">
            <KbRowActions
              :kb="kb"
              @workspace="openWorkspace(kb)"
              @share="openShare(kb)"
              @edit="openEdit(kb)"
              @perms="openPerms(kb)"
              @favorite="toggleFavorite(kb)"
              @copy="copyUrl(portalUrl(kb))"
              @export="exportKb(kb)"
              @remove="remove(kb)"
            />
          </div>
        </article>

        <button type="button" class="md-kb-create" @click="openCreate">
          <span class="md-kb-create__icon"><MdIcon name="plus" :size="20" /></span>
          <strong>新建知识库</strong>
          <small>直接创建或从线上仓库同步</small>
        </button>
      </div>

      <div class="md-table-foot">
        <span class="md-table-foot__summary">
          <MdIcon name="info" :size="13" />共 {{ total }} 条记录，当前第 {{ query.page }} / {{ pageCount }} 页
        </span>
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.size"
          :total="total"
          :page-sizes="[12, 24, 48]"
          layout="sizes, prev, pager, next"
          @current-change="load"
          @size-change="load"
        />
      </div>
    </div>
    </section>

    <!-- 新建 / 编辑：与工作区里的「知识库设置」是同一个弹窗，字段与保存逻辑只维护一份 -->
    <KbSettingsDialog
      v-model="settingsVisible"
      :mode="settingsMode"
      :kb="settingsKb"
      @saved="onSettingsSaved"
    />

    <!-- 从压缩包导入新知识库：建空库后复用现有 zip 导入接口 -->
    <ImportKbDialog v-model="importVisible" @done="onImported" />

    <!-- 分享：与文档工作区共用一个面板（同一套有效期 / 密码 / 撤销，规范 §2.4） -->
    <ShareDialog
      v-model="shareVisible"
      :kb-slug="shareTarget?.slug || ''"
      :title="shareTarget?.name || ''"
      @changed="load"
    />

    <!--
      权限：读轴与写轴同屏，各一个控件（规范 §1.2 的「正交」只有在界面上分开才算落地）。
      名单只写进这个面板，因为它的生效前提就是档位为 members，两者分开呈现会被读成两件事。
    -->
    <el-dialog v-model="permVisible" :title="`权限 · ${permTarget?.name || ''}`" width="620px">
      <el-form label-position="top">
        <el-form-item label="可见范围（平台内谁能读）">
          <el-radio-group v-if="kbCan(permTarget, 'KB_SET_VISIBILITY')" v-model="perms.visibility">
            <el-radio-button value="org">本组织成员</el-radio-button>
            <el-radio-button value="private">仅维护名单</el-radio-button>
            <el-radio-button value="public">所有登录用户</el-radio-button>
          </el-radio-group>
          <span v-else class="md-ad-sub">{{ visibilityLabel(perms.visibility) }} · 只有创建者与组织管理员能改</span>
          <div class="md-form-hint">{{ visibilityHint(perms.visibility) }}</div>
        </el-form-item>

        <el-form-item v-if="canGovernKb" label="维护档位（谁能改）">
          <el-radio-group v-model="perms.maintainScope">
            <el-radio-button value="owner_only">仅我自己</el-radio-button>
            <el-radio-button value="members">维护名单</el-radio-button>
            <el-radio-button value="org_all">全组织可写</el-radio-button>
          </el-radio-group>
          <div class="md-form-hint">{{ maintainScopeHint(perms.maintainScope) }}</div>
        </el-form-item>
      </el-form>

      <template v-if="canGovernKb">
        <el-alert
          v-if="!rosterEffective"
          type="warning"
          :closable="false"
          show-icon
          style="margin-bottom: 12px"
          title="当前档位下，维护名单上的授权不产生任何权利；把档位改成「维护名单」后这些行才会生效。"
        />
        <div class="md-panel-head" style="padding-left: 0">
          <h2>维护名单</h2>
          <span class="md-ad-chip">{{ roster.length }} 人</span>
        </div>
        <p v-if="!roster.length" class="md-ad-sub">名单为空。members 档下没有任何人能写这个库。</p>
        <div v-for="row in roster" :key="row.userId" class="md-ad-row">
          <div class="md-ad-row__main">
            <div class="md-ad-row__title">
              <span>{{ row.displayName || row.username }}</span>
              <span class="md-ad-sub">@{{ row.username }}</span>
              <span class="md-ad-chip" :class="row.role === 'EDITOR' ? '' : 'md-ad-chip--private'">
                {{ row.role === 'EDITOR' ? '可写' : '只读' }}
              </span>
              <span v-if="!row.orgMember" class="md-ad-chip md-ad-chip--private" title="这人已不在组织里，这一行当前不产生权利">
                已离组
              </span>
            </div>
          </div>
          <div class="md-ad-row__actions">
            <el-button
              v-if="row.role === 'VIEWER'"
              size="small"
              link
              type="primary"
              :loading="rosterSaving"
              @click="grantRoster(row.userId, 'EDITOR')"
            >
              <MdIcon name="edit" :size="13" />改为可写
            </el-button>
            <el-button
              v-else
              size="small"
              link
              type="primary"
              :loading="rosterSaving"
              @click="grantRoster(row.userId, 'VIEWER')"
            >
              <MdIcon name="eye" :size="13" />改为只读
            </el-button>
            <el-button size="small" link type="danger" :loading="rosterSaving" @click="revokeRoster(row)">
              <MdIcon name="trash" :size="13" />撤销
            </el-button>
          </div>
        </div>

        <div class="md-ad-row" style="margin-top: 10px">
          <el-select v-model="grant.userId" filterable placeholder="选择组织成员" style="width: 220px">
            <el-option
              v-for="member in grantCandidates"
              :key="member.userId"
              :label="`${member.displayName || member.username}（@${member.username}）`"
              :value="member.userId"
            />
          </el-select>
          <el-select v-model="grant.role" style="width: 120px">
            <el-option label="可写（EDITOR）" value="EDITOR" />
            <el-option label="只读（VIEWER）" value="VIEWER" />
          </el-select>
          <el-button
            type="primary"
            plain
            :loading="rosterSaving"
            :disabled="!grant.userId"
            @click="grantRoster(grant.userId, grant.role)"
          >
            <MdIcon name="user-plus" :size="14" />授权
          </el-button>
        </div>
        <p v-if="!grantCandidates.length" class="md-copy-hint">
          组织里还没有可授权的人（名单不含你自己与 OWNER —— 他们的权限不经名单）。
        </p>
      </template>

      <template #footer>
        <el-button @click="permVisible = false">
          <MdIcon name="close" :size="14" />关闭
        </el-button>
        <el-button type="primary" :loading="permSaving" @click="savePerms">
          <MdIcon name="check" :size="14" />保存权限
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>
