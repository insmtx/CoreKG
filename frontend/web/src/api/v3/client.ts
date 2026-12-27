import useLocalStore from '@/stores/local'
import { toLogin } from './session'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Structured error payload (e.g. upgrade impact reports), when present. */
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

function headers(extra?: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {
    'Accept-Language': window.__LANG,
    ...extra,
  }
  const token = useLocalStore.getState().token
  if (token) {
    result.Authorization = `Bearer ${token}`
  }
  return result
}

async function errorFrom(response: Response): Promise<HttpError> {
  const body = (await response.json().catch(() => null)) as
    | { code?: string; message?: string; details?: unknown }
    | null
  return new HttpError(
    response.status,
    body?.code ?? `http_${response.status}`,
    body?.message ?? response.statusText ?? '请求失败',
    body?.details,
  )
}

export function queryOf(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

export async function rest<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: headers(body === undefined ? undefined : { 'Content-Type': 'application/json' }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  if (response.status === 401) {
    toLogin()
    throw await errorFrom(response)
  }
  if (!response.ok) {
    throw await errorFrom(response)
  }
  if (response.status === 204) {
    return undefined as T
  }
  return (await response.json()) as T
}

/** Authenticated binary download; returns the body as a Blob. */
export async function fetchBlob(path: string): Promise<Blob> {
  const response = await fetch(path, { method: 'GET', headers: headers() })
  if (response.status === 401) {
    toLogin()
    throw await errorFrom(response)
  }
  if (!response.ok) {
    throw await errorFrom(response)
  }
  return response.blob()
}

export async function multipart<T>(path: string, form: FormData): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: headers(),
    body: form,
  })
  if (response.status === 401) {
    toLogin()
    throw await errorFrom(response)
  }
  if (!response.ok) {
    throw await errorFrom(response)
  }
  if (response.status === 204) {
    return undefined as T
  }
  return (await response.json()) as T
}

/** POST that keeps the raw body for streaming consumers. */
export async function streamingRequest(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const response = await fetch(path, {
    method: 'POST',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
  if (response.status === 401) {
    toLogin()
    throw await errorFrom(response)
  }
  if (!response.ok) {
    throw await errorFrom(response)
  }
  return response
}

export interface UploadProgress {
  loaded: number
  total: number
}

export function uploadWithProgress<T>(
  path: string,
  form: FormData,
  onProgress?: (progress: UploadProgress) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', path)
    for (const [key, value] of Object.entries(headers())) {
      xhr.setRequestHeader(key, value)
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress?.({ loaded: event.loaded, total: event.total })
      }
    }
    xhr.onerror = () =>
      reject(new HttpError(0, 'network_error', '网络未连接，请检查后重试'))
    xhr.onload = () => {
      let body: any
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : undefined
      } catch {
        body = undefined
      }
      if (xhr.status === 401) {
        toLogin()
        reject(
          new HttpError(401, body?.code ?? 'unauthorized', body?.message ?? 'unauthorized'),
        )
        return
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(
          new HttpError(
            xhr.status,
            body?.code ?? `http_${xhr.status}`,
            body?.message ?? xhr.statusText ?? '请求失败',
          ),
        )
        return
      }
      resolve((xhr.status === 204 ? undefined : body) as T)
    }
    xhr.send(form)
  })
}
