import type { GraphNode, GraphRelation } from '@/api/v3/domains/graph'

const SIZE = 420
const RADIUS = 150

/** Lightweight circular layout. Enough to read a neighbourhood without a graph engine. */
export function GraphCanvas(props: {
  nodes: GraphNode[]
  edges: GraphRelation[]
  selectedId?: string | undefined
  onSelect?: ((node: GraphNode) => void) | undefined
}) {
  const positions = new Map<string, { x: number; y: number }>()
  props.nodes.forEach((node, index) => {
    const angle = (2 * Math.PI * index) / Math.max(props.nodes.length, 1) - Math.PI / 2
    positions.set(node.public_id, {
      x: SIZE / 2 + RADIUS * Math.cos(angle),
      y: SIZE / 2 + RADIUS * Math.sin(angle),
    })
  })

  return (
    <svg width={SIZE} height={SIZE} className="mx-auto block select-none">
      {props.edges.map((edge) => {
        const from = positions.get(edge.subject)
        const to = positions.get(edge.object)
        if (!from || !to) return null
        return (
          <g key={edge.public_id}>
            <line
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke="#94a3b8"
              strokeWidth={1.5}
              markerEnd="url(#arrow)"
            />
            <text
              x={(from.x + to.x) / 2}
              y={(from.y + to.y) / 2}
              fontSize={10}
              fill="#64748b"
              textAnchor="middle"
            >
              {edge.type}
            </text>
          </g>
        )
      })}
      <defs>
        <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="#94a3b8" />
        </marker>
      </defs>
      {props.nodes.map((node) => {
        const point = positions.get(node.public_id)!
        const selected = node.public_id === props.selectedId
        return (
          <g
            key={node.public_id}
            transform={`translate(${point.x},${point.y})`}
            cursor={props.onSelect ? 'pointer' : 'default'}
            onClick={() => props.onSelect?.(node)}
          >
            <circle
              r={26}
              fill={selected ? '#1677ff' : '#e6f4ff'}
              stroke={selected ? '#0958d9' : '#91caff'}
              strokeWidth={2}
            />
            <text
              y={4}
              fontSize={11}
              textAnchor="middle"
              fill={selected ? '#fff' : '#1f2937'}
            >
              {node.name.length > 6 ? `${node.name.slice(0, 6)}…` : node.name}
            </text>
            <text y={42} fontSize={10} textAnchor="middle" fill="#6b7280">
              {node.class}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
