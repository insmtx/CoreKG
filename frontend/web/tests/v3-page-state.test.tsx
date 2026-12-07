import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PageState } from '../src/v3/components/PageState'

const text = (node: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(node).replace(/\s/g, '')

describe('PageState', () => {
  it('shows a skeleton while loading', () => {
    expect(renderToStaticMarkup(createElement(PageState, { kind: 'loading' }))).toContain(
      'ant-skeleton',
    )
  })

  it('invites the next action on empty', () => {
    const html = text(
      createElement(PageState, {
        kind: 'empty',
        title: '还没有图谱，先创建一个',
        action: createElement('button', null, '新建'),
      }),
    )
    expect(html).toContain('还没有图谱，先创建一个')
    expect(html).toContain('新建')
  })

  it('offers retry on error and names the permission problem', () => {
    expect(
      text(createElement(PageState, { kind: 'error', message: '网络不可用', onRetry: () => {} })),
    ).toContain('重试')
    expect(text(createElement(PageState, { kind: 'forbidden' }))).toContain('没有权限')
  })
})
