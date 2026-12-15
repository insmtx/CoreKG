import type { GraphProperty } from '@/api/v3/domains/graph'

export interface GraphTemplate {
  name: string
  description: string
  tags: Array<{ name: string; properties: GraphProperty[] }>
  edges: Array<{ name: string; source?: string; target?: string }>
}

export const V3_GRAPH_TEMPLATES: GraphTemplate[] = [
  {
    name: '空白模板',
    description: '不预置类型，直接从空白画布开始',
    tags: [],
    edges: [],
  },
  {
    name: '供应链模板',
    description: '供应商、产品与组织，以及供货/生产关系',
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
