const DEFAULT_TIMEOUT_MS = 180_000;

export class HttpError extends Error {
  constructor(message, { status, body, method, path, traceId }) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.body = body;
    this.method = method;
    this.path = path;
    this.traceId = traceId;
  }
}

function snippet(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 500 ? `${text.slice(0, 500)}...` : text;
}

/** Thin black-box client. The only system contact is the published web entrypoint. */
export function createClient({ baseUrl, token, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const root = baseUrl.replace(/\/+$/, "");
  let currentToken = token;

  async function request(path, { method = "GET", body, headers = {}, raw = false, token: override, timeout } = {}) {
    const authToken = override === undefined ? currentToken : override;
    const response = await fetch(`${root}${path}`, {
      method,
      headers: {
        ...(authToken === undefined || authToken === null ? {} : { authorization: `Bearer ${authToken}` }),
        ...(body === undefined || raw ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout ?? timeoutMs),
    });
    const text = await response.text();
    let payload;
    try {
      payload = text === "" ? {} : JSON.parse(text);
    } catch {
      payload = text;
    }
    return { status: response.status, headers: response.headers, body: payload };
  }

  function expectOk(response, label) {
    if (response.status < 200 || response.status >= 300) {
      const traceId = response.headers.get("x-trace-id") ?? undefined;
      throw new HttpError(
        `${label}: ${response.status} ${snippet(response.body)}`,
        { status: response.status, body: response.body, method: "HTTP", path: label, traceId },
      );
    }
    return response.body;
  }

  async function okRequest(path, options) {
    const response = await request(path, options);
    return expectOk(response, `${options?.method ?? "GET"} ${path}`);
  }

  async function sse(path, { body, token: override, timeout } = {}) {
    const authToken = override === undefined ? currentToken : override;
    const response = await fetch(`${root}${path}`, {
      method: "POST",
      headers: {
        ...(authToken === undefined ? {} : { authorization: `Bearer ${authToken}` }),
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout ?? 90_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new HttpError(`POST ${path}: ${response.status} ${snippet(text)}`, {
        status: response.status,
        body: text,
        method: "POST",
        path,
      });
    }
    const events = text
      .split("\n\n")
      .map((block) => block.trim())
      .filter((block) => block.startsWith("data:"))
      .map((block) => block.slice("data:".length).trim())
      .filter((data) => data !== "");
    return {
      done: events.includes("[DONE]"),
      data: events.filter((data) => data !== "[DONE]"),
      text,
      headers: response.headers,
    };
  }

  return {
    root,
    request,
    expectOk,
    get: (path, options) => okRequest(path, { ...options, method: "GET" }),
    post: (path, body, options) => okRequest(path, { ...options, method: "POST", body }),
    patch: (path, body, options) => okRequest(path, { ...options, method: "PATCH", body }),
    put: (path, body, options) => okRequest(path, { ...options, method: "PUT", body }),
    del: (path, options) => okRequest(path, { ...options, method: "DELETE" }),
    sse,
    setToken(value) {
      currentToken = value;
    },
    get token() {
      return currentToken;
    },
  };
}

export function multipart(fields, file) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append("file", new Blob([file.body], { type: file.mime }), file.name);
  return form;
}

export async function poll(fn, { label = "poll", timeoutMs = 180_000, intervalMs = 1_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const suffix = lastError === undefined ? "" : `; last error: ${lastError.message}`;
  throw new Error(`${label}: timed out after ${timeoutMs}ms${suffix}`);
}

export function assertNoAutoIncrementId(value, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAutoIncrementId(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (key === "id" && typeof item === "number") {
      throw new Error(`auto-increment id leaked at ${path}.id`);
    }
    assertNoAutoIncrementId(item, `${path}.${key}`);
  }
}
