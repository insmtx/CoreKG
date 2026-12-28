import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GraphCanvas } from '../src/v3/pages/graph/GraphCanvas'
import type { GraphNode, GraphRelation } from '../src/api/v3/domains/graph'
import { initTestI18n } from './i18n'

const nodes: GraphNode[] = ['ent1', 'ent2', 'ent3'].map((id, index) => ({
  public_id: id,
  tag_id: 10,
  class: 'Person',
  name: `节点${index + 1}`,
  properties: {},
  visibility: index === 2 ? 'restricted' : 'space',
  status: 'published',
  confidence: null,
  version: 1,
}))

const relation: GraphRelation = {
  public_id: 'rel1',
  type_id: 7,
  type: 'KNOWS',
  subject: 'ent1',
  object: 'ent2',
  properties: {},
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  visibility: 'space',
  status: 'published',
  version: 1,
}

const roots: Array<ReturnType<typeof createRoot>> = []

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

async function renderCanvas(props: Record<string, unknown> = {}) {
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
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(GraphCanvas, { nodes, edges: [relation], ...props }),
    )
  })
  await flush()
  const svg = container.querySelector('svg')!
  // Map client coordinates 1:1 onto the 640x520 viewBox.
  svg.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 640, height: 520, right: 640, bottom: 520, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
  return { container, svg }
}

function nodeGroups(svg: SVGSVGElement): SVGGElement[] {
  return Array.from(svg.querySelectorAll<SVGGElement>('g[cursor="pointer"]'))
}

function pointer(type: string, x: number, y: number, modifiers: Partial<MouseEventInit> = {}) {
  return new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, ...modifiers })
}

async function fire(element: Element, event: Event) {
  await act(() => {
    element.dispatchEvent(event)
  })
  await flush()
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
  vi.clearAllMocks()
})

describe('GraphCanvas selection (task 3.2)', () => {
  it('keeps legacy single-click behaviour without selection props', async () => {
    const onSelect = vi.fn()
    const { svg } = await renderCanvas({ onSelect })
    await fire(nodeGroups(svg)[0]!, pointer('pointerdown', 320, 90))
    expect(onSelect).toHaveBeenCalledWith(nodes[0])
    // No marquee rectangle is drawn without onSelectionChange.
    expect(svg.querySelectorAll('rect')).toHaveLength(1)
  })

  it('plain click syncs single selection and still opens the inspector', async () => {
    const onSelect = vi.fn()
    const onSelectionChange = vi.fn()
    const { svg } = await renderCanvas({ onSelect, onSelectionChange })
    await fire(nodeGroups(svg)[0]!, pointer('pointerdown', 320, 90))
    expect(onSelect).toHaveBeenCalledWith(nodes[0])
    expect(onSelectionChange).toHaveBeenCalledWith(['ent1'])
  })

  it('ctrl+click toggles node selection without switching the inspector', async () => {
    const onSelect = vi.fn()
    const onSelectionChange = vi.fn()
    const { svg } = await renderCanvas({ onSelect, onSelectionChange, selectedIds: ['ent1'] })
    await fire(nodeGroups(svg)[1]!, pointer('pointerdown', 510, 345, { ctrlKey: true }))
    expect(onSelect).not.toHaveBeenCalled()
    expect(onSelectionChange).toHaveBeenCalledWith(['ent1', 'ent2'])
    await fire(nodeGroups(svg)[0]!, pointer('pointerdown', 320, 90, { ctrlKey: true }))
    expect(onSelectionChange).toHaveBeenLastCalledWith([])
  })

  it('plain and ctrl+click on edges select them through the same channel', async () => {
    const onSelectEdge = vi.fn()
    const onSelectionChange = vi.fn()
    const { svg } = await renderCanvas({ onSelectEdge, onSelectionChange, selectedEdgeIds: ['rel1'] })
    const hit = svg.querySelector('line[stroke="transparent"]')!
    await fire(hit, new MouseEvent('click', { bubbles: true }))
    expect(onSelectEdge).toHaveBeenCalledWith(relation)
    expect(onSelectionChange).toHaveBeenCalledWith(['rel1'])
    await fire(hit, new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(onSelectionChange).toHaveBeenLastCalledWith([])
    expect(onSelectEdge).toHaveBeenCalledTimes(1)
  })

  it('marquee selects nodes inside the box; shift appends to the selection', async () => {
    const onSelectionChange = vi.fn()
    const { svg } = await renderCanvas({ onSelectionChange })
    const background = svg.querySelector('rect')!
    await fire(background, pointer('pointerdown', 5, 5))
    await fire(svg, pointer('pointermove', 630, 510))
    await fire(svg, pointer('pointerup', 630, 510))
    expect(onSelectionChange).toHaveBeenCalledWith(['ent1', 'ent2', 'ent3'])

    onSelectionChange.mockClear()
    const { svg: svg2 } = await renderCanvas({ onSelectionChange, selectedIds: ['ent1'] })
    const background2 = svg2.querySelector('rect')!
    await fire(background2, pointer('pointerdown', 450, 300, { shiftKey: true }))
    await fire(svg2, pointer('pointermove', 600, 400))
    await fire(svg2, pointer('pointerup', 600, 400))
    expect(onSelectionChange).toHaveBeenCalledWith(['ent1', 'ent2'])
  })

  it('renders multi-selection, highlighted edges and the restricted marker', async () => {
    const { svg } = await renderCanvas({
      selectedIds: ['ent2'],
      highlightedEdgeIds: ['rel1'],
    })
    const selectedCircle = nodeGroups(svg)[1]!.querySelector('circle')!
    expect(selectedCircle.getAttribute('fill')).toBe('var(--color-primary)')
    const visibleEdge = svg.querySelector('line:not([stroke="transparent"])')!
    expect(visibleEdge.getAttribute('stroke')).toBe('var(--color-primary)')
    expect(nodeGroups(svg)[2]!.textContent).toContain('受限')
  })

  it('keeps node drag and background double-click working', async () => {
    const onCreateNodeAt = vi.fn()
    const { svg } = await renderCanvas({ onSelectionChange: vi.fn(), onCreateNodeAt })
    await fire(nodeGroups(svg)[0]!, pointer('pointerdown', 320, 90))
    await fire(svg, pointer('pointermove', 400, 200))
    await fire(svg, pointer('pointerup', 400, 200))
    expect(nodeGroups(svg)[0]!.getAttribute('transform')).toBe('translate(400,200)')
    await fire(svg.querySelector('rect')!, new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 100 }))
    expect(onCreateNodeAt).toHaveBeenCalledWith({ x: 100, y: 100 })
  })
})
