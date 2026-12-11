import { useCallback, useEffect, useState } from 'react'
import { api, type User } from './api'
import { I18nContext, detectLocale, type Locale } from './i18n'
import { Layout } from './components/Layout'
import { ToastProvider } from './components/Toast'
import { Setup, setupStatus } from './pages/Setup'
import { Login } from './pages/Login'
import { Home, type Bootstrap } from './pages/Home'
import { Profile } from './pages/Profile'
import { Admin } from './pages/Admin'

function HomeSkeleton() {
  return (
    <div className="nav-fade">
      <div className="nav-skeleton mb-3 h-9 w-56" />
      <div className="nav-skeleton mb-2 h-4 w-72 max-w-full" />
      <div className="nav-skeleton mb-7 h-16 w-full" />
      <div className="nav-skeleton mb-4 h-6 w-40" />
      <div className="nav-skeleton-grid">
        {Array.from({ length: 12 }, (_, i) => <div key={i} className="nav-skeleton h-[74px]" />)}
      </div>
    </div>
  )
}

export default function App() {
  const [locale, setLocaleState] = useState<Locale>(detectLocale())
  const [installed, setInstalled] = useState<boolean | null>(null)
  const [data, setData] = useState<Bootstrap | null>(null)
  const [path, setPath] = useState(location.pathname)

  const setLocale = (l: Locale) => {
    setLocaleState(l)
    localStorage.setItem('nav.locale', l)
    document.documentElement.lang = l
  }

  const reload = useCallback(async () => {
    try { setData(await api<Bootstrap>('/api/bootstrap')) } catch { setData(null) }
  }, [])

  useEffect(() => { document.documentElement.lang = locale }, [locale])
  useEffect(() => { document.title = data?.settings?.site_name || 'Nav' }, [data])

  // Setup status and history only need wiring once; a locale change must not
  // trigger another bootstrap round-trip.
  useEffect(() => {
    setupStatus().then(s => setInstalled(s.installed)).catch(() => setInstalled(true))
    const onPop = () => setPath(location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => { if (installed) reload() }, [installed, reload])

  const navigate = (to: string) => {
    history.pushState({}, '', to)
    setPath(to)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (installed === null) return (
    <div className="grid min-h-screen place-items-center">
      <div className="flex flex-col items-center gap-4">
        <span className="nav-brand-mark !h-11 !w-11 !text-lg">N</span>
        <div className="nav-skeleton h-2 w-28" />
      </div>
    </div>
  )
  if (!installed) return <I18nContext.Provider value={{ locale, setLocale }}><ToastProvider><Setup onDone={() => location.reload()} /></ToastProvider></I18nContext.Provider>

  const user = (data?.user || null) as User | null
  const siteName = data?.settings?.site_name || 'Nav'
  let page: React.ReactNode
  if (!data) page = <HomeSkeleton />
  else if (path === '/login') page = <Login onDone={u => { reload(); navigate('/') }} />
  else if (path.startsWith('/admin')) page = user?.role !== 'user' ? <Admin /> : <Login onDone={() => { reload(); navigate('/admin') }} />
  else if (path.length > 1 && !path.startsWith('/icon') && !path.startsWith('/go')) page = <Profile username={decodeURIComponent(path.slice(1))} />
  else page = <Home data={data} user={user} onReload={reload} />

  return (
    <I18nContext.Provider value={{ locale, setLocale }}>
      <ToastProvider>
        <Layout user={user} siteName={siteName} onReload={reload} onNavigate={navigate}>
          {page}
        </Layout>
      </ToastProvider>
    </I18nContext.Provider>
  )
}
