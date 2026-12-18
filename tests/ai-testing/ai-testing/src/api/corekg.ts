export interface CoreKgClientOptions {
  baseURL: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface ParsedSseEvent {
  raw: string;
  json: unknown;
}

export interface StreamResult {
  status: number;
  contentType: string;
  text: string;
  events: ParsedSseEvent[];
}

export interface DocumentUploadFile {
  name: string;
  mimeType: string;
  body: string | Buffer;
  title?: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly body: unknown,
    readonly method: string,
    readonly path: string,
  ) {
    super(
      `HTTP ${status} ${method} ${path}` +
        (code ? ` (${code})` : '') +
        (typeof (body as { message?: unknown } | null)?.message === 'string'
          ? `: ${(body as { message: string }).message}`
          : ''),
    );
    this.name = 'HttpError';
  }
}

export function parseSseData(text: string): ParsedSseEvent[] {
  const events: ParsedSseEvent[] = [];
  let dataLines: string[] = [];
  const flush = (): void => {
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    dataLines = [];
    let json: unknown = raw;
    if (raw === '[DONE]') {
      json = 'DONE';
    } else {
      try {
        json = JSON.parse(raw);
      } catch {
        json = raw;
      }
    }
    events.push({ raw, json });
  };
  for (const line of text.split(/\r?\n/)) {
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  flush();
  return events;
}

export function extractJwtToken(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('登录响应不是 JSON 对象');
  }
  const value = payload as { login_status?: unknown; jwt_token?: unknown };
  if (value.login_status === 'choose_uin') {
    throw new Error('登录返回 choose_uin，需要先选择组织');
  }
  if (typeof value.jwt_token !== 'string' || value.jwt_token.trim() === '') {
    throw new Error(`登录响应缺少 jwt_token（login_status=${String(value.login_status)}）`);
  }
  return value.jwt_token;
}

export class CoreKgClient {
  readonly baseURL: string;
  token?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CoreKgClientOptions) {
    this.baseURL = options.baseURL.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private urlOf(path: string): string {
    return `${this.baseURL}${path.startsWith('/') ? path : `/${path}`}`;
  }

  private headersOf(body: unknown, extra?: Record<string, string>): Headers {
    const headers = new Headers(extra);
    if (this.token) headers.set('authorization', `Bearer ${this.token}`);
    if (body !== undefined && !(body instanceof FormData)) {
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    return headers;
  }

  private async parseResponse(response: Response, method: string, path: string): Promise<unknown> {
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
      throw new HttpError(
        response.status,
        typeof record.code === 'string' ? record.code : undefined,
        parsed,
        method,
        path,
      );
    }
    return response.status === 204 ? undefined : parsed;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    const headers = this.headersOf(options.body, options.headers);
    const body =
      options.body === undefined
        ? undefined
        : options.body instanceof FormData
          ? options.body
          : JSON.stringify(options.body);
    const response = await this.fetchImpl(this.urlOf(path), { method, headers, body });
    return (await this.parseResponse(response, method, path)) as T;
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request<T>(path);
  }

  post<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'POST', body });
  }

  put<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PUT', body });
  }

  patch<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PATCH', body });
  }

  delete<T = undefined>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'DELETE' });
  }

  async health(): Promise<Record<string, unknown>> {
    return this.get('/healthz');
  }

  async me(): Promise<Record<string, unknown>> {
    return this.get('/v3/auth/me');
  }

  private fileForm(file: DocumentUploadFile): FormData {
    const form = new FormData();
    const bytes = typeof file.body === 'string' ? Buffer.from(file.body, 'utf8') : file.body;
    form.append('file', new Blob([Uint8Array.from(bytes)], { type: file.mimeType }), file.name);
    return form;
  }

  async uploadDocument(
    namespaceId: string,
    file: DocumentUploadFile,
    fields: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    const form = this.fileForm(file);
    form.append('namespace_id', namespaceId);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    if (file.title && !form.has('title')) form.append('title', file.title);
    return this.request('/v3/documents', { method: 'POST', body: form });
  }

  async uploadAttachment(
    file: DocumentUploadFile,
    fields: Record<string, string> = {},
  ): Promise<{ id: string; url: string; filename: string; size: number }> {
    const form = this.fileForm(file);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    return this.request('/v3/uploads', { method: 'POST', body: form });
  }

  async uploadDocumentVersion(
    documentId: string,
    file: DocumentUploadFile,
  ): Promise<Record<string, unknown>> {
    const form = this.fileForm(file);
    return this.request(`/v3/documents/${encodeURIComponent(documentId)}/versions`, {
      method: 'POST',
      body: form,
    });
  }

  async waitForDocument(
    documentId: string,
    timeoutMs = 30_000,
    intervalMs = 500,
  ): Promise<Record<string, unknown>> {
    return this.waitForDocumentVersion(documentId, undefined, timeoutMs, intervalMs);
  }

  async waitForDocumentVersion(
    documentId: string,
    versionId?: string,
    timeoutMs = 30_000,
    intervalMs = 500,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    let last: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      last = await this.get<Record<string, unknown>>(`/v3/documents/${encodeURIComponent(documentId)}`);
      const versions = Array.isArray(last.versions)
        ? (last.versions as Array<{ id?: unknown; parse_status?: unknown; index_status?: unknown; version_no?: unknown }>)
        : [];
      const currentVersionId = (last.document as { current_version_id?: unknown } | undefined)?.current_version_id;
      const candidates = versionId
        ? versions.filter((version) => version.id === versionId)
        : versions.filter((version) => version.id === currentVersionId || versions.length === 1);
      const target = candidates[0] ?? (versionId ? undefined : versions[0]);
      const parseStatus = target?.parse_status;
      const indexStatus = target?.index_status;
      if (parseStatus === 'failed' || indexStatus === 'failed') {
        throw new Error(`文档处理失败：${JSON.stringify(target)}`);
      }
      if (parseStatus === 'parsed' && indexStatus === 'indexed' && (!versionId || target?.id === versionId)) {
        return last;
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error(`等待文档处理超时：${documentId} ${versionId ?? ''} ${JSON.stringify(last)}`);
  }

  async streamSse(path: string, body: unknown): Promise<StreamResult> {
    const headers = this.headersOf(body, { accept: 'text/event-stream' });
    const response = await this.fetchImpl(this.urlOf(path), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // keep raw text
      }
      throw new HttpError(
        response.status,
        typeof (parsed as { code?: unknown } | null)?.code === 'string'
          ? (parsed as { code: string }).code
          : undefined,
        parsed,
        'POST',
        path,
      );
    }
    return {
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      text,
      events: parseSseData(text),
    };
  }

  async mcp<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const response = await this.fetchImpl(this.urlOf('/v3/mcp'), {
      method: 'POST',
      headers: this.headersOf(
        { jsonrpc: '2.0', method, params },
        { accept: 'application/json, text/event-stream' },
      ),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await response.text();
    if (!response.ok) throw new HttpError(response.status, undefined, text, 'POST', '/v3/mcp');
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const event = parseSseData(text)[0];
      if (!event) throw new Error('MCP SSE 响应为空');
      return event.json as T;
    }
    return JSON.parse(text) as T;
  }
}

export async function loginPassword(input: {
  baseURL: string;
  username: string;
  password: string;
  domainName: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const client = new CoreKgClient({ baseURL: input.baseURL, fetchImpl: input.fetchImpl });
  const payload = await client.post('/v3/auth/login/password', {
    username: input.username,
    password: input.password,
    domain_name: input.domainName,
  });
  return extractJwtToken(payload);
}

export interface EphemeralAdmin {
  client: CoreKgClient;
  admin: CoreKgClient;
  memberId: string;
  email: string;
  password: string;
  cleanup: () => Promise<void>;
}

export function uniqueSuffix(prefix = 't'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function createEphemeralAdmin(options: {
  baseURL: string;
  apiKey: string;
  domainName: string;
  fetchImpl?: typeof fetch;
  unique?: () => string;
}): Promise<EphemeralAdmin> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const suffix = (options.unique ?? (() => Math.random().toString(36).slice(2, 10)))();
  const email = `corekg-ai-test-${suffix}@example.test`;
  const password = `CoreKg-AI-${suffix}-Pass1`;
  const admin = new CoreKgClient({ baseURL: options.baseURL, token: options.apiKey, fetchImpl });
  const member = await admin.post<{ id: string }>('/v3/members', {
    email,
    name: 'CoreKG AI Test',
    password,
    sys_role: 'sys_admin',
  });
  const memberId = member.id;
  if (!memberId) throw new Error(`创建临时管理员失败：${JSON.stringify(member)}`);
  const token = await loginPassword({
    baseURL: options.baseURL,
    username: email,
    password,
    domainName: options.domainName,
    fetchImpl,
  });
  const client = new CoreKgClient({ baseURL: options.baseURL, token, fetchImpl });
  return {
    client,
    admin,
    memberId,
    email,
    password,
    cleanup: async () => {
      await admin.post(`/v3/members/${encodeURIComponent(memberId)}/disable`);
    },
  };
}
