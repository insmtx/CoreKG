/**
 * Legacy pages treat ids as numbers (`Number(id)`, `ID - ID`, route params) while
 * V3 speaks `public_id` strings. Keep a stable numeric alias per public id.
 */
interface Mapping {
  next: number
  byPublic: Record<string, number>
  byNumber: Record<string, string>
}

const STORAGE_KEY = 'corekg.legacy_ids'

function emptyMapping(): Mapping {
  return { next: 1, byPublic: {}, byNumber: {} }
}

function load(): Mapping {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Mapping>
      if (
        typeof parsed.next === 'number' &&
        parsed.byPublic &&
        parsed.byNumber
      ) {
        return { next: parsed.next, byPublic: parsed.byPublic, byNumber: parsed.byNumber }
      }
    }
  } catch {
    // Corrupted or unavailable storage: fall back to an in-memory mapping.
  }
  return emptyMapping()
}

function save(mapping: Mapping): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(mapping))
  } catch {
    // Storage may be unavailable; the alias still works for this call.
  }
}

export function numericId(publicId: string): number {
  const mapping = load()
  const existing = mapping.byPublic[publicId]
  if (existing !== undefined) {
    return existing
  }
  const id = mapping.next
  mapping.next += 1
  mapping.byPublic[publicId] = id
  mapping.byNumber[String(id)] = publicId
  save(mapping)
  return id
}

export function publicIdOf(value: string | number): string {
  if (typeof value === 'string') {
    return value
  }
  const mapping = load()
  const found = mapping.byNumber[String(value)]
  if (found === undefined) {
    throw new Error(`unknown legacy numeric id: ${value}`)
  }
  return found
}
