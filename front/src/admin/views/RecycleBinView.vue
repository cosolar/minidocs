<script setup lang="ts">
/**
 * 组织回收站：列出已删除的知识库，支持还原、彻底删除与清空。
 *
 * <p>删除知识库改为软删除后，内容会在这里保留 30 天（到期由后端定时任务彻底清除）。
 * 仅组织管理员可进入；普通成员在侧边栏看不到入口，直接访问接口也会被后端拒绝。</p>
 */
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { recycleApi } from '@/admin/api'
import AdminPageHeader from '@/admin/components/AdminPageHeader.vue'
import MdIcon from '@/admin/components/MdIcon.vue'
import type { RecycleKbVO } from '@/shared/api/types'

const loading = ref(false)
const list = ref<RecycleKbVO[]>([])
const restoringId = ref<number | null>(null)
const purgingId = ref<number | null>(null)
const emptying = ref(false)

async function load() {
  loading.value = true
  try {
    list.value = await recycleApi.list()
  } finally {
    loading.value = false
  }
}

async function restore(row: RecycleKbVO) {
  restoringId.value = row.id
  try {
    const restored = await recycleApi.restore(row.id)
    ElMessage.success(`已还原「${restored.name}」`)
    await load()
  } finally {
    restoringId.value = null
  }
}

async function purge(row: RecycleKbVO) {
  try {
    await ElMessageBox.confirm(
      `彻底删除后「${row.name}」的文档、资源与封面将无法恢复。`,
      `彻底删除「${row.name}」？`,
      { type: 'warning', confirmButtonText: '彻底删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch {
    return
  }
  purgingId.value = row.id
  try {
    await recycleApi.remove(row.id)
    ElMessage.success('已彻底删除')
    await load()
  } finally {
    purgingId.value = null
  }
}

async function emptyAll() {
  if (!list.value.length) return
  try {
    await ElMessageBox.confirm(
      `回收站里的 ${list.value.length} 个知识库将被彻底删除，无法恢复。`,
      '清空回收站？',
      { type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch {
    return
  }
  emptying.value = true
  try {
    const result = await recycleApi.empty()
    ElMessage.success(`已彻底删除 ${result.removed} 个知识库`)
    await load()
  } finally {
    emptying.value = false
  }
}

function splitTime(value?: string) {
  const [date, time] = (value || '').split(' ')
  return { date: date || '—', time: time || '' }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="md-page">
    <AdminPageHeader
      hero
      icon="trash"
      eyebrow="组织管理"
      title="回收站"
      description="删除的知识库会在这里保留 30 天，期间可以随时还原；到期后会自动彻底清除。"
    >
      <template #actions>
        <el-button type="danger" plain :disabled="!list.length" :loading="emptying" @click="emptyAll">
          <MdIcon name="trash" :size="14" />清空回收站
        </el-button>
      </template>
    </AdminPageHeader>

    <section class="md-card-panel">
      <div class="md-panel-body" v-loading="loading">
        <div v-if="!loading && list.length === 0" class="md-empty">
          <span class="md-empty__icon"><MdIcon name="trash" :size="22" /></span>
          <div class="md-empty__title">回收站是空的</div>
          <p class="md-empty__desc">
            删除的知识库会先移到这里，保留期内可以还原到原来的位置（原链接标识被占用时会自动换一个新的）。
          </p>
        </div>

        <el-table v-else :data="list" style="width: 100%">
          <el-table-column label="知识库" min-width="240">
            <template #default="{ row }">
              <div class="md-recycle-cell">
                <span class="md-recycle-cell__icon"><MdIcon name="books" :size="16" /></span>
                <div class="md-recycle-cell__text">
                  <strong>{{ row.name }}</strong>
                  <small v-if="row.description">{{ row.description }}</small>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="原链接标识" min-width="140">
            <template #default="{ row }"><span class="md-recycle-slug">{{ row.slug }}</span></template>
          </el-table-column>
          <el-table-column label="篇数" width="80" align="center">
            <template #default="{ row }">{{ row.docCount }}</template>
          </el-table-column>
          <el-table-column label="删除时间" width="150">
            <template #default="{ row }">
              <span class="md-tbl-time">
                <strong>{{ splitTime(row.deletedAt).date }}</strong>
                <small>{{ splitTime(row.deletedAt).time }}</small>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="自动清除" width="150">
            <template #default="{ row }">
              <span class="md-tbl-time">
                <strong>{{ splitTime(row.expiresAt).date }}</strong>
                <small>{{ splitTime(row.expiresAt).time }}</small>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="160" align="right">
            <template #default="{ row }">
              <el-button link type="primary" :loading="restoringId === row.id" @click="restore(row)">
                还原
              </el-button>
              <el-button link type="danger" :loading="purgingId === row.id" @click="purge(row)">
                彻底删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.md-recycle-cell { display: flex; align-items: center; gap: 10px; min-width: 0; }
.md-recycle-cell__icon {
  width: 32px; height: 32px; flex-shrink: 0;
  display: grid; place-items: center;
  border-radius: 9px;
  background: var(--md-surface-2, rgba(148, 163, 184, .14));
  color: var(--md-text-3);
}
.md-recycle-cell__text { display: grid; gap: 2px; min-width: 0; }
.md-recycle-cell__text strong { font-size: 13.5px; color: var(--md-text); word-break: break-all; }
.md-recycle-cell__text small {
  font-size: 12px; color: var(--md-text-3);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px;
}
.md-recycle-slug { font-size: 12.5px; color: var(--md-text-2); word-break: break-all; }
</style>
