import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '../src/api/v3/client'
import {
  acceptGraphOntologyUpgrade,
  cloneOntologyDraft,
  createOntology,
  createOntologyClass,
  createOntologyRelation,
  createOntologyRule,
  deleteOntology,
  deleteOntologyClass,
  deleteOntologyRelation,
  deleteOntologyRule,
  getGraphOntologyView,
  getOntology,
  getOntologyImpact,
  listOntologies,
  patchOntology,
  patchOntologyClass,
  patchOntologyRelation,
  patchOntologyRule,
  previewGraphOntologyUpgrade,
  publishOntology,
  rollbackGraphOntologyUpgrade,
  validateOntology,
} from '../src/api/v3/domains/ontology'

const calls: Array<{ url: string; init: RequestInit }> = []

function stubFetch(body: unknown = {}, status = 200) {
  calls.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ontology domain API', () => {
  it('builds management URLs and bodies from the contracts', async () => {
    stubFetch({ items: [] })
    await listOntologies({ layer: 'customer', includeArchived: true })
    expect(calls[0]?.url).toBe('/v3/ontologies?layer=customer&include_archived=true')
    expect(calls[0]?.init.method).toBe('GET')

    stubFetch({ items: [] })
    await listOntologies()
    expect(calls[0]?.url).toBe('/v3/ontologies')

    stubFetch({})
    await createOntology({ name: '零售本体', parent_family_id: 'fam1' })
    expect(calls[0]?.url).toBe('/v3/ontologies')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ name: '零售本体', parent_family_id: 'fam1' }))

    stubFetch({})
    await getOntology('ont1')
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1')

    stubFetch({})
    await patchOntology('ont1', { name: '新名称' })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ name: '新名称' }))

    stubFetch(null)
    await deleteOntology('ont1')
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1')
    expect(calls[0]?.init.method).toBe('DELETE')

    stubFetch({})
    await cloneOntologyDraft('ont1')
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/drafts')
    expect(calls[0]?.init.method).toBe('POST')

    stubFetch({})
    await validateOntology('ont1')
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/validate')
    expect(calls[0]?.init.method).toBe('POST')

    stubFetch({})
    await getOntologyImpact('ont1')
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/impact')

    stubFetch({})
    await publishOntology('ont1')
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/publish')
    expect(calls[0]?.init.method).toBe('POST')
  })

  it('builds child CRUD URLs with numeric row ids', async () => {
    stubFetch({})
    await createOntologyClass('ont1', { name: 'Bank' })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/classes')
    expect(calls[0]?.init.method).toBe('POST')

    stubFetch({})
    await patchOntologyClass('ont1', 12, { deprecated: true })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/classes/12')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ deprecated: true }))

    stubFetch(null)
    await deleteOntologyClass('ont1', 12)
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/classes/12')
    expect(calls[0]?.init.method).toBe('DELETE')

    stubFetch({})
    await createOntologyRelation('ont1', { name: 'ISSUES', subject_class_key: 'bank' })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/relations')

    stubFetch({})
    await patchOntologyRelation('ont1', 7, { match_weight: 2 })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/relations/7')
    expect(calls[0]?.init.method).toBe('PATCH')

    stubFetch(null)
    await deleteOntologyRelation('ont1', 7)
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/relations/7')
    expect(calls[0]?.init.method).toBe('DELETE')

    const rule = {
      schema_version: 1 as const,
      kind: 'property_comparison' as const,
      class_key: 'bank',
      property_key: 'name',
      op: 'ne' as const,
      value: '',
    }
    stubFetch({})
    await createOntologyRule('ont1', { severity: 'warning', rule })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/rules')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ severity: 'warning', rule }))

    stubFetch({})
    await patchOntologyRule('ont1', 50, { rule })
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/rules/50')
    expect(calls[0]?.init.method).toBe('PATCH')

    stubFetch(null)
    await deleteOntologyRule('ont1', 50)
    expect(calls[0]?.url).toBe('/v3/ontologies/ont1/rules/50')
    expect(calls[0]?.init.method).toBe('DELETE')
  })

  it('builds graph view/preview/accept/rollback requests', async () => {
    stubFetch({})
    await getGraphOntologyView('g1')
    expect(calls[0]?.url).toBe('/v3/graphs/g1/ontology-view')
    expect(calls[0]?.init.method).toBe('GET')

    stubFetch({})
    await previewGraphOntologyUpgrade('g1')
    expect(calls[0]?.url).toBe('/v3/graphs/g1/ontology-upgrades')

    stubFetch({})
    await acceptGraphOntologyUpgrade('g1', { candidate_hash: 'hash-new', reason: '升级' })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/ontology-upgrades/accept')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ candidate_hash: 'hash-new', reason: '升级' }))

    stubFetch({})
    await rollbackGraphOntologyUpgrade('g1', { target_eov_public_id: 'eov0', reason: '回滚' })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/ontology-upgrades/rollback')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ target_eov_public_id: 'eov0', reason: '回滚' }),
    )
  })

  it('HttpError carries the error body details for blocker reports', async () => {
    const impact = { affected: { entity_count: 1 }, blockers: [{ kind: 'removed_class', key: 'bank' }] }
    stubFetch({ code: 'ontology_upgrade_blocked', message: 'blocked', details: { impact } }, 409)
    const error = await acceptGraphOntologyUpgrade('g1', {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HttpError)
    expect((error as HttpError).status).toBe(409)
    expect((error as HttpError).code).toBe('ontology_upgrade_blocked')
    expect((error as HttpError).details).toEqual({ impact })

    stubFetch({ code: 'x', message: 'no details' }, 400)
    const plain = await getOntology('ont1').catch((e: unknown) => e)
    expect((plain as HttpError).details).toBeUndefined()
  })
})
