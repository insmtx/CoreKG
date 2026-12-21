import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { GraphNode, GraphRelation } from '@/api/v3/domains/graph'
import { fontSize } from '../../design/tokens'

const VIEW_W = 640
const VIEW_H = 520
const NODE_R = 26

type Point = { x: number; y: number }

/** Lightweight SVG layout. Enough to read and edit a neighbourhood without a graph engine. */
export function GraphCanvas(props: {
  nodes: GraphNode[]
  edges: GraphRelation[]
  selectedId?: string | undefined
  selectedEdgeId?: string | undefined
  highlightedIds?: string[] | undefined
  onSelect?: ((node: GraphNode) => void) | undefined
  onSelectEdge?: ((edge: GraphRelation) => void) | undefined
  onCreateNodeAt?: ((point: Point) => void) | undefined
  onExpandNode?: ((node: GraphNode) => void) | undefined
  onConnect?: ((from: GraphNode, to: GraphNode) => void) | undefined
}) {
  const { nodes, edges } = props
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [positions, setPositions] = useState<Record<string, Point>>({})
  const [drag, setDrag] = useState<{ id: string; offsetX: number; offsetY: number } | null>(null)
  const [connecting, setConnecting] = useState<{ from: string; point: Point } | null>(null)

  useEffect(() => {
    setPositions((current) => {
      let changed = false
      const next = { ...current }
      nodes.forEach((node, index) => {
        if (next[node.public_id] !== undefined) return
        changed = true
        const angle = (2 * Math.PI * index) / Math.max(nodes.length, 1) - Math.PI / 2
        next[node.public_id] = {
          x: VIEW_W / 2 + 220 * Math.cos(angle),
          y: VIEW_H / 2 + 170 * Math.sin(angle),
        }
      })
      return changed ? next : current
    })
  }, [nodes])

  const toPoint = (event: ReactPointerEvent): Point => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (rect === undefined || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 }
    return {
      x: ((event.clientX - rect.left) / rect.width) * VIEW_W,
      y: ((event.clientY - rect.top) / rect.height) * VIEW_H,
    }
  }

  const nodeAt = (point: Point): GraphNode | undefined =>
    nodes.find((node) => {
      const pos = positions[node.public_id]
      if (pos === undefined) return false
      return Math.hypot(pos.x - point.x, pos.y - point.y) <= NODE_R + 6
    })

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (drag !== null) {
      const point = toPoint(event)
      setPositions((current) => ({
        ...current,
        [drag.id]: {
          x: clamp(point.x - drag.offsetX, NODE_R, VIEW_W - NODE_R),
          y: clamp(point.y - drag.offsetY, NODE_R, VIEW_H - NODE_R),
        },
      }))
      return
    }
    if (connecting !== null) {
      setConnecting({ from: connecting.from, point: toPoint(event) })
    }
  }

  const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (connecting !== null) {
      const from = nodes.find((node) => node.public_id === connecting.from)
      const target = nodeAt(toPoint(event))
      if (from !== undefined && target !== undefined && target.public_id !== from.public_id) {
        props.onConnect?.(from, target)
      }
      setConnecting(null)
    }
    setDrag(null)
  }

  const highlighted = new Set(props.highlightedIds ?? [])

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      className="h-full min-h-[420px] w-full select-none touch-none"
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <defs>
        <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="var(--color-text-tertiary)" />
        </marker>
        <marker id="arrow-active" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="var(--color-primary)" />
        </marker>
      </defs>
      <rect
        x={0}
        y={0}
        width={VIEW_W}
        height={VIEW_H}
        fill="var(--color-bg-page)"
        onDoubleClick={(event) => {
          if (props.onCreateNodeAt === undefined) return
          const rect = svgRef.current?.getBoundingClientRect()
          if (rect === undefined || rect.width === 0) return
          props.onCreateNodeAt({
            x: ((event.clientX - rect.left) / rect.width) * VIEW_W,
            y: ((event.clientY - rect.top) / rect.height) * VIEW_H,
          })
        }}
      />
      {edges.map((edge) => {
        const from = positions[edge.subject]
        const to = positions[edge.object]
        if (from === undefined || to === undefined) return null
        const related =
          props.selectedId !== undefined &&
          (edge.subject === props.selectedId || edge.object === props.selectedId)
        const selected = edge.public_id === props.selectedEdgeId
        const active = selected || related
        const mx = (from.x + to.x) / 2
        const my = (from.y + to.y) / 2
        return (
          <g key={edge.public_id}>
            <line
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={active ? 'var(--color-primary)' : 'var(--color-border)'}
              strokeWidth={active ? 2.5 : 1.5}
              markerEnd={active ? 'url(#arrow-active)' : 'url(#arrow)'}
            />
            <line
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke="transparent"
              strokeWidth={12}
              cursor={props.onSelectEdge ? 'pointer' : 'default'}
              onClick={(event) => {
                event.stopPropagation()
                props.onSelectEdge?.(edge)
              }}
            />
            <text x={mx} y={my - 4} fontSize={fontSize.small} fill="var(--color-text-tertiary)" textAnchor="middle" pointerEvents="none">
              {edge.type}
            </text>
          </g>
        )
      })}
      {connecting !== null &&
        (() => {
          const from = positions[connecting.from]
          if (from === undefined) return null
          return (
            <line
              x1={from.x}
              y1={from.y}
              x2={connecting.point.x}
              y2={connecting.point.y}
              stroke="var(--color-primary)"
              strokeWidth={2}
              strokeDasharray="4 4"
            />
          )
        })()}
      {nodes.map((node) => {
        const point = positions[node.public_id]
        if (point === undefined) return null
        const selected = node.public_id === props.selectedId
        const hot = highlighted.has(node.public_id)
        return (
          <g
            key={node.public_id}
            transform={`translate(${point.x},${point.y})`}
            cursor="pointer"
            onPointerDown={(event) => {
              event.stopPropagation()
              props.onSelect?.(node)
              if (event.button !== 0) return
              const p = toPoint(event)
              setDrag({
                id: node.public_id,
                offsetX: p.x - point.x,
                offsetY: p.y - point.y,
              })
              svgRef.current?.setPointerCapture(event.pointerId)
            }}
            onDoubleClick={(event) => {
              event.stopPropagation()
              props.onExpandNode?.(node)
            }}
          >
            {hot && <circle r={NODE_R + 8} fill="var(--color-warning)" opacity={0.8} />}
            <circle
              r={NODE_R}
              fill={selected ? 'var(--color-primary)' : 'var(--color-primary-bg)'}
              stroke={selected ? 'var(--color-primary-hover)' : 'var(--color-primary)'}
              strokeWidth={2}
            />
            <text y={4} fontSize={fontSize.small} textAnchor="middle" fill={selected ? 'var(--color-bg-surface)' : 'var(--color-text-primary)'} pointerEvents="none">
              {node.name.length > 6 ? `${node.name.slice(0, 6)}…` : node.name}
            </text>
            <text y={42} fontSize={fontSize.small} textAnchor="middle" fill="var(--color-text-tertiary)" pointerEvents="none">
              {node.class}
            </text>
            {props.onConnect !== undefined && (
              <circle
                cx={NODE_R + 6}
                cy={0}
                r={6}
                fill="var(--color-bg-surface)"
                stroke="var(--color-primary)"
                strokeWidth={2}
                cursor="crosshair"
                onPointerDown={(event) => {
                  event.stopPropagation()
                  event.preventDefault()
                  setConnecting({ from: node.public_id, point })
                  svgRef.current?.setPointerCapture(event.pointerId)
                }}
              />
            )}
          </g>
        )
      })}
    </svg>
  )
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
