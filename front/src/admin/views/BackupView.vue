<script setup lang="ts">
/**
 * 数据备份：定时策略（开关 / Cron / 保留份数）、手动备份、备份文件下载与还原（路由 {@code /platform/backups}）。
 *
 * <p>门槛是平台角色（路由 meta.platformAdmin + 后端 {@code /api/platform/backups} 的 AdminInterceptor）：
 * 备份包含全站所有组织的内容，不属于任何单个组织。</p>
 *
 * <p>手动备份在服务端异步执行，提交后轮询 {@code /status} 直到结束，再刷新列表。</p>
 */
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { backupApi, downloadBackup } from '@/admin/api'
import AdminPageHeader from '@/admin/components/AdminPageHeader.vue'
import MdIcon from '@/admin/components/MdIcon.vue'
import RestoreBackupDialog from '@/admin/components/RestoreBackupDialog.vue'
import HelpTip from '@/shared/components/HelpTip.vue'
import type { BackupConfigVO, BackupStatusVO, BackupVO } from '@/shared/api/types'

const cronPresets = [
  { label: '每天凌晨 3 点', value: '0 0 3 * * *' },
  { label: '每天凌晨 2 点', value: '0 0 2 * * *' },
  { label: '每 6 小时一次', value: '0 0 */6 * * *' },
  { label: '每周一凌晨 3 点', value: '0 0 3 * * MON' },
  { label: '每月 1 日凌晨 3 点', value: '0 0 3 1 * *' }
]

const loading = ref(true)
const savingConfig = ref(false)
const downloadingId = ref<number | null>(null)
const serverConfig = ref<BackupConfigVO | null>(null)
const backups = ref<BackupVO[]>([])
const status = ref<BackupStatusVO>({ running: false })
const config = reactive({ enabled: false, cron: '0 0 3 * * *', keepCount: 7 })

const restore = reactive<{
  visible: boolean
  kind: 'stored' | 'upload'
  backupId?: number
  filename?: string
}>({ visible: false, kind: 'upload' })

let pollTimer: number | null = null

function applyConfig(data: BackupConfigVO) {
  config.enabled = data.enabled
  config.cron = data.cron
  config.keepCount = data.keepCount
}

async function load() {
  loading.value = true
  try {
    const [cfg, list, st] = await Promise.all([
      backupApi.getConfig(), backupApi.list(), backupApi.status()
    ])
    serverConfig.value = cfg
    applyConfig(cfg)
    backups.value = list
    status.value = st
    if (st.running) startPolling()
  } finally {
    loading.value = false
  }
}

async function saveConfig() {
  if (!config.cron.trim()) {
    ElMessage.warning('请填写定时规则')
    return
  }
  savingConfig.value = true
  try {
    const data = await backupApi.updateConfig({
      enabled: config.enabled,
      cron: config.cron.trim(),
      keepCount: config.keepCount
    })
    serverConfig.value = data
    applyConfig(data)
    ElMessage.success('备份设置已保存')
    backups.value = await backupApi.list()
  } finally {
    savingConfig.value = false
  }
}

async function runBackup() {
  try {
    status.value = await backupApi.run()
    ElMessage.info('已开始备份，请稍候…')
    startPolling()
  } catch {
    /* 错误已由请求层提示（如已有任务正在进行） */
  }
}

function startPolling() {
  stopPolling()
  pollTimer = window.setInterval(() => {
    void pollStatus()
  }, 1500)
}

function stopPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
}

async function pollStatus() {
  try {
    const st = await backupApi.status()
    status.value = st
    if (!st.running) {
      stopPolling()
      backups.value = await backupApi.list()
      if (st.lastSuccess === true) {
        ElMessage.success(st.lastMessage || '备份完成')
      } else if (st.lastSuccess === false) {
        ElMessage.error(st.lastMessage || '备份失败')
      }
    }
  } catch {
    stopPolling()
  }
}

async function download(row: BackupVO) {
  downloadingId.value = row.id
  try {
    await downloadBackup(row.id, row.filename)
  } catch (error) {
    ElMessage.error((error as Error).message || '备份下载失败')
  } finally {
    downloadingId.value = null
  }
}

async function remove(row: BackupVO) {
  try {
    await ElMessageBox.confirm(
      `确定删除备份「${row.filename}」吗？删除后无法恢复。`,
      '删除备份',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await backupApi.remove(row.id)
  backups.value = await backupApi.list()
  ElMessage.success('备份已删除')
}

function openStoredRestore(row: BackupVO) {
  restore.kind = 'stored'
  restore.backupId = row.id
  restore.filename = row.filename
  restore.visible = true
}

function openUploadRestore() {
  restore.kind = 'upload'
  restore.backupId = undefined
  restore.filename = undefined
  restore.visible = true
}

async function onRestored() {
  backups.value = await backupApi.list()
}

function formatTime(value?: string) {
  if (!value) return '—'
  return value.replace('T', ' ')
}

function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  stopPolling()
})
</script>

<template>
  <div v-loading="loading" class="md-page">
    <AdminPageHeader
      eyebrow="站点"
      title="数据备份"
      description="定时或手动备份全部知识库；备份文件可下载留存，也可在新站点还原。"
    />

    <div class="md-card-panel">
      <div class="md-panel-head">
        <div class="md-panel-head__text">
          <h2>
            自动备份
            <HelpTip
              :width="380"
              text="开启后按 Cron 表达式定时打包全站知识库。备份文件保存在服务器数据目录的 backups 下，并按保留份数自动清理最旧的备份。"
            />
          </h2>
          <p class="md-panel-desc">按设定时间自动备份全部知识库与文档。</p>
        </div>
        <span class="md-ad-chip">全站生效</span>
      </div>
      <div class="md-panel-body">
        <el-form label-position="top" class="md-backup-form">
          <el-form-item label="定时备份">
            <div class="md-backup-switch">
              <el-switch v-model="config.enabled" active-text="开启自动备份" />
              <span v-if="status.running" class="md-backup-running">
                <MdIcon name="clock" :size="13" />{{ status.phase || '备份进行中…' }}
              </span>
            </div>
          </el-form-item>
          <div class="md-backup-grid">
            <el-form-item>
              <template #label>
                定时规则
                <HelpTip
                  :width="400"
                  text="5 位或 6 位 Cron 表达式：分 时 日 月 周（可选秒）。例如 0 0 3 * * * 表示每天凌晨 3 点；0 0 */6 * * * 表示每 6 小时一次。"
                />
              </template>
              <el-select
                v-model="config.cron"
                filterable
                allow-create
                default-first-option
                placeholder="0 0 3 * * *"
                style="width: 100%"
              >
                <el-option
                  v-for="preset in cronPresets"
                  :key="preset.value"
                  :label="`${preset.label}（${preset.value}）`"
                  :value="preset.value"
                />
              </el-select>
            </el-form-item>
            <el-form-item>
              <template #label>
                保留份数
                <HelpTip
                  :width="360"
                  text="最多保留最近几个备份文件，超出的最旧备份会被自动删除；手动与定时备份合并计算。"
                />
              </template>
              <el-input-number
                v-model="config.keepCount"
                :min="1"
                :max="100"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
          </div>
          <p v-if="serverConfig?.enabled && serverConfig.nextRunAt" class="md-backup-next">
            下次自动备份：{{ formatTime(serverConfig.nextRunAt) }}
          </p>
          <p v-else-if="config.enabled" class="md-backup-next">保存设置后按定时规则生效。</p>
        </el-form>
        <el-button type="primary" :loading="savingConfig" @click="saveConfig">
          <MdIcon name="save" :size="14" />保存备份设置
        </el-button>
      </div>
    </div>

    <div class="md-card-panel">
      <div class="md-panel-head">
        <div class="md-panel-head__text">
          <h2>备份文件</h2>
          <p class="md-panel-desc">包含全部知识库、库级设置与封面；下载后可迁移到其他站点还原。</p>
        </div>
        <span class="md-spacer" />
        <el-button @click="openUploadRestore">
          <MdIcon name="upload" :size="14" />上传备份还原
        </el-button>
        <el-button type="primary" :loading="status.running" :disabled="status.running" @click="runBackup">
          <MdIcon name="save" :size="14" />{{ status.running ? '正在备份…' : '立即备份' }}
        </el-button>
      </div>
      <div class="md-panel-body">
        <el-table v-if="backups.length" :data="backups" style="width: 100%">
          <el-table-column label="备份文件" min-width="240">
            <template #default="{ row }">
              <div class="md-backup-file">
                <MdIcon name="file" :size="15" />
                <div>
                  <div class="md-backup-file__name">{{ row.filename }}</div>
                  <div class="md-backup-file__meta">
                    {{ formatTime(row.createdAt) }} · {{ row.triggerType === 'scheduled' ? '定时备份' : '手动备份' }}
                  </div>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="内容" min-width="150">
            <template #default="{ row }">{{ row.kbCount }} 个知识库 · {{ row.docCount }} 篇文档</template>
          </el-table-column>
          <el-table-column label="大小" width="100">
            <template #default="{ row }">{{ formatSize(row.sizeBytes) }}</template>
          </el-table-column>
          <el-table-column label="操作" width="220" align="right">
            <template #default="{ row }">
              <el-button link type="primary" :disabled="!row.exists" @click="openStoredRestore(row)">
                还原
              </el-button>
              <el-button
                link
                type="primary"
                :disabled="!row.exists"
                :loading="downloadingId === row.id"
                @click="download(row)"
              >
                下载
              </el-button>
              <el-button link type="danger" @click="remove(row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div v-else class="md-backup-empty">
          <MdIcon name="save" :size="26" />
          <p>还没有备份文件</p>
          <span>点右上角「立即备份」生成第一份整站备份。</span>
        </div>
      </div>
    </div>

    <RestoreBackupDialog
      v-model="restore.visible"
      :kind="restore.kind"
      :backup-id="restore.backupId"
      :filename="restore.filename"
      @done="onRestored"
    />
  </div>
</template>

<style scoped>
.md-backup-form { max-width: 720px; }
.md-backup-switch { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.md-backup-running {
  display: inline-flex; align-items: center; gap: 5px;
  color: var(--md-primary); font-size: 12.5px;
}
.md-backup-grid {
  display: grid; grid-template-columns: minmax(0, 1fr) 180px; gap: 14px;
}
.md-backup-next { margin: 0 0 12px; color: var(--md-text-3); font-size: 12.5px; }
.md-backup-file { display: flex; align-items: center; gap: 9px; }
.md-backup-file .md-icon { color: var(--md-text-3); flex-shrink: 0; }
.md-backup-file__name { font-size: 13.5px; color: var(--md-text); word-break: break-all; }
.md-backup-file__meta { margin-top: 2px; font-size: 12px; color: var(--md-text-3); }
.md-backup-empty {
  display: grid; justify-items: center; gap: 6px;
  padding: 32px 16px; color: var(--md-text-3); text-align: center;
}
.md-backup-empty p { margin: 4px 0 0; color: var(--md-text-2); font-size: 14px; }
.md-backup-empty span { font-size: 12.5px; }

@media (max-width: 760px) {
  .md-backup-grid { grid-template-columns: 1fr; }
}
</style>
