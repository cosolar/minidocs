<script setup lang="ts">
/**
 * 还原备份弹窗：先选目标组织并解析备份（冲突检测），再按需选择还原方式，最后展示结果。
 *
 * <p>两种入口共用：服务器上已有的备份（{@code kind='stored'}）与上传的外部备份包
 * （{@code kind='upload'}）。上传包在解析时会落到服务端暂存区，凭返回的 uploadToken 还原，
 * 避免大文件在确认时再传一遍。</p>
 */
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { backupApi } from '@/admin/api'
import MdIcon from '@/admin/components/MdIcon.vue'
import type {
  BackupPreviewVO, BackupRestoreResultVO, BackupTenantVO
} from '@/shared/api/types'

const props = defineProps<{
  modelValue: boolean
  kind: 'stored' | 'upload'
  backupId?: number
  filename?: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'done'): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const step = ref<'config' | 'preview' | 'done'>('config')
const tenants = ref<BackupTenantVO[]>([])
const tenantsLoaded = ref(false)
const targetTenantId = ref<number | null>(null)
const file = ref<File | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const inspecting = ref(false)
const restoring = ref(false)
const preview = ref<BackupPreviewVO | null>(null)
const strategy = ref<'overwrite' | 'new' | ''>('')
const result = ref<BackupRestoreResultVO | null>(null)

const hasConflict = computed(() => !!preview.value?.items.some((item) => item.conflict))
const failedItems = computed(() => (result.value?.items ?? []).filter((item) => !item.success))

function reset() {
  step.value = 'config'
  targetTenantId.value = null
  file.value = null
  preview.value = null
  strategy.value = ''
  result.value = null
  inspecting.value = false
  restoring.value = false
}

async function loadTenants() {
  if (tenantsLoaded.value) return
  tenants.value = await backupApi.tenants()
  tenantsLoaded.value = true
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      reset()
      void loadTenants()
    }
  }
)

function pickFile() {
  fileInput.value?.click()
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  file.value = input.files?.[0] ?? null
  input.value = ''
}

async function inspect() {
  if (!targetTenantId.value) {
    ElMessage.warning('请先选择还原到哪个组织')
    return
  }
  if (props.kind === 'upload' && !file.value) {
    ElMessage.warning('请选择备份文件')
    return
  }
  inspecting.value = true
  try {
    const data = props.kind === 'stored'
      ? await backupApi.inspectStored(props.backupId as number, targetTenantId.value)
      : await backupApi.inspectUpload(file.value as File, targetTenantId.value)
    preview.value = data
    strategy.value = data.items.some((item) => item.conflict) ? '' : 'new'
    step.value = 'preview'
  } finally {
    inspecting.value = false
  }
}

async function doRestore() {
  if (!preview.value) return
  if (hasConflict.value && !strategy.value) {
    ElMessage.warning('请选择冲突时的还原方式')
    return
  }
  if (strategy.value === 'overwrite') {
    const conflictCount = preview.value.items.filter((item) => item.conflict).length
    try {
      await ElMessageBox.confirm(
        `将用备份内容替换 ${conflictCount} 个现有知识库，原有文档会被删除且无法恢复。确定继续吗？`,
        '强制覆盖确认',
        { type: 'warning', confirmButtonText: '确定覆盖', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
  }
  restoring.value = true
  try {
    result.value = await backupApi.restore({
      uploadToken: preview.value.uploadToken,
      backupId: preview.value.backupId,
      targetTenantId: preview.value.targetTenantId,
      strategy: strategy.value || 'new'
    })
    step.value = 'done'
    emit('done')
    if (result.value.failed === 0) {
      ElMessage.success('备份已还原')
    } else {
      ElMessage.warning(`还原完成，但有 ${result.value.failed} 个知识库失败`)
    }
  } finally {
    restoring.value = false
  }
}

function formatTime(value?: string) {
  if (!value) return '—'
  return value.replace('T', ' ')
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="还原备份"
    width="620px"
    :close-on-click-modal="false"
    class="md-backup-dialog"
  >
    <div class="md-restore">
      <template v-if="step === 'config'">
        <div class="md-restore__source">
          <MdIcon name="save" :size="15" />
          <span v-if="kind === 'stored'">服务器上的备份：{{ filename || '' }}</span>
          <span v-else>上传从其他站点导出的备份包，把知识库迁移到当前站点</span>
        </div>
        <el-form label-position="top">
          <el-form-item label="还原到哪个组织">
            <el-select v-model="targetTenantId" placeholder="请选择目标组织" style="width: 100%">
              <el-option
                v-for="tenant in tenants"
                :key="tenant.id"
                :label="`${tenant.name}（${tenant.slug}）${tenant.personal ? ' · 个人' : ''}`"
                :value="tenant.id"
              />
            </el-select>
          </el-form-item>
          <el-form-item v-if="kind === 'upload'" label="备份文件">
            <div class="md-restore__file">
              <el-button @click="pickFile">
                <MdIcon name="upload" :size="14" />选择备份文件
              </el-button>
              <span class="md-restore__filename">{{ file?.name || '尚未选择（仅支持本站导出的 .zip 备份包）' }}</span>
              <input ref="fileInput" type="file" accept=".zip,application/zip" hidden @change="onFileChange" />
            </div>
          </el-form-item>
        </el-form>
        <p class="md-restore__hint">
          解析后会列出备份里的知识库；若目标组织已有同名知识库，可以选择强制覆盖或创建新知识库。
        </p>
      </template>

      <template v-else-if="step === 'preview' && preview">
        <div class="md-restore__summary">
          <span>备份时间：{{ formatTime(preview.createdAt) }}</span>
          <span>来源版本：{{ preview.appVersion || '未知' }}</span>
          <span>内容：{{ preview.kbCount }} 个知识库 · {{ preview.docCount }} 篇文档</span>
          <span>还原到：{{ preview.targetTenantName }}</span>
        </div>

        <div class="md-restore__list">
          <div
            v-for="item in preview.items"
            :key="item.index"
            class="md-restore__item"
            :class="{ 'is-conflict': item.conflict }"
          >
            <div class="md-restore__item-main">
              <strong>{{ item.name }}</strong>
              <span>
                {{ item.docCount }} 篇文档
                <template v-if="item.originalTenantName"> · 原组织 {{ item.originalTenantName }}</template>
              </span>
            </div>
            <el-tag v-if="item.conflict" type="warning" effect="plain" size="small">
              与「{{ item.conflictName }}」冲突
            </el-tag>
            <el-tag v-else type="success" effect="plain" size="small">新建</el-tag>
          </div>
        </div>

        <template v-if="hasConflict">
          <el-alert
            type="warning"
            :closable="false"
            show-icon
            title="目标组织里已有同名知识库，请选择还原方式"
            description="「创建新知识库」会保留现有内容，另行新建一份；「强制覆盖」会用备份内容替换现有知识库，原内容会被删除且无法恢复。"
          />
          <el-radio-group v-model="strategy" class="md-restore__strategy">
            <el-radio value="new">创建新知识库（保留现有知识库）</el-radio>
            <el-radio value="overwrite">强制覆盖（替换现有知识库，原内容会被删除）</el-radio>
          </el-radio-group>
        </template>
        <el-alert
          v-else
          type="info"
          :closable="false"
          show-icon
          title="没有冲突，备份里的知识库将全部创建为新知识库。"
        />
      </template>

      <template v-else-if="step === 'done' && result">
        <el-alert
          :type="result.failed ? 'warning' : 'success'"
          :closable="false"
          show-icon
          :title="result.failed ? `还原完成，但有 ${result.failed} 个知识库失败` : '还原完成'"
        />
        <div class="md-restore__summary">
          <span>新建 {{ result.created }} 个</span>
          <span>覆盖 {{ result.overwritten }} 个</span>
          <span>失败 {{ result.failed }} 个</span>
        </div>
        <div v-if="result.warnings.length" class="md-restore__warnings">
          <p v-for="(warning, index) in result.warnings" :key="index">· {{ warning }}</p>
        </div>
        <div v-if="failedItems.length" class="md-restore__list">
          <div v-for="item in failedItems" :key="item.index" class="md-restore__item is-conflict">
            <div class="md-restore__item-main">
              <strong>{{ item.name }}</strong>
              <span>{{ item.message }}</span>
            </div>
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="md-restore__footer">
        <template v-if="step === 'config'">
          <el-button @click="visible = false">取消</el-button>
          <el-button type="primary" :loading="inspecting" @click="inspect">解析备份</el-button>
        </template>
        <template v-else-if="step === 'preview'">
          <el-button @click="step = 'config'">上一步</el-button>
          <el-button type="primary" :loading="restoring" @click="doRestore">开始还原</el-button>
        </template>
        <template v-else>
          <el-button type="primary" @click="visible = false">完成</el-button>
        </template>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.md-restore { display: grid; gap: 12px; }
.md-restore__source {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 12px; border-radius: 10px;
  background: var(--md-surface-2, rgba(148, 163, 184, .12));
  color: var(--md-text-2); font-size: 13px;
}
.md-restore__file { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.md-restore__filename { color: var(--md-text-3); font-size: 12.5px; word-break: break-all; }
.md-restore__hint { margin: 0; color: var(--md-text-3); font-size: 12.5px; line-height: 1.6; }
.md-restore__summary {
  display: flex; flex-wrap: wrap; gap: 6px 16px;
  color: var(--md-text-2); font-size: 13px;
}
.md-restore__list { display: grid; gap: 8px; max-height: 240px; overflow-y: auto; }
.md-restore__item {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 9px 12px; border: 1px solid var(--md-border); border-radius: 10px;
}
.md-restore__item.is-conflict { border-color: rgba(245, 158, 11, .45); }
.md-restore__item-main { display: grid; gap: 2px; min-width: 0; }
.md-restore__item-main strong { font-size: 13.5px; color: var(--md-text); word-break: break-all; }
.md-restore__item-main span { font-size: 12px; color: var(--md-text-3); word-break: break-all; }
.md-restore__strategy { display: grid; gap: 4px; }
.md-restore__warnings { display: grid; gap: 4px; color: var(--md-text-2); font-size: 12.5px; }
.md-restore__warnings p { margin: 0; line-height: 1.6; }
.md-restore__footer { display: flex; justify-content: center; gap: 8px; }
</style>
