// In-memory bearer token (never written to localStorage/sessionStorage for security)
let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(status: number, message: string, data: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export function parseApiResponseBody(
  text: string,
  contentType: string,
  status: number,
  ok: boolean,
): Record<string, unknown> {
  const trimmed = text.trim();
  const looksLikeHtml =
    contentType.toLowerCase().includes('text/html') ||
    trimmed.toLowerCase().startsWith('<!doctype') ||
    trimmed.toLowerCase().startsWith('<html');

  let data: Record<string, unknown> = {};
  let parsedJson = false;

  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      } else {
        data = { value: parsed };
      }
      parsedJson = true;
    } catch {
      data = { raw: text };
    }
  }

  if (!ok) {
    let msg = String(data['error'] || data['message'] || `Request failed (${status})`);
    if (data['code'] === 'quota_exceeded') {
      msg = `配额已满 (${String(data['field'])}): ${String(data['used'])} / ${String(data['limit'])}`;
    }
    throw new ApiError(status, msg, data);
  }

  if (trimmed && !parsedJson && looksLikeHtml) {
    throw new ApiError(
      502,
      '服务端返回了 HTML 页面而非 JSON 数据，请检查后端 API 是否已正确启动',
      data,
    );
  }

  return data;
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(408, '请求超时，请检查网络连接后重试', {});
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }

  const text = await res.text();
  const contentType = res.headers.get('content-type') || '';
  const data = parseApiResponseBody(text, contentType, res.status, res.ok);
  return data as T;
}
