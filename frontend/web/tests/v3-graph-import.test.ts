import { beforeAll, describe, expect, it } from 'vitest'
import {
  buildImportPlan,
  parseImportInput,
  type ImportGraphEdge,
  type ImportGraphNode,
  type ImportGraphTag,
} from '../src/v3/pages/graph/importParser'
import { initTestI18n } from './i18n'

const tags: ImportGraphTag[] = [
  { tag_id: 1, tag_name: 'Person' },
  { tag_id: 2, tag_name: 'Organization' },
]
const edges: ImportGraphEdge[] = [
  { edge_id: 10, name: 'EMPLOYED_BY', source_tag_id: 1, target_tag_id: 2 },
]

beforeAll(async () => {
  await initTestI18n()
})

describe('parseImportInput', () => {
  it('parses triple lines and ignores blank lines', () => {
    const result = parseImportInput('\n张三 -[EMPLOYED_BY]-> 某公司\n\n')
    expect(result.errors).toEqual([])
    expect(result.rows).toEqual([
      {
        line: 2,
        subject: '张三',
        subjectClass: '',
        relation: 'EMPLOYED_BY',
        object: '某公司',
        objectClass: '',
      },
    ])
  })

  it('parses CSV with quoted commas', () => {
    const result = parseImportInput(
      'subject,subject_class,relation,object,object_class\n"张三, 研发",Person,EMPLOYED_BY,"某公司, 上海",Organization\n',
    )
    expect(result.errors).toEqual([])
    expect(result.rows[0]).toMatchObject({
      subject: '张三, 研发',
      subjectClass: 'Person',
      relation: 'EMPLOYED_BY',
      object: '某公司, 上海',
      objectClass: 'Organization',
    })
  })

  it('reports malformed lines without dropping valid ones', () => {
    const result = parseImportInput('张三 -[EMPLOYED_BY]-> 某公司\nthis is not valid')
    expect(result.rows).toHaveLength(1)
    expect(result.errors).toEqual([
      { line: 2, message: '格式应为：起点 -[关系类型]-> 终点，或使用带表头的 CSV' },
    ])
  })

  it('rejects more than 200 rows', () => {
    const text = Array.from({ length: 201 }, (_, index) => `甲${index} -[R]-> 乙${index}`).join('\n')
    const result = parseImportInput(text)
    expect(result.errors.some((error) => error.message.includes('200'))).toBe(true)
  })
})

describe('buildImportPlan', () => {
  const nodes: ImportGraphNode[] = [
    { public_id: 'ent1', name: '张三', class: 'Person', tag_id: 1 },
  ]

  it('reuses existing nodes and creates missing nodes and relations', () => {
    const parsed = parseImportInput(
      'subject,subject_class,relation,object,object_class\n张三,Person,EMPLOYED_BY,某公司,Organization\n',
    )
    const plan = buildImportPlan(parsed.rows, nodes, tags, edges, {
      classes: {},
      relations: {},
    })
    expect(plan.unknownClasses).toEqual([])
    expect(plan.unknownRelations).toEqual([])
    expect(plan.items[0]).toMatchObject({
      status: 'ready',
      subjectExistingId: 'ent1',
      subjectTagId: 1,
      relationTypeId: 10,
      objectTagId: 2,
      objectExistingId: null,
    })
    expect(plan.newNodes).toHaveLength(1)
    expect(plan.newNodes[0]).toMatchObject({ name: '某公司', tagId: 2 })
  })

  it('maps unknown types via explicit mappings and flags remaining errors', () => {
    const parsed = parseImportInput(
      'subject,subject_class,relation,object,object_class\n张三,Employee,WORKS_AT,某公司,Company\n',
    )
    const plan = buildImportPlan(parsed.rows, nodes, tags, edges, {
      classes: { Employee: 1, Company: 2 },
      relations: { WORKS_AT: 10 },
    })
    expect(plan.unknownClasses).toEqual([])
    expect(plan.unknownRelations).toEqual([])
    expect(plan.items[0]).toMatchObject({ status: 'ready', relationTypeId: 10 })

    const missing = buildImportPlan(parsed.rows, nodes, tags, edges, {
      classes: {},
      relations: {},
    })
    expect(missing.unknownClasses).toEqual(['Employee', 'Company'])
    expect(missing.unknownRelations).toEqual(['WORKS_AT'])
    expect(missing.items[0]?.status).toBe('error')
  })

  it('flags relation type incompatible with endpoint classes', () => {
    const parsed = parseImportInput(
      'subject,subject_class,relation,object,object_class\n某公司,Organization,EMPLOYED_BY,张三,Person\n',
    )
    const plan = buildImportPlan(parsed.rows, nodes, tags, edges, {
      classes: {},
      relations: {},
    })
    expect(plan.items[0]?.status).toBe('error')
    expect(plan.items[0]?.errors.join(' ')).toContain('不匹配')
  })
})
