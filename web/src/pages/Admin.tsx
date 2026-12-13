import { useEffect, useState, type ReactNode } from 'react'
import { api, del, post, put, type Group, type User } from '../api'
import { useI18n } from '../i18n'
import { Dialog } from '../components/Dialog'
import { Field, Switch, TextInput } from '../components/Field'
import { useToast } from '../components/Toast'

type Tab = 'users' | 'groups' | 'public' | 'analytics' | 'audit' | 'tasks' | 'sso' | 'settings' | 'tokens' | 'io'
// Order matters: users first (daily work), public nav next (staff-managed
// content), sso next to settings (identity is a site-level concern),
// import/export last (rare maintenance).
const TABS: Tab[] = ['users', 'groups', 'public', 'analytics', 'audit', 'tasks', 'sso', 'settings', 'tokens', 'io']

type Tier = { level: string; bookmarks: number; groups: number; tokens: number; public_profile: boolean }
type Usage = { bookmarks: number; groups: number; tokens: number }

// capLabel renders a quota number, treating 0 as "no cap" as the backend does.
const capText = (n: number, unlimited: string) => (n > 0 ? String(n) : unlimited)

export function Admin() {
  const { t } = useI18n()
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('users')
  const [users, setUsers] = useState<User[]>([])
  const [usage, setUsage] = useState<Record<string, Usage>>({})
  const [tiers, setTiers] = useState<Tier[]>([])
  const [meID, setMeID] = useState(0)
  const [groups, setGroups] = useState<Group[]>([])
  const [allUserGroups, setAllUserGroups] = useState<Group[]>([])
  const [pubBookmarks, setPubBookmarks] = useState<any[]>([])
  const [pubGroup, setPubGroup] = useState<number>(0)
  const [settings, setSettings] = useState<any>({})
  const [stats, setStats] = useState<any>(null)
  const [audit, setAudit] = useState<any[]>([])
  const [tasks, setTasks] = useState<any[]>([])
  const [tokens, setTokens] = useState<any[]>([])
  const [identities, setIdentities] = useState<Record<number, any[]>>({})
  const [provider, setProvider] = useState<any>(null)
  const [clients, setClients] = useState<any[]>([])
  const [bound, setBound] = useState(0)
  const [probe, setProbe] = useState<any>(null)
  const [probing, setProbing] = useState(false)
  const [dialog, setDialog] = useState<string | null>(null)
  const [editing, setEditing] = useState<any>(null)
  const [form, setForm] = useState<any>({})
  const [file, setFile] = useState<File | null>(null)

  const load = async () => {
    try {
      const [u, s, st, a, tk, ta] = await Promise.all([
        api<any>('/api/admin/users'), api<any>('/api/admin/settings'), api<any>('/api/stats'),
        api<any>('/api/audit'), api<any>('/api/tokens'), api<any>('/api/tasks'),
      ])
      setUsers(u.users || []); setUsage(u.usage || {}); setTiers(u.tiers || []); setMeID(u.me || 0)
      setSettings(s); setStats(st); setAudit(a.audit || [])
      setTokens(tk.tokens || []); setTasks(ta.tasks || [])
      const g = await api<any>('/api/groups')
      setGroups([...(g.site_groups || []), ...(g.groups || [])])
      setAllUserGroups(g.all_user_groups || g.groups || [])
      // Public-nav management view: the full site scope (user_id=0) incl.
      // non-public entries. Only admins reach this tab, and the backend
      // enforces admin on ?owner=.
      const pb = await api<any>('/api/bookmarks?owner=0').catch(() => ({ bookmarks: [] }))
      setPubBookmarks(pb.bookmarks || [])
    } catch (e) { toast.error((e as Error).message) }
  }
  const loadProvider = async () => {
    try {
      const d = await api<any>('/api/admin/oidc/provider')
      setProvider(d.provider); setClients(d.clients || []); setBound(d.bound || 0)
    } catch (e) { toast.error((e as Error).message) }
  }
  useEffect(() => { load() }, [])
  useEffect(() => { if (tab === 'sso' && !provider) loadProvider() }, [tab, provider])
  useEffect(() => {
    if (tab !== 'users' || users.length === 0) return
    Promise.all(users.map(u => api<any>(`/api/admin/users/${u.id}/identities`).catch(() => ({ identities: [] }))))
      .then(list => {
        const map: Record<number, any[]> = {}
        users.forEach((u, i) => { map[u.id] = list[i]?.identities || [] })
        setIdentities(map)
      })
  }, [tab, users])

  // Effective tier of a row: staff accounts are exempt from personal quotas, and
  // the table must say so instead of showing a misleading "0 / unlimited".
  const tierOf = (u: User): Tier => {
    const staff = tiers.find(x => x.level === 'staff')
    if (u.role === 'owner' || u.role === 'admin') return staff || { level: 'staff', bookmarks: 0, groups: 0, tokens: 0, public_profile: true }
    return tiers.find(x => x.level === u.level) || { level: u.level, bookmarks: 0, groups: 0, tokens: 0, public_profile: true }
  }

  const openDialog = (kind: string, row?: any) => {
    setDialog(kind); setEditing(row || null)
    if (kind === 'user') {
      setForm(row
        ? { email: row.email, role: row.role, level: row.level, status: row.status, password: '' }
        : { username: '', email: '', password: '', role: 'user', level: 'free' })
    } else if (kind === 'group') {
      setForm(row
        ? { name: row.name, parent_id: row.parent_id, user_id: row.user_id, sort: row.sort, icon: row.icon, source_group_id: row.source_group_id || 0 }
        : { name: '', parent_id: 0, user_id: 0, sort: 0, icon: '', source_group_id: 0 })
    } else if (kind === 'mount') {
      const firstPersonal = allUserGroups.find(g => !g.source_group_id) || allUserGroups[0]
      setForm({ source_group_id: firstPersonal?.id || 0, parent_id: 0, name: '' })
    } else if (kind === 'pubbookmark') {
      // Public-nav (user_id=0) bookmark editor. Group options are the site
      // groups; empty group_ids means "root".
      setForm(row
        ? { url: row.url, title: row.title, description: row.description || '', icon_url: row.icon_url || '', group_ids: row.group_ids || [], is_public: !!row.is_public }
        : { url: '', title: '', description: '', icon_url: '', group_ids: [], is_public: true })
    } else if (kind === 'pubgroup') {
      // Public-nav (user_id=0) group editor. Parent options are the site groups.
      setForm({ name: '', icon: '', parent_id: 0, user_id: 0, sort: 0, source_group_id: 0 })
    } else if (kind === 'client') {
      setForm({ id: '', name: '', redirect_uris: JSON.stringify([`${location.origin}/auth/callback`]), grant_types: 'authorization_code,refresh_token' })
    } else {
      setForm({ name: 'agent', scopes: ['read', 'write'] })
    }
  }

  const submit = async () => {
    try {
      if (dialog === 'user') {
        if (editing) {
          // Password is only sent when typed: an empty box means "leave it".
          const body: any = { email: form.email, role: form.role, level: form.level, status: form.status }
          if (form.password) body.password = form.password
          await put(`/api/admin/users/${editing.id}`, body)
          toast.success(t('saveOK'))
        } else {
          await post('/api/admin/users', form)
          toast.success(t('createOK'))
        }
      } else if (dialog === 'group') {
        editing ? await put(`/api/groups/${editing.id}`, { ...editing, ...form }) : await post('/api/groups', form)
        toast.success(editing ? t('saveOK') : t('createOK'))
      } else if (dialog === 'mount') {
        if (!form.source_group_id) { toast.warning(t('required')); return }
        const res = await post<{ existed?: boolean }>(`/api/groups/${form.source_group_id}/mount`, {
          target_scope: 'site',
          parent_id: Number(form.parent_id) || 0,
          name: String(form.name || '').trim(),
        })
        res.existed ? toast.info(t('mountExists')) : toast.success(t('mountOK'))
      } else if (dialog === 'pubgroup') {
        await post('/api/groups', { name: String(form.name || '').trim(), icon: String(form.icon || ''), parent_id: Number(form.parent_id) || 0, user_id: 0, sort: Number(form.sort) || 0 })
        toast.success(t('createOK'))
      } else if (dialog === 'pubbookmark') {
        const body: any = {
          url: String(form.url || '').trim(),
          title: String(form.title || '').trim(),
          description: String(form.description || ''),
          icon_url: String(form.icon_url || ''),
          group_ids: form.group_ids || [],
          is_public: !!form.is_public,
          user_id: 0,
        }
        editing
          ? await put(`/api/bookmarks/${editing.id}`, body)
          : await post('/api/bookmarks', body)
        toast.success(editing ? t('saveOK') : t('createOK'))
      } else if (dialog === 'token') {
        const scopes = Array.isArray(form.scopes) ? form.scopes.join(',') : (form.scopes || 'read,write')
        const res = await post<{ token: string }>('/api/tokens', { name: form.name, scopes })
        toast.success(`${t('createOK')} · ${res.token.slice(0, 12)}…`)
        navigator.clipboard?.writeText(res.token).then(() => toast.info(t('copied'))).catch(() => {})
      } else if (dialog === 'client') {
        const res = await post<{ secret: string }>('/api/oidc/clients', form)
        toast.success(`${t('createOK')} · secret ${res.secret.slice(0, 8)}…`)
        loadProvider()
      }
      setDialog(null); load()
    } catch (e) { toast.error((e as Error).message) }
  }

  const run = async (kind: string) => {
    try { const r = await post<{ detail: string }>('/api/tasks/run', { kind }); toast.success(`${t('run')}: ${r.detail}`); load() }
    catch (e) { toast.error((e as Error).message) }
  }
  const remove = async (path: string, after?: () => void) => {
    if (!window.confirm(t('confirmDelete'))) return
    try { await del(path); toast.success(t('deleteOK')); after ? after() : load() } catch (e) { toast.error((e as Error).message) }
  }
  const toggleStatus = async (u: User) => {
    const next = u.status === 'active' ? 'disabled' : 'active'
    try {
      await put(`/api/admin/users/${u.id}`, { status: next })
      toast.success(next === 'active' ? t('enable') : t('disabled'))
      load()
    } catch (e) { toast.error((e as Error).message) }
  }
  const saveSettings = async () => {
    try { await put('/api/admin/settings', settings); toast.success(t('saveOK')); load() }
    catch (e) { toast.error((e as Error).message) }
  }
  const saveSSO = async (patch?: any) => {
    const body = patch || oauthBody()
    try { const s = await put<any>('/api/admin/settings', body); setSettings(s); toast.success(t('saveOK')) }
    catch (e) { toast.error((e as Error).message) }
  }
  const oauthBody = () => ({
    oauth_issuer: settings.oauth_issuer || '',
    oauth_client_id: settings.oauth_client_id || '',
    oauth_client_secret: settings.oauth_client_secret || '',
    oauth_redirect_uri: settings.oauth_redirect_uri || '',
    oauth_allow_signup: !!settings.oauth_allow_signup,
  })
  const linkSSO = async () => {
    const issuer = (settings.oauth_issuer || '').trim()
    if (!issuer || !(settings.oauth_client_id || '').trim()) {
      toast.warning(t('oauthIssuer') + ' / ' + t('oauthClientId') + ' · ' + t('required')); return
    }
    setProbing(true); setProbe(null)
    try {
      // Link persists the current form and probes discovery in one step.
      const r = await post<any>('/api/admin/oauth/link', oauthBody())
      setProbe(r)
      if (r.ok) {
        setSettings((s: any) => ({ ...s, oauth_enabled: true, oauth_client_secret: '' }))
        toast.success(`${t('ssoLinked')} · ${r.ms}ms`)
      } else toast.error(r.error || t('testFail'))
    } catch (e) { toast.error((e as Error).message) } finally { setProbing(false) }
  }
  const unlinkSSO = async () => {
    setProbing(true)
    try {
      await post('/api/admin/oauth/unlink', {})
      setSettings((s: any) => ({ ...s, oauth_enabled: false }))
      setProbe(null)
      toast.success(t('ssoUnlink'))
    } catch (e) { toast.error((e as Error).message) } finally { setProbing(false) }
  }
  // Edit locally on each keystroke, persist on blur/click so a fast typist
  // does not fire one request per character (last-write-wins races).
  const editTier = (level: string, patch: Partial<Tier>) =>
    setSettings((s: any) => ({
      ...s,
      tiers: (s.tiers || []).map((x: Tier) => x.level === level ? { ...x, ...patch } : x),
    }))
  const saveTier = async (level: string, patch?: Partial<Tier>) => {
    const all: Tier[] = (settings.tiers || []).map((x: Tier) => patch && x.level === level ? { ...x, ...patch } : { ...x })
    if (!all.find(x => x.level === level)) return
    try {
      const s = await put<any>('/api/admin/settings', { tiers: all })
      setSettings(s)
      setTiers((prev: Tier[]) => {
        const staff = prev.find(x => x.level === 'staff')
        return staff ? [staff, ...(s.tiers || [])] : (s.tiers || [])
      })
      toast.success(t('saveOK'))
    } catch (e) { toast.error((e as Error).message) }
  }
  const upload = async () => {
    if (!file) { toast.warning(t('required')); return }
    try {
      const res = await fetch('/api/admin/import', { method: 'POST', body: await file.text(), credentials: 'include', headers: { 'Content-Type': 'text/plain' } })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      toast.success(`${t('importFile')}: ${data.imported} / ${data.total}`)
      load()
    } catch (e) { toast.error((e as Error).message) }
  }
  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => toast.info(t('copied'))).catch(() => toast.warning(text))
  }

  // Groups tab: the flat list hid the hierarchy (children only got a 3px
  // indent). Build a per-owner tree instead: public (user_id=0) first, then
  // each user's groups under their own section, children nested by depth.
  const groupChildren = new Map<number, Group[]>()
  for (const g of groups) {
    const arr = groupChildren.get(g.parent_id) || []
    arr.push(g)
    groupChildren.set(g.parent_id, arr)
  }
  for (const arr of groupChildren.values()) arr.sort((a, b) => a.sort - b.sort || a.id - b.id)
  const groupOwners = [0, ...Array.from(new Set(groups.map(g => g.user_id).filter(id => id !== 0))).sort((a, b) => a - b)]
  const groupRows = (owner: number, parentId: number, depth: number): ReactNode[] => {
    const rows: ReactNode[] = []
    for (const g of (groupChildren.get(parentId) || []).filter(x => x.user_id === owner)) {
      rows.push(
        <li key={g.id} className="flex items-center gap-3 py-2 text-sm" style={{ paddingLeft: depth * 18 }}>
          <span className="nav-muted flex h-5 w-5 shrink-0 items-center justify-center rounded bg-black/5 text-[11px] dark:bg-white/10">
            {/^https?:\/\//.test(g.icon || '') ? g.name.slice(0, 1) : (g.icon || g.name.slice(0, 1))}
          </span>
          <span className="flex-1 truncate">
            {g.name}
            {g.source_group_id && g.source_group_id > 0 && (
              <span className={`nav-chip ms-2 !text-[10px] ${g.source_missing ? '!bg-rose-500/15 !text-rose-500' : ''}`}>
                {g.source_missing ? t('sourceMissing') : `${t('mountedBadge')} · ${g.source_owner || `#${g.source_group_id}`}`}
              </span>
            )}
          </span>
          <button onClick={() => openDialog('group', g)} className="shrink-0 text-xs">{t('edit')}</button>
          <button onClick={() => remove(`/api/groups/${g.id}`)} className="shrink-0 text-xs text-rose-500">
            {g.source_group_id ? t('unmount') : t('remove')}
          </button>
        </li>
      )
      rows.push(...groupRows(owner, g.id, depth + 1))
    }
    return rows
  }

  const maxFree = stats?.max_free_users || 99
  const ssoConfigured = !!(settings.oauth_issuer && settings.oauth_client_id)
  const ssoLinked = !!settings.oauth_enabled
  const callback = `${location.origin}/auth/callback`

  return (
    <div>
      <h1 className="nav-hero-title mb-6 text-3xl font-bold">{t('admin')}</h1>
      <nav className="nav-tabs mb-6" aria-label={t('admin')}>
        {TABS.map(x => <button key={x} onClick={() => setTab(x)} data-active={tab === x}
          aria-current={tab === x ? 'page' : undefined}>{t(x === 'io' ? 'importExport' : x === 'public' ? 'publicNavManage' : x)}</button>)}
      </nav>

      {tab === 'users' && <section className="nav-card p-5">
        <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">{t('users')}</h2><button className="nav-btn nav-btn-primary" onClick={() => openDialog('user')}>+ {t('create')}</button></div>
        <p className="nav-muted mb-3 text-xs">{t('freeQuota')}: {users.filter(u => u.level === 'free').length} / {maxFree} · {t('quotaHint')}</p>
        <div className="overflow-x-auto"><table className="nav-table w-full text-sm">
          <thead className="nav-muted text-left text-xs"><tr>
            <th className="py-2">{t('username')}</th><th>{t('email')}</th><th>{t('role')}</th><th>{t('level')}</th>
            <th>{t('usage')}</th><th>{t('status')}</th><th>{t('linkedLogins')}</th><th />
          </tr></thead>
          <tbody>{users.map(u => {
            const tier = tierOf(u); const use = usage[String(u.id)] || { bookmarks: 0, groups: 0, tokens: 0 }
            const me = u.id === meID
            return <tr key={u.id} className="border-t nav-line">
              <td className="py-2 font-medium">@{u.username}{me && <span className="nav-chip nav-chip-muted ms-2">{t('selfAccount')}</span>}</td>
              <td className="nav-muted">{u.email}</td>
              <td>{u.role}</td>
              <td>
                <span className="nav-chip">{tier.level}</span>
                <span className="nav-muted ms-2 text-xs">{capText(tier.bookmarks, t('unlimited'))}</span>
              </td>
              <td className="nav-muted text-xs">
                {use.bookmarks} / {capText(tier.bookmarks, t('unlimited'))} · {use.groups} / {capText(tier.groups, t('unlimited'))}
              </td>
              <td>
                <button role="switch" aria-checked={u.status === 'active'} onClick={() => toggleStatus(u)}
                  className={u.status === 'active' ? 'text-emerald-600' : 'text-rose-600'}>
                  {u.status === 'active' ? t('enable') : t('disabled')}
                </button>
              </td>
              <td className="text-xs">{(identities[u.id] || []).map(id => <span key={id.id} className="mr-2 inline-flex items-center gap-1 rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">
                {id.provider}<button title={t('unlink')} className="text-rose-500" onClick={() => remove(`/api/admin/users/${u.id}/identities/${encodeURIComponent(id.provider)}/${encodeURIComponent(id.subject)}`)}>×</button>
              </span>)}</td>
              <td className="whitespace-nowrap text-end">
                <button onClick={() => openDialog('user', u)} className="text-xs">{t('edit')}</button>
                {!me && <button onClick={() => remove(`/api/admin/users/${u.id}`)} className="ms-3 text-xs text-rose-500" title={t('delUserWarn')}>{t('remove')}</button>}
              </td>
            </tr>
          })}</tbody></table></div>
      </section>}

      {tab === 'groups' && <section className="nav-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t('groups')}</h2>
          <div className="flex flex-wrap gap-2">
            {allUserGroups.length > 0 && (
              <button className="nav-btn nav-btn-ghost" onClick={() => openDialog('mount')}>🔗 {t('mountToPublic')}</button>
            )}
            <button className="nav-btn nav-btn-primary" onClick={() => openDialog('group')}>+ {t('create')}</button>
          </div>
        </div>
        {groups.length === 0 ? <p className="nav-muted py-6 text-center text-sm">{t('adminEmpty')}</p> : <>
          <div className="nav-muted mb-2 flex gap-4 text-xs"><span>{t('publicGroups')}: {groups.filter(g => !g.user_id).length}</span><span>{t('myGroups')}: {groups.filter(g => !!g.user_id).length}</span></div>
          <div className="max-h-[55vh] overflow-y-auto">
            {groupOwners.map(owner => {
              const roots = (groupChildren.get(0) || []).filter(x => x.user_id === owner)
              if (roots.length === 0) return null
              return (
                <div key={owner} className="mb-3">
                  <p className="nav-muted mb-1 text-[11px] font-medium uppercase tracking-wide">
                    {owner === 0 ? t('publicNav') : `${t('myGroups')} #${owner}`}
                  </p>
                  <ul className="nav-line divide-y">{groupRows(owner, 0, 0)}</ul>
                </div>
              )
            })}
          </div>
        </>}
      </section>}

      {tab === 'public' && <section className="nav-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">{t('publicNavManage')}</h2>
            <p className="nav-muted mt-1 text-xs">{t('publicNavHint')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="nav-btn nav-btn-ghost" onClick={() => openDialog('pubgroup')}>+ {t('publicNavAddGroup')}</button>
            <button className="nav-btn nav-btn-primary" onClick={() => openDialog('pubbookmark')}>+ {t('publicNavAdd')}</button>
          </div>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-3 text-xs">
          <span className="nav-muted">{t('groupFilter')}:</span>
          <select className="nav-select !w-auto !py-1 !text-xs" value={pubGroup} onChange={e => setPubGroup(Number(e.target.value) || 0)}>
            <option value={0}>{t('allGroups')}</option>
            {groups.filter(g => !g.user_id).map(g => (
              <option key={g.id} value={g.id}>{g.parent_id ? `⤷ ${g.name}` : g.name}</option>
            ))}
          </select>
          <span className="nav-muted">{pubBookmarks.length} {t('statsLinks')} · {t('publicScopeNote')}</span>
        </div>
        {pubBookmarks.length === 0 ? <p className="nav-muted py-6 text-center text-sm">{t('adminEmpty')}</p> :
          <div className="max-h-[58vh] overflow-auto"><table className="w-full text-sm">
            <thead className="nav-muted sticky top-0 bg-white text-left text-xs dark:bg-[var(--nav-card)]"><tr>
              <th className="py-2 font-medium">{t('title')}</th><th>{t('url')}</th><th>{t('groups')}</th>
              <th title={t('sortHint')}>{t('rating')}</th><th>{t('pinned')}</th><th>{t('visibility')}</th><th />
            </tr></thead>
            <tbody>{pubBookmarks
              .filter((b: any) => pubGroup === 0 || (b.group_ids || []).includes(pubGroup))
              .map((b: any) => <tr key={b.id} className="border-t nav-line align-top">
                <td className="max-w-[240px] py-2 pr-3">
                  <div className="flex items-center gap-2">
                    <img src={b.icon ? `/icon/${b.id}` : `/icon-fallback.svg`} alt="" className="h-4 w-4 shrink-0 rounded" />
                    <span className="truncate font-medium" title={b.title}>{b.title || b.url}</span>
                    {b.linked && <span className="nav-chip shrink-0 !text-[10px]">{t('linkedBadge')}</span>}
                  </div>
                  {b.description && <p className="nav-muted mt-1 line-clamp-2 text-xs">{b.description}</p>}
                </td>
                <td className="nav-muted max-w-[220px] truncate pr-3 text-xs" title={b.url}>{b.url}</td>
                <td className="nav-muted pr-3 text-xs">{(b.group_ids || []).map((gid: number) => {
                  const g = groups.find(x => x.id === gid)
                  return <span key={gid} className="mr-1 inline-block rounded bg-black/5 px-1.5 py-0.5 text-[11px] dark:bg-white/10">{g?.name || `#${gid}`}</span>
                })}</td>
                <td className="pr-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <input type="number" min={0} max={100} value={b.rating ?? 0}
                      aria-label={t('rating')}
                      onChange={e => {
                        const v = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                        setPubBookmarks(ps => ps.map(x => x.id === b.id ? { ...x, rating: v } : x))
                      }}
                      onBlur={async e => {
                        const v = Number(e.target.value) || 0
                        if (v === (b.rating ?? 0)) return
                        try { await put(`/api/bookmarks/${b.id}`, { rating: v }); load() } catch (err) { toast.error((err as Error).message); load() }
                      }}
                      className="w-14 rounded border border-[var(--nav-line)] bg-transparent px-1.5 py-0.5 text-xs tabular-nums" />
                    <button
                      onClick={async () => { try { await put(`/api/bookmarks/${b.id}`, { rating: null }); load() } catch (err) { toast.error((err as Error).message) } }}
                      className="nav-muted text-[11px] hover:text-[var(--nav-ink)]" title={t('ratingAuto')}>
                      {t('ratingAuto')}
                    </button>
                  </div>
                </td>
                <td>
                  <button role="switch" aria-checked={!!b.pinned}
                    onClick={async () => { try { await put(`/api/bookmarks/${b.id}`, { pinned: !b.pinned }); load() } catch (e) { toast.error((e as Error).message) } }}
                    className={b.pinned ? 'text-amber-600' : 'nav-muted'}>
                    {b.pinned ? `📌 ${t('pinned')}` : t('disabled')}
                  </button>
                </td>
                <td>
                  <button role="switch" aria-checked={!!b.is_public}
                    onClick={async () => { try { await put(`/api/bookmarks/${b.id}`, { is_public: !b.is_public }); load() } catch (e) { toast.error((e as Error).message) } }}
                    className={b.is_public ? 'text-emerald-600' : 'text-rose-600'}>
                    {b.is_public ? t('enable') : t('disabled')}
                  </button>
                </td>
                <td className="whitespace-nowrap text-end text-xs">
                  <button onClick={() => openDialog('pubbookmark', b)}>{t('edit')}</button>
                  <button onClick={() => remove(`/api/bookmarks/${b.id}`)} className="ms-3 text-rose-500">{t('remove')}</button>
                </td>
              </tr>)}</tbody>
          </table></div>}
      </section>}

      {tab === 'analytics' && <section className="grid gap-4 md:grid-cols-3">
        <div className="nav-card p-5"><h2 className="nav-muted text-xs">{t('totalClicks')}</h2><p className="nav-hero-title mt-2 text-3xl font-bold">{stats?.total ?? 0}</p></div>
        <div className="nav-card p-5 md:col-span-2"><h2 className="nav-muted mb-3 text-xs">{t('countries')}</h2>
          {(Object.entries(stats?.by_country || {}) as [string, number][]).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => <div key={k} className="mb-1.5 flex items-center gap-2 text-xs">
            <span className="w-16 shrink-0">{k}</span><span className="h-2 rounded" style={{ width: `${Math.min(100, v * 4)}px`, background: 'var(--nav-brand)' }} /><span>{v}</span>
          </div>)}</div>
        <div className="nav-card p-5 md:col-span-2"><h2 className="nav-muted mb-3 text-xs">{t('topLinks')}</h2>
          {(stats?.top_bookmarks || []).slice(0, 8).map((b: any) => <div key={b.id} className="flex justify-between gap-2 text-xs"><span className="truncate">{b.title}</span><span className="nav-muted">{b.clicks}</span></div>)}</div>
        <div className="nav-card p-5"><h2 className="nav-muted mb-3 text-xs">{t('referers')}</h2>
          {(Object.entries(stats?.by_referer || {}) as [string, number][]).slice(0, 10).map(([k, v]) => <div key={k} className="flex justify-between gap-2 text-xs"><span className="truncate">{k}</span><span className="nav-muted">{v}</span></div>)}</div>
      </section>}

      {tab === 'audit' && <section className="nav-card p-5"><h2 className="mb-4 font-semibold">{t('audit')}</h2>
        {audit.length === 0 ? <p className="nav-muted py-6 text-center text-sm">{t('adminEmpty')}</p> :
          <div className="max-h-[60vh] overflow-auto text-xs"><table className="w-full"><thead className="nav-muted text-left"><tr><th className="py-1.5 font-medium">{t('colTime')}</th><th className="px-2 font-medium">{t('colActor')}</th><th className="font-medium">{t('colAction')}</th><th className="font-medium">{t('colTarget')}</th></tr></thead><tbody>{audit.map(a => <tr key={a.id} className="border-b nav-line"><td className="py-1.5 nav-muted">{new Date(a.created_at * 1000).toLocaleString()}</td><td className="px-2">{a.actor}</td><td>{a.action}</td><td className="nav-muted">{a.target}</td></tr>)}</tbody></table></div>}
      </section>}

      {tab === 'tasks' && <section className="nav-card p-5"><h2 className="mb-4 font-semibold">{t('tasks')}</h2>
        {tasks.length === 0 ? <p className="nav-muted py-6 text-center text-sm">{t('adminEmpty')}</p> :
          <ul className="divide-y nav-line">{tasks.map(x => <li key={x.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <span className="flex-1 font-medium">{x.name}</span>
            <span className={x.enabled ? 'nav-chip' : 'nav-chip nav-chip-muted'}>{x.enabled ? t('enable') : t('disabled')}</span>
            <code className="nav-muted text-xs">{x.cron}</code>
            <span className="nav-muted text-xs">{t('lastRun')}: {x.last_run_at ? new Date(x.last_run_at * 1000).toLocaleString() : t('never')}</span>
            <button className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={() => run(x.kind)}>{t('runNow')}</button>
          </li>)}</ul>}
      </section>}

      {tab === 'sso' && <>
        <section className="nav-card p-5">
          <div className="mb-1 flex flex-wrap items-center gap-3">
            <h2 className="font-semibold">{t('ssoSettings')}</h2>
            <span className={ssoLinked ? 'nav-chip' : 'nav-chip nav-chip-muted'}>{ssoLinked ? t('ssoLinked') : t('ssoNotLinked')}</span>
            {bound > 0 && <span className="nav-muted text-xs">{t('boundUsers')}: {bound}</span>}
          </div>
          <p className="nav-muted mb-5 text-xs">{t('ssoHint')} {t('ssoLinkHint')}</p>
          <Field label={t('oauthIssuer')} hint={t('oauthIssuerHint')}>
            <TextInput value={settings.oauth_issuer || ''} placeholder="https://auth.example.com"
              onChange={e => setSettings({ ...settings, oauth_issuer: e.target.value })} />
          </Field>
          <Field label={t('oauthClientId')}>
            <TextInput value={settings.oauth_client_id || ''} onChange={e => setSettings({ ...settings, oauth_client_id: e.target.value })} />
          </Field>
          <Field label={t('oauthClientSecret')} hint={t('secretKeep')}>
            <TextInput type="password" value={settings.oauth_client_secret || ''} placeholder="••••••••"
              onChange={e => setSettings({ ...settings, oauth_client_secret: e.target.value })} />
          </Field>
          <Field label={t('oauthRedirectUri')}>
            <div className="flex flex-wrap items-center gap-2">
              <TextInput value={settings.oauth_redirect_uri || ''} placeholder={callback}
                onChange={e => setSettings({ ...settings, oauth_redirect_uri: e.target.value })} />
              <button className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={() => copy(callback)}>{t('copyLink')}</button>
              <button className="nav-btn nav-btn-ghost !py-1 !text-xs"
                onClick={() => setSettings({ ...settings, oauth_redirect_uri: callback })}>{t('useCurrent')}</button>
            </div>
          </Field>
          <div className="mb-5"><Switch checked={settings.oauth_allow_signup !== false}
            onChange={v => setSettings({ ...settings, oauth_allow_signup: v })} label={t('oauthAllowSignup')} /></div>
          <div className="flex flex-wrap items-center gap-3">
            <button className="nav-btn nav-btn-primary" onClick={() => saveSSO()}>{t('save')}</button>
            {ssoLinked
              ? <button className="nav-btn nav-btn-ghost" disabled={probing} onClick={unlinkSSO}>{probing ? '…' : t('ssoUnlink')}</button>
              : <button className="nav-btn nav-btn-ghost" disabled={probing} onClick={linkSSO}>{probing ? '…' : t('ssoLink')}</button>}
            {!ssoConfigured && <span className="nav-muted text-xs">{t('ssoIncomplete')}</span>}
          </div>
          {probe && <div className={`mt-5 rounded-xl border p-4 text-xs ${probe.ok ? 'border-emerald-300/60' : 'border-rose-300/60'}`}>
            <div className="mb-2 flex flex-wrap items-center gap-2 font-semibold">
              <span className={probe.ok ? 'text-emerald-600' : 'text-rose-600'}>{probe.ok ? t('ssoLinked') : t('testFail')}</span>
              <span className="nav-muted font-normal">{t('latency')}: {probe.ms}ms</span>
            </div>
            {probe.ok ? <dl className="grid gap-1.5 sm:grid-cols-[190px_1fr]">
              {Object.entries(probe.info || {}).map(([k, v]) => <div key={k} className="contents">
                <dt className="nav-muted">{k}</dt>
                <dd className="break-all font-mono">{Array.isArray(v) ? (v as string[]).join(', ') : String(v)}</dd>
              </div>)}
            </dl> : <p className="break-all text-rose-600">{probe.error}</p>}
          </div>}
        </section>

        <section className="nav-card mt-4 p-5">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">{t('idpTitle')}</h2>
            <button className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={() => openDialog('client')}>+ {t('addClient')}</button>
          </div>
          <p className="nav-muted mb-4 text-xs">{t('idpHint')}</p>
          {provider && <dl className="mb-5 grid gap-1.5 text-xs sm:grid-cols-[190px_1fr]">
            {['issuer', 'discovery', 'authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri', 'end_session_endpoint'].map(k =>
              <div key={k} className="contents">
                <dt className="nav-muted">{k}</dt>
                <dd className="flex items-start gap-2 break-all font-mono"><span className="flex-1">{provider[k]}</span>
                  <button className="nav-muted shrink-0 underline" onClick={() => copy(String(provider[k]))}>{t('copyLink')}</button></dd>
              </div>)}
            <div className="contents"><dt className="nav-muted">signing / pkce</dt>
              <dd className="font-mono">{provider.signing} · {provider.pkce}</dd></div>
          </dl>}
          <h3 className="mb-2 text-sm font-semibold">{t('clients')}</h3>
          {clients.length === 0 ? <p className="nav-muted py-3 text-xs">{t('adminEmpty')}</p> :
            <ul className="divide-y nav-line text-sm">{clients.map(c => <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
              <code className="text-xs">{c.id}</code>
              <span className="nav-muted flex-1 truncate text-xs">{c.name || '—'} · {c.redirect_uris}</span>
              <code className="nav-muted text-xs">{c.grant_types}</code>
              <button onClick={() => remove(`/api/oidc/clients/${encodeURIComponent(c.id)}`, loadProvider)} className="text-xs text-rose-500">{t('remove')}</button>
            </li>)}</ul>}
        </section>
      </>}

      {tab === 'settings' && <section className="nav-card p-5"><h2 className="mb-4 font-semibold">{t('settings')}</h2>
        <Field label={t('siteName')}><TextInput value={settings.site_name || ''} onChange={e => setSettings({ ...settings, site_name: e.target.value })} /></Field>
        <Field label={t('issuer')}><TextInput value={settings.issuer || ''} onChange={e => setSettings({ ...settings, issuer: e.target.value })} /></Field>
        <div className="mb-4 flex flex-wrap gap-6">
          <Switch checked={!!settings.allow_register} onChange={v => setSettings({ ...settings, allow_register: v })} label={t('allowRegister')} />
          <Switch checked={!!settings.default_public} onChange={v => setSettings({ ...settings, default_public: v })} label={t('defaultPublic')} />
          <Switch checked={!!settings.masked_ip} onChange={v => setSettings({ ...settings, masked_ip: v })} label="Mask analytics IP" />
        </div>
        <Field label="Turnstile site key"><TextInput value={settings.turnstile_site_key || ''} onChange={e => setSettings({ ...settings, turnstile_site_key: e.target.value })} /></Field>
        <Field label="Turnstile secret"><TextInput type="password" value={settings.turnstile_secret || ''} onChange={e => setSettings({ ...settings, turnstile_secret: e.target.value })} /></Field>
        <div className="mt-6">
          <button className="nav-btn nav-btn-primary" onClick={saveSettings}>{t('save')}</button>
        </div>

        <div className="mt-6 rounded-xl border border-dashed p-4 nav-line">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">{t('sso')}</h3>
              <p className="nav-muted mt-1 text-xs">{t('ssoHint')}</p>
            </div>
            <button className="nav-btn nav-btn-ghost shrink-0" onClick={() => setTab('sso')}>{t('sso')} →</button>
          </div>
        </div>
      </section>}

      {tab === 'settings' && <section className="nav-card mt-4 p-5">
        <h2 className="mb-1 font-semibold">{t('planSettings')}</h2>
        <p className="nav-muted mb-4 text-xs">{t('planHint')}</p>
        <div className="overflow-x-auto"><table className="nav-table w-full text-sm">
          <thead className="nav-muted text-left text-xs"><tr>
            <th className="py-2">{t('level')}</th><th>{t('planBookmarks')}</th><th>{t('planGroups')}</th>
            <th>{t('planTokens')}</th><th>{t('planPublic')}</th>
          </tr></thead>
          <tbody>{(settings.tiers || []).filter((x: Tier) => x.level !== 'staff').map((tier: Tier) => <tr key={tier.level} className="border-t nav-line">
            <td className="py-2 font-medium"><span className="nav-chip">{tier.level}</span></td>
            {(['bookmarks', 'groups', 'tokens'] as const).map(field => <td key={field}>
              <input type="number" min={0} className="nav-input !w-24 !py-1" aria-label={`${tier.level} ${field}`}
                value={tier[field]}
                onChange={e => editTier(tier.level, { [field]: Math.max(0, Number(e.target.value) || 0) })}
                onBlur={() => saveTier(tier.level)} />
            </td>)}
            <td><button role="switch" aria-checked={tier.public_profile}
              onClick={() => { editTier(tier.level, { public_profile: !tier.public_profile }); saveTier(tier.level, { public_profile: !tier.public_profile }) }}
              className={tier.public_profile ? 'text-emerald-600' : 'text-rose-600'}>
              {tier.public_profile ? t('enable') : t('disabled')}
            </button></td>
          </tr>)}</tbody>
        </table></div>
      </section>}

      {tab === 'tokens' && <section className="nav-card p-5"><div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">{t('tokens')}</h2><button className="nav-btn nav-btn-primary" onClick={() => openDialog('token')}>+ {t('create')}</button></div>
        {tokens.length === 0 ? <p className="nav-muted py-6 text-center text-sm">{t('adminEmpty')}</p> :
          <ul className="divide-y nav-line">{tokens.map(x => <li key={x.id} className="flex flex-wrap items-center gap-3 py-2 text-sm"><span className="flex-1">{x.name}</span><code className="nav-muted text-xs">{x.scopes}</code><span className="nav-muted text-xs">{x.created_at ? new Date(x.created_at * 1000).toLocaleDateString() : ''}</span><button onClick={() => remove(`/api/tokens/${x.id}`)} className="text-xs text-rose-500">{t('remove')}</button></li>)}</ul>}
        <div className="mt-6 rounded-xl border border-dashed p-4 nav-line">
          <h3 className="text-sm font-semibold">{t('mcpTitle')}</h3>
          <p className="nav-muted mt-1 text-xs">{t('mcpHint')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={() => copy(`${location.origin}/api/mcp/webhook`)}>{t('copyLink')}</button>
            <button className="nav-btn nav-btn-ghost !py-1 !text-xs" onClick={async () => { try { const p = await api<any>('/api/ai/prompt'); await navigator.clipboard.writeText(p.system_prompt || JSON.stringify(p)); toast.info(t('copied')) } catch (e) { toast.error((e as Error).message) } }}>{t('copy')} AI Prompt</button>
          </div>
        </div>
      </section>}

      {tab === 'io' && <section className="nav-card p-5"><h2 className="mb-4 font-semibold">{t('importExport')}</h2>
        <div className="mb-6 flex flex-wrap gap-3">
          <a className="nav-btn nav-btn-ghost" href="/api/admin/export?format=json">{t('export')} JSON</a>
          <a className="nav-btn nav-btn-ghost" href="/api/admin/export?format=html">{t('export')} HTML</a>
        </div>
        <Field label={t('importFile')} hint="支持浏览器导出的 Netscape HTML 或 Nav JSON">
          <input type="file" accept=".html,.json,text/html,application/json" onChange={e => setFile(e.target.files?.[0] || null)}
            className="nav-input cursor-pointer file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-black/5 file:px-3 file:py-1.5 file:text-xs file:font-medium dark:file:bg-white/10" />
        </Field>
        <button className="nav-btn nav-btn-primary self-start" onClick={upload}>{t('importFile')}</button>
      </section>}

      <Dialog open={!!dialog} onClose={() => setDialog(null)}
        title={dialog === 'mount' ? t('mountTitlePublic') : dialog === 'pubgroup' ? (editing ? t('edit') : t('publicNavAddGroup')) : dialog === 'pubbookmark' ? (editing ? t('publicNavEdit') : t('publicNavAdd')) : `${editing ? t('edit') : t('create')} · ${dialog === 'user' ? t('users') : dialog === 'group' ? t('groups') : dialog === 'client' ? t('clients') : t('tokens')}`}
        footer={<><button className="nav-btn nav-btn-ghost" onClick={() => setDialog(null)}>{t('cancel')}</button><button className="nav-btn nav-btn-primary" onClick={submit}>{t('save')}</button></>}>
        {dialog === 'user' && <>
          <Field label={t('username')}><TextInput value={editing ? editing.username : (form.username || '')} onChange={e => setForm({ ...form, username: e.target.value })} disabled={!!editing} /></Field>
          <Field label={t('email')}><TextInput value={form.email || ''} onChange={e => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label={editing ? t('changePwd') : t('password')} hint={editing ? t('passwordKeep') : undefined}>
            <TextInput type="password" value={form.password || ''} autoComplete="new-password" onChange={e => setForm({ ...form, password: e.target.value })} />
          </Field>
          <Field label={t('role')}><select className="nav-select" value={form.role || 'user'} disabled={editing && editing.role === 'owner'}
            onChange={e => setForm({ ...form, role: e.target.value })}><option value="user">user</option><option value="admin">admin</option><option value="owner">owner</option></select></Field>
          <Field label={t('level')}><select className="nav-select" value={form.level || 'free'} onChange={e => setForm({ ...form, level: e.target.value })}>
            {(tiers.filter(x => x.level !== 'staff').length ? tiers.filter(x => x.level !== 'staff') : [{ level: 'free' }, { level: 'pro' }, { level: 'enterprise' }]).map(x =>
              <option key={x.level} value={x.level}>{x.level}</option>)}</select></Field>
          {editing && <div className="mb-4 flex flex-wrap gap-6">
            <Switch checked={form.status === 'active'} onChange={v => setForm({ ...form, status: v ? 'active' : 'disabled' })} label={t('enable')} />
            {editing.id === meID && <span className="nav-muted self-center text-xs">{t('selfAccount')}</span>}
          </div>}
          {editing && <p className="nav-muted text-xs">{t('delUserWarn')}</p>}
        </>}
        {dialog === 'group' && <>
          <Field label={t('title')} hint={form.source_group_id ? t('mountAliasHint') : undefined}>
            <TextInput value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Icon"><TextInput value={form.icon || ''} onChange={e => setForm({ ...form, icon: e.target.value })} /></Field>
          <Field label={t('parentGroup')}>
            <select className="nav-select" value={form.parent_id || 0} onChange={e => setForm({ ...form, parent_id: Number(e.target.value) })}>
              <option value={0}>{t('mountRoot')}</option>
              {groups.filter(g => g.user_id === (form.user_id || 0) && g.id !== editing?.id).map(g => (
                <option key={g.id} value={g.id}>{g.parent_id ? `⤷ ${g.name}` : g.name}</option>
              ))}
            </select>
          </Field>
          <Field label={t('sourceGroup')} hint={t('mountHintPublic')}>
            <select className="nav-select" value={form.source_group_id || 0} onChange={e => setForm({ ...form, source_group_id: Number(e.target.value) })}>
              <option value={0}>{t('noSourceGroup')}</option>
              {[...groups.filter(g => g.user_id === 0), ...allUserGroups]
                .filter(g => g.id !== editing?.id)
                .map(g => (
                  <option key={g.id} value={g.id}>
                    {g.user_id === 0 ? `[${t('publicNav')}] ` : `[${t('myGroups')} #${g.user_id}] `}{g.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Owner (0 = public)"><TextInput type="number" value={form.user_id || 0} onChange={e => setForm({ ...form, user_id: Number(e.target.value), parent_id: 0 })} /></Field>
        </>}
        {dialog === 'pubgroup' && <>
          <Field label={t('title')}><TextInput value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Icon"><TextInput value={form.icon || ''} onChange={e => setForm({ ...form, icon: e.target.value })} /></Field>
          <Field label={t('parentGroup')}>
            <select className="nav-select" value={form.parent_id || 0} onChange={e => setForm({ ...form, parent_id: Number(e.target.value) })}>
              <option value={0}>{t('mountRoot')}</option>
              {groups.filter(g => !g.user_id).map(g => (
                <option key={g.id} value={g.id}>{g.parent_id ? `⤷ ${g.name}` : g.name}</option>
              ))}
            </select>
          </Field>
          <p className="nav-muted text-xs">{t('publicScopeNote')}</p>
        </>}
        {dialog === 'pubbookmark' && <>
          <Field label={t('url')} hint="https://…"><TextInput value={form.url || ''} placeholder="https://example.com" onChange={e => setForm({ ...form, url: e.target.value })} disabled={!!editing && !!editing.linked} /></Field>
          <Field label={t('title')}><TextInput value={form.title || ''} onChange={e => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label={t('description')}><TextInput value={form.description || ''} onChange={e => setForm({ ...form, description: e.target.value })} /></Field>
          <Field label="Icon URL" hint="留空自动抓取站点图标"><TextInput value={form.icon_url || ''} onChange={e => setForm({ ...form, icon_url: e.target.value })} /></Field>
          <Field label={t('groups')}>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border p-2 nav-line">
              {groups.filter(g => !g.user_id).length === 0 && <p className="nav-muted text-xs">{t('adminEmpty')}</p>}
              {groups.filter(g => !g.user_id).map(g => (
                <label key={g.id} className="flex cursor-pointer items-center gap-2 text-xs">
                  <input type="checkbox" checked={(form.group_ids || []).includes(g.id)}
                    onChange={e => setForm({ ...form, group_ids: e.target.checked ? [...(form.group_ids || []), g.id] : (form.group_ids || []).filter((x: number) => x !== g.id) })} />
                  <span>{g.parent_id ? `⤷ ` : ''}{g.name}</span>
                </label>
              ))}
            </div>
          </Field>
          <Switch checked={!!form.is_public} onChange={v => setForm({ ...form, is_public: v })} label={t('visibility')} />
        </>}
        {dialog === 'mount' && <>
          <p className="nav-muted mb-4 text-xs leading-relaxed">{t('mountHintPublic')}</p>
          <Field label={t('selectPersonalGroup')}>
            <select className="nav-select" value={form.source_group_id || 0} onChange={e => setForm({ ...form, source_group_id: Number(e.target.value) })}>
              {allUserGroups.map(g => (
                <option key={g.id} value={g.id}>
                  {g.name} ({users.find(u => u.id === g.user_id)?.username ? `@${users.find(u => u.id === g.user_id)!.username}` : `#${g.user_id}`})
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('mountTargetParent')}>
            <select className="nav-select" value={form.parent_id || 0} onChange={e => setForm({ ...form, parent_id: Number(e.target.value) })}>
              <option value={0}>{t('mountRoot')}</option>
              {groups.filter(g => g.user_id === 0).map(g => (
                <option key={g.id} value={g.id}>{g.parent_id ? `⤷ ${g.name}` : g.name}</option>
              ))}
            </select>
          </Field>
          <Field label={t('mountAlias')} hint={t('mountAliasHint')}>
            <TextInput value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} />
          </Field>
        </>}
        {dialog === 'token' && <>
          <Field label={t('title')}><TextInput value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label={t('tokenScope')} hint={t('tokenScopeHint')}>
            <div className="flex flex-wrap gap-4 text-xs">
              {['read', 'write'].map(s => (
                <label key={s} className="flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={(form.scopes || []).includes(s)}
                    onChange={e => setForm({ ...form, scopes: e.target.checked ? [...(form.scopes || []), s] : (form.scopes || []).filter((x: string) => x !== s) })} />
                  {s}
                </label>
              ))}
            </div>
          </Field>
        </>}
        {dialog === 'client' && <>
          <Field label={t('clientId')}><TextInput value={form.id || ''} placeholder="agent-local" onChange={e => setForm({ ...form, id: e.target.value })} /></Field>
          <Field label={t('clientName')}><TextInput value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label={t('oauthRedirectUri')} hint="JSON 数组"><TextInput value={form.redirect_uris || ''} onChange={e => setForm({ ...form, redirect_uris: e.target.value })} /></Field>
        </>}
      </Dialog>
    </div>
  )
}
