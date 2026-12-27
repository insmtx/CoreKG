import { describe, expect, it } from 'vitest'
import { statusLabel } from '../src/v3/status'

describe('statusLabel', () => {
  it('maps backend status values to Chinese labels', () => {
    for (const value of [
      'draft',
      'active',
      'archived',
      'disabled',
      'deleted',
      'proposed',
      'reviewing',
      'under_review',
      'verified',
      'published',
      'approved',
      'already',
      'rejected',
      'conflicted',
      'deprecated',
      'uploaded',
      'parsing',
      'parsed',
      'pending',
      'indexing',
      'indexed',
      'failed',
      'superseded',
      'invalid',
      'idle',
      'syncing',
      'succeeded',
      'partial',
      'queued',
      'running',
      'budget_exceeded',
      'executing',
      'granted',
      'completed',
      'denied',
      'unknown',
      'unavailable',
    ]) {
      const label = statusLabel(value)
      expect(label, value).not.toBe(value)
      expect(label, value).toMatch(/[\u4e00-\u9fff]/)
      expect(label, value).not.toMatch(/[A-Za-z]/)
    }
  })

  it('leaves unknown values visible', () => {
    expect(statusLabel('new_status')).toBe('new_status')
  })
})
