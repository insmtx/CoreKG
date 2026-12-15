import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { upload } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
import { numericId } from '../src/api/v3/legacy-ids'

class FakeXhr {
  static sent: FormData | undefined
  status = 200
  responseText = JSON.stringify({
    id: 'abc',
    url: '/v3/uploads/abc/content',
    filename: 'a.png',
    size: 3,
  })
  upload = { onprogress: null as null | ((event: unknown) => void) }
  onerror: null | (() => void) = null
  onload: null | (() => void) = null

  open(): void {}

  setRequestHeader(): void {}

  send(form: FormData): void {
    FakeXhr.sent = form
    this.onload?.()
  }
}

describe('upload commands', () => {
  beforeEach(() => {
    localStorage.clear()
    FakeXhr.sent = undefined
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps the image command to a v3 multipart upload', async () => {
    const result = (await upload('chat.UploadImage', {
      file: new File(['png'], 'a.png', { type: 'image/png' }),
      purpose: 'yg-chat',
    })) as any

    const form = FakeXhr.sent as FormData
    expect(form.get('kind')).toBe('image')
    expect(form.get('purpose')).toBe('yg-chat')
    expect(form.get('file')).toBeInstanceOf(File)
    expect(result).toEqual({
      id: 'abc',
      url: '/v3/uploads/abc/content',
      filename: 'a.png',
      size: 3,
    })
  })

  it('maps the attachment command and keeps legacy numeric space ids', async () => {
    const namespacePublicId = 'spc_legacy'
    const legacyId = String(numericId(namespacePublicId))

    await upload('chat.UploadAttachment', {
      file: new File(['pdf'], 'a.pdf', { type: 'application/pdf' }),
      forest_id: legacyId,
    })

    const form = FakeXhr.sent as FormData
    expect(form.get('kind')).toBe('attachment')
    expect(form.get('namespace_id')).toBe(namespacePublicId)
  })

  it('fails on a missing file before calling the server', async () => {
    await expect(upload('chat.UploadImage', { purpose: 'x' })).rejects.toThrow('file is required')
    expect(FakeXhr.sent).toBeUndefined()
  })

  it('still reports an unknown command', async () => {
    await expect(upload('chat.NotACommand', {})).rejects.toBeInstanceOf(UnsupportedCommandError)
  })
})
