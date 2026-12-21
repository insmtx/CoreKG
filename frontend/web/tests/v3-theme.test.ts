import { describe, expect, it } from 'vitest'
import { buildAntdTheme, feedbackConfig } from '../src/v3/design/theme'
import { color } from '../src/v3/design/tokens'

describe('antd theme', () => {
  it('drives every primary surface from the token', () => {
    const theme = buildAntdTheme()
    expect(theme.token?.colorPrimary).toBe(color.primary)
    expect(theme.token?.colorTextTertiary).toBe(color.textTertiary)
    expect(theme.token?.colorBgLayout).toBe(color.bgPage)
  })

  it('uses compact Pimcore Studio density and panel tokens', () => {
    const theme = buildAntdTheme()
    expect(theme.token?.controlHeight).toBe(32)
    expect(theme.token?.controlHeightSM).toBe(24)
    expect(theme.components?.Layout?.headerHeight).toBe(48)
    expect(theme.components?.Card?.bodyPadding).toBe(16)
    expect(theme.components?.Table?.headerBg).toBe(color.bgSurface)
    expect(theme.components?.Table?.rowHoverBg).toBe(color.primaryBg)
  })

  it('keeps errors on screen long enough to read', () => {
    expect(feedbackConfig.duration).toBeGreaterThanOrEqual(4)
  })
})
