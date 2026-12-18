import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { PimcoreShell, PimcoreSidebar, PimcoreTopbar } from '../src/components/PimcoreShell'

function renderShell(collapsed = false) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/b'] },
      createElement(
        PimcoreShell,
        {
          topbar: createElement(PimcoreTopbar, {
            left: createElement('span', null, '标题'),
            right: createElement('button', { 'aria-label': '用户' }, '用户'),
          }),
          sidebar: createElement(PimcoreSidebar, {
            ariaLabel: '测试导航',
            collapsed,
            sections: [
              {
                id: 'main',
                title: '主导航',
                items: [
                  { key: 'a', label: '甲', to: '/a' },
                  { key: 'b', label: '乙', to: '/b' },
                ],
              },
            ],
          }),
        },
        createElement('div', null, '内容'),
      ),
    ),
  )
}

describe('PimcoreShell', () => {
  it('renders shared shell, sidebar, topbar and active nav item', () => {
    const out = renderShell()
    expect(out).toContain('pimcore-shell')
    expect(out).toContain('pimcore-sidebar')
    expect(out).toContain('pimcore-topbar')
    expect(out).toMatch(/<main[^>]*class="pimcore-shell-content"/)
    expect(out).toContain('href="/a"')
    expect(out).toContain('href="/b"')
    expect(out).toContain('is-active')
    expect(out).toContain('内容')
  })

  it('keeps nav items accessible when collapsed', () => {
    const out = renderShell(true)
    expect(out).toContain('is-collapsed')
    expect(out).toMatch(/aria-label="甲"/)
    expect(out).toMatch(/aria-label="乙"/)
  })
})
