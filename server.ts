import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import cookieParser from 'cookie-parser'
import express, { type NextFunction, type Request, type Response } from 'express'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 3000)
const IS_PROD = process.env.NODE_ENV === 'production'
const ALLOW_LAN_PROBE = process.env.NAV_ALLOW_LAN_PROBE === 'true'
const MAX_FREE_USERS = Number(process.env.NAV_MAX_FREE_USERS || 99)

// ---------------------------------------------------------------------------
// Data models (matching web/src/api.ts and original Go backend contracts)
// ---------------------------------------------------------------------------
type Role = 'owner' | 'admin' | 'user'
type Level = 'free' | 'pro' | 'enterprise'

interface UserRecord {
  id: number
  username: string
  email: string
  password_hash: string
  role: Role
  level: Level
  status: 'active' | 'disabled'
  template: string
  locale: string
  theme: string
  default_scope: 'mine' | 'site'
  search_include_site: boolean
  created_at: number
}

interface PublicUser {
  id: number
  username: string
  email: string
  role: Role
  level: Level
  status: 'active' | 'disabled'
  template: string
  locale: string
  theme: string
  default_scope: 'mine' | 'site'
  search_include_site: boolean
}

interface Group {
  id: number
  user_id: number
  name: string
  parent_id: number
  sort: number
  icon: string
  source_group_id?: number
}

interface ResolvedGroup extends Group {
  source_name?: string
  source_owner?: string
  source_missing?: boolean
  projected?: boolean
}

interface Bookmark {
  id: number
  user_id: number
  url: string
  title: string
  description: string
  icon_url: string
  icon_mime: string
  is_public: boolean
  click_count: number
  last_status: number
  last_error: string
  last_checked_at: number
  metadata: string
  group_ids: number[]
  source_id?: number
}

interface ResolvedBookmark extends Bookmark {
  canonical_id?: number
  source_user_id?: number
  linked?: boolean
  projected?: boolean
}

interface LayoutItem {
  id: number
  x: number
  y: number
  w: number
  h: number
}

interface Tier {
  level: string
  bookmarks: number
  groups: number
  tokens: number
  public_profile: boolean
}

interface AuditEntry {
  id: number
  actor: string
  action: string
  target: string
  created_at: number
}

interface TaskEntry {
  id: number
  kind: string
  name: string
  cron: string
  enabled: boolean
  last_run_at: number
}

interface ApiToken {
  id: number
  user_id: number
  name: string
  scopes: string
  token_hash: string
  created_at: number
}

interface OidcClient {
  id: string
  name: string
  secret_hash: string
  redirect_uris: string
  grant_types: string
  created_at: number
}

interface OAuthIdentity {
  id: number
  user_id: number
  provider: string
  subject: string
  email: string
  created_at: number
}

interface ClickRecord {
  bookmark_id: number
  country: string
  referer: string
  created_at: number
}

interface Settings {
  installed: boolean
  site_name: string
  issuer: string
  allow_register: boolean
  default_public: boolean
  masked_ip: boolean
  turnstile_site_key: string
  turnstile_secret: string
  oauth_issuer: string
  oauth_client_id: string
  oauth_client_secret: string
  oauth_redirect_uri: string
  oauth_allow_signup: boolean
}

const TIERS: Record<string, Tier> = {
  free: { level: 'free', bookmarks: 200, groups: 20, tokens: 2, public_profile: true },
  pro: { level: 'pro', bookmarks: 2000, groups: 100, tokens: 10, public_profile: true },
  enterprise: { level: 'enterprise', bookmarks: 0, groups: 0, tokens: 0, public_profile: true },
  staff: { level: 'staff', bookmarks: 0, groups: 0, tokens: 0, public_profile: true },
}

const TEMPLATES = ['grid', 'cards', 'compact', 'magazine', 'terminal', 'focus', 'canvas']

// ---------------------------------------------------------------------------
// In-memory store (replaces SQLite/MySQL/Redis for AI Studio Node.js runtime)
// ---------------------------------------------------------------------------
let nextUserId = 1
let nextGroupId = 1
let nextBookmarkId = 1
let nextAuditId = 1
let nextTokenId = 1
let nextIdentityId = 1

const settings: Settings = {
  installed: process.env.NAV_REQUIRE_SETUP !== 'true' && process.env.NAV_REQUIRE_SETUP !== '1',
  site_name: process.env.NAV_SITE_NAME || 'Nav',
  issuer: process.env.NAV_ISSUER || '',
  allow_register: false,
  default_public: true,
  masked_ip: true,
  turnstile_site_key: process.env.NAV_TURNSTILE_SITE_KEY || '',
  turnstile_secret: process.env.NAV_TURNSTILE_SECRET || '',
  oauth_issuer: process.env.NAV_OAUTH_ISSUER || '',
  oauth_client_id: process.env.NAV_OAUTH_CLIENT_ID || '',
  oauth_client_secret: process.env.NAV_OAUTH_CLIENT_SECRET || '',
  oauth_redirect_uri: process.env.NAV_OAUTH_REDIRECT_URI || '',
  oauth_allow_signup: true,
}

const users = new Map<number, UserRecord>()
const groups = new Map<number, Group>()
const bookmarks = new Map<number, Bookmark>()
const layouts = new Map<string, LayoutItem[]>()
const sessions = new Map<string, number>()
const tokens = new Map<number, ApiToken>()
const oidcClients = new Map<string, OidcClient>()
const identities = new Map<number, OAuthIdentity[]>()
const auditLog: AuditEntry[] = []
const clicks: ClickRecord[] = []

const tasks: TaskEntry[] = [
  { id: 1, kind: 'health_check', name: 'Link Health Check', cron: '0 */6 * * *', enabled: true, last_run_at: 0 },
  { id: 2, kind: 'meta_refresh', name: 'Metadata & Icon Sync', cron: '0 3 * * *', enabled: true, last_run_at: 0 },
  { id: 3, kind: 'cleanup', name: 'Audit & Click Retention Cleanup', cron: '0 4 * * *', enabled: true, last_run_at: 0 },
  { id: 4, kind: 'backup', name: 'Snapshot Export', cron: '0 2 * * *', enabled: true, last_run_at: 0 },
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

function paramStr(v: string | string[] | undefined): string {
  if (Array.isArray(v)) return v[0] || ''
  return v || ''
}

function urlKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\/+$/, '')
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    h === 'localhost' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true
  }
  const m = /^172\.(\d+)\./.exec(h)
  if (m) {
    const second = Number(m[1])
    if (second >= 16 && second <= 31) return true
  }
  if (/^fc|^fd|^fe80:/i.test(h)) return true
  return false
}

function canProbeUrl(raw: string): boolean {
  if (!isSafeHttpUrl(raw)) return false
  if (ALLOW_LAN_PROBE) return true
  try {
    const u = new URL(raw)
    return !isPrivateHost(u.hostname)
  } catch {
    return false
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function toPublicUser(u: UserRecord): PublicUser {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    role: u.role,
    level: u.level,
    status: u.status,
    template: u.template,
    locale: u.locale,
    theme: u.theme,
    default_scope: u.default_scope,
    search_include_site: u.search_include_site,
  }
}

function isAdmin(u: UserRecord | null | undefined): boolean {
  return !!u && (u.role === 'owner' || u.role === 'admin')
}

function tierOf(u: UserRecord): Tier {
  if (isAdmin(u)) return TIERS.staff
  return TIERS[u.level] || TIERS.free
}

function usageOf(userId: number) {
  let bCount = 0
  for (const b of bookmarks.values()) {
    if (b.user_id === userId) bCount++
  }
  let gCount = 0
  for (const g of groups.values()) {
    if (g.user_id === userId) gCount++
  }
  let tCount = 0
  for (const t of tokens.values()) {
    if (t.user_id === userId) tCount++
  }
  return { bookmarks: bCount, groups: gCount, tokens: tCount }
}

function addAudit(actor: string, action: string, target: string) {
  auditLog.unshift({
    id: nextAuditId++,
    actor,
    action,
    target,
    created_at: nowSec(),
  })
  if (auditLog.length > 500) auditLog.length = 500
}

function getRequestOrigin(req: Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim()
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim()
  return `${proto}://${host}`
}

function setSessionCookie(req: Request, res: Response, sid: string) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
  const isHttps = req.secure || proto.includes('https')
  res.cookie('nav_session', sid, {
    httpOnly: true,
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  })
}

function clearSessionCookie(req: Request, res: Response) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
  const isHttps = req.secure || proto.includes('https')
  res.clearCookie('nav_session', {
    httpOnly: true,
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
    path: '/',
  })
}

function getAuthUser(req: Request): UserRecord | null {
  const sid = req.cookies?.nav_session
  if (typeof sid === 'string' && sid) {
    const uid = sessions.get(sid)
    if (uid !== undefined) {
      const u = users.get(uid)
      if (u && u.status === 'active') return u
    }
  }
  const authHeader = req.headers.authorization || ''
  if (authHeader.startsWith('Bearer ')) {
    const raw = authHeader.slice(7).trim()
    const hash = crypto.createHash('sha256').update(raw).digest('hex')
    for (const tk of tokens.values()) {
      if (tk.token_hash === hash) {
        const u = users.get(tk.user_id)
        if (u && u.status === 'active') return u
      }
    }
  }
  return null
}

function requireUser(req: Request, res: Response): UserRecord | null {
  const u = getAuthUser(req)
  if (!u) {
    res.status(401).json({ error: 'authentication required' })
    return null
  }
  return u
}

function requireAdmin(req: Request, res: Response): UserRecord | null {
  const u = requireUser(req, res)
  if (!u) return null
  if (!isAdmin(u)) {
    res.status(403).json({ error: 'administrator only' })
    return null
  }
  return u
}

function checkQuota(res: Response, u: UserRecord, ownerId: number, kind: 'bookmarks' | 'groups' | 'tokens'): boolean {
  if (ownerId !== u.id) return true
  const tier = tierOf(u)
  const cap = tier[kind]
  if (cap <= 0) return true
  const used = usageOf(u.id)[kind]
  if (used >= cap) {
    res.status(403).json({
      error: `${kind} limit reached: ${used}/${cap} on the ${tier.level} plan`,
      code: 'quota_exceeded',
      field: kind,
      limit: cap,
      used,
      level: tier.level,
    })
    return false
  }
  return true
}

function socialProviders() {
  if (settings.oauth_issuer && settings.oauth_client_id) {
    return [{ name: 'wimotek', url: '/auth/social/wimotek', label: 'Unified SSO' }]
  }
  return []
}

function publicSettings() {
  return {
    site_name: settings.site_name,
    issuer: settings.issuer,
    allow_register: settings.allow_register,
    turnstile_site_key: settings.turnstile_site_key,
    default_public: settings.default_public,
  }
}

function adminSettingsView() {
  return {
    site_name: settings.site_name,
    issuer: settings.issuer,
    allow_register: settings.allow_register,
    default_public: settings.default_public,
    masked_ip: settings.masked_ip,
    turnstile_site_key: settings.turnstile_site_key,
    turnstile_secret: '',
    oauth_issuer: settings.oauth_issuer,
    oauth_client_id: settings.oauth_client_id,
    oauth_client_secret: '',
    oauth_redirect_uri: settings.oauth_redirect_uri,
    oauth_allow_signup: settings.oauth_allow_signup,
  }
}

function ownerLabel(userId: number): string {
  if (userId === 0) return 'public'
  const u = users.get(userId)
  return u ? `@${u.username}` : `#${userId}`
}

function resolveGroupMeta(g: Group): ResolvedGroup {
  const out: ResolvedGroup = { ...g }
  if (g.source_group_id && g.source_group_id > 0) {
    const src = groups.get(g.source_group_id)
    if (!src) {
      out.source_missing = true
      if (!out.name) out.name = `#${g.source_group_id}`
    } else {
      out.source_name = src.name
      out.source_owner = ownerLabel(src.user_id)
      if (!out.name) out.name = src.name
      if (!out.icon) out.icon = src.icon
    }
  }
  return out
}

function resolveBookmark(bm: Bookmark): ResolvedBookmark {
  if (bm.source_id && bm.source_id > 0) {
    const src = bookmarks.get(bm.source_id)
    if (src) {
      return {
        ...bm,
        url: src.url,
        title: bm.title || src.title,
        description: bm.description || src.description,
        icon_url: src.icon_url,
        icon_mime: src.icon_mime,
        click_count: src.click_count,
        last_status: src.last_status,
        last_error: src.last_error,
        last_checked_at: src.last_checked_at,
        canonical_id: src.id,
        source_user_id: src.user_id,
        linked: true,
        projected: false,
      }
    }
  }
  return {
    ...bm,
    canonical_id: bm.id,
    source_user_id: bm.user_id,
    linked: false,
    projected: false,
  }
}

function materializeSymlinksOf(sourceId: number) {
  const src = bookmarks.get(sourceId)
  if (!src) return
  for (const b of bookmarks.values()) {
    if (b.source_id === sourceId) {
      b.url = src.url
      b.title = b.title || src.title
      b.description = b.description || src.description
      b.icon_url = src.icon_url
      b.icon_mime = src.icon_mime
      b.last_status = src.last_status
      b.last_error = src.last_error
      b.last_checked_at = src.last_checked_at
      b.source_id = 0
    }
  }
}

function wouldCreateGroupCycle(groupId: number, nextParentId: number, nextSourceGroupId: number): boolean {
  // 1. Check parent chain for self-ancestry
  const ancestors = new Set<number>()
  if (groupId > 0) ancestors.add(groupId)
  let cur = nextParentId
  const seenParents = new Set<number>()
  while (cur > 0) {
    if (cur === groupId || seenParents.has(cur)) return true
    seenParents.add(cur)
    ancestors.add(cur)
    cur = groups.get(cur)?.parent_id || 0
  }

  if (!nextSourceGroupId || nextSourceGroupId <= 0) return false
  if (ancestors.has(nextSourceGroupId)) return true

  // 2. BFS down descendants & mount targets of nextSourceGroupId to ensure
  //    nothing reaches groupId or any of its ancestors.
  const queue: number[] = [nextSourceGroupId]
  const visited = new Set<number>()
  while (queue.length > 0) {
    const gid = queue.shift()!
    if (visited.has(gid)) continue
    visited.add(gid)
    if (ancestors.has(gid)) return true
    const node = groups.get(gid)
    if (!node) continue
    if (node.source_group_id && node.source_group_id > 0) {
      queue.push(node.source_group_id)
    }
    for (const child of groups.values()) {
      if (child.parent_id === gid) {
        queue.push(child.id)
      }
    }
  }
  return false
}

function listGroupsFor(ownerId: number): ResolvedGroup[] {
  return Array.from(groups.values())
    .filter(g => g.user_id === ownerId)
    .map(resolveGroupMeta)
    .sort((a, b) => a.sort - b.sort || a.id - b.id)
}

/**
 * Build groups + bookmarks for a single scope (0 = public site, >0 = user).
 * Supports Overlay Mode: mounted groups display both synced public source items
 * (plus projected descendant subgroups) AND any local bookmarks assigned to the
 * mount point itself. Mounted projections strictly sync is_public === true only.
 */
function buildScopeProjection(
  scopeOwnerId: number,
  directPublicOnly: boolean,
): { groups: ResolvedGroup[]; bookmarks: ResolvedBookmark[] } {
  const realGroups = listGroupsFor(scopeOwnerId)
  const outGroups: ResolvedGroup[] = [...realGroups]
  const outBookmarks: ResolvedBookmark[] = []

  // Track explicit (overlay/local) canonical IDs & URLs per group so we don't
  // duplicate an item inside the same mounted group.
  const overlayCanonicalByGroup = new Map<number, Set<number>>()
  const overlayUrlByGroup = new Map<number, Set<string>>()

  for (const b of bookmarks.values()) {
    if (b.user_id !== scopeOwnerId) continue
    if (directPublicOnly && !b.is_public) continue
    const resolved = resolveBookmark(b)
    // If symlink points to a private bookmark that caller cannot expose in public mode
    if (directPublicOnly && b.source_id && b.source_id > 0) {
      const src = bookmarks.get(b.source_id)
      if (src && !src.is_public) continue
    }
    outBookmarks.push(resolved)
    const cid = resolved.canonical_id ?? resolved.id
    const uk = urlKey(resolved.url)
    for (const gid of resolved.group_ids) {
      let cset = overlayCanonicalByGroup.get(gid)
      if (!cset) { cset = new Set(); overlayCanonicalByGroup.set(gid, cset) }
      cset.add(cid)
      let uset = overlayUrlByGroup.get(gid)
      if (!uset) { uset = new Set(); overlayUrlByGroup.set(gid, uset) }
      uset.add(uk)
    }
  }

  // Group direct bookmarks by group_id for fast projection lookup
  const directBookmarksByGroup = new Map<number, Bookmark[]>()
  for (const b of bookmarks.values()) {
    for (const gid of b.group_ids) {
      let arr = directBookmarksByGroup.get(gid)
      if (!arr) { arr = []; directBookmarksByGroup.set(gid, arr) }
      arr.push(b)
    }
  }

  const childrenByParent = new Map<number, Group[]>()
  for (const g of groups.values()) {
    let arr = childrenByParent.get(g.parent_id)
    if (!arr) { arr = []; childrenByParent.set(g.parent_id, arr) }
    arr.push(g)
  }
  for (const arr of childrenByParent.values()) {
    arr.sort((a, b) => a.sort - b.sort || a.id - b.id)
  }

  const projectedByCanonical = new Map<number, ResolvedBookmark>()
  const virtualIdOffset = scopeOwnerId === 0 ? 1_000_000 : 0

  const projectSourceInto = (
    mountRootId: number,
    targetGroupId: number,
    srcGroupId: number,
    visited: Set<number>,
  ) => {
    if (visited.has(srcGroupId)) return
    const srcGroup = groups.get(srcGroupId)
    if (!srcGroup) return
    const nextVisited = new Set(visited)
    nextVisited.add(srcGroupId)

    // 1. Project direct public bookmarks belonging to srcGroup
    const srcItems = directBookmarksByGroup.get(srcGroupId) || []
    for (const rawItem of srcItems) {
      // Strict privacy boundary: mounts ONLY sync public bookmarks
      if (!rawItem.is_public) continue
      const resolvedSrc = resolveBookmark(rawItem)
      if (rawItem.source_id && rawItem.source_id > 0) {
        const deepSrc = bookmarks.get(rawItem.source_id)
        if (deepSrc && !deepSrc.is_public) continue
      }
      const cid = resolvedSrc.canonical_id ?? resolvedSrc.id
      const uk = urlKey(resolvedSrc.url)

      // Overlay deduplication: if target group already has an explicit bookmark for this link, skip
      if (overlayCanonicalByGroup.get(targetGroupId)?.has(cid)) continue
      if (overlayUrlByGroup.get(targetGroupId)?.has(uk)) continue

      let proj = projectedByCanonical.get(cid)
      if (!proj) {
        proj = {
          ...resolvedSrc,
          id: -(virtualIdOffset + cid),
          user_id: scopeOwnerId,
          group_ids: [targetGroupId],
          source_id: cid,
          canonical_id: cid,
          source_user_id: resolvedSrc.source_user_id ?? rawItem.user_id,
          linked: true,
          projected: true,
        }
        projectedByCanonical.set(cid, proj)
      } else if (!proj.group_ids.includes(targetGroupId)) {
        proj.group_ids = [...proj.group_ids, targetGroupId]
      }
    }

    // 2. If srcGroup itself is a mount, follow its source_group_id too
    if (srcGroup.source_group_id && srcGroup.source_group_id > 0) {
      projectSourceInto(mountRootId, targetGroupId, srcGroup.source_group_id, nextVisited)
    }

    // 3. Recursively project descendant subgroups of srcGroup
    const subGroups = childrenByParent.get(srcGroupId) || []
    for (const sub of subGroups) {
      if (nextVisited.has(sub.id)) continue
      const vGroupId = -(mountRootId * 100000 + sub.id)
      const resolvedSub = resolveGroupMeta(sub)
      outGroups.push({
        id: vGroupId,
        user_id: scopeOwnerId,
        name: resolvedSub.name,
        parent_id: targetGroupId,
        sort: sub.sort,
        icon: resolvedSub.icon,
        source_group_id: sub.id,
        source_name: resolvedSub.name,
        source_owner: ownerLabel(sub.user_id),
        projected: true,
      })
      projectSourceInto(mountRootId, vGroupId, sub.id, nextVisited)
    }
  }

  for (const mg of realGroups) {
    if (mg.source_group_id && mg.source_group_id > 0) {
      projectSourceInto(mg.id, mg.id, mg.source_group_id, new Set([mg.id]))
    }
  }

  for (const proj of projectedByCanonical.values()) {
    outBookmarks.push(proj)
  }

  outBookmarks.sort((a, b) => Math.abs(a.id) - Math.abs(b.id))
  return { groups: outGroups, bookmarks: outBookmarks }
}

function listBookmarksFor(userId: number | null, publicOnly: boolean): ResolvedBookmark[] {
  const siteProj = buildScopeProjection(0, publicOnly)
  if (userId === null) return siteProj.bookmarks
  const userProj = buildScopeProjection(userId, publicOnly)
  return [...siteProj.bookmarks, ...userProj.bookmarks]
}

function makeMonogramSvg(label: string): string {
  const ch = (label.trim().charAt(0) || 'N').toUpperCase()
  let hash = 0
  for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) | 0
  const hue = Math.abs(hash) % 360
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue}, 68%, 54%)"/>
      <stop offset="100%" stop-color="hsl(${(hue + 38) % 360}, 68%, 46%)"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="16" fill="url(#g)"/>
  <text x="32" y="42" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="30" font-weight="700" fill="#ffffff">${escapeXml(ch)}</text>
</svg>`
}

// ---------------------------------------------------------------------------
// Seed initialization (loads seed/nav3-public.json + default admin/demo users)
// ---------------------------------------------------------------------------
function seedInitialData() {
  const admin: UserRecord = {
    id: nextUserId++,
    username: 'admin',
    email: 'admin@nav.local',
    password_hash: bcrypt.hashSync('admin123456', 10),
    role: 'owner',
    level: 'enterprise',
    status: 'active',
    template: 'grid',
    locale: 'zh-CN',
    theme: 'system',
    default_scope: 'site',
    search_include_site: true,
    created_at: nowSec(),
  }
  users.set(admin.id, admin)

  const demo: UserRecord = {
    id: nextUserId++,
    username: 'demo',
    email: 'demo@nav.local',
    password_hash: bcrypt.hashSync('demo123456', 10),
    role: 'user',
    level: 'free',
    status: 'active',
    template: 'grid',
    locale: 'zh-CN',
    theme: 'system',
    default_scope: 'mine',
    search_include_site: true,
    created_at: nowSec(),
  }
  users.set(demo.id, demo)

  // Starter personal group for admin (demonstrating reverse mount + public-only sync)
  const adminGroup: Group = {
    id: nextGroupId++,
    user_id: admin.id,
    name: '管理员精选',
    parent_id: 0,
    sort: 1,
    icon: '⚡',
  }
  groups.set(adminGroup.id, adminGroup)

  const adminSites = [
    { url: 'https://cloudflare.com', title: 'Cloudflare', description: 'Global cloud network & DNS', icon_url: 'https://www.cloudflare.com/favicon.ico', is_public: true },
    { url: 'https://status.github.com', title: 'GitHub Status', description: 'Live GitHub service status', icon_url: 'https://github.githubassets.com/favicons/favicon.svg', is_public: true },
    { url: 'https://internal.admin.local/console', title: '内网监控（仅自己可见）', description: '私密链接：反向挂载到公共导航时不会同步', icon_url: '', is_public: false },
  ]
  for (const s of adminSites) {
    const b: Bookmark = {
      id: nextBookmarkId++,
      user_id: admin.id,
      url: s.url,
      title: s.title,
      description: s.description,
      icon_url: s.icon_url,
      icon_mime: '',
      is_public: s.is_public,
      click_count: 0,
      last_status: 200,
      last_error: '',
      last_checked_at: nowSec(),
      metadata: '{}',
      group_ids: [adminGroup.id],
    }
    bookmarks.set(b.id, b)
  }

  // Starter personal group & bookmarks for demo user
  const demoGroup: Group = {
    id: nextGroupId++,
    user_id: demo.id,
    name: '常用收藏',
    parent_id: 0,
    sort: 1,
    icon: '★',
  }
  groups.set(demoGroup.id, demoGroup)

  const demoSites = [
    { url: 'https://github.com', title: 'GitHub', description: 'Code hosting & collaboration platform', icon_url: 'https://github.githubassets.com/favicons/favicon.svg' },
    { url: 'https://developer.mozilla.org', title: 'MDN Web Docs', description: 'Resources for Developers, by Developers', icon_url: 'https://developer.mozilla.org/favicon-48x48.png' },
    { url: 'https://news.ycombinator.com', title: 'Hacker News', description: 'Tech and startup community news', icon_url: 'https://news.ycombinator.com/favicon.ico' },
  ]
  for (const s of demoSites) {
    const b: Bookmark = {
      id: nextBookmarkId++,
      user_id: demo.id,
      url: s.url,
      title: s.title,
      description: s.description,
      icon_url: s.icon_url,
      icon_mime: '',
      is_public: true,
      click_count: 0,
      last_status: 200,
      last_error: '',
      last_checked_at: nowSec(),
      metadata: '{}',
      group_ids: [demoGroup.id],
    }
    bookmarks.set(b.id, b)
  }

  // Load seed/nav3-public.json for rich public site navigation
  const seedFile = path.resolve(__dirname, 'seed/nav3-public.json')
  if (fs.existsSync(seedFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(seedFile, 'utf-8')) as {
        categories?: Array<{
          name: string
          icon?: string
          groups?: Array<{
            name: string
            icon?: string
            sites?: Array<{ name?: string; url?: string; desc?: string; icon?: string }>
          }>
        }>
      }
      const seenUrls = new Set<string>()
      let catSort = 1
      for (const cat of raw.categories || []) {
        const catGroup: Group = {
          id: nextGroupId++,
          user_id: 0,
          name: cat.name,
          parent_id: 0,
          sort: catSort++,
          icon: cat.icon || '',
        }
        groups.set(catGroup.id, catGroup)

        let subSort = 1
        for (const sub of cat.groups || []) {
          const subGroup: Group = {
            id: nextGroupId++,
            user_id: 0,
            name: sub.name,
            parent_id: catGroup.id,
            sort: subSort++,
            icon: sub.icon || '',
          }
          groups.set(subGroup.id, subGroup)

          for (const site of sub.sites || []) {
            if (!site.url || !isSafeHttpUrl(site.url)) continue
            const key = urlKey(site.url)
            if (seenUrls.has(key)) continue
            seenUrls.add(key)

            const bm: Bookmark = {
              id: nextBookmarkId++,
              user_id: 0,
              url: site.url,
              title: site.name || site.url,
              description: site.desc || '',
              icon_url: site.icon || '',
              icon_mime: '',
              is_public: true,
              click_count: 0,
              last_status: 0,
              last_error: '',
              last_checked_at: 0,
              metadata: '{}',
              group_ids: [subGroup.id],
            }
            bookmarks.set(bm.id, bm)
          }
        }
      }
    } catch (err) {
      console.warn('[Nav] Failed to load seed/nav3-public.json:', err)
    }
  }

  addAudit('system', 'bootstrap', `loaded ${bookmarks.size} bookmarks`)
}

seedInitialData()

// ---------------------------------------------------------------------------
// Express App
// ---------------------------------------------------------------------------
const app = express()
app.set('trust proxy', 1)
app.use(cookieParser())
app.use(express.json({ limit: '4mb' }))
app.use(express.text({ type: ['text/plain', 'text/html'], limit: '4mb' }))

// --- Setup endpoints ---
app.get('/api/setup/status', (_req, res) => {
  res.json({ installed: settings.installed })
})

app.post('/api/setup/test-db', (_req, res) => {
  res.json({ ok: true, mode: 'memory' })
})

app.post('/api/setup/test-redis', (req, res) => {
  const addr = String(req.body?.addr || '').trim()
  res.json({ ok: true, skipped: !addr })
})

app.post('/api/setup/finish', (req, res) => {
  if (settings.installed) {
    return res.status(400).json({ error: 'already installed' })
  }
  const { site_name, issuer, allow_register, default_public, turnstile_site_key, turnstile_secret, username, email, password, locale } = req.body || {}
  if (!username || !email || !password || String(password).length < 10) {
    return res.status(400).json({ error: 'invalid administrator credentials' })
  }
  settings.site_name = String(site_name || 'Nav').trim()
  settings.issuer = String(issuer || '').trim()
  settings.allow_register = !!allow_register
  settings.default_public = default_public !== false
  settings.turnstile_site_key = String(turnstile_site_key || '').trim()
  settings.turnstile_secret = String(turnstile_secret || '').trim()

  const owner: UserRecord = {
    id: nextUserId++,
    username: String(username).trim(),
    email: String(email).trim(),
    password_hash: bcrypt.hashSync(String(password), 10),
    role: 'owner',
    level: 'enterprise',
    status: 'active',
    template: 'grid',
    locale: String(locale || 'zh-CN'),
    theme: 'system',
    default_scope: 'mine',
    search_include_site: true,
    created_at: nowSec(),
  }
  users.set(owner.id, owner)
  settings.installed = true
  addAudit(owner.username, 'setup.finish', settings.site_name)
  res.json({ ok: true, restart_required: false })
})

// --- Health & Bootstrap ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, db: 'memory', cache: 'memory', geoip: false, time: nowSec() })
})

app.get('/api/bootstrap', (req, res) => {
  const u = getAuthUser(req)
  const out: Record<string, unknown> = {
    settings: publicSettings(),
    site_layout: layouts.get('site:0') || [],
    providers: socialProviders(),
    templates: TEMPLATES,
    locales: ['zh-CN', 'en-US', 'ja-JP'],
    oauth: {
      configured: !!(settings.oauth_issuer && settings.oauth_client_id),
      issuer: settings.oauth_issuer,
      allow_signup: settings.oauth_allow_signup,
    },
  }
  if (u) {
    const siteProj = buildScopeProjection(0, !isAdmin(u))
    const mineProj = buildScopeProjection(u.id, false)
    out.user = toPublicUser(u)
    out.groups = mineProj.groups
    out.site_groups = siteProj.groups
    out.bookmarks = [...siteProj.bookmarks, ...mineProj.bookmarks]
    out.layout = layouts.get(`mine:${u.id}`) || []
    if (isAdmin(u)) {
      out.users = Array.from(users.values()).map(toPublicUser)
    }
  } else {
    const siteProj = buildScopeProjection(0, true)
    out.bookmarks = siteProj.bookmarks
    out.site_groups = siteProj.groups
  }
  res.json(out)
})

// --- Auth ---
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {}
  const key = String(username || '').trim().toLowerCase()
  const pass = String(password || '')
  if (!key || !pass) return res.status(400).json({ error: 'username and password required' })

  let found: UserRecord | undefined
  for (const u of users.values()) {
    if (u.username.toLowerCase() === key || u.email.toLowerCase() === key) {
      found = u
      break
    }
  }
  if (!found || !bcrypt.compareSync(pass, found.password_hash)) {
    return res.status(401).json({ error: 'invalid username or password' })
  }
  if (found.status !== 'active') {
    return res.status(403).json({ error: 'account is disabled' })
  }

  const sid = crypto.randomBytes(32).toString('hex')
  sessions.set(sid, found.id)
  setSessionCookie(req, res, sid)
  addAudit(found.username, 'auth.login', found.username)
  res.json({ user: toPublicUser(found) })
})

app.post('/api/auth/register', (req, res) => {
  if (!settings.allow_register) {
    return res.status(403).json({ error: 'registration is disabled' })
  }
  const { username, email, password } = req.body || {}
  const uname = String(username || '').trim()
  const uemail = String(email || '').trim()
  const upass = String(password || '')
  if (!uname || !uemail || upass.length < 8) {
    return res.status(400).json({ error: 'username, email and password (min 8 chars) required' })
  }
  for (const existing of users.values()) {
    if (existing.username.toLowerCase() === uname.toLowerCase()) {
      return res.status(409).json({ error: 'username already exists' })
    }
  }
  const freeCount = Array.from(users.values()).filter(u => u.level === 'free').length
  if (freeCount >= MAX_FREE_USERS) {
    return res.status(403).json({ error: 'free user limit reached' })
  }
  const u: UserRecord = {
    id: nextUserId++,
    username: uname,
    email: uemail,
    password_hash: bcrypt.hashSync(upass, 10),
    role: 'user',
    level: 'free',
    status: 'active',
    template: 'grid',
    locale: 'zh-CN',
    theme: 'system',
    default_scope: 'mine',
    search_include_site: true,
    created_at: nowSec(),
  }
  users.set(u.id, u)
  const sid = crypto.randomBytes(32).toString('hex')
  sessions.set(sid, u.id)
  setSessionCookie(req, res, sid)
  addAudit(u.username, 'auth.register', u.username)
  res.status(201).json({ user: toPublicUser(u) })
})

app.post('/api/auth/logout', (req, res) => {
  const sid = req.cookies?.nav_session
  if (typeof sid === 'string') sessions.delete(sid)
  clearSessionCookie(req, res)
  res.json({ ok: true })
})

app.get('/api/me', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  res.json({
    user: toPublicUser(u),
    providers: socialProviders(),
    tier: tierOf(u),
    usage: usageOf(u.id),
  })
})

app.put('/api/me', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const body = req.body || {}
  if (body.template !== undefined) {
    if (!TEMPLATES.includes(String(body.template))) {
      return res.status(400).json({ error: 'invalid template' })
    }
    u.template = String(body.template)
  }
  if (body.locale !== undefined) u.locale = String(body.locale)
  if (body.theme !== undefined) u.theme = String(body.theme)
  if (body.default_scope !== undefined) {
    if (body.default_scope !== 'mine' && body.default_scope !== 'site') {
      return res.status(400).json({ error: 'invalid default_scope' })
    }
    u.default_scope = body.default_scope
  }
  if (body.search_include_site !== undefined) {
    u.search_include_site = !!body.search_include_site
  }
  res.json({ user: toPublicUser(u) })
})

// --- Public Profile ---
app.get('/api/u/:username', (req, res) => {
  const uname = paramStr(req.params.username).toLowerCase()
  let target: UserRecord | undefined
  for (const u of users.values()) {
    if (u.username.toLowerCase() === uname) {
      target = u
      break
    }
  }
  if (!target) return res.status(404).json({ error: 'user not found' })
  const caller = getAuthUser(req)
  const full = !!caller && (caller.id === target.id || isAdmin(caller))
  const proj = buildScopeProjection(target.id, !full)
  res.json({
    user: { id: target.id, username: target.username, template: target.template },
    bookmarks: proj.bookmarks,
    groups: proj.groups,
    layout: layouts.get(`mine:${target.id}`) || [],
    scope: { full },
  })
})

// --- Groups & Group Mounting ---
app.get('/api/groups', (req, res) => {
  const u = getAuthUser(req)
  const out: Record<string, unknown> = {
    site_groups: listGroupsFor(0),
    groups: u ? listGroupsFor(u.id) : [],
  }
  if (u && isAdmin(u)) {
    out.all_user_groups = Array.from(groups.values())
      .filter(g => g.user_id > 0)
      .map(resolveGroupMeta)
      .sort((a, b) => a.user_id - b.user_id || a.sort - b.sort || a.id - b.id)
  }
  res.json(out)
})

app.post('/api/groups', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const body = req.body || {}
  const sourceGroupId = Number(body.source_group_id) || 0
  const ownerId = isAdmin(u) && Number(body.user_id) === 0 ? 0 : u.id
  const parentId = Number(body.parent_id) || 0
  const name = String(body.name || '').trim()

  if (!sourceGroupId && !name) {
    return res.status(400).json({ error: 'name is required' })
  }
  if (parentId > 0) {
    const parent = groups.get(parentId)
    if (!parent || parent.user_id !== ownerId) {
      return res.status(400).json({ error: 'invalid parent group' })
    }
  }
  if (sourceGroupId > 0) {
    const src = groups.get(sourceGroupId)
    if (!src) return res.status(404).json({ error: 'source group not found' })
    if (ownerId === 0) {
      if (!isAdmin(u)) return res.status(403).json({ error: 'administrator only' })
    } else if (src.user_id !== 0 && src.user_id !== u.id && !isAdmin(u)) {
      return res.status(403).json({ error: 'can only mount public or own groups' })
    }
    if (wouldCreateGroupCycle(0, parentId, sourceGroupId)) {
      return res.status(400).json({ error: 'mount cycle detected' })
    }
  }

  if (!checkQuota(res, u, ownerId, 'groups')) return
  const g: Group = {
    id: nextGroupId++,
    user_id: ownerId,
    name,
    parent_id: parentId,
    sort: Number(body.sort) || 0,
    icon: String(body.icon || ''),
    source_group_id: sourceGroupId > 0 ? sourceGroupId : undefined,
  }
  groups.set(g.id, g)
  addAudit(u.username, sourceGroupId > 0 ? 'group.mount' : 'group.create', resolveGroupMeta(g).name)
  res.status(201).json(resolveGroupMeta(g))
})

app.post('/api/groups/:id/mount', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const srcId = Number(paramStr(req.params.id))
  const src = groups.get(srcId)
  if (!src) return res.status(404).json({ error: 'source group not found' })

  const body = req.body || {}
  const targetScope = body.target_scope === 'site' ? 'site' : 'mine'
  const targetOwnerId = targetScope === 'site' ? 0 : u.id
  const parentId = Number(body.parent_id) || 0

  if (targetScope === 'site') {
    if (!isAdmin(u)) return res.status(403).json({ error: 'administrator only' })
    if (src.user_id === 0 && src.parent_id === parentId) {
      return res.status(400).json({ error: 'group is already in this public location' })
    }
  } else {
    if (src.user_id !== 0 && src.user_id !== u.id && !isAdmin(u)) {
      return res.status(403).json({ error: 'can only mount public or own groups' })
    }
  }

  if (parentId > 0) {
    const parent = groups.get(parentId)
    if (!parent || parent.user_id !== targetOwnerId) {
      return res.status(400).json({ error: 'invalid target parent group' })
    }
  }

  for (const existing of groups.values()) {
    if (
      existing.user_id === targetOwnerId &&
      existing.parent_id === parentId &&
      existing.source_group_id === srcId
    ) {
      return res.json({ group: resolveGroupMeta(existing), existed: true })
    }
  }

  if (wouldCreateGroupCycle(0, parentId, srcId)) {
    return res.status(400).json({ error: 'mount cycle detected' })
  }
  if (!checkQuota(res, u, targetOwnerId, 'groups')) return

  const customName = String(body.name || '').trim()
  const customIcon = String(body.icon || '').trim()
  const mountGroup: Group = {
    id: nextGroupId++,
    user_id: targetOwnerId,
    name: customName,
    parent_id: parentId,
    sort: Number(body.sort) || (listGroupsFor(targetOwnerId).length + 1),
    icon: customIcon,
    source_group_id: srcId,
  }
  groups.set(mountGroup.id, mountGroup)
  const resolved = resolveGroupMeta(mountGroup)
  addAudit(u.username, targetScope === 'site' ? 'group.mount.public' : 'group.mount.mine', resolved.name)
  res.status(201).json({ group: resolved, existed: false })
})

app.post('/api/groups/:id/detach', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const g = groups.get(id)
  if (!g) return res.status(404).json({ error: 'group not found' })
  if (!isAdmin(u) && g.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  const resolved = resolveGroupMeta(g)
  g.name = g.name || resolved.name
  g.icon = g.icon || resolved.icon
  delete g.source_group_id
  addAudit(u.username, 'group.detach', g.name)
  res.json(resolveGroupMeta(g))
})

app.put('/api/groups/:id', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const g = groups.get(id)
  if (!g) return res.status(404).json({ error: 'group not found' })
  if (!isAdmin(u) && g.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  const body = req.body || {}

  const nextParentId = body.parent_id !== undefined ? (Number(body.parent_id) || 0) : g.parent_id
  const nextSourceGroupId = body.source_group_id !== undefined ? (Number(body.source_group_id) || 0) : (g.source_group_id || 0)

  if (nextParentId > 0) {
    const parent = groups.get(nextParentId)
    if (!parent || parent.user_id !== g.user_id) {
      return res.status(400).json({ error: 'invalid parent group' })
    }
  }
  if (nextSourceGroupId > 0) {
    const src = groups.get(nextSourceGroupId)
    if (!src) return res.status(404).json({ error: 'source group not found' })
    if (g.user_id !== 0 && src.user_id !== 0 && src.user_id !== u.id && !isAdmin(u)) {
      return res.status(403).json({ error: 'can only mount public or own groups' })
    }
  }
  if (wouldCreateGroupCycle(g.id, nextParentId, nextSourceGroupId)) {
    return res.status(400).json({ error: 'mount cycle detected' })
  }

  if (body.name !== undefined) {
    const trimmed = String(body.name).trim()
    g.name = nextSourceGroupId > 0 ? trimmed : (trimmed || g.name)
  }
  g.parent_id = nextParentId
  if (body.sort !== undefined) g.sort = Number(body.sort) || 0
  if (body.icon !== undefined) g.icon = String(body.icon)
  if (body.source_group_id !== undefined) {
    if (nextSourceGroupId > 0) g.source_group_id = nextSourceGroupId
    else delete g.source_group_id
  }
  const resolved = resolveGroupMeta(g)
  addAudit(u.username, 'group.update', resolved.name)
  res.json(resolved)
})

app.delete('/api/groups/:id', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const g = groups.get(id)
  if (!g) return res.status(404).json({ error: 'group not found' })
  if (!isAdmin(u) && g.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  const label = resolveGroupMeta(g).name
  groups.delete(id)
  // Unlinking a group never deletes bookmarks or mounted source groups;
  // it only strips this group ID from bookmarks and re-parents child groups to root.
  for (const b of bookmarks.values()) {
    if (b.group_ids.includes(id)) {
      b.group_ids = b.group_ids.filter(gid => gid !== id)
    }
  }
  for (const child of groups.values()) {
    if (child.parent_id === id) child.parent_id = 0
  }
  addAudit(u.username, g.source_group_id ? 'group.unmount' : 'group.delete', label)
  res.json({ ok: true })
})

// --- Bookmarks ---
app.get('/api/bookmarks', (req, res) => {
  const u = getAuthUser(req)
  res.json({ bookmarks: listBookmarksFor(u ? u.id : null, !u) })
})

app.post('/api/bookmarks', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const body = req.body || {}
  const rawUrl = String(body.url || '').trim()
  if (!isSafeHttpUrl(rawUrl)) return res.status(400).json({ error: 'valid http/https url is required' })
  const ownerId = isAdmin(u) && Number(body.user_id) === 0 ? 0 : u.id
  if (!checkQuota(res, u, ownerId, 'bookmarks')) return

  const bm: Bookmark = {
    id: nextBookmarkId++,
    user_id: ownerId,
    url: rawUrl,
    title: String(body.title || '').trim() || rawUrl,
    description: String(body.description || ''),
    icon_url: String(body.icon_url || ''),
    icon_mime: String(body.icon_mime || ''),
    is_public: body.is_public !== undefined ? !!body.is_public : settings.default_public,
    click_count: 0,
    last_status: 0,
    last_error: '',
    last_checked_at: 0,
    metadata: typeof body.metadata === 'string' ? body.metadata : '{}',
    group_ids: Array.isArray(body.group_ids) ? body.group_ids.map(Number).filter(Number.isFinite) : [],
  }
  bookmarks.set(bm.id, bm)
  addAudit(u.username, 'bookmark.create', bm.title)
  res.status(201).json(bm)
})

app.put('/api/bookmarks/:id', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const bm = bookmarks.get(id)
  if (!bm) return res.status(404).json({ error: 'bookmark not found' })
  if (!isAdmin(u) && bm.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })

  const body = req.body || {}
  const src = bm.source_id && bm.source_id > 0 ? bookmarks.get(bm.source_id) : undefined
  const wantsUrlChange = body.url !== undefined && src && urlKey(String(body.url)) !== urlKey(src.url)
  const wantsDetach = body.detach === true || wantsUrlChange

  if (src && wantsDetach) {
    // Copy-on-Write detach: materialize source fields then apply user edits
    bm.url = src.url
    bm.title = bm.title || src.title
    bm.description = bm.description || src.description
    bm.icon_url = src.icon_url
    bm.icon_mime = src.icon_mime
    bm.last_status = src.last_status
    bm.last_error = src.last_error
    bm.last_checked_at = src.last_checked_at
    bm.source_id = 0
  }

  if (bm.source_id && bm.source_id > 0 && src) {
    // Symlink edit: keep live link to source, store empty string when unchanged
    // so title/description continue inheriting future source updates.
    if (body.title !== undefined) {
      const nextTitle = String(body.title).trim()
      bm.title = !nextTitle || nextTitle === src.title ? '' : nextTitle
    }
    if (body.description !== undefined) {
      const nextDesc = String(body.description)
      bm.description = nextDesc === src.description ? '' : nextDesc
    }
  } else {
    if (body.url !== undefined) {
      const rawUrl = String(body.url).trim()
      if (!isSafeHttpUrl(rawUrl)) return res.status(400).json({ error: 'valid http/https url is required' })
      bm.url = rawUrl
    }
    if (body.title !== undefined) bm.title = String(body.title).trim() || bm.url
    if (body.description !== undefined) bm.description = String(body.description)
    if (body.icon_url !== undefined) bm.icon_url = String(body.icon_url)
  }

  if (body.is_public !== undefined) bm.is_public = !!body.is_public
  if (Array.isArray(body.group_ids)) {
    bm.group_ids = (body.group_ids as unknown[]).map(Number).filter((gid: number) => Number.isFinite(gid) && gid > 0)
  }
  if (isAdmin(u) && body.user_id !== undefined) {
    bm.user_id = Number(body.user_id) === 0 ? 0 : u.id
  }
  const resolved = resolveBookmark(bm)
  addAudit(u.username, wantsDetach ? 'bookmark.detach' : 'bookmark.update', resolved.title)
  res.json(resolved)
})

app.delete('/api/bookmarks/:id', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const bm = bookmarks.get(id)
  if (!bm) return res.status(404).json({ error: 'bookmark not found' })
  if (!isAdmin(u) && bm.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  // Materialize any symlinks pointing to this record so users don't lose saved items
  materializeSymlinksOf(id)
  const title = resolveBookmark(bm).title
  bookmarks.delete(id)
  addAudit(u.username, 'bookmark.delete', title)
  res.json({ ok: true })
})

app.post('/api/bookmarks/:id/save', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  let src = bookmarks.get(id)
  if (src?.source_id && bookmarks.has(src.source_id)) {
    src = bookmarks.get(src.source_id)!
  }
  if (!src || (src.user_id !== 0 && src.user_id !== u.id && !src.is_public)) {
    return res.status(404).json({ error: 'bookmark not found' })
  }

  const key = urlKey(src.url)
  for (const existing of bookmarks.values()) {
    if (existing.user_id !== u.id) continue
    const resolvedExisting = resolveBookmark(existing)
    if (existing.source_id === src.id || urlKey(resolvedExisting.url) === key) {
      return res.json({ id: existing.id, existed: true, linked: !!(existing.source_id && existing.source_id > 0) })
    }
  }
  if (!checkQuota(res, u, u.id, 'bookmarks')) return

  const requestedGroupId = Number(req.body?.group_id) || 0
  const myGroups = Array.from(groups.values()).filter(g => g.user_id === u.id)
  let targetGroup = requestedGroupId > 0 ? myGroups.find(g => g.id === requestedGroupId) : undefined

  if (!targetGroup) {
    const desiredName = String(req.body?.group || '收藏夹').trim() || '收藏夹'
    targetGroup = myGroups.find(g => resolveGroupMeta(g).name === desiredName)
    if (!targetGroup) {
      const topLevel = myGroups.filter(g => g.parent_id === 0 && !g.source_group_id)
      if (topLevel.length === 1) {
        targetGroup = topLevel[0]
      } else {
        targetGroup = {
          id: nextGroupId++,
          user_id: u.id,
          name: desiredName,
          parent_id: 0,
          sort: myGroups.length + 1,
          icon: '★',
        }
        groups.set(targetGroup.id, targetGroup)
      }
    }
  }

  // Create a live symlink (source_id -> src.id) instead of duplicating metadata
  const symlink: Bookmark = {
    id: nextBookmarkId++,
    user_id: u.id,
    source_id: src.id,
    url: src.url,
    title: '',
    description: '',
    icon_url: '',
    icon_mime: '',
    is_public: settings.default_public,
    click_count: 0,
    last_status: 0,
    last_error: '',
    last_checked_at: 0,
    metadata: '{}',
    group_ids: [targetGroup.id],
  }
  bookmarks.set(symlink.id, symlink)
  addAudit(u.username, 'bookmark.link', src.title)
  res.status(201).json({ id: symlink.id, source_id: src.id, linked: true, existed: false })
})

app.post('/api/bookmarks/:id/check', async (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const bm = bookmarks.get(id)
  if (!bm) return res.status(404).json({ error: 'bookmark not found' })
  if (!isAdmin(u) && bm.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  if (!canProbeUrl(bm.url)) {
    return res.status(400).json({ error: 'probing private or invalid URLs is disabled' })
  }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 7000)
    const resp = await fetch(bm.url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 NavLinkChecker/1.0' },
    }).catch(() =>
      fetch(bm.url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 NavLinkChecker/1.0' },
      }),
    )
    clearTimeout(timer)
    bm.last_status = resp.status
    bm.last_error = resp.ok ? '' : resp.statusText
    bm.last_checked_at = nowSec()
    res.json({ ok: resp.status < 400, status: resp.status, error: bm.last_error })
  } catch (err) {
    bm.last_status = 599
    bm.last_error = (err as Error).message
    bm.last_checked_at = nowSec()
    res.json({ ok: false, status: 599, error: bm.last_error })
  }
})

app.post('/api/bookmarks/:id/refresh', async (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const bm = bookmarks.get(id)
  if (!bm) return res.status(404).json({ error: 'bookmark not found' })
  if (!isAdmin(u) && bm.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  if (!canProbeUrl(bm.url)) {
    return res.status(400).json({ error: 'refreshing private or invalid URLs is disabled' })
  }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 7000)
    const resp = await fetch(bm.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 NavMetadataBot/1.0' },
    })
    const html = (await resp.text()).slice(0, 65536)
    clearTimeout(timer)
    const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(html)
    if (titleMatch?.[1]) bm.title = titleMatch[1].trim()
    const descMatch = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html)
    if (descMatch?.[1] && !bm.description) bm.description = descMatch[1].trim()
    bm.last_status = resp.status
    bm.last_checked_at = nowSec()
    res.json({ title: bm.title, description: bm.description })
  } catch (err) {
    res.status(502).json({ error: (err as Error).message })
  }
})

// --- Redirect & Icon ---
app.get('/go/:id', (req, res) => {
  const id = Number(paramStr(req.params.id))
  const raw = bookmarks.get(id)
  if (!raw) return res.status(404).send('Not found')
  const canonical = raw.source_id && bookmarks.has(raw.source_id) ? bookmarks.get(raw.source_id)! : raw
  if (!isSafeHttpUrl(canonical.url)) return res.status(404).send('Not found')
  const caller = getAuthUser(req)
  if (!raw.is_public && !canonical.is_public && (!caller || (!isAdmin(caller) && caller.id !== raw.user_id && caller.id !== canonical.user_id))) {
    return res.status(404).send('Not found')
  }
  canonical.click_count += 1
  if (raw.id !== canonical.id) raw.click_count += 1
  const country = String(req.headers['cf-ipcountry'] || 'LOCAL').toUpperCase()
  const refHeader = String(req.headers.referer || 'direct')
  let referer = 'direct'
  try {
    referer = refHeader === 'direct' ? 'direct' : new URL(refHeader).host
  } catch {
    referer = 'direct'
  }
  clicks.push({ bookmark_id: canonical.id, country, referer, created_at: nowSec() })
  if (clicks.length > 10000) clicks.shift()
  res.redirect(302, canonical.url)
})

app.get('/icon/:id', (req, res) => {
  const id = Number(paramStr(req.params.id))
  const raw = bookmarks.get(id)
  if (!raw) {
    res.type('image/svg+xml').send(makeMonogramSvg('N'))
    return
  }
  const bm = resolveBookmark(raw)
  const icon = bm.icon_url.trim()
  if (/^https?:\/\//i.test(icon)) {
    res.redirect(302, icon)
    return
  }
  if (icon.startsWith('data:')) {
    const m = /^data:([^;,]+);base64,(.+)$/i.exec(icon)
    if (m) {
      res.type(m[1]).send(Buffer.from(m[2], 'base64'))
      return
    }
  }
  res.setHeader('Cache-Control', 'public, max-age=86400')
  res.type('image/svg+xml').send(makeMonogramSvg(bm.title || bm.url))
})

app.get('/icon-fallback.svg', (_req, res) => {
  res.type('image/svg+xml').send(makeMonogramSvg('N'))
})

// --- Layout ---
app.get('/api/layout', (req, res) => {
  const u = getAuthUser(req)
  const scope = req.query.scope === 'mine' ? 'mine' : 'site'
  const key = scope === 'mine' && u ? `mine:${u.id}` : 'site:0'
  res.json({ items: layouts.get(key) || [] })
})

app.put('/api/layout', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const scope = req.body?.scope === 'site' ? 'site' : 'mine'
  if (scope === 'site' && !isAdmin(u)) return res.status(403).json({ error: 'administrator only' })
  const items: LayoutItem[] = Array.isArray(req.body?.items) ? req.body.items : []
  const key = scope === 'site' ? 'site:0' : `mine:${u.id}`
  layouts.set(key, items)
  res.json({ ok: true, items })
})

// --- Analytics, Audit & Tasks ---
app.get('/api/stats', (req, res) => {
  if (!requireAdmin(req, res)) return
  const byCountry: Record<string, number> = {}
  const byReferer: Record<string, number> = {}
  for (const c of clicks) {
    byCountry[c.country] = (byCountry[c.country] || 0) + 1
    byReferer[c.referer] = (byReferer[c.referer] || 0) + 1
  }
  const topBookmarks = Array.from(bookmarks.values())
    .filter(b => b.click_count > 0)
    .sort((a, b) => b.click_count - a.click_count)
    .slice(0, 15)
    .map(b => ({ id: b.id, title: b.title, url: b.url, clicks: b.click_count }))
  res.json({
    total: clicks.length,
    by_country: byCountry,
    by_referer: byReferer,
    top_bookmarks: topBookmarks,
    max_free_users: MAX_FREE_USERS,
  })
})

app.get('/api/audit', (req, res) => {
  if (!requireAdmin(req, res)) return
  res.json({ audit: auditLog.slice(0, 200) })
})

app.get('/api/tasks', (req, res) => {
  if (!requireAdmin(req, res)) return
  res.json({ tasks })
})

app.post('/api/tasks/run', (req, res) => {
  const u = requireAdmin(req, res)
  if (!u) return
  const kind = String(req.body?.kind || '')
  const task = tasks.find(t => t.kind === kind)
  if (!task) return res.status(404).json({ error: 'unknown task' })
  task.last_run_at = nowSec()
  addAudit(u.username, 'task.run', kind)
  res.json({ ok: true, detail: `${task.name} completed (${bookmarks.size} links)` })
})

// --- Admin Users ---
app.get('/api/admin/users', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const usage: Record<string, ReturnType<typeof usageOf>> = {}
  for (const u of users.values()) {
    usage[String(u.id)] = usageOf(u.id)
  }
  res.json({
    users: Array.from(users.values()).map(toPublicUser),
    usage,
    tiers: [TIERS.free, TIERS.pro, TIERS.enterprise, TIERS.staff],
    me: me.id,
  })
})

app.post('/api/admin/users', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const { username, email, password, role, level } = req.body || {}
  const uname = String(username || '').trim()
  const uemail = String(email || '').trim()
  const upass = String(password || '')
  if (!uname || !uemail || upass.length < 6) {
    return res.status(400).json({ error: 'username, email and password (min 6 chars) required' })
  }
  for (const existing of users.values()) {
    if (existing.username.toLowerCase() === uname.toLowerCase()) {
      return res.status(409).json({ error: 'username already exists' })
    }
  }
  const r: Role = role === 'owner' || role === 'admin' ? role : 'user'
  const lv: Level = level === 'pro' || level === 'enterprise' ? level : 'free'
  const u: UserRecord = {
    id: nextUserId++,
    username: uname,
    email: uemail,
    password_hash: bcrypt.hashSync(upass, 10),
    role: r,
    level: lv,
    status: 'active',
    template: 'grid',
    locale: 'zh-CN',
    theme: 'system',
    default_scope: 'mine',
    search_include_site: true,
    created_at: nowSec(),
  }
  users.set(u.id, u)
  addAudit(me.username, 'user.create', u.username)
  res.status(201).json({ user: toPublicUser(u) })
})

app.put('/api/admin/users/:id', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const id = Number(paramStr(req.params.id))
  const target = users.get(id)
  if (!target) return res.status(404).json({ error: 'user not found' })

  const body = req.body || {}
  if (target.id === me.id) {
    if (body.status === 'disabled') return res.status(400).json({ error: 'cannot disable yourself' })
    if (body.role && body.role !== target.role) return res.status(400).json({ error: 'cannot change your own role' })
  }
  if (target.role === 'owner' && body.role && body.role !== 'owner') {
    return res.status(400).json({ error: 'cannot change owner role' })
  }
  if (target.role === 'owner' && body.status === 'disabled') {
    const activeOwners = Array.from(users.values()).filter(u => u.role === 'owner' && u.status === 'active')
    if (activeOwners.length <= 1) {
      return res.status(400).json({ error: 'cannot disable the last active owner' })
    }
  }

  if (body.email !== undefined) target.email = String(body.email).trim()
  if (body.role === 'owner' || body.role === 'admin' || body.role === 'user') {
    if (target.role !== 'owner') target.role = body.role
  }
  if (body.level === 'free' || body.level === 'pro' || body.level === 'enterprise') {
    target.level = body.level
  }
  if (body.status === 'active' || body.status === 'disabled') {
    target.status = body.status
    if (target.status === 'disabled') {
      for (const [sid, uid] of sessions.entries()) {
        if (uid === target.id) sessions.delete(sid)
      }
    }
  }
  if (body.password && String(body.password).length >= 6) {
    target.password_hash = bcrypt.hashSync(String(body.password), 10)
  }
  addAudit(me.username, 'user.update', target.username)
  res.json({ user: toPublicUser(target) })
})

app.delete('/api/admin/users/:id', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const id = Number(paramStr(req.params.id))
  const target = users.get(id)
  if (!target) return res.status(404).json({ error: 'user not found' })
  if (target.id === me.id) return res.status(400).json({ error: 'cannot delete yourself' })
  if (target.role === 'owner') {
    const activeOwners = Array.from(users.values()).filter(u => u.role === 'owner' && u.status === 'active')
    if (activeOwners.length <= 1) return res.status(400).json({ error: 'cannot delete the last active owner' })
  }

  users.delete(id)
  for (const [bid, b] of bookmarks.entries()) if (b.user_id === id) bookmarks.delete(bid)
  for (const [gid, g] of groups.entries()) if (g.user_id === id) groups.delete(gid)
  for (const [tid, tk] of tokens.entries()) if (tk.user_id === id) tokens.delete(tid)
  for (const [sid, uid] of sessions.entries()) if (uid === id) sessions.delete(sid)
  identities.delete(id)
  layouts.delete(`mine:${id}`)
  addAudit(me.username, 'user.delete', target.username)
  res.json({ ok: true })
})

app.get('/api/admin/users/:id/identities', (req, res) => {
  if (!requireAdmin(req, res)) return
  const id = Number(paramStr(req.params.id))
  res.json({ identities: identities.get(id) || [] })
})

app.delete('/api/admin/users/:id/identities/:provider/:subject', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const id = Number(paramStr(req.params.id))
  const prov = paramStr(req.params.provider)
  const subj = paramStr(req.params.subject)
  const list = identities.get(id) || []
  identities.set(id, list.filter(i => !(i.provider === prov && i.subject === subj)))
  addAudit(me.username, 'identity.unlink', `${id}:${prov}`)
  res.json({ ok: true })
})

// --- Admin Settings & SSO / OIDC ---
app.get('/api/admin/settings', (req, res) => {
  if (!requireAdmin(req, res)) return
  res.json(adminSettingsView())
})

app.put('/api/admin/settings', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const body = req.body || {}
  if (body.site_name !== undefined) settings.site_name = String(body.site_name).trim() || 'Nav'
  if (body.issuer !== undefined) settings.issuer = String(body.issuer).trim()
  if (body.allow_register !== undefined) settings.allow_register = !!body.allow_register
  if (body.default_public !== undefined) settings.default_public = !!body.default_public
  if (body.masked_ip !== undefined) settings.masked_ip = !!body.masked_ip
  if (body.turnstile_site_key !== undefined) settings.turnstile_site_key = String(body.turnstile_site_key).trim()
  if (body.turnstile_secret) settings.turnstile_secret = String(body.turnstile_secret).trim()
  if (body.oauth_issuer !== undefined) settings.oauth_issuer = String(body.oauth_issuer).trim()
  if (body.oauth_client_id !== undefined) settings.oauth_client_id = String(body.oauth_client_id).trim()
  if (body.oauth_client_secret) settings.oauth_client_secret = String(body.oauth_client_secret).trim()
  if (body.oauth_redirect_uri !== undefined) {
    const uri = String(body.oauth_redirect_uri).trim()
    if (uri && !uri.endsWith('/auth/callback')) {
      return res.status(400).json({ error: 'oauth_redirect_uri must end with /auth/callback' })
    }
    settings.oauth_redirect_uri = uri
  }
  if (body.oauth_allow_signup !== undefined) settings.oauth_allow_signup = !!body.oauth_allow_signup
  addAudit(me.username, 'settings.update', settings.site_name)
  res.json(adminSettingsView())
})

app.post('/api/admin/oauth/test', async (req, res) => {
  if (!requireAdmin(req, res)) return
  const issuer = String(req.body?.issuer || '').trim().replace(/\/+$/, '')
  if (!canProbeUrl(issuer)) {
    return res.status(400).json({ ok: false, ms: 0, error: 'invalid or blocked issuer URL' })
  }
  const start = Date.now()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 7000)
    const resp = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: controller.signal })
    clearTimeout(timer)
    const ms = Date.now() - start
    if (!resp.ok) {
      return res.json({ ok: false, ms, error: `HTTP ${resp.status}` })
    }
    const doc = (await resp.json()) as Record<string, unknown>
    res.json({
      ok: true,
      ms,
      info: {
        issuer: doc.issuer,
        authorization_endpoint: doc.authorization_endpoint,
        token_endpoint: doc.token_endpoint,
        userinfo_endpoint: doc.userinfo_endpoint,
        jwks_uri: doc.jwks_uri,
      },
    })
  } catch (err) {
    res.json({ ok: false, ms: Date.now() - start, error: (err as Error).message })
  }
})

app.get('/api/admin/oidc/provider', (req, res) => {
  if (!requireAdmin(req, res)) return
  const origin = settings.issuer || getRequestOrigin(req)
  let bound = 0
  for (const list of identities.values()) bound += list.length
  res.json({
    provider: {
      issuer: origin,
      discovery: `${origin}/.well-known/openid-configuration`,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      userinfo_endpoint: `${origin}/oauth/userinfo`,
      jwks_uri: `${origin}/oauth/jwks`,
      end_session_endpoint: `${origin}/oauth/logout`,
      signing: 'RS256',
      pkce: 'S256',
    },
    clients: Array.from(oidcClients.values()).map(c => ({
      id: c.id,
      name: c.name,
      redirect_uris: c.redirect_uris,
      grant_types: c.grant_types,
    })),
    bound,
  })
})

app.get('/.well-known/openid-configuration', (req, res) => {
  const origin = settings.issuer || getRequestOrigin(req)
  res.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    userinfo_endpoint: `${origin}/oauth/userinfo`,
    jwks_uri: `${origin}/oauth/jwks`,
    end_session_endpoint: `${origin}/oauth/logout`,
    response_types_supported: ['code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    code_challenge_methods_supported: ['S256'],
  })
})

// --- API Tokens ---
app.get('/api/tokens', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const list = Array.from(tokens.values())
    .filter(t => isAdmin(u) || t.user_id === u.id)
    .map(t => ({ id: t.id, user_id: t.user_id, name: t.name, scopes: t.scopes, created_at: t.created_at }))
  res.json({ tokens: list })
})

app.post('/api/tokens', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  if (!checkQuota(res, u, u.id, 'tokens')) return
  const name = String(req.body?.name || 'token').trim()
  const scopes = String(req.body?.scopes || 'read,write').trim()
  const plain = `nav_${crypto.randomBytes(24).toString('hex')}`
  const hash = crypto.createHash('sha256').update(plain).digest('hex')
  const tk: ApiToken = {
    id: nextTokenId++,
    user_id: u.id,
    name,
    scopes,
    token_hash: hash,
    created_at: nowSec(),
  }
  tokens.set(tk.id, tk)
  addAudit(u.username, 'token.create', name)
  res.status(201).json({ id: tk.id, token: plain, name, scopes })
})

app.delete('/api/tokens/:id', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const id = Number(paramStr(req.params.id))
  const tk = tokens.get(id)
  if (!tk) return res.status(404).json({ error: 'token not found' })
  if (!isAdmin(u) && tk.user_id !== u.id) return res.status(403).json({ error: 'forbidden' })
  tokens.delete(id)
  addAudit(u.username, 'token.delete', tk.name)
  res.json({ ok: true })
})

// --- OIDC Clients ---
app.get('/api/oidc/clients', (req, res) => {
  if (!requireAdmin(req, res)) return
  res.json({
    clients: Array.from(oidcClients.values()).map(c => ({
      id: c.id,
      name: c.name,
      redirect_uris: c.redirect_uris,
      grant_types: c.grant_types,
    })),
  })
})

app.post('/api/oidc/clients', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const id = String(req.body?.id || '').trim() || `client_${crypto.randomBytes(6).toString('hex')}`
  const secret = crypto.randomBytes(24).toString('hex')
  const client: OidcClient = {
    id,
    name: String(req.body?.name || id).trim(),
    secret_hash: crypto.createHash('sha256').update(secret).digest('hex'),
    redirect_uris: String(req.body?.redirect_uris || '[]'),
    grant_types: String(req.body?.grant_types || 'authorization_code,refresh_token'),
    created_at: nowSec(),
  }
  oidcClients.set(id, client)
  addAudit(me.username, 'oidc.client.save', id)
  res.status(201).json({ id: client.id, secret })
})

app.delete('/api/oidc/clients/:id', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const id = paramStr(req.params.id)
  oidcClients.delete(id)
  addAudit(me.username, 'oidc.client.delete', id)
  res.json({ ok: true })
})

// --- Import / Export ---
app.get('/api/admin/export', (req, res) => {
  if (!requireAdmin(req, res)) return
  const fmt = req.query.format === 'html' ? 'html' : 'json'
  const allGroups = Array.from(groups.values())
  const allBookmarks = Array.from(bookmarks.values())
  if (fmt === 'html') {
    const lines = [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
      `<TITLE>${escapeXml(settings.site_name)} Bookmarks</TITLE>`,
      `<H1>${escapeXml(settings.site_name)}</H1>`,
      '<DL><p>',
      ...allBookmarks.map(
        b => `  <DT><A HREF="${escapeXml(b.url)}">${escapeXml(b.title)}</A>`,
      ),
      '</DL><p>',
    ]
    res.setHeader('Content-Disposition', 'attachment; filename="nav-bookmarks.html"')
    res.type('text/html; charset=utf-8').send(lines.join('\n'))
    return
  }
  res.setHeader('Content-Disposition', 'attachment; filename="nav-export.json"')
  res.json({ exported_at: nowSec(), groups: allGroups, bookmarks: allBookmarks })
})

app.post('/api/admin/import', (req, res) => {
  const me = requireAdmin(req, res)
  if (!me) return
  const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || '')
  let imported = 0
  let total = 0
  const existing = new Set(Array.from(bookmarks.values()).filter(b => b.user_id === 0).map(b => urlKey(b.url)))

  const trimmed = raw.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      const list: Array<{ url?: string; title?: string; name?: string; description?: string; desc?: string; icon_url?: string; icon?: string }> =
        Array.isArray(parsed) ? parsed : Array.isArray(parsed.bookmarks) ? parsed.bookmarks : []
      total = list.length
      for (const item of list) {
        if (!item.url || !isSafeHttpUrl(item.url)) continue
        const key = urlKey(item.url)
        if (existing.has(key)) continue
        existing.add(key)
        const bm: Bookmark = {
          id: nextBookmarkId++,
          user_id: 0,
          url: item.url,
          title: item.title || item.name || item.url,
          description: item.description || item.desc || '',
          icon_url: item.icon_url || item.icon || '',
          icon_mime: '',
          is_public: true,
          click_count: 0,
          last_status: 0,
          last_error: '',
          last_checked_at: 0,
          metadata: '{}',
          group_ids: [],
        }
        bookmarks.set(bm.id, bm)
        imported++
      }
    } catch {
      return res.status(400).json({ error: 'invalid JSON file' })
    }
  } else {
    const linkRe = /<a\s+[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([^<]*)<\/a>/gi
    let m: RegExpExecArray | null
    while ((m = linkRe.exec(trimmed)) !== null) {
      total++
      const href = m[1]
      const title = m[2].trim() || href
      const key = urlKey(href)
      if (existing.has(key)) continue
      existing.add(key)
      const bm: Bookmark = {
        id: nextBookmarkId++,
        user_id: 0,
        url: href,
        title,
        description: '',
        icon_url: '',
        icon_mime: '',
        is_public: true,
        click_count: 0,
        last_status: 0,
        last_error: '',
        last_checked_at: 0,
        metadata: '{}',
        group_ids: [],
      }
      bookmarks.set(bm.id, bm)
      imported++
    }
  }
  addAudit(me.username, 'admin.import', `${imported}/${total}`)
  res.json({ ok: true, imported, total })
})

// --- OAuth pending / MCP / AI prompt stubs ---
app.get('/api/oauth/wimotek/status', (_req, res) => {
  res.json({ active: false })
})

app.post('/api/oauth/wimotek/bind', (_req, res) => {
  res.status(400).json({ error: 'no active SSO session' })
})

app.post('/api/oauth/wimotek/register', (_req, res) => {
  res.status(400).json({ error: 'no active SSO session' })
})

app.get('/api/ai/prompt', (_req, res) => {
  res.json({
    methods: ['bookmarks.list', 'bookmarks.create', 'groups.list'],
    endpoint: '/api/mcp/webhook',
  })
})

app.post('/api/mcp/webhook', (req, res) => {
  const u = requireUser(req, res)
  if (!u) return
  const { id, method, params } = req.body || {}
  if (method === 'bookmarks.list') {
    return res.json({ jsonrpc: '2.0', id, result: listBookmarksFor(u.id, false) })
  }
  if (method === 'groups.list') {
    return res.json({ jsonrpc: '2.0', id, result: { site_groups: listGroupsFor(0), groups: listGroupsFor(u.id) } })
  }
  if (method === 'bookmarks.create' && params?.url && isSafeHttpUrl(String(params.url))) {
    const bm: Bookmark = {
      id: nextBookmarkId++,
      user_id: u.id,
      url: String(params.url),
      title: String(params.title || params.url),
      description: String(params.description || ''),
      icon_url: String(params.icon_url || ''),
      icon_mime: '',
      is_public: settings.default_public,
      click_count: 0,
      last_status: 0,
      last_error: '',
      last_checked_at: 0,
      metadata: '{}',
      group_ids: [],
    }
    bookmarks.set(bm.id, bm)
    return res.json({ jsonrpc: '2.0', id, result: bm })
  }
  res.status(400).json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
})

// Quick demo login route (matching original __sim/login helper)
app.get('/__sim/login', (req, res) => {
  const uname = String(req.query.user || 'admin').toLowerCase()
  let target: UserRecord | undefined
  for (const u of users.values()) {
    if (u.username.toLowerCase() === uname) {
      target = u
      break
    }
  }
  if (!target) return res.status(404).send('unknown user')
  const sid = crypto.randomBytes(32).toString('hex')
  sessions.set(sid, target.id)
  setSessionCookie(req, res, sid)
  res.redirect(302, '/')
})

// JSON 404 for unknown /api routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'not found' })
})

// Error middleware
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Nav] Unhandled error:', err)
  res.status(500).json({ error: 'internal server error' })
})

// ---------------------------------------------------------------------------
// Frontend serving (Vite dev middleware in dev, web/dist in production)
// ---------------------------------------------------------------------------
async function start() {
  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'web/dist')
    app.use(express.static(distDir))
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
  } else {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      configFile: path.resolve(__dirname, 'web/vite.config.ts'),
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Nav] Server running at http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'})`)
  })
}

start().catch(err => {
  console.error('[Nav] Failed to start server:', err)
  process.exit(1)
})
