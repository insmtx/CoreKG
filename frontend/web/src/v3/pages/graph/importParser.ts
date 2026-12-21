import i18n from '@/locales'

export interface ImportGraphTag {
  tag_id: number
  tag_name: string
}

export interface ImportGraphEdge {
  edge_id: number
  name: string
  source_tag_id: number | null
  target_tag_id: number | null
}

export interface ImportGraphNode {
  public_id: string
  name: string
  class: string
  tag_id: number
}

export interface ParsedImportRow {
  line: number
  subject: string
  subjectClass: string
  relation: string
  object: string
  objectClass: string
}

export interface ImportParseError {
  line: number
  message: string
}

export interface ParsedImport {
  rows: ParsedImportRow[]
  errors: ImportParseError[]
}

export interface ImportTypeMappings {
  classes: Record<string, number>
  relations: Record<string, number>
}

export interface ImportPlanNewNode {
  name: string
  tagId: number
  className: string
}

export interface ImportPlanItem {
  row: ParsedImportRow
  status: 'ready' | 'error'
  subjectExistingId: string | null
  subjectTagId: number | null
  objectExistingId: string | null
  objectTagId: number | null
  relationTypeId: number | null
  errors: string[]
}

export interface ImportPlan {
  items: ImportPlanItem[]
  newNodes: ImportPlanNewNode[]
  unknownClasses: string[]
  unknownRelations: string[]
}

export const IMPORT_ROW_LIMIT = 200

type ParserMessageKey =
  | 'invalidCsvHeader'
  | 'csvColumns'
  | 'missingFields'
  | 'invalidFormat'
  | 'rowLimit'
  | 'missingSourceType'
  | 'missingTargetType'
  | 'unmatchedSourceType'
  | 'unmatchedTargetType'
  | 'unmatchedRelation'
  | 'missingRelation'
  | 'relationMismatch'

function parserMessage(key: ParserMessageKey, options?: Record<string, unknown>): string {
  return i18n.t(`v3.namespace.pages.graph.import.parser.${key}`, { ns: 'pages', ...options })
}

const CSV_HEADER = ['subject', 'subject_class', 'relation', 'object', 'object_class']

export function parseImportInput(text: string): ParsedImport {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const nonEmpty = lines
    .map((value, index) => ({ value: value.trim(), line: index + 1 }))
    .filter((entry) => entry.value !== '')
  if (nonEmpty.length === 0) {
    return { rows: [], errors: [] }
  }
  const errors: ImportParseError[] = []
  const rows: ParsedImportRow[] = []
  const first = nonEmpty[0]!.value
  const isCsv = first.toLowerCase().replace(/\s+/g, '').startsWith('subject,')
  if (isCsv) {
    const header = splitCsvLine(first).map((cell) => cell.toLowerCase())
    if (
      header.length < CSV_HEADER.length ||
      !CSV_HEADER.every((expected, index) => header[index] === expected)
    ) {
      errors.push({
        line: nonEmpty[0]!.line,
        message: parserMessage('invalidCsvHeader', { header: CSV_HEADER.join(',') }),
      })
      return { rows, errors }
    }
    for (const entry of nonEmpty.slice(1)) {
      const cells = splitCsvLine(entry.value)
      if (cells.length < CSV_HEADER.length) {
        errors.push({ line: entry.line, message: parserMessage('csvColumns') })
        continue
      }
      const [subject = '', subjectClass = '', relation = '', object = '', objectClass = ''] = cells
      if (subject.trim() === '' || relation.trim() === '' || object.trim() === '') {
        errors.push({ line: entry.line, message: parserMessage('missingFields') })
        continue
      }
      rows.push({
        line: entry.line,
        subject: subject.trim(),
        subjectClass: subjectClass.trim(),
        relation: relation.trim(),
        object: object.trim(),
        objectClass: objectClass.trim(),
      })
    }
  } else {
    for (const entry of nonEmpty) {
      const match = /^(.+?)\s*-\[(.+?)\]->\s*(.+)$/.exec(entry.value)
      if (match === null) {
        errors.push({
          line: entry.line,
          message: parserMessage('invalidFormat'),
        })
        continue
      }
      rows.push({
        line: entry.line,
        subject: match[1]!.trim(),
        subjectClass: '',
        relation: match[2]!.trim(),
        object: match[3]!.trim(),
        objectClass: '',
      })
    }
  }
  if (rows.length > IMPORT_ROW_LIMIT) {
    errors.push({
      line: 0,
      message: parserMessage('rowLimit', { limit: IMPORT_ROW_LIMIT, count: rows.length }),
    })
    return { rows: [], errors }
  }
  return { rows, errors }
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        current += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      cells.push(current)
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current)
  return cells
}

export function buildImportPlan(
  rows: ParsedImportRow[],
  nodes: ImportGraphNode[],
  tags: ImportGraphTag[],
  edges: ImportGraphEdge[],
  mappings: ImportTypeMappings,
): ImportPlan {
  const unknownClasses = new Set<string>()
  const unknownRelations = new Set<string>()
  const newNodes = new Map<string, ImportPlanNewNode>()
  const tagByName = new Map(tags.map((tag) => [tag.tag_name, tag.tag_id]))

  const resolveClass = (className: string): number | null => {
    if (className === '') return null
    const mapped = mappings.classes[className]
    if (mapped !== undefined && tags.some((tag) => tag.tag_id === mapped)) return mapped
    const byName = tagByName.get(className)
    if (byName !== undefined) return byName
    unknownClasses.add(className)
    return null
  }

  const items = rows.map<ImportPlanItem>((row) => {
    const itemErrors: string[] = []
    const subjectTagId = resolveClass(row.subjectClass)
    const objectTagId = resolveClass(row.objectClass)

    const subjectExisting =
      subjectTagId !== null || row.subjectClass === ''
        ? (nodes.find(
            (node) =>
              node.name === row.subject &&
              (subjectTagId === null || node.tag_id === subjectTagId),
          ) ?? null)
        : null
    const objectExisting =
      objectTagId !== null || row.objectClass === ''
        ? (nodes.find(
            (node) =>
              node.name === row.object && (objectTagId === null || node.tag_id === objectTagId),
          ) ?? null)
        : null

    if (row.subjectClass === '' && subjectExisting === null) {
      itemErrors.push(parserMessage('missingSourceType'))
    }
    if (row.objectClass === '' && objectExisting === null) {
      itemErrors.push(parserMessage('missingTargetType'))
    }
    if (subjectTagId === null && row.subjectClass !== '') {
      itemErrors.push(parserMessage('unmatchedSourceType', { name: row.subjectClass }))
    }
    if (objectTagId === null && row.objectClass !== '') {
      itemErrors.push(parserMessage('unmatchedTargetType', { name: row.objectClass }))
    }

    let relationTypeId: number | null = null
    const mappedRelation = mappings.relations[row.relation]
    const edgeByName = edges.find((edge) => edge.name === row.relation)
    const mappedEdge =
      mappedRelation === undefined
        ? undefined
        : edges.find((edge) => edge.edge_id === mappedRelation)
    const edge = edgeByName ?? mappedEdge
    if (edge !== undefined && (mappedRelation === undefined || mappedEdge !== undefined)) {
      relationTypeId = mappedRelation ?? edge.edge_id
    } else if (mappedRelation !== undefined) {
      relationTypeId = mappedRelation
    } else if (row.relation !== '') {
      unknownRelations.add(row.relation)
      itemErrors.push(parserMessage('unmatchedRelation', { name: row.relation }))
    } else {
      itemErrors.push(parserMessage('missingRelation'))
    }

    const effectiveSubjectTag = subjectTagId ?? subjectExisting?.tag_id ?? null
    const effectiveObjectTag = objectTagId ?? objectExisting?.tag_id ?? null
    const resolvedEdge = edges.find((candidate) => candidate.edge_id === relationTypeId)
    if (
      resolvedEdge !== undefined &&
      effectiveSubjectTag !== null &&
      effectiveObjectTag !== null &&
      resolvedEdge.source_tag_id !== null &&
      resolvedEdge.target_tag_id !== null &&
      (resolvedEdge.source_tag_id !== effectiveSubjectTag ||
        resolvedEdge.target_tag_id !== effectiveObjectTag)
    ) {
      itemErrors.push(parserMessage('relationMismatch', { relation: row.relation }))
    }

    if (subjectExisting === null && subjectTagId !== null) {
      const key = `${subjectTagId}:${row.subject}`
      if (!newNodes.has(key)) {
        newNodes.set(key, {
          name: row.subject,
          tagId: subjectTagId,
          className: row.subjectClass,
        })
      }
    }
    if (objectExisting === null && objectTagId !== null) {
      const key = `${objectTagId}:${row.object}`
      if (!newNodes.has(key)) {
        newNodes.set(key, {
          name: row.object,
          tagId: objectTagId,
          className: row.objectClass,
        })
      }
    }

    return {
      row,
      status: itemErrors.length === 0 ? 'ready' : 'error',
      subjectExistingId: subjectExisting?.public_id ?? null,
      subjectTagId: effectiveSubjectTag,
      objectExistingId: objectExisting?.public_id ?? null,
      objectTagId: effectiveObjectTag,
      relationTypeId,
      errors: itemErrors,
    }
  })

  return {
    items,
    newNodes: [...newNodes.values()],
    unknownClasses: [...unknownClasses],
    unknownRelations: [...unknownRelations],
  }
}
