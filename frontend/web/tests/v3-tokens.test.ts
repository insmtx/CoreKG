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

  it('uses the spec values, not the old brand blue', () => {
    expect(color.primary).toBe('#0073C7')
    expect(color.textTertiary).toBe('#616373')
    expect(Object.values(color)).not.toContain('#0C99FF')
  })
})
