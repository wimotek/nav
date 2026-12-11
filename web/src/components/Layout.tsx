import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, post, type User } from '../api'
import { useI18n, type Locale } from '../i18n'
import { useToast } from './Toast'
import { Select } from './Field'
import { PreferencesDialog } from './Preferences'

type Theme = 'light' | 'dark' | 'system'

const ICON_SUN = <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>
const ICON_MOON = <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
const ICON_AUTO = <><circle cx="12" cy="12" r="9" /><path d="M12 3v18a9 9 0 0 0 0-18Z" fill="currentColor" stroke="none" /></>
const ICON_USER = <><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>
const ICON_SLIDERS = <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>
const ICON_SHIELD = <path d="M12 3 4 6v5c0 4.5 3.2 8 8 10 4.8-2 8-5.5 8-10V6Z" />
const ICON_LOGOUT = <><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" /><path d="m15 8 4 4-4 4M9 12h10" /></>
const ICON_CHEVRON = <path d="m6 9 6 6 6-6" />

function Svg({ children, className = 'h-4 w-4' }: { children: ReactNode; className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>{children}</svg>
}

export function applyTheme(theme: Theme) {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
}

export function Layout({ user, siteName, children, onReload, onNavigate }: {
  user?: User | null
  siteName: string
  children: ReactNode
  onReload?: () => void
  onNavigate?: (to: string) => void
}) {
  const { t, locale, setLocale } = useI18n()
  const toast = useToast()
  const [theme, setTheme] = useState<Theme>((localStorage.getItem('nav.theme') as Theme) || 'system')
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    applyTheme(theme)
    localStorage.setItem('nav.theme', theme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = () => theme === 'system' && applyTheme(theme)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [theme])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const cycleTheme = () => {
    const next: Theme = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system'
    setTheme(next)
    toast.info(next === 'system' ? t('system') : next === 'light' ? t('light') : t('dark'))
  }
  const changeLocale = (l: Locale) => {
    setLocale(l)
    localStorage.setItem('nav.locale', l)
    document.documentElement.lang = l
  }
  const logout = async () => {
    try {
      await post('/api/auth/logout')
      location.href = '/'
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  // Internal links stay in the SPA when a router callback is supplied; without
  // one they degrade to ordinary full-page navigation.
  const nav = (to: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate) return
    e.preventDefault()
    onNavigate(to)
    setMenuOpen(false)
  }

  return (
    <div className="min-h-screen">
      <header className="nav-header sticky top-0 z-40 border-b nav-line">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-3 px-4 py-2.5 sm:px-6">
          <a href="/" onClick={nav('/')} className="flex items-center gap-2.5 text-base font-bold tracking-tight">
            <span className="nav-brand-mark">N</span>
            <span>{siteName}</span>
            <span className="nav-chip nav-chip-muted hidden sm:inline-flex">NAV</span>
          </a>
          <div className="ms-auto flex items-center gap-1.5">
            <button type="button" onClick={cycleTheme} title={t('theme')} aria-label={t('theme')}
              className="nav-btn nav-btn-ghost !px-2.5 !py-1.5">
              <Svg>{theme === 'dark' ? ICON_MOON : theme === 'light' ? ICON_SUN : ICON_AUTO}</Svg>
            </button>
            <Select value={locale} onChange={e => changeLocale(e.target.value as Locale)}
              className="!w-auto !min-w-[104px] !px-2 !py-1.5 !text-xs" aria-label={t('language')}>
              <option value="zh-CN">简体中文</option>
              <option value="en-US">English</option>
              <option value="ja-JP">日本語</option>
            </Select>
            {user ? (
              <div className="relative" ref={menuRef}>
                <button type="button" onClick={() => setMenuOpen(v => !v)} aria-expanded={menuOpen} aria-haspopup="menu"
                  className="nav-btn nav-btn-ghost !gap-2 !px-2 !py-1.5">
                  <span className="nav-avatar">{user.username.slice(0, 1).toUpperCase()}</span>
                  <span className="hidden text-xs font-semibold sm:inline">@{user.username}</span>
                  <Svg className="nav-muted h-3.5 w-3.5">{ICON_CHEVRON}</Svg>
                </button>
                {menuOpen && (
                  <div className="nav-menu" role="menu">
                    <div className="nav-muted px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider">{t('account')}</div>
                    <a href={`/${user.username}`} onClick={nav(`/${user.username}`)} role="menuitem">
                      <Svg>{ICON_USER}</Svg>{t('myProfile')}
                    </a>
                    <button type="button" role="menuitem" onClick={() => { setPrefsOpen(true); setMenuOpen(false) }}>
                      <Svg>{ICON_SLIDERS}</Svg>{t('preferences')}
                    </button>
                    {user.role !== 'user' && <a href="/admin" onClick={nav('/admin')} role="menuitem">
                      <Svg>{ICON_SHIELD}</Svg>{t('admin')}
                    </a>}
                    <div className="nav-menu-sep" />
                    <button type="button" role="menuitem" onClick={logout}>
                      <Svg>{ICON_LOGOUT}</Svg>{t('logout')}
                    </button>
                  </div>
                )}
              </div>
            ) : <a className="nav-btn nav-btn-primary !px-3 !py-1.5" href="/login">{t('login')}</a>}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1600px] px-4 pb-16 pt-7 sm:px-6">{children}</main>
      <footer className="border-t nav-line">
        <div className="nav-muted mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-6 text-xs sm:px-6">
          <span>© {new Date().getFullYear()} {siteName} · {t('tagline')}</span>
          <span className="flex items-center gap-4">
            <a href="/" onClick={nav('/')} className="hover:underline">{t('home')}</a>
            {user && <a href={`/${user.username}`} onClick={nav(`/${user.username}`)} className="hover:underline">@{user.username}</a>}
          </span>
        </div>
      </footer>
      {user && <PreferencesDialog open={prefsOpen} user={user}
        onClose={() => setPrefsOpen(false)} onSaved={() => onReload?.()} />}
    </div>
  )
}

export async function fetchMe(): Promise<User | null> {
  try {
    const data = await api<{ user: User }>('/api/me')
    return data.user
  } catch {
    return null
  }
}
