import { describe, expect, it } from 'vitest'
import { buildAntdTheme, feedbackConfig } from '../src/v3/design/theme'
import { color } from '../src/v3/design/tokens'

describe('antd theme', () => {
  it('drives every primary surface from the token', () => {
    const theme = buildAntdTheme()
    expect(theme.token?.colorPrimary).toBe(color.primary)
    expect(theme.token?.colorTextTertiary).toBe(color.textTertiary)
  })

  it('keeps errors on screen long enough to read', () => {
    expect(feedbackConfig.duration).toBeGreaterThanOrEqual(4)
  })
})
