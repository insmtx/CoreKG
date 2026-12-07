/** V3 唯一的设计令牌来源，取值见 docs/contributing/frontend-interaction-spec.md §3。 */

export const color = {
  bgPage: '#F2F3F5',
  bgSurface: '#FFFFFF',
  border: '#E5E6EB',
  textPrimary: '#1D2129',
  textSecondary: '#4E5969',
  textTertiary: '#616373',
  primary: '#0073C7',
  primaryHover: '#006BB8',
  primaryBg: '#E8F3FF',
  success: '#1A7F37',
  warning: '#9A6700',
  danger: '#CF222E',
} as const

export const fontSize = {
  small: 12,
  body: 14,
  section: 16,
  title: 20,
  display: 28,
} as const

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const

export const radius = {
  control: 6,
  card: 8,
  pill: 999,
} as const

export const fontFamily =
  "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif"

function channel(value: number): number {
  const ratio = value / 255
  return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG 对比度，输入 #RRGGBB，返回值如 4.91。 */
export function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground)
  const b = luminance(background)
  const [high, low] = a > b ? [a, b] : [b, a]
  return (high + 0.05) / (low + 0.05)
}
