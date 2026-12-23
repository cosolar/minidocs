/**
 * 门户首页主题皮肤清单。
 *
 * <p>皮肤只作用于门户首页（含顶栏），不改管理后台与阅读页。
 * 访客的选择结果属于「这台浏览器」的外观偏好，存 localStorage，不写服务端；
 * 管理员在站点设置里选的「默认门户主题」只对没在本机选过皮肤的访客生效。</p>
 */
export interface PortalThemeOption {
  id: PortalThemeId
  name: string
  desc: string
  /** 亮色小色卡：底色、主色、点缀色 */
  swatch: [string, string, string]
  /** 暗色小色卡：底色、主色、点缀色 */
  darkSwatch: [string, string, string]
}

export type PortalThemeId = 'mint' | 'peach' | 'sakura' | 'ocean' | 'ink' | 'violet'

export const DEFAULT_PORTAL_THEME: PortalThemeId = 'mint'

export const PORTAL_THEMES: PortalThemeOption[] = [
  {
    id: 'mint',
    name: '薄荷清风',
    desc: '清透青绿 · 经典',
    swatch: ['#eef9f5', '#128577', '#14b8a6'],
    darkSwatch: ['#0d1b18', '#4dbfa8', '#2dd4bf']
  },
  {
    id: 'peach',
    name: '暖阳杏桃',
    desc: '暖橘奶油 · 明亮',
    swatch: ['#fff3e4', '#c05621', '#f59e0b'],
    darkSwatch: ['#17120e', '#f0a35e', '#fbbf24']
  },
  {
    id: 'sakura',
    name: '樱语花信',
    desc: '柔粉花瓣 · 浪漫',
    swatch: ['#fff0f6', '#be185d', '#f472b6'],
    darkSwatch: ['#191016', '#f472b6', '#f9a8d4']
  },
  {
    id: 'ocean',
    name: '瀚海青澜',
    desc: '澄澈海蓝 · 沉静',
    swatch: ['#eef7ff', '#0369a1', '#38bdf8'],
    darkSwatch: ['#0c141d', '#38bdf8', '#7dd3fc']
  },
  {
    id: 'ink',
    name: '墨韵宣纸',
    desc: '宣纸水墨 · 朱砂',
    swatch: ['#f7f2e8', '#334155', '#b23a2b'],
    darkSwatch: ['#141210', '#b8c2d0', '#e06a56']
  },
  {
    id: 'violet',
    name: '紫霞暮光',
    desc: '暮紫晚霞 · 梦幻',
    swatch: ['#f5f1ff', '#6d28d9', '#c084fc'],
    darkSwatch: ['#110e1a', '#a78bfa', '#d8b4fe']
  }
]

export function isPortalThemeId(value: unknown): value is PortalThemeId {
  return PORTAL_THEMES.some((t) => t.id === value)
}

export function normalizePortalTheme(value: unknown): PortalThemeId {
  return isPortalThemeId(value) ? value : DEFAULT_PORTAL_THEME
}

/**
 * 解析当前生效的门户皮肤：本机选过就用本机的，否则跟随站点默认，再没有就落回薄荷清风。
 */
export function resolvePortalTheme(local: unknown, siteDefault?: unknown): PortalThemeId {
  if (isPortalThemeId(local)) return local
  if (isPortalThemeId(siteDefault)) return siteDefault
  return DEFAULT_PORTAL_THEME
}
