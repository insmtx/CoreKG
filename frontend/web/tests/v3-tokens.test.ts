import { describe, expect, it } from 'vitest'
import { color, contrastRatio } from '../src/v3/design/tokens'

describe('design tokens', () => {
  it('keeps the primary action readable on white', () => {
    expect(contrastRatio('#FFFFFF', color.primary)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps tertiary text readable on both surfaces', () => {
    expect(contrastRatio(color.textTertiary, color.bgSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(color.textTertiary, color.bgPage)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps body text readable on the lavender canvas', () => {
    expect(contrastRatio(color.textPrimary, color.bgPage)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(color.textSecondary, color.bgPage)).toBeGreaterThanOrEqual(4.5)
  })

  it('uses the Pimcore Studio purple palette, not old blues', () => {
    expect(color.primary).toBe('#6F2DBD')
    expect(color.primaryHover).toBe('#5E2AA8')
    expect(color.bgPage).toBe('#F4F1FA')
    expect(color.textTertiary).toBe('#625B73')
    expect(Object.values(color)).not.toContain('#0073C7')
    expect(Object.values(color)).not.toContain('#0C99FF')
  })
})
