<script setup lang="ts">
/**
 * 从压缩包导入新知识库：先建一个空库，再把 zip 交给现有的文档导入能力（`/doc/import`）。
 *
 * <p>复用现有导入链路而不是另写一套解压：目录结构、图片校验、条目数与体积上限、
 * 跳过不支持的文件等规则都与工作区里的导入完全一致。</p>
 */
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { docApi, kbApi } from '@/admin/api'
import MdIcon from '@/admin/components/MdIcon.vue'
import type { KbVO } from '@/shared/api/types'

const props = defineProps<{ modelValue: boolean }>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'done', kb: KbVO): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const name = ref('')
const visibility = ref<'public' | 'org' | 'private'>('org')
const file = ref<File | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const submitting = ref(false)

function reset() {
  name.value = ''
  visibility.value = 'org'
  file.value = null
  submitting.value = false
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) reset()
  }
)

function pickFile() {
  fileInput.value?.click()
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0] ?? null
  input.value = ''
  if (!picked) return
  if (!/\.zip$/i.test(picked.name)) {
    ElMessage.warning('请选择 .zip 压缩包（可由知识库「导出压缩包」得到）')
    return
  }
  file.value = picked
  if (!name.value.trim()) {
    name.value = picked.name.replace(/\.zip$/i, '').slice(0, 64)
  }
}

async function submit() {
  const trimmed = name.value.trim()
  if (!trimmed) {
    ElMessage.warning('请填写知识库名称')
    return
  }
  if (!file.value) {
    ElMessage.warning('请选择压缩包')
    return
  }
  submitting.value = true
  let created: KbVO | null = null
  try {
    created = await kbApi.create({ name: trimmed, visibility: visibility.value })
  } catch {
    submitting.value = false
    return
  }
  try {
    const result = await docApi.import(created.slug, '', [file.value as File])
    const extra = result.skipped || result.failed
      ? `，跳过 ${result.skipped} 个，失败 ${result.failed} 个`
      : ''
    ElMessage.success(`已导入 ${result.imported} 篇文档${extra}`)
    emit('done', created)
    visible.value = false
  } catch {
    // 库已经建好但内容没导进去：告诉用户可以去工作区重试，别让库看起来是空的却不知原因
    ElMessage.warning('知识库已创建，但内容导入失败，请进入工作区重新导入')
    emit('done', created)
    visible.value = false
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="导入知识库压缩包" width="560px" :close-on-click-modal="false">
    <el-form label-position="top">
      <el-form-item label="压缩包">
        <div class="md-import-kb__file">
          <el-button @click="pickFile">
            <MdIcon name="upload" :size="14" />选择压缩包
          </el-button>
          <span class="md-import-kb__filename">
            {{ file?.name || '尚未选择（.zip，可由其他知识库「导出压缩包」得到）' }}
          </span>
          <input ref="fileInput" type="file" accept=".zip,application/zip" hidden @change="onFileChange" />
        </div>
      </el-form-item>
      <el-form-item label="知识库名称">
        <el-input v-model="name" maxlength="64" show-word-limit placeholder="输入知识库名称" />
      </el-form-item>
      <el-form-item label="可见范围">
        <el-radio-group v-model="visibility">
          <el-radio-button value="org">本组织成员</el-radio-button>
          <el-radio-button value="private">仅维护名单</el-radio-button>
          <el-radio-button value="public">所有登录用户</el-radio-button>
        </el-radio-group>
      </el-form-item>
    </el-form>
    <p class="md-import-kb__hint">
      压缩包内保持原目录结构导入；仅支持 Markdown 与图片，其余文件会被跳过。导入后可在知识库设置里继续调整描述、标签与封面。
    </p>
    <template #footer>
      <div class="md-import-kb__footer">
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submit">
          <MdIcon name="check" :size="14" />创建并导入
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.md-import-kb__file { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.md-import-kb__filename { color: var(--md-text-3); font-size: 12.5px; word-break: break-all; }
.md-import-kb__hint { margin: 0; color: var(--md-text-3); font-size: 12.5px; line-height: 1.6; }
.md-import-kb__footer { display: flex; justify-content: center; gap: 8px; }
</style>
