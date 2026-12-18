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

  it('stacks the admin shell and adapts its sidebar below tablet width', () => {
    expect(css).toMatch(/\.admin-shell\.pimcore-shell[^}]*flex-direction:\s*column/)
    expect(css).toMatch(/\.admin-shell \.pimcore-sidebar[^}]*width:\s*100%/)
  })

  it('uses 44px nav touch targets and fills the mobile drawer sidebar', () => {
    expect(css).toMatch(
      /@media\s*\(max-width:\s*768px\)[\s\S]*\.pimcore-nav-item[^}]*min-height:\s*44px/,
    )
    expect(css).toMatch(/\.ant-drawer \.pimcore-sidebar[^}]*width:\s*100%/)
    expect(css).not.toMatch(/\.v3-sidebar-item\s*\{\s*min-height:\s*44px/)
  })

  it('reduces motion for drawer sidebar descendants', () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.pimcore-sidebar \*/)
  })
})
