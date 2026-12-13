export interface User {
  id: number
  username: string
  email: string
  role: 'owner' | 'admin' | 'user'
  level: string
  status: string
  template: string
  locale: string
  theme: string
  default_scope?: 'mine' | 'site'
  search_include_site?: boolean
}
export interface Group {
  id: number
  user_id: number
  name: string
  parent_id: number
  sort: number
  icon: string
  source_group_id?: number
  source_name?: string
  source_owner?: string
  source_missing?: boolean
  projected?: boolean
}
export interface LayoutItem { id: number; x: number; y: number; w: number; h: number }
export interface Bookmark {
  id: number
  user_id: number
  url: string
  title: string
  description: string
  icon_url: string
  icon_mime: string
  is_public: boolean
  click_count: number
  rating?: number
  pinned?: boolean
  rating_manual?: boolean
  last_status: number
  last_error: string
  last_checked_at: number
  metadata: string
  group_ids: number[]
  source_id?: number
  canonical_id?: number
  source_user_id?: number
  linked?: boolean
  projected?: boolean
}

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const res = await fetch(path, { ...init, headers, credentials: 'include' })
  const text = await res.text()
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { error: text } }
  if (!res.ok || data.error) throw new Error(String(data.error || `HTTP ${res.status}`))
  return data as T
}

export const post = <T = any>(path: string, body?: unknown) =>
  api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
export const put = <T = any>(path: string, body?: unknown) =>
  api<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) })
export const del = <T = any>(path: string) => api<T>(path, { method: 'DELETE' })

export function iconURL(id: number) { return `/icon/${id}` }
export function goURL(id: number) { return `/go/${id}` }
