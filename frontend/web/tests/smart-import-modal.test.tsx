import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from 'antd'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { SmartImportModal } from '../src/v3/components/SmartImportModal'
import { initTestI18n } from './i18n'

type Row = {
  name: string
  status: 'ready' | 'duplicate' | 'invalid'
  reason?: string
}

const roots: Array<ReturnType<typeof createRoot>> = []

function stubMatchMedia() {
  const getComputedStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getComputedStyle(element))
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function flush() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).find(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

async function setTextArea(root: ParentNode, value: string) {
  const textarea = root.querySelector<HTMLTextAreaElement>('textarea')
  expect(textarea).not.toBeNull()
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set
  await act(() => {
    setter?.call(textarea, value)
    textarea!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function renderModal(overrides: {
  previewText?: (text: string) => Promise<{ items: Row[] }>
  previewFile?: (file: File) => Promise<{ items: Row[] }>
  bulkCreate?: (items: Row[]) => Promise<{ created: number }>
  onImported?: (result: { created: number }) => void | Promise<void>
  onClose?: () => void
} = {}) {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const previewText = overrides.previewText ?? vi.fn(async () => ({ items: [] }))
  const previewFile = overrides.previewFile ?? vi.fn(async () => ({ items: [] }))
  const bulkCreate = overrides.bulkCreate ?? vi.fn(async () => ({ created: 0 }))
  const onImported = overrides.onImported ?? vi.fn()
  const onClose = overrides.onClose ?? vi.fn()
  await act(async () => {
    root.render(
      createElement(
        App,
        null,
        createElement(SmartImportModal<Row>, {
          title: '智能录入测试',
          hint: '粘贴或上传内容',
          placeholder: '输入内容',
          columns: [{ title: '名称', render: (row) => row.name }],
          reasonText: (reason) => (reason === 'dup' ? '重复原因' : '无效原因'),
          previewText,
          previewFile,
          bulkCreate,
          successMessage: (count) => `已导入 ${count} 条`,
          onClose,
          onImported,
        }),
      ),
    )
  })
  await flush()
  return { previewText, previewFile, bulkCreate, onImported, onClose }
}

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal-content')
  expect(element).not.toBeNull()
  return element!
}

function rowCheckboxes(): HTMLInputElement[] {
  return Array.from(modal().querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]'))
}

beforeAll(async () => {
  await initTestI18n()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('SmartImportModal', () => {
  it('checks ready rows by default, disables others and submits only checked ready items', async () => {
    const order: string[] = []
    const bulkCreate = vi.fn(async (items: Row[]) => ({ created: items.length }))
    const onImported = vi.fn(async () => {
      order.push('imported')
    })
    const onClose = vi.fn(() => {
      order.push('close')
    })
    const previewText = vi.fn(async () => ({
      items: [
        { name: 'a', status: 'ready' as const },
        { name: 'b', status: 'ready' as const },
        { name: 'c', status: 'duplicate' as const, reason: 'dup' },
        { name: 'd', status: 'invalid' as const, reason: 'bad' },
      ],
    }))
    await renderModal({ previewText, bulkCreate, onImported, onClose })

    expect(modal().textContent).toContain('智能录入测试')
    expect(modal().textContent).toContain('粘贴或上传内容')
    expect(buttonByText(modal(), '上传文件')).not.toBeUndefined()
    await setTextArea(modal(), 'a\nb\nc\nd')
    await click(buttonByText(modal(), '识别')!)

    expect(previewText).toHaveBeenCalledWith('a\nb\nc\nd')
    expect(modal().textContent).toContain('识别结果')
    expect(modal().textContent).toContain('可导入')
    expect(modal().textContent).toContain('已存在')
    expect(modal().textContent).toContain('无效')
    expect(modal().textContent).toContain('重复原因')
    expect(modal().textContent).toContain('无效原因')

    const boxes = rowCheckboxes()
    expect(boxes).toHaveLength(4)
    expect(boxes.map((box) => box.checked)).toEqual([true, true, false, false])
    expect(boxes.map((box) => box.disabled)).toEqual([false, false, true, true])
    expect(buttonByText(modal(), '导入 2 条')).not.toBeUndefined()

    await click(boxes[1]!)
    expect(buttonByText(modal(), '导入 1 条')).not.toBeUndefined()
    await click(buttonByText(modal(), '导入 1 条')!)

    expect(bulkCreate).toHaveBeenCalledWith([{ name: 'a', status: 'ready' }])
    expect(onImported).toHaveBeenCalledWith({ created: 1 })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['imported', 'close'])
    expect(document.body.textContent).toContain('已导入 1 条')
  })

  it('shows extraction failure and resets preview, error and selection on the next extraction', async () => {
    const previewText = vi
      .fn<(text: string) => Promise<{ items: Row[] }>>()
      .mockResolvedValueOnce({ items: [{ name: 'a', status: 'ready' }] })
      .mockRejectedValueOnce(new Error('模型不可用'))
      .mockResolvedValueOnce({
        items: [{ name: 'c', status: 'duplicate', reason: 'dup' }],
      })
    await renderModal({ previewText })

    await setTextArea(modal(), 'a')
    await click(buttonByText(modal(), '识别')!)
    expect(buttonByText(modal(), '导入 1 条')).not.toBeUndefined()

    await setTextArea(modal(), 'broken')
    await click(buttonByText(modal(), '识别')!)
    expect(modal().textContent).toContain('识别失败：模型不可用')
    expect(modal().textContent).not.toContain('识别结果')
    expect(buttonByText(modal(), '导入 1 条')).toBeUndefined()

    await setTextArea(modal(), 'c')
    await click(buttonByText(modal(), '识别')!)
    expect(modal().textContent).not.toContain('模型不可用')
    const boxes = rowCheckboxes()
    expect(boxes.map((box) => box.checked)).toEqual([false])
    expect(boxes.map((box) => box.disabled)).toEqual([true])
    expect(buttonByText(modal(), '导入 0 条')?.disabled).toBe(true)
  })

  it('shows save failure without calling onImported or onClose', async () => {
    const bulkCreate = vi.fn(async () => {
      throw new Error('保存坏了')
    })
    const onImported = vi.fn()
    const onClose = vi.fn()
    await renderModal({
      previewText: vi.fn(async () => ({ items: [{ name: 'a', status: 'ready' }] })),
      bulkCreate,
      onImported,
      onClose,
    })

    await setTextArea(modal(), 'a')
    await click(buttonByText(modal(), '识别')!)
    await click(buttonByText(modal(), '导入 1 条')!)

    expect(modal().textContent).toContain('导入失败：保存坏了')
    expect(onImported).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes without showing save failure when onImported rejects after a successful save', async () => {
    const bulkCreate = vi.fn(async () => ({ created: 1 }))
    const onImported = vi.fn(async () => {
      throw new Error('刷新失败')
    })
    const onClose = vi.fn()
    await renderModal({
      previewText: vi.fn(async () => ({ items: [{ name: 'a', status: 'ready' as const }] })),
      bulkCreate,
      onImported,
      onClose,
    })

    await setTextArea(modal(), 'a')
    await click(buttonByText(modal(), '识别')!)
    await click(buttonByText(modal(), '导入 1 条')!)

    expect(bulkCreate).toHaveBeenCalledWith([{ name: 'a', status: 'ready' }])
    expect(document.body.textContent).toContain('已导入 1 条')
    expect(modal().textContent).not.toContain('导入失败')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('extracts uploaded files through previewFile', async () => {
    const previewFile = vi.fn(async () => ({
      items: [{ name: 'from-file', status: 'ready' as const }],
    }))
    await renderModal({ previewFile })
    const input = modal().querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    expect(input?.accept).toBe('.txt,.csv,.xlsx')
    const file = new File(['from-file'], 'rows.csv', { type: 'text/csv' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(() => {
      input!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()

    expect(previewFile).toHaveBeenCalledTimes(1)
    expect(previewFile.mock.calls[0]?.[0].name).toBe('rows.csv')
    expect(modal().textContent).toContain('from-file')
    expect(buttonByText(modal(), '导入 1 条')).not.toBeUndefined()
  })
})
