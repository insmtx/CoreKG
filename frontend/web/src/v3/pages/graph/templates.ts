import type { GraphProperty } from '@/api/v3/domains/graph'

export type GraphTemplateId = 'blank' | 'supplyChain'

export interface GraphTemplate {
  id: GraphTemplateId
  tags: Array<{ name: string; properties: GraphProperty[] }>
  edges: Array<{ name: string; source?: string; target?: string }>
}

export const V3_GRAPH_TEMPLATES: GraphTemplate[] = [
  {
    id: 'blank',
    tags: [],
    edges: [],
  },
  {
    id: 'supplyChain',
    tags: [
      { name: 'Supplier', properties: [{ name: 'region', type: 'string', required: false }] },
      { name: 'Product', properties: [{ name: 'sku', type: 'string', required: false }] },
      { name: 'Organization', properties: [] },
    ],
    edges: [
      { name: 'SUPPLIES', source: 'Supplier', target: 'Product' },
      { name: 'PRODUCED_BY', source: 'Product', target: 'Organization' },
    ],
  },
]
