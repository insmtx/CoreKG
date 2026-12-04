import { beforeEach, describe, expect, it } from 'vitest'
import { numericId, publicIdOf } from '../src/api/v3/legacy-ids'

describe('legacy ids', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('maps a public id to a stable number', () => {
    const first = numericId('spc_abc')
    const second = numericId('spc_abc')
    expect(first).toBe(second)
    expect(Number.isInteger(first)).toBe(true)
    expect(publicIdOf(first)).toBe('spc_abc')
  })

  it('assigns numbers from 1 and keeps them unique', () => {
    expect(numericId('a')).toBe(1)
    expect(numericId('b')).toBe(2)
  })

  it('starts a fresh mapping when storage is cleared', () => {
    numericId('a')
    localStorage.clear()
    expect(numericId('b')).toBe(1)
    expect(publicIdOf(1)).toBe('b')
  })

  it('passes strings through untouched', () => {
    expect(publicIdOf('raw_public_id')).toBe('raw_public_id')
  })
})
