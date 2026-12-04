import { afterEach, describe, expect, it, vi } from 'vitest'
import { send, send2 } from '../src/api/request'

describe('app shell commands', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns a fixed cluster id without a request', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    await expect(send2('status.GetClusterID', {})).resolves.toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('hides the license page with a zeroed status', async () => {
    await expect(send('corekg.GetLicenseInfo', {})).resolves.toEqual({
      status: 0,
      valid_days: 0,
      modules: [],
    })
  })

  it('reports an unlimited quota as purchased', async () => {
    const result = (await send('forest.GetCommonInfo', {})) as {
      company_quota: { is_purchased: boolean }
    }
    expect(result.company_quota.is_purchased).toBe(true)
  })

  it('returns empty shell counters', async () => {
    await expect(send('forest.GetMessageCount', {})).resolves.toEqual({ count: 0 })
    await expect(send('forest.GetRecommendQuestions', {})).resolves.toEqual([])
  })
})
