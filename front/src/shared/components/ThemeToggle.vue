<script setup lang="ts">
/**
 * 明暗模式药丸开关：太阳 / 月亮双图标，当前一档由白色圆钮托起。
 *
 * <p>只负责外观与开关语义（{@code role="switch"}），明暗怎么读写交给宿主：
 * 门户顶栏只落本机偏好，管理后台还要同步服务端并给提示。</p>
 */
defineProps<{
  /** 当前是否暗色（圆钮推到月亮一侧） */
  dark: boolean
  /** 悬停提示与无障碍名称，如「切换到暗黑模式」 */
  label: string
}>()

const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <button
    type="button"
    class="md-theme-toggle"
    :class="{ 'is-dark': dark }"
    role="switch"
    :aria-checked="dark"
    :aria-label="label"
    :title="label"
    @click="emit('toggle')"
  >
    <span class="md-theme-toggle__thumb" aria-hidden="true" />
    <span class="md-theme-toggle__icon md-theme-toggle__icon--sun" aria-hidden="true">
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10" />
        <path d="M12 2v2" />
        <path d="M12 20v2" />
        <path d="M2 12h2" />
        <path d="M20 12h2" />
        <path d="m4.9 4.9 1.4 1.4" />
        <path d="m17.7 17.7 1.4 1.4" />
        <path d="m19.1 4.9-1.4 1.4" />
        <path d="m6.3 17.7-1.4 1.4" />
      </svg>
    </span>
    <span class="md-theme-toggle__icon md-theme-toggle__icon--moon" aria-hidden="true">
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
    </span>
  </button>
</template>

<style scoped>
.md-theme-toggle {
  --tt-w: 62px;
  --tt-h: 32px;
  --tt-pad: 3px;
  position: relative;
  width: var(--tt-w);
  height: var(--tt-h);
  padding: 0;
  flex-shrink: 0;
  display: inline-flex;
  align-items: stretch;
  border-radius: 999px;
  /*
   * 与顶栏同一套中性毛玻璃：半透明白底 + 背景模糊，靠一圈清晰的描边与高光在白色顶栏上立住轮廓。
   */
  border: 1px solid color-mix(in srgb, var(--md-text-2) 24%, transparent);
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--md-surface) 66%, transparent),
    color-mix(in srgb, var(--md-surface) 36%, transparent)
  );
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  backdrop-filter: blur(14px) saturate(160%);
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--md-surface) 92%, transparent),
    0 2px 8px -4px color-mix(in srgb, var(--md-text) 22%, transparent);
  cursor: pointer;
  transition: background .2s ease, border-color .2s ease, box-shadow .2s ease;
}
.md-theme-toggle:hover {
  border-color: color-mix(in srgb, var(--md-text-2) 38%, transparent);
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--md-surface) 78%, transparent),
    color-mix(in srgb, var(--md-surface) 46%, transparent)
  );
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--md-surface) 96%, transparent),
    0 3px 10px -4px color-mix(in srgb, var(--md-text) 26%, transparent);
}
.md-theme-toggle:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--md-primary) 65%, transparent);
  outline-offset: 2px;
}
[data-theme='dark'] .md-theme-toggle {
  border-color: color-mix(in srgb, var(--md-text) 24%, transparent);
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--md-surface) 58%, transparent),
    color-mix(in srgb, var(--md-surface) 30%, transparent)
  );
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--md-text) 16%, transparent),
    0 2px 8px -4px color-mix(in srgb, var(--md-bg) 80%, transparent);
}
[data-theme='dark'] .md-theme-toggle:hover {
  border-color: color-mix(in srgb, var(--md-text) 34%, transparent);
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--md-surface) 70%, transparent),
    color-mix(in srgb, var(--md-surface) 40%, transparent)
  );
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--md-text) 22%, transparent),
    0 3px 10px -4px color-mix(in srgb, var(--md-bg) 85%, transparent);
}

.md-theme-toggle__thumb {
  position: absolute;
  top: var(--tt-pad);
  left: var(--tt-pad);
  height: calc(var(--tt-h) - var(--tt-pad) * 2 - 2px);
  aspect-ratio: 1;
  border-radius: 50%;
  background: linear-gradient(
    155deg,
    var(--md-surface),
    color-mix(in srgb, var(--md-surface) 84%, var(--md-border))
  );
  box-shadow:
    0 1px 3px color-mix(in srgb, var(--md-text) 22%, transparent),
    0 0 0 1px color-mix(in srgb, var(--md-surface) 70%, transparent);
  transform: translate(0, 0);
  transition: transform .24s cubic-bezier(.4, 0, .2, 1), background .2s ease;
}
[data-theme='dark'] .md-theme-toggle__thumb {
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--md-surface-2) 88%, var(--md-text) 12%),
    color-mix(in srgb, var(--md-surface-2) 86%, transparent)
  );
  box-shadow:
    0 1px 3px color-mix(in srgb, var(--md-bg) 70%, transparent),
    0 0 0 1px color-mix(in srgb, var(--md-text) 16%, transparent);
}
.md-theme-toggle.is-dark .md-theme-toggle__thumb {
  /* 行程恰好等于「轨道宽 - 轨道高」，不用写死像素 */
  transform: translateX(calc(var(--tt-w) - var(--tt-h)));
}

.md-theme-toggle__icon {
  position: relative;
  z-index: 1;
  flex: 1;
  display: grid;
  place-items: center;
  color: color-mix(in srgb, var(--md-text-2) 64%, transparent);
  transition: color .2s ease;
}
.md-theme-toggle.is-dark .md-theme-toggle__icon--sun {
  color: color-mix(in srgb, var(--md-text-2) 64%, transparent);
}
.md-theme-toggle:hover .md-theme-toggle__icon {
  color: var(--md-text-2);
}
.md-theme-toggle:not(.is-dark) .md-theme-toggle__icon--sun,
.md-theme-toggle.is-dark .md-theme-toggle__icon--moon {
  color: var(--md-primary);
}
</style>
