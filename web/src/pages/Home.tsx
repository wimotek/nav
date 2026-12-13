import { useEffect, useMemo, useRef, useState } from 'react'
import { del, goURL, iconURL, post, put, type Bookmark, type Group, type LayoutItem, type User } from '../api'
import { useI18n } from '../i18n'
import { CanvasBoard } from '../components/CanvasBoard'
import { Dialog } from '../components/Dialog'
import { Field, Switch, TextInput } from '../components/Field'
import { useToast } from '../components/Toast'

export interface Bootstrap {
  settings: any
  user?: User
  groups?: Group[]
  site_groups?: Group[]
  bookmarks?: Bookmark[]
  users?: User[]
  providers?: any[]
  layout?: LayoutItem[]
  site_layout?: LayoutItem[]
}

const PAGE_SIZE = 32

const ICON_EDIT = <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>
const ICON_CHECK = <path d="M20 6 9 17l-5-5" />
const ICON_REFRESH = <><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 3v6h-6" /></>
const ICON_REMOVE = <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>
const ICON_SEARCH = <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></>
const ICON_GLOBE = <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18" /></>
const ICON_STAR = <path d="m12 3 2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6L3.3 9.4l6-.9Z" />
const ICON_CHEVRON = <path d="m6 9 6 6 6-6" />
const ICON_PIN = <><path d="M12 17v5" /><path d="M9 3h6l-1 6 3 3H7l3-3-1-6Z" /></>
const ICON_EMPTY = <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 9h18M8 14h8" /></>
const ICON_GRID = <><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>
const ICON_PLUS = <><path d="M12 5v14" /><path d="M5 12h14" /></>
const ICON_COPY = <><rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M15 5.5A2.5 2.5 0 0 0 12.5 3H6.5A2.5 2.5 0 0 0 4 5.5v6A2.5 2.5 0 0 0 6.5 14" /></>
const ICON_SHARE = <><circle cx="18" cy="5" r="2.6" /><circle cx="6" cy="12" r="2.6" /><circle cx="18" cy="19" r="2.6" /><path d="m8.4 10.8 7.2-4.2M8.4 13.2l7.2 4.2" /></>
const ICON_LINK = <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>
const ICON_UNLINK = <><path d="m18.84 12.25 1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="m5.17 11.75-1.71 1.71a5 5 0 1 0 7.07 7.07l1.71-1.71" /><line x1="2" y1="2" x2="22" y2="22" /></>

function hostOf(url: string) {
  try { return new URL(url).host.replace(/^www\./, '') } catch { return url }
}

/** Default card ordering: pinned first, then rating desc, then popularity.
 *  Rating is 0 by default until curated (admin, an agent via MCP, or the
 *  automatic rating job), so un-rated items fall back to click count. */
function byRating(a: Bookmark, b: Bookmark) {
  const pa = a.pinned ? 1 : 0, pb = b.pinned ? 1 : 0
  if (pa !== pb) return pb - pa
  const ra = a.rating || 0, rb = b.rating || 0
  if (ra !== rb) return rb - ra
  return (b.click_count || 0) - (a.click_count || 0)
}

function isRemoteIcon(icon?: string) {
  return !!icon && /^https?:\/\//i.test(icon.trim())
}

/** Duplicate detection key shared with the server: scheme/host casing and a
 *  trailing slash must not create a second copy of the same site. */
function urlKey(raw: string) {
  return raw.trim().toLowerCase().replace(/\/+$/, '')
}

function Svg({ children, className = 'h-3.5 w-3.5', filled }: {
  children: React.ReactNode; className?: string; filled?: boolean
}) {
  return (
    <svg viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>{children}</svg>
  )
}

function IconButton({ icon, title, onClick, danger, on, disabled, filled }: {
  icon: React.ReactNode; title: string; onClick: () => void
  danger?: boolean; on?: boolean; disabled?: boolean; filled?: boolean
}) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled}
      className={`nav-icon-btn ${danger ? 'is-danger' : ''} ${on ? 'is-on' : ''}`}>
      <Svg className="h-[15px] w-[15px]" filled={filled}>{icon}</Svg>
    </button>
  )
}

/** Copy a URL without relying on the async Clipboard API (plain HTTP setups). */
async function copyText(text: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fall through to the legacy path */ }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch { return false }
}

/** Small square badge used in the category rail: remote logo or first letter. */
function Mark({ icon, name }: { icon?: string; name: string }) {
  if (isRemoteIcon(icon)) {
    return <span className="nav-side-mark"><img src={icon} alt="" loading="lazy" decoding="async"
      onError={e => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden' }} /></span>
  }
  const ch = (name || '?').trim().charAt(0).toUpperCase()
  return <span className="nav-side-mark">{ch}</span>
}

/** A single bookmark tile. Shared by the home page and public /:username pages. */
export function Card({ b, editable, deletable, saved, onSave, onEdit, onDelete }: {
  b: Bookmark
  editable: boolean
  deletable?: boolean
  /** Signed-in visitor looking at a site entry: it can be linked into "mine". */
  saved?: boolean
  onSave?: () => void
  onEdit?: () => void
  onDelete?: () => void
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const unhealthy = b.last_status >= 400 || b.last_status === 599
  const linkId = b.canonical_id ?? b.id
  const showDelete = deletable !== undefined ? deletable : editable

  const copy = async () => {
    if (await copyText(b.url)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }
  }
  const share = async () => {
    const data = { title: b.title || b.url, text: b.description || '', url: b.url }
    if (navigator.share) {
      try { await navigator.share(data); return } catch { /* user cancelled */ }
    }
    copy()
  }

  return (
    <article className="nav-card group">
      <a href={goURL(linkId)} target="_blank" rel="noopener noreferrer" className="nav-card-link"
        title={`${b.title || b.url}\n${b.url}`}>
        <span className="nav-card-head">
          <span className="nav-icon-box">
            <span className="nav-icon-letter" aria-hidden>{(b.title || b.url).trim().charAt(0).toUpperCase()}</span>
            <img src={iconURL(linkId)} alt="" loading="lazy" decoding="async"
              onError={e => { (e.currentTarget as HTMLImageElement).style.opacity = '0' }} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="nav-card-title">{b.title || b.url}</span>
            <span className="nav-card-host truncate">{hostOf(b.url)}</span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className="flex items-center gap-1">
              {b.pinned && (
                <span className="nav-chip !px-1.5 !py-0.5 !text-[10px] !bg-amber-500/15 !text-amber-600" title={t('pinned')}>
                  <Svg className="h-2.5 w-2.5" filled>{ICON_PIN}</Svg>
                </span>
              )}
              {b.linked && (
                <span className="nav-chip !px-1.5 !py-0.5 !text-[10px]" title={t('linkedTip')}>
                  <Svg className="h-2.5 w-2.5">{ICON_LINK}</Svg>
                </span>
              )}
            </span>
            {b.rating ? (
              <span className={`nav-rating ${b.rating_manual ? 'is-manual' : ''}`} title={b.rating_manual ? t('ratingManual') : t('ratingAuto')}>
                <Svg className="h-2.5 w-2.5" filled>{ICON_STAR}</Svg>
                {b.rating}
              </span>
            ) : null}
            {unhealthy && <span className="nav-status-badge" title={b.last_error}>{t('unreachable')}</span>}
            {b.click_count > 0 && <span className="nav-muted text-[10px] leading-none">↗ {b.click_count}</span>}
          </span>
        </span>
        <span className={`nav-card-desc ${b.description ? '' : 'is-empty'}`}>{b.description || ''}</span>
      </a>
      <span className="nav-card-actions">
          {onSave && (
            <IconButton icon={ICON_STAR} on={saved} filled={saved} disabled={saved}
              title={saved ? t('savedToMine') : t('saveToMine')} onClick={() => { if (!saved) onSave() }} />
          )}
          <IconButton icon={copied ? ICON_CHECK : ICON_COPY} on={copied} title={copied ? t('copied') : t('copyLink')} onClick={copy} />
          <IconButton icon={ICON_SHARE} title={t('share')} onClick={share} />
          {editable && <IconButton icon={ICON_EDIT} title={t('edit')} onClick={() => onEdit?.()} />}
          {showDelete && <IconButton icon={ICON_REMOVE} title={t('remove')} onClick={() => onDelete?.()} danger />}
      </span>
    </article>
  )
}

export function Home({ data, user, onReload }: { data: Bootstrap; user: User | null; onReload: () => void }) {
  const { t, locale } = useI18n()
  const toast = useToast()
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<Bookmark | null>(null)
  const [groupForm, setGroupForm] = useState<{ name: string; parent_id: number; icon: string } | null>(null)
  const [mountDraft, setMountDraft] = useState<{
    group: Group
    targetScope: 'mine' | 'site'
    parentId: number
    alias: string
  } | null>(null)
  // Anonymous visitors always land on the public navigation. Signed-in users
  // land on their own favourites unless the account preference says otherwise.
  const [scope, setScope] = useState<'site' | 'mine'>(() =>
    user && user.default_scope !== 'site' ? 'mine' : 'site')
  const [scopeTouched, setScopeTouched] = useState(false)
  const [editingLayout, setEditingLayout] = useState(false)
  const [activeCat, setActiveCat] = useState<number>(0) // 0 = overview
  const lastPreference = useRef<string | undefined>(user?.default_scope)
  const searchRef = useRef<HTMLInputElement>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('nav.collapsed') || '{}') } catch { return {} }
  })
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  // Which directory-tree branches are expanded in the left rail (per scope).
  // Default-open the top level so the tree is navigable without extra clicks.
  const [treeOpen, setTreeOpen] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const g of (data.groups || [])) if (g.parent_id === 0) init[`mine:tree:${g.id}`] = true
    for (const g of (data.site_groups || [])) if (g.parent_id === 0) init[`site:tree:${g.id}`] = true
    return init
  })

  useEffect(() => {
    if (!user) {
      setScope('site')
      setScopeTouched(false)
      lastPreference.current = undefined
      return
    }
    // Saving a new preference takes effect immediately, even if the user had
    // manually switched scope earlier in this session.
    if (lastPreference.current !== user.default_scope) {
      lastPreference.current = user.default_scope
      setScopeTouched(false)
      setScope(user.default_scope === 'site' ? 'site' : 'mine')
      return
    }
    // Otherwise a manual switch wins over an unrelated data reload.
    if (!scopeTouched) setScope(user.default_scope === 'site' ? 'site' : 'mine')
  }, [user?.id, user?.default_scope, scopeTouched])

  // "/" focuses search from anywhere; Escape clears it when the field is active.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (e.key === '/' && !typing && !document.querySelector('.nav-dialog')) {
        e.preventDefault()
        searchRef.current?.focus()
      }
      if (e.key === 'Escape' && document.activeElement === searchRef.current && !document.querySelector('.nav-dialog')) {
        setQuery('')
        searchRef.current?.blur()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const siteRealGroups = useMemo(() => (data.site_groups || []).filter(g => !g.projected && g.id > 0), [data.site_groups])
  const myRealGroups = useMemo(() => (data.groups || []).filter(g => !g.projected && g.id > 0), [data.groups])
  const matched = useMemo(() => (data.bookmarks || []).filter(b => {
    if (!query.trim()) return true
    const q = query.toLowerCase()
    return (b.title + b.description + b.url).toLowerCase().includes(q)
  }).sort(byRating), [data.bookmarks, query])
  const siteItems = matched.filter(b => b.user_id === 0)
  const myItems = matched.filter(b => b.user_id !== 0)
  const template = user?.template || 'grid'
  const searching = query.trim().length > 0
  const includeSiteInSearch = !user || user.search_include_site !== false

  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const canEdit = (b: Bookmark) => {
    if (!user) return false
    if (b.projected) return isAdmin || b.source_user_id === user.id
    return isAdmin || user.id === b.user_id
  }
  const canDelete = (b: Bookmark) => !!user && !b.projected && (isAdmin || user.id === b.user_id)
  const canEditLayout = template === 'canvas' && !!user && (scope === 'site' ? isAdmin : true)
  const activeItems = scope === 'site' ? siteItems : myItems
  const activeGroups = scope === 'site' ? (data.site_groups || []) : (data.groups || [])
  const activeLayout = scope === 'site' ? (data.site_layout || []) : (data.layout || [])
  const resultCount = user ? myItems.length + (includeSiteInSearch ? siteItems.length : 0) : siteItems.length
  const healthyCount = (data.bookmarks || []).filter(b => b.last_status === 0 || b.last_status < 400).length
  const today = new Date().toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })

  // children index + rolled-up counts so the rail can show "category → N sites"
  // without walking the whole tree on every render.
  const { childrenOf, counts, categories } = useMemo(() => {
    const childrenOf = new Map<number, Group[]>()
    for (const g of activeGroups) {
      const arr = childrenOf.get(g.parent_id) || []
      arr.push(g)
      childrenOf.set(g.parent_id, arr)
    }
    for (const arr of childrenOf.values()) arr.sort((a, b) => a.sort - b.sort || a.id - b.id)

    const direct = new Map<number, number>()
    for (const b of activeItems) for (const gid of b.group_ids || []) direct.set(gid, (direct.get(gid) || 0) + 1)

    const counts = new Map<number, number>()
    const walk = (gid: number): number => {
      let n = direct.get(gid) || 0
      for (const c of childrenOf.get(gid) || []) n += walk(c.id)
      counts.set(gid, n)
      return n
    }
    const categories = [...(childrenOf.get(0) || [])]
    for (const c of categories) walk(c.id)
    return { childrenOf, counts, categories }
  }, [activeGroups, activeItems])

  // Sidebar selection is scoped to the current mode; switching scope resets it.
  // Any group in the active tree (not just top-level categories) is selectable.
  const currentCat = activeGroups.some(g => g.id === activeCat) ? activeCat : 0

  // Auto-expand the branch that contains the selected group so a deep node is
  // never selected-but-hidden. Runs only when the selection changes.
  useEffect(() => {
    if (currentCat === 0) return
    let gid = currentCat
    const parentOf = (id: number) => activeGroups.find(g => g.id === id)?.parent_id ?? 0
    setTreeOpen(prev => {
      let changed = false
      const next = { ...prev }
      while (gid && (gid = parentOf(gid))) {
        const key = `${scope}:tree:${gid}`
        if (!next[key]) { next[key] = true; changed = true }
      }
      return changed ? next : prev
    })
  }, [currentCat, scope, activeGroups])

  const openNew = (presetGroupId?: number, presetOwnerId?: number) => {
    const owner = presetOwnerId !== undefined
      ? presetOwnerId
      : (scope === 'site' && user?.role !== 'user' ? 0 : (user?.id || 0))
    setForm({
      id: 0, user_id: owner,
      url: '', title: '', description: '', icon_url: '', icon_mime: '', is_public: data.settings?.default_public ?? true,
      click_count: 0, last_status: 0, last_error: '', last_checked_at: 0, metadata: '{}',
      group_ids: presetGroupId && presetGroupId > 0 ? [presetGroupId] : [],
    } as Bookmark)
  }

  const openEdit = (b: Bookmark) => {
    if (b.projected && b.canonical_id) {
      const canonical = (data.bookmarks || []).find(x => x.id === b.canonical_id && !x.projected)
      if (canonical) { setForm({ ...canonical }); return }
      setForm({ ...b, id: b.canonical_id, user_id: b.source_user_id ?? b.user_id, projected: false })
      return
    }
    setForm({ ...b })
  }

  const save = async () => {
    if (!form) return
    if (!form.url.trim()) { toast.warning(t('required')); return }
    try {
      if (form.id) await put(`/api/bookmarks/${form.id}`, form)
      else await post('/api/bookmarks', form)
      toast.success(form.id ? t('saveOK') : t('createOK'))
      setForm(null)
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }
  const detachBookmark = async () => {
    if (!form || !form.id) return
    try {
      await put(`/api/bookmarks/${form.id}`, { ...form, detach: true })
      toast.success(t('detachedOK'))
      setForm(null)
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }
  const createPersonalGroup = async () => {
    if (!groupForm || !groupForm.name.trim()) { toast.warning(t('required')); return }
    try {
      await post('/api/groups', { ...groupForm, user_id: user?.id || 0 })
      toast.success(t('createOK'))
      setGroupForm(null)
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }
  const openMount = (group: Group, targetScope: 'mine' | 'site') => {
    setMountDraft({ group, targetScope, parentId: 0, alias: '' })
  }
  const submitMount = async () => {
    if (!mountDraft) return
    try {
      const res = await post<{ existed?: boolean }>(`/api/groups/${mountDraft.group.id}/mount`, {
        target_scope: mountDraft.targetScope,
        parent_id: mountDraft.parentId,
        name: mountDraft.alias.trim(),
      })
      res.existed ? toast.info(t('mountExists')) : toast.success(t('mountOK'))
      setMountDraft(null)
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }
  const unmountGroup = async (g: Group) => {
    if (!window.confirm(t('confirmUnmount'))) return
    try {
      await del(`/api/groups/${g.id}`)
      toast.success(t('unmountOK'))
      if (activeCat === g.id) setActiveCat(0)
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }
  const remove = async (b: Bookmark) => {
    if (!window.confirm(t('confirmDelete'))) return
    try { await del(`/api/bookmarks/${b.id}`); toast.success(t('deleteOK')); onReload() }
    catch (e) { toast.error((e as Error).message) }
  }
  const check = async (b: Bookmark) => {
    try {
      const res = await post<{ ok: boolean; status: number; error?: string }>(`/api/bookmarks/${b.id}/check`)
      res.ok ? toast.success(`${t('healthy')} · HTTP ${res.status}`) : toast.error(`${t('unreachable')} · ${res.error || res.status}`)
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }
  const refresh = async (b: Bookmark) => {
    try { const res = await post<{ title: string }>(`/api/bookmarks/${b.id}/refresh`); toast.success(`${t('refresh')} · ${res.title}`); onReload() }
    catch (e) { toast.error((e as Error).message) }
  }
  const saveLayout = async (target: 'site' | 'mine', placed: LayoutItem[]) => {
    try { await put('/api/layout', { scope: target, items: placed }); toast.success(t('saveOK')) }
    catch (e) { toast.error((e as Error).message) }
  }
  const toggleGroup = (key: string) => setCollapsed(prev => {
    const next = { ...prev, [key]: !prev[key] }
    try { localStorage.setItem('nav.collapsed', JSON.stringify(next)) } catch { /* storage optional */ }
    return next
  })

  // URLs already present in the personal collection, so a public card can show
  // "saved" instead of offering the same copy twice.
  const myKeys = useMemo(
    () => new Set((data.bookmarks || []).filter(b => b.user_id !== 0).map(b => urlKey(b.url))),
    [data.bookmarks])

  const saveToMine = async (b: Bookmark) => {
    try {
      const targetId = b.canonical_id ?? b.id
      const res = await post<{ id: number; existed: boolean }>(`/api/bookmarks/${targetId}/save`, { group: t('savedGroup') })
      res.existed ? toast.info(t('alreadySaved')) : toast.success(t('savedToMine'))
      onReload()
    } catch (e) { toast.error((e as Error).message) }
  }

  const cardNode = (b: Bookmark) => <Card key={b.id} b={b}
    editable={canEdit(b) && !editingLayout}
    deletable={canDelete(b) && !editingLayout}
    saved={b.user_id === 0 && !!user && myKeys.has(urlKey(b.url))}
    onSave={user && b.user_id === 0 && !editingLayout ? () => saveToMine(b) : undefined}
    onEdit={() => openEdit(b)} onDelete={() => remove(b)} />

  const groupActions = (g: Group) => {
    if (!user || g.projected || g.id <= 0) return null
    const isMount = !!(g.source_group_id && g.source_group_id > 0)
    return (
      <span className="flex shrink-0 items-center gap-1">
        {scope === 'site' && (
          <button type="button" className="nav-btn nav-btn-ghost !px-2 !py-0.5 !text-[11px]"
            title={t('mountToMine')} onClick={() => openMount(g, 'mine')}>
            <Svg className="h-3 w-3">{ICON_LINK}</Svg>
            <span className="hidden sm:inline">{t('mountToMine')}</span>
          </button>
        )}
        {scope === 'mine' && (
          <button type="button" className="nav-btn nav-btn-ghost !px-2 !py-0.5 !text-[11px]"
            title={t('overlayAdd')} onClick={() => openNew(g.id, user.id)}>
            <Svg className="h-3 w-3">{ICON_PLUS}</Svg>
            <span className="hidden sm:inline">{t('overlayAdd')}</span>
          </button>
        )}
        {scope === 'mine' && isAdmin && !isMount && (
          <button type="button" className="nav-btn nav-btn-ghost !px-2 !py-0.5 !text-[11px]"
            title={t('mountToPublic')} onClick={() => openMount(g, 'site')}>
            <Svg className="h-3 w-3">{ICON_LINK}</Svg>
            <span className="hidden sm:inline">{t('mountToPublic')}</span>
          </button>
        )}
        {isMount && (scope === 'mine' || isAdmin) && (
          <button type="button" className="nav-btn nav-btn-ghost !px-2 !py-0.5 !text-[11px] hover:!text-rose-500"
            title={t('unmount')} onClick={() => unmountGroup(g)}>
            <Svg className="h-3 w-3">{ICON_UNLINK}</Svg>
            <span className="hidden sm:inline">{t('unmount')}</span>
          </button>
        )}
      </span>
    )
  }

  // Section tree for the active category. Sections reveal 48 cards at a time so
  // a 400-site category stays responsive; the rest is one click away.
  const renderGroup = (groups: Group[], list: Bookmark[], parent = 0, depth = 0): React.ReactNode[] =>
    (childrenOf.get(parent) || groups.filter(g => g.parent_id === parent))
      .map(g => {
        const groupKey = `${scope}:${g.id}`
        const children = renderGroup(groups, list, g.id, depth + 1)
        const items = list.filter(b => b.group_ids?.includes(g.id))
        const isMount = !!(g.source_group_id && g.source_group_id > 0)
        // Always show real personal / mounted groups in "mine" so users can overlay into empty groups
        const keepEmpty = scope === 'mine' && !g.projected
        if (children.length === 0 && items.length === 0 && !keepEmpty && !isMount) return null
        const isCollapsed = !!collapsed[groupKey]
        const isOpen = !!revealed[groupKey]
        const visible = isOpen ? items : items.slice(0, PAGE_SIZE)
        const total = counts.get(g.id) || items.length
        return (
          <section key={groupKey} className={depth === 0 ? 'mb-8' : 'mb-6'}>
            <div className="nav-group-head">
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-start"
                onClick={() => toggleGroup(groupKey)} aria-expanded={!isCollapsed}>
                {isRemoteIcon(g.icon) &&
                  <span className="nav-group-icon"><img src={g.icon} alt="" loading="lazy"
                    onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} /></span>}
                <span className={depth === 0 ? 'nav-group-title truncate' : 'truncate text-[0.86rem] font-semibold'}>{g.name}</span>
                <span className="nav-chip nav-chip-muted">{total}</span>
                {isMount && (
                  <span className={`nav-chip !text-[10px] ${g.source_missing ? '!bg-rose-500/15 !text-rose-500' : ''}`}
                    title={g.source_missing ? t('sourceMissing') : `${t('mountedFrom')} ${g.source_owner || ''}`}>
                    <Svg className="h-2.5 w-2.5">{ICON_LINK}</Svg>
                    {g.source_missing ? t('sourceMissing') : `${t('mountedBadge')}${g.source_owner ? ` · ${g.source_owner}` : ''}`}
                  </span>
                )}
                <span className="h-px flex-1" style={{ background: 'var(--nav-line)' }} />
                <Svg className={`nav-chevron ${isCollapsed ? 'is-collapsed' : ''}`}>{ICON_CHEVRON}</Svg>
              </button>
              {groupActions(g)}
            </div>
            {!isCollapsed && <>
              {items.length > 0 && <div className="card-grid">{visible.map(cardNode)}</div>}
              {items.length > PAGE_SIZE && !isOpen &&
                <button type="button" className="nav-expand" onClick={() => setRevealed(p => ({ ...p, [groupKey]: true }))}>
                  {t('showAll')} · {items.length}
                </button>}
              {children}
            </>}
          </section>
        )
      })
      .filter(Boolean) as React.ReactNode[]

  const ungrouped = (list: Bookmark[]) => list.filter(b => !b.group_ids?.length)

  const emptyState = (isSearch: boolean) => (
    <div className="nav-empty">
      <span className="nav-empty-icon"><Svg className="h-7 w-7">{ICON_EMPTY}</Svg></span>
      <h3 className="mt-4 text-base font-semibold">{isSearch ? t('noResults') : t('emptyTitle')}</h3>
      <p className="nav-muted mt-1 max-w-sm text-sm">{isSearch ? t('emptySearch') : t('emptyHint')}</p>
      {!isSearch && (user
        ? <button className="nav-btn nav-btn-primary mt-5" onClick={() => openNew()}>+ {t('addBookmark')}</button>
        : <a className="nav-btn nav-btn-ghost mt-5" href="/login">{t('login')}</a>)}
    </div>
  )

  // Search mode: personal hits first, public hits in a separate section below.
  const searchSection = (title: string, list: Bookmark[], sectionKey: string) => (
    <section className="mb-9 nav-fade" key={sectionKey}>
      <div className="mb-4 flex items-center gap-2">
        <h2 className="nav-section-title">{title}</h2>
        <span className="nav-chip">{list.length}</span>
        <span className="h-px flex-1" style={{ background: 'var(--nav-line)' }} />
      </div>
      {list.length > 0
        ? <div className="card-grid">{list.map(cardNode)}</div>
        : <p className="nav-muted text-sm">{t('noResults')}</p>}
    </section>
  )

  const activeCategory = activeGroups.find(g => g.id === currentCat)
  // A tiny collection (typical personal scope) reads better as plain sections
  // than as a one-tile "category" overview that needs an extra click.
  const showOverview = categories.length >= 4
  const overview = (
    <div className="nav-fade">
      <div className="mb-4 flex items-center gap-2">
        <h2 className="nav-group-title">{t('categories')}</h2>
        <span className="nav-chip nav-chip-muted">{activeItems.length} {t('statsLinks')}</span>
        <span className="h-px flex-1" style={{ background: 'var(--nav-line)' }} />
      </div>
      <div className="nav-cat-grid">
        {categories.map((c, i) => {
          const sub = (childrenOf.get(c.id) || []).length
          const hue = [258, 202, 158, 22, 320, 178][i % 6]
          return (
            <button key={c.id} className="nav-cat-tile" onClick={() => setActiveCat(c.id)}>
              <span className="nav-cat-icon"
                style={{ background: `color-mix(in srgb, hsl(${hue} 72% 58%) 16%, transparent)`, color: `hsl(${hue} 58% 44%)` }}>
                {isRemoteIcon(c.icon)
                  ? <img src={c.icon} alt="" loading="lazy"
                    onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
                  : (c.name || '?').charAt(0)}
              </span>
              <span className="nav-cat-meta flex-1">
                <span className="nav-cat-name truncate">{c.name}</span>
                <span className="nav-cat-sub">{sub} {t('statsGroups')} · {counts.get(c.id) || 0} {t('statsLinks')}</span>
              </span>
              <Svg className="nav-chevron -rotate-90">{ICON_CHEVRON}</Svg>
            </button>
          )
        })}
      </div>
    </div>
  )

  const scopeView = () => {
    const blocks = activeCategory ? renderGroup(activeGroups, activeItems, activeCategory.id) : []
    const directActiveItems = activeCategory ? activeItems.filter(b => b.group_ids?.includes(activeCategory.id)) : []
    // Ancestor chain (top → current) for the selected group, so a deep node
    // shows "分类 › 子分类 › 当前" and each crumb is a quick jump-back.
    const crumbs: Group[] = []
    if (activeCategory) {
      let gid = activeCategory.parent_id
      const parentOf = (id: number) => activeGroups.find(g => g.id === id)
      const chain: Group[] = []
      while (gid && gid > 0) {
        const g = parentOf(gid)
        if (!g) break
        chain.unshift(g)
        gid = g.parent_id
      }
      crumbs.push(...chain, activeCategory)
    }
    return (
    <div className="nav-fade">
      {template === 'canvas' ? <>
        <div className="mb-4 flex items-center gap-2">
          <h2 className="nav-group-title">{scope === 'site' ? t('publicNav') : t('myNav')}</h2>
          <span className="nav-chip">{activeItems.length}</span>
        </div>
        <CanvasBoard bookmarks={activeItems} layout={activeLayout}
          editable={editingLayout} renderCard={cardNode}
          onSave={placed => saveLayout(scope, placed)} />
        {editingLayout && <button className="nav-btn nav-btn-ghost mt-10 !py-1 !text-xs" onClick={() => saveLayout(scope, [])}>{t('resetLayout')}</button>}
      </> : <>
        {activeCategory ? (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-2">
              {crumbs.length > 1 && (
                <nav className="nav-crumbs flex flex-wrap items-center gap-1 text-lg font-bold tracking-tight" aria-label="breadcrumb">
                  {crumbs.slice(0, -1).map(c => (
                    <span key={c.id} className="flex items-center gap-1">
                      <button type="button" className="nav-crumb-btn" onClick={() => setActiveCat(c.id)}>{c.name}</button>
                      <span className="nav-muted text-sm font-normal">›</span>
                    </span>
                  ))}
                  <span style={{ color: 'var(--nav-ink)' }}>{activeCategory.name}</span>
                </nav>
              )}
              {crumbs.length <= 1 && <h2 className="text-lg font-bold tracking-tight">{activeCategory.name}</h2>}
              <span className="nav-chip">{counts.get(activeCategory.id) || 0}</span>
              {activeCategory.source_group_id && activeCategory.source_group_id > 0 && (
                <span className={`nav-chip !text-[10px] ${activeCategory.source_missing ? '!bg-rose-500/15 !text-rose-500' : ''}`}>
                  <Svg className="h-2.5 w-2.5">{ICON_LINK}</Svg>
                  {activeCategory.source_missing ? t('sourceMissing') : `${t('mountedBadge')}${activeCategory.source_owner ? ` · ${activeCategory.source_owner}` : ''}`}
                </span>
              )}
              {showOverview &&
                <button type="button" className="nav-btn nav-btn-ghost !px-2.5 !py-1 !text-xs" onClick={() => setActiveCat(0)}>
                  ← {t('all')}
                </button>}
              <div className="ms-auto">{groupActions(activeCategory)}</div>
            </div>
            {directActiveItems.length > 0 && <div className="card-grid mb-7">{directActiveItems.map(cardNode)}</div>}
            {blocks.length > 0 ? blocks : (directActiveItems.length === 0 ? emptyState(false) : null)}
          </>
        ) : showOverview ? overview : (
          <>
            {categories.length > 1 && (
              <div className="mb-5 flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold tracking-tight">{scope === 'site' ? t('publicNav') : t('myNav')}</h2>
                <span className="nav-chip">{activeItems.length}</span>
              </div>
            )}
            {renderGroup(activeGroups, activeItems, 0)}
          </>
        )}
        {ungrouped(activeItems).length > 0 && <>
          <h3 className="nav-section-title mb-3 mt-8">{t('all')}</h3>
          <div className="card-grid">{ungrouped(activeItems).map(cardNode)}</div>
        </>}
        {activeItems.length === 0 && activeGroups.length === 0 && emptyState(false)}
      </>}
    </div>
    )
  }

  // Recursive directory tree for the left rail: every group level is a
  // collapsible node; the leaf groups still select their bookmarks on the right.
  const treeNodes = (parent: number, depth: number): React.ReactNode[] =>
    (childrenOf.get(parent) || []).map(g => {
      const kids = childrenOf.get(g.id) || []
      const key = `${scope}:tree:${g.id}`
      const open = !!treeOpen[key]
      return (
        <div key={g.id}>
          <button type="button" className="nav-side-item" data-active={currentCat === g.id}
            data-depth={depth} title={g.name}
            onClick={() => { setActiveCat(g.id); if (kids.length) setTreeOpen(p => ({ ...p, [key]: !p[key] })) }}>
            {kids.length > 0
              ? <span className={`nav-tree-twist ${open ? 'is-open' : ''}`}><Svg className="h-3 w-3">{ICON_CHEVRON}</Svg></span>
              : <span className="nav-tree-twist" aria-hidden />}
            {depth === 0 && <Mark icon={g.icon} name={g.name} />}
            <span className="nav-side-name">{g.name}</span>
            <span className="nav-side-count">{counts.get(g.id) || 0}</span>
          </button>
          {open && kids.length > 0 && <div className="nav-tree-kids">{treeNodes(g.id, depth + 1)}</div>}
        </div>
      )
    })

  const rail = (
    <aside className="nav-side" aria-label={t('categories')}>
      <div className="nav-side-head">{t('categories')}<span>{activeGroups.length}</span></div>
      <div className="nav-side-list">
        <button type="button" className="nav-side-item" data-active={currentCat === 0}
          onClick={() => setActiveCat(0)}>
          <span className="nav-side-mark"><Svg className="h-3.5 w-3.5">{ICON_GRID}</Svg></span>
          <span className="nav-side-name">{scope === 'site' ? t('allSites') : t('all')}</span>
          <span className="nav-side-count">{activeItems.length}</span>
        </button>
        {treeNodes(0, 0)}
      </div>
      <div className="nav-side-card">
        <dl><dt>{t('statsLinks')}</dt><dd>{(data.bookmarks || []).length}</dd></dl>
        <dl><dt>{t('statsGroups')}</dt><dd>{activeGroups.length}</dd></dl>
        <dl><dt>{t('statsHealthy')}</dt><dd>{healthyCount}</dd></dl>
        {user && (
          <div className="mt-3 flex flex-col gap-1.5">
            <button className="nav-btn nav-btn-primary w-full !py-1.5 !text-xs" onClick={() => openNew()}>+ {t('addBookmark')}</button>
            <button className="nav-btn nav-btn-ghost w-full !py-1.5 !text-xs" onClick={() => setGroupForm({ name: '', parent_id: 0, icon: '' })}>+ {t('addGroup')}</button>
          </div>
        )}
      </div>
    </aside>
  )

  return (
    <div className={`tpl-${template}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex items-baseline gap-2">
          <h1 className="nav-hero-title text-xl font-bold sm:text-2xl">{data.settings?.site_name || 'Nav'}</h1>
          <span className="nav-chip max-sm:hidden">{user ? `@${user.username}` : 'PUBLIC'}</span>
          <span className="nav-muted hidden text-xs sm:inline">{today}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-sm:hidden">
          <span className="nav-chip nav-chip-muted">{(data.bookmarks || []).length} {t('statsLinks')}</span>
          <span className="nav-chip nav-chip-muted">{activeGroups.length} {t('statsGroups')}</span>
          <span className="nav-chip nav-chip-muted">{healthyCount} {t('statsHealthy')}</span>
        </div>
      </div>

      <div className="nav-search mb-4">
        <Svg className="nav-muted h-5 w-5 shrink-0">{ICON_SEARCH}</Svg>
        <input ref={searchRef} value={query} onChange={e => setQuery(e.target.value)}
          placeholder={t('search')} aria-label={t('search')} title={t('shortcut')} />
        {searching && <>
          <span className="nav-muted hidden whitespace-nowrap text-xs sm:inline">{resultCount} {t('results')}</span>
          <button type="button" className="nav-icon-btn" title={t('clear')} aria-label={t('clear')}
            onClick={() => { setQuery(''); searchRef.current?.focus() }}>
            <Svg>{ICON_REMOVE}</Svg>
          </button>
        </>}
        <kbd className="nav-kbd max-sm:hidden" title={t('shortcut')}>/</kbd>
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        {user && !searching && (
          <div className="nav-segmented" role="tablist" aria-label={t('scopeHint')}>
            <button type="button" role="tab" aria-selected={scope === 'site'} data-active={scope === 'site'}
              onClick={() => { setScope('site'); setScopeTouched(true); setActiveCat(0) }}>
              <Svg>{ICON_GLOBE}</Svg>{t('publicNav')}
              <span className="nav-chip nav-chip-muted">{siteItems.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={scope === 'mine'} data-active={scope === 'mine'}
              onClick={() => { setScope('mine'); setScopeTouched(true); setActiveCat(0) }}>
              <Svg>{ICON_STAR}</Svg>{t('myNav')}
              <span className="nav-chip nav-chip-muted">{myItems.length}</span>
            </button>
          </div>
        )}
        {searching && <span className="nav-chip">{resultCount} {t('results')}</span>}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {user && !searching && (
            <>
              <button className="nav-btn nav-btn-ghost !py-1.5 !text-xs" onClick={() => setGroupForm({ name: '', parent_id: 0, icon: '' })}>
                + {t('addGroup')}
              </button>
              <button className="nav-btn nav-btn-primary !py-1.5 !text-xs" onClick={() => openNew()}>
                + {t('addBookmark')}
              </button>
            </>
          )}
          {canEditLayout && !searching && (
            <button className="nav-btn nav-btn-ghost !py-1.5 !text-xs" onClick={() => setEditingLayout(v => !v)}>
              {editingLayout ? t('done') : scope === 'site' ? t('editSiteLayout') : t('editMyLayout')}
            </button>
          )}
        </div>
      </div>

      {searching
        ? (resultCount === 0 ? emptyState(true) : <>
            {user && searchSection(t('searchMineResults'), myItems, 'mine')}
            {includeSiteInSearch && searchSection(t('searchSiteResults'), siteItems, 'site')}
          </>)
        : (template === 'canvas'
            ? scopeView()
            : categories.length >= 2
              ? <div className="nav-home-grid">{rail}<div className="min-w-0">{scopeView()}</div></div>
              : scopeView())}

      <Dialog open={!!form} onClose={() => setForm(null)} title={form?.id ? t('edit') : t('addBookmark')}
        footer={<><button className="nav-btn nav-btn-ghost" onClick={() => setForm(null)}>{t('cancel')}</button><button className="nav-btn nav-btn-primary" onClick={save}>{t('save')}</button></>}>
        {form && <>
          {form.id > 0 && form.linked && !form.projected && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-xs"
              style={{ borderColor: 'var(--nav-line)', background: 'var(--nav-brand-soft)' }}>
              <span className="flex-1 leading-relaxed">{t('linkedBanner')}</span>
              <button type="button" className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={detachBookmark}>
                <Svg className="h-3 w-3">{ICON_UNLINK}</Svg>{t('detachLink')}
              </button>
            </div>
          )}
          {form.id > 0 && (
            <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border p-2"
              style={{ borderColor: 'var(--nav-line)', background: 'var(--nav-panel-soft)' }}>
              <button type="button" className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={() => check(form)}>{t('checks')}</button>
              <button type="button" className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={() => refresh(form)}>{t('refresh')}</button>
              <span className="nav-muted text-[11px]">
                {form.last_checked_at ? `${t('lastChecked')} · ${new Date(form.last_checked_at * 1000).toLocaleString(locale)}` : t('neverChecked')}
              </span>
            </div>
          )}
          <Field label={t('title')}><TextInput value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label={t('url')}><TextInput value={form.url} onChange={e => setForm({ ...form, url: e.target.value })} placeholder="https://" /></Field>
          <Field label={t('description')}><TextInput value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></Field>
          <div className="mb-4"><Switch checked={form.is_public} onChange={v => setForm({ ...form, is_public: v })} label={t('visibility')} /></div>
          <div className="mb-4 flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="number" min={0} max={100} className="nav-select !w-24"
                value={form.rating ?? 0}
                onChange={e => setForm({ ...form, rating: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
              <span className="nav-muted">{t('rating')}</span>
            </label>
            <Switch checked={!!form.pinned} onChange={v => setForm({ ...form, pinned: v })} label={t('pinned')} />
          </div>
          <fieldset className="mb-2">
            <legend className="mb-2 text-sm font-medium">{t('groups')}</legend>
            <div className="flex max-h-40 flex-wrap gap-3 overflow-y-auto rounded-xl border nav-line p-3">
              {(form.user_id === 0 ? siteRealGroups : myRealGroups).map(g => (
                <label key={g.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={form.group_ids?.includes(g.id) || false} onChange={e => {
                    const ids = form.group_ids || []
                    setForm({ ...form, group_ids: e.target.checked ? [...ids, g.id] : ids.filter(x => x !== g.id) })
                  }} />
                  <span>{g.name}</span>
                  {g.source_group_id && g.source_group_id > 0 && <span className="nav-chip !px-1.5 !py-0 !text-[10px]">{t('mountedBadge')}</span>}
                </label>
              ))}
            </div>
          </fieldset>
          {user?.role !== 'user' && <Field label="Scope">
            <select className="nav-select" value={form.user_id} onChange={e => setForm({ ...form, user_id: Number(e.target.value), group_ids: [] })}>
              <option value={0}>{t('publicNav')}</option>
              <option value={user?.id}>{t('myNav')}</option>
            </select>
          </Field>}
        </>}
      </Dialog>

      <Dialog open={!!groupForm} onClose={() => setGroupForm(null)} title={t('addGroup')}
        footer={<><button className="nav-btn nav-btn-ghost" onClick={() => setGroupForm(null)}>{t('cancel')}</button><button className="nav-btn nav-btn-primary" onClick={createPersonalGroup}>{t('save')}</button></>}>
        {groupForm && <>
          <Field label={t('title')}><TextInput value={groupForm.name} onChange={e => setGroupForm({ ...groupForm, name: e.target.value })} autoFocus /></Field>
          <Field label={t('parentGroup')}>
            <select className="nav-select" value={groupForm.parent_id} onChange={e => setGroupForm({ ...groupForm, parent_id: Number(e.target.value) })}>
              <option value={0}>{t('mountRoot')}</option>
              {myRealGroups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
          <Field label="Icon"><TextInput value={groupForm.icon} onChange={e => setGroupForm({ ...groupForm, icon: e.target.value })} placeholder="★ / https://..." /></Field>
        </>}
      </Dialog>

      <Dialog open={!!mountDraft} onClose={() => setMountDraft(null)}
        title={mountDraft?.targetScope === 'site' ? t('mountTitlePublic') : t('mountTitleMine')}
        footer={<><button className="nav-btn nav-btn-ghost" onClick={() => setMountDraft(null)}>{t('cancel')}</button><button className="nav-btn nav-btn-primary" onClick={submitMount}>{t('save')}</button></>}>
        {mountDraft && <>
          <div className="mb-4 rounded-xl border p-3 text-xs leading-relaxed"
            style={{ borderColor: 'var(--nav-line)', background: 'var(--nav-panel-soft)' }}>
            <div className="mb-1 flex items-center gap-2 font-semibold">
              <Svg className="h-3.5 w-3.5">{ICON_LINK}</Svg>
              <span>{mountDraft.group.name}</span>
              <span className="nav-chip !text-[10px]">{t('publicOnlySync')}</span>
            </div>
            <p className="nav-muted">{mountDraft.targetScope === 'site' ? t('mountHintPublic') : t('mountHintMine')}</p>
          </div>
          <Field label={t('mountTargetParent')}>
            <select className="nav-select" value={mountDraft.parentId}
              onChange={e => setMountDraft({ ...mountDraft, parentId: Number(e.target.value) })}>
              <option value={0}>{t('mountRoot')}</option>
              {(mountDraft.targetScope === 'site' ? siteRealGroups : myRealGroups).map(g => (
                <option key={g.id} value={g.id}>{g.parent_id ? `⤷ ${g.name}` : g.name}</option>
              ))}
            </select>
          </Field>
          <Field label={t('mountAlias')} hint={t('mountAliasHint')}>
            <TextInput value={mountDraft.alias} onChange={e => setMountDraft({ ...mountDraft, alias: e.target.value })}
              placeholder={mountDraft.group.name} />
          </Field>
        </>}
      </Dialog>
    </div>
  )
}
