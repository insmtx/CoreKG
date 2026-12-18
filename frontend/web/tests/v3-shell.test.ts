import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = [
  readFileSync('src/v3/style.css', 'utf8'),
  readFileSync('src/components/PimcoreShell/style.css', 'utf8'),
].join('\n')

describe('V3 shell css', () => {
  it('adapts the top bar below tablet width', () => {
    expect(css).toMatch(/@media\s*\(max-width:\s*768px\)/)
    expect(css).toMatch(/\.pimcore-topbar[^}]*flex-wrap:\s*wrap/)
  })

  it('honours reduced motion', () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/)
  })

  it('keeps the auth submit button inside a short viewport', () => {
    expect(css).toMatch(/max-height:\s*calc\(100vh - 96px\)/)
  })
})
