<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '@/user/components/Icon.vue'
import { PORTAL_THEMES, resolvePortalTheme, type PortalThemeId } from '@/shared/portalTheme'
import { useSettingsStore } from '@/shared/stores/settings'
import { useSiteStore } from '@/shared/stores/site'

/**
 * 门户主题皮肤选择器。
 *
 * <p>只在门户首页的顶栏出现。选择只写本地偏好（访客也能换），不发网关。</p>
 */
const settings = useSettingsStore()
const site = useSiteStore()
const open = ref(false)
const rootRef = ref<HTMLElement | null>(null)

/** 当前生效的皮肤：本机选过看本机，否则是站点默认 */
const current = () => resolvePortalTheme(settings.value.portalTheme, site.value.portalTheme)

function toggle() {
  open.value = !open.value
  if (open.value) {
    document.addEventListener('pointerdown', onDocPointerDown, true)
    document.addEventListener('keydown', onKeydown)
  } else {
    removeListeners()
  }
}

function close() {
  if (!open.value) return
  open.value = false
  removeListeners()
}

function removeListeners() {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onKeydown)
}

function onDocPointerDown(event: PointerEvent) {
  const target = event.target as Node | null
  if (rootRef.value && target && rootRef.value.contains(target)) return
  close()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  close()
  rootRef.value?.querySelector<HTMLElement>('.md-theme-picker__btn')?.focus()
}

function pick(id: PortalThemeId) {
  settings.patchLocal({ portalTheme: id })
  close()
}

watch(open, async (value) => {
  if (!value) return
  await nextTick()
})

onBeforeUnmount(removeListeners)
</script>

<template>
  <div ref="rootRef" class="md-theme-picker">
    <button
      type="button"
      class="md-icon-btn md-theme-picker__btn"
      :class="{ 'is-on': open }"
      :aria-expanded="open"
      aria-haspopup="listbox"
      title="切换主题"
      aria-label="切换门户主题"
      @click="toggle"
    >
      <Icon name="palette" :size="17" />
    </button>

    <div v-if="open" class="md-theme-picker__panel" role="listbox" aria-label="门户主题皮肤">
      <div class="md-theme-picker__head">
        <strong>选择主题</strong>
        <small>只应用于门户首页</small>
      </div>
      <div class="md-theme-picker__grid">
        <button
          v-for="theme in PORTAL_THEMES"
          :key="theme.id"
          type="button"
          role="option"
          class="md-theme-picker__item"
          :class="{ 'is-active': current() === theme.id }"
          :aria-selected="current() === theme.id"
          @click="pick(theme.id)"
        >
          <span
            class="md-theme-picker__swatch"
            :style="{ background: `linear-gradient(135deg, ${theme.swatch[0]} 0 36%, ${theme.swatch[1]} 36% 72%, ${theme.swatch[2]} 72% 100%)` }"
            aria-hidden="true"
          />
          <span class="md-theme-picker__meta">
            <strong>{{ theme.name }}</strong>
            <small>{{ theme.desc }}</small>
          </span>
          <Icon v-if="current() === theme.id" class="md-theme-picker__check" name="check" :size="14" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.md-theme-picker {
  position: relative;
  flex-shrink: 0;
}
.md-theme-picker__panel {
  position: absolute;
  top: calc(100% + 10px);
  right: -48px;
  z-index: 60;
  width: 336px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--md-primary) 14%, var(--md-border));
  border-radius: 16px;
  background: color-mix(in srgb, var(--md-surface) 92%, transparent);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  backdrop-filter: blur(18px) saturate(150%);
  box-shadow:
    0 22px 48px -24px rgba(12, 32, 28, .4),
    0 2px 8px rgba(12, 32, 28, .06);
  animation: md-theme-pop .16s ease;
}
@keyframes md-theme-pop {
  from { opacity: 0; transform: translateY(-6px) scale(.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.md-theme-picker__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 4px 10px;
}
.md-theme-picker__head strong {
  color: var(--md-text);
  font-size: 13px;
  font-weight: 650;
}
.md-theme-picker__head small {
  color: var(--md-text-3);
  font-size: 11px;
}
.md-theme-picker__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.md-theme-picker__item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 8px 8px;
  border: 1px solid transparent;
  border-radius: 11px;
  background: color-mix(in srgb, var(--md-surface-2) 72%, transparent);
  color: var(--md-text);
  text-align: left;
  cursor: pointer;
  transition: background-color .15s ease, border-color .15s ease, transform .15s ease;
}
.md-theme-picker__item:hover {
  background: var(--md-surface);
  border-color: color-mix(in srgb, var(--md-primary) 26%, var(--md-border));
  transform: translateY(-1px);
}
.md-theme-picker__item.is-active {
  background: color-mix(in srgb, var(--md-primary) 9%, var(--md-surface));
  border-color: color-mix(in srgb, var(--md-primary) 52%, var(--md-border));
}
.md-theme-picker__swatch {
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 50%;
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, .65),
    0 2px 6px rgba(16, 32, 28, .18);
}
.md-theme-picker__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.md-theme-picker__meta strong {
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
}
.md-theme-picker__meta small {
  overflow: hidden;
  color: var(--md-text-3);
  font-size: 10.5px;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-theme-picker__check {
  position: absolute;
  top: 5px;
  right: 5px;
  color: var(--md-primary);
}

@media (max-width: 620px) {
  .md-theme-picker__panel {
    position: fixed;
    top: calc(var(--md-topbar-height) - 2px);
    right: 12px;
    left: 12px;
    width: auto;
  }
  .md-theme-picker__grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
