import { useEffect, useState } from 'react'
import { api, goURL, iconURL, type Bookmark, type Group, type LayoutItem } from '../api'
import { useI18n } from '../i18n'
import { CanvasBoard } from '../components/CanvasBoard'
import { Card } from './Home'
import { useToast } from '../components/Toast'

export function Profile({ username }: { username: string }) {
  const { t } = useI18n()
  const toast = useToast()
  const [data, setData] = useState<{ user: any; bookmarks: Bookmark[]; groups: Group[]; layout?: LayoutItem[]; scope: { full: boolean } } | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    api(`/api/u/${encodeURIComponent(username)}`).then(setData).catch(e => toast.error(e.message))
  }, [username])

  if (!data) return (
    <div className="nav-fade">
      <div className="nav-skeleton mb-3 h-9 w-52" />
      <div className="nav-skeleton mb-7 h-16 w-full" />
      <div className="nav-skeleton-grid">{Array.from({ length: 8 }, (_, i) => <div key={i} className="nav-skeleton h-[74px]" />)}</div>
    </div>
  )

  const items = data.bookmarks.filter(b => (b.title + b.description + b.url).toLowerCase().includes(query.toLowerCase()))
  const passiveCard = (b: Bookmark) => <Card key={b.id} b={b} editable={false} />
  const tree = (parent: number, prefix = ''): React.ReactNode => data.groups.filter(g => g.parent_id === parent).map(g => {
    const groupItems = items.filter(b => b.group_ids?.includes(g.id))
    const children = tree(g.id, prefix + g.id)
    if (!groupItems.length && !children) return null
    return <section key={g.id} className="mb-7">
      <h2 className="nav-section-title mb-3">{g.icon} {g.name} <span className="nav-chip nav-chip-muted">{groupItems.length}</span></h2>
      <div className="card-grid">{groupItems.map(passiveCard)}</div>
      {children}
    </section>
  })
  const ungrouped = items.filter(b => !b.group_ids?.length)
  const canvas = data.user.template === 'canvas'
  const renderCard = (b: Bookmark) => (
    <a href={goURL(b.canonical_id ?? b.id)} target="_blank" rel="noopener noreferrer" className="nav-card flex h-full items-stretch">
      <span className="nav-card-link">
        <span className="nav-icon-box">
          <img src={iconURL(b.canonical_id ?? b.id)} alt="" loading="lazy" decoding="async"
            onError={e => { (e.currentTarget as HTMLImageElement).src = '/icon-fallback.svg' }} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{b.title}</span>
          <span className="nav-muted block truncate text-xs">{b.description || b.url}</span>
        </span>
      </span>
    </a>
  )

  return (
    <div className={`${canvas ? 'tpl-canvas' : 'tpl-grid'} nav-fade`}>
      <div className="mb-7 flex flex-wrap items-center gap-4">
        <span className="nav-avatar !h-12 !w-12 !rounded-2xl !text-lg">{username.slice(0, 1).toUpperCase()}</span>
        <div className="min-w-0">
          <h1 className="nav-hero-title text-2xl font-bold">@{data.user.username}</h1>
          <p className="nav-muted mt-1 text-sm">{data.scope.full ? t('myNav') : t('publicNav')} · {items.length} {t('statsLinks')}</p>
        </div>
      </div>
      <div className="nav-search mb-6">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="nav-muted h-5 w-5 shrink-0">
          <circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" />
        </svg>
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('search')} aria-label={t('search')} />
        {query && <button type="button" className="nav-icon-btn" title={t('clear')} aria-label={t('clear')} onClick={() => setQuery('')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="h-3.5 w-3.5"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>}
      </div>
      {items.length === 0
        ? <div className="nav-empty">
            <span className="nav-empty-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="h-7 w-7"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 9h18M8 14h8" /></svg>
            </span>
            <h3 className="mt-4 text-base font-semibold">{t('noResults')}</h3>
            <p className="nav-muted mt-1 text-sm">{t('emptySearch')}</p>
          </div>
        : canvas
          ? <CanvasBoard bookmarks={items} layout={data.layout || []} editable={false} renderCard={renderCard} onSave={async () => {}} />
          : <>
              {tree(0)}
              {ungrouped.length > 0 && <>
                <h3 className="nav-section-title mb-3">{t('all')}</h3>
                <div className="card-grid">{ungrouped.map(passiveCard)}</div>
              </>}
            </>}
    </div>
  )
}
