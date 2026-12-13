import React, { useCallback, useEffect, useState } from 'react';
import { Globe, LogIn, LogOut, Moon, Sun } from 'lucide-react';
import { AdminConsoleView } from './components/AdminConsoleView';
import { AuthModal } from './components/AuthModal';
import { ImportExportView } from './components/ImportExportView';
import { PortalWorkspace } from './components/PortalWorkspace';
import { PublicProfileView } from './components/PublicProfileView';
import { SetupWizardView } from './components/SetupWizardView';
import { ToastProvider, useToast } from './components/ToastProvider';
import { t } from './i18n/translations';
import { apiRequest, setAuthToken } from './lib/api';
import type {
  HomepageTemplate,
  Locale,
  PublicUser,
  ResolvedBookmark,
  ResolvedGroup,
  ScopeType,
  SiteInfo,
} from './types/nav';

type AppPage = 'portal' | 'profile' | 'tools' | 'admin' | 'setup';

function parseInitialRoute(): { page: AppPage; profileUser: string } {
  const cleanPath = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!cleanPath || cleanPath === 'index.html') return { page: 'portal', profileUser: '' };
  if (cleanPath === 'admin') return { page: 'admin', profileUser: '' };
  if (cleanPath === 'tools') return { page: 'tools', profileUser: '' };
  if (cleanPath === 'setup') return { page: 'setup', profileUser: '' };
  return { page: 'profile', profileUser: decodeURIComponent(cleanPath) };
}

function PureProductionShell() {
  const toast = useToast();
  const initialRoute = parseInitialRoute();

  const [page, setPage] = useState<AppPage>(initialRoute.page);
  const [profileUsername, setProfileUsername] = useState<string>(initialRoute.profileUser);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [site, setSite] = useState<SiteInfo | null>(null);

  const [siteGroups, setSiteGroups] = useState<ResolvedGroup[]>([]);
  const [siteBookmarks, setSiteBookmarks] = useState<ResolvedBookmark[]>([]);
  const [mineGroups, setMineGroups] = useState<ResolvedGroup[]>([]);
  const [mineBookmarks, setMineBookmarks] = useState<ResolvedBookmark[]>([]);

  const [scope, setScope] = useState<ScopeType>('site');
  const [template, setTemplate] = useState<HomepageTemplate>('command');
  const [searchIncludeSite, setSearchIncludeSite] = useState(true);
  const [dark, setDark] = useState<boolean>(() => localStorage.getItem('nav_theme') === 'dark');
  const [locale, setLocale] = useState<Locale>(() => {
    const saved = localStorage.getItem('nav_locale');
    return saved === 'en-US' || saved === 'ja-JP' ? saved : 'zh-CN';
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('nav_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem('nav_locale', locale);
  }, [locale]);

  const navigateTo = useCallback((nextPage: AppPage, username = '') => {
    setPage(nextPage);
    setProfileUsername(username);
    const nextPath =
      nextPage === 'portal'
        ? '/'
        : nextPage === 'profile'
          ? `/${encodeURIComponent(username)}`
          : `/${nextPage}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
  }, []);

  const refreshNavData = useCallback(async () => {
    const navRes = await apiRequest<{
      site: { groups: ResolvedGroup[]; bookmarks: ResolvedBookmark[] };
      mine: { groups: ResolvedGroup[]; bookmarks: ResolvedBookmark[] };
    }>('/api/nav');
    setSiteGroups(navRes.site.groups);
    setSiteBookmarks(navRes.site.bookmarks);
    setMineGroups(navRes.mine.groups);
    setMineBookmarks(navRes.mine.bookmarks);
  }, []);

  const bootstrap = useCallback(async () => {
    try {
      const meRes = await apiRequest<{ user: PublicUser | null; site: SiteInfo }>('/api/me');
      setUser(meRes.user);
      setSite(meRes.site);
      if (!meRes.site.initialized) setPage('setup');
      if (meRes.user) {
        setScope(meRes.user.default_scope);
        setTemplate(meRes.user.homepage_template);
        setSearchIncludeSite(meRes.user.search_include_site);
      }
      await refreshNavData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load portal data');
    }
  }, [refreshNavData, toast]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleAuthenticated = async (authedUser: PublicUser) => {
    setUser(authedUser);
    setScope(authedUser.default_scope);
    setTemplate(authedUser.homepage_template);
    setSearchIncludeSite(authedUser.search_include_site);
    await refreshNavData();
    if (page === 'setup') navigateTo('portal');
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setScope('site');
    if (page === 'admin') navigateTo('portal');
    await refreshNavData();
    toast.info('已安全退出登录');
  };

  const cycleLocale = () => {
    const order: Locale[] = ['zh-CN', 'en-US', 'ja-JP'];
    setLocale(order[(order.indexOf(locale) + 1) % order.length]);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => navigateTo('portal')}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            {site?.site_name || 'nav'}
          </button>

          <nav aria-label="Main Navigation" className="hidden md:flex items-center gap-6 text-sm font-medium">
            <button type="button" onClick={() => navigateTo('portal')} className="whitespace-nowrap shrink-0 hover:text-blue-600">
              {t(locale, 'navHome')}
            </button>
            <button type="button" onClick={() => navigateTo('profile', user?.username || 'owner')} className="whitespace-nowrap shrink-0 hover:text-blue-600">
              {t(locale, 'navPublicProfile')}
            </button>
            <button type="button" onClick={() => navigateTo('tools')} className="whitespace-nowrap shrink-0 hover:text-blue-600">
              {t(locale, 'navTools')}
            </button>
            <button
              type="button"
              onClick={() => (user ? navigateTo('admin') : setAuthModalOpen(true))}
              className="whitespace-nowrap shrink-0 hover:text-blue-600"
            >
              {t(locale, 'navAdmin')}
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button type="button" onClick={cycleLocale} aria-label="Switch language" className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-mono">
              <Globe className="w-3.5 h-3.5" />
              {locale.split('-')[0].toUpperCase()}
            </button>
            <button type="button" onClick={() => setDark((d) => !d)} aria-label="Toggle theme" className="p-2 rounded-lg">
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            {user ? (
              <button type="button" onClick={handleLogout} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 whitespace-nowrap shrink-0">
                <LogOut className="w-3.5 h-3.5" />
                {t(locale, 'signOut')}
              </button>
            ) : (
              <button type="button" onClick={() => setAuthModalOpen(true)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-blue-600 text-white whitespace-nowrap shrink-0">
                <LogIn className="w-3.5 h-3.5" />
                {t(locale, 'signIn')}
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="flex-1">
        {page === 'setup' && (
          <SetupWizardView
            isAlreadyInitialized={Boolean(site?.initialized)}
            onCompleted={async (ownerUser) => {
              await handleAuthenticated(ownerUser);
              await bootstrap();
              navigateTo('portal');
            }}
          />
        )}
        {page === 'portal' && (
          <PortalWorkspace
            user={user}
            locale={locale}
            siteGroups={siteGroups}
            siteBookmarks={siteBookmarks}
            mineGroups={mineGroups}
            mineBookmarks={mineBookmarks}
            scope={scope}
            template={template}
            searchIncludeSite={searchIncludeSite}
            onChangeScope={setScope}
            onChangeTemplate={setTemplate}
            onToggleSearchIncludeSite={setSearchIncludeSite}
            onRefresh={refreshNavData}
            onOpenAuth={() => setAuthModalOpen(true)}
            onVisitProfile={(uname) => navigateTo('profile', uname)}
          />
        )}
        {page === 'profile' && (
          <PublicProfileView
            username={profileUsername || 'owner'}
            viewer={user}
            locale={locale}
            onBack={() => navigateTo('portal')}
            onRefreshGlobal={refreshNavData}
          />
        )}
        {page === 'tools' && (
          <ImportExportView
            user={user}
            siteGroups={siteGroups}
            mineGroups={mineGroups}
            onRefresh={refreshNavData}
            onRequireAuth={() => setAuthModalOpen(true)}
          />
        )}
        {page === 'admin' && user && (
          <AdminConsoleView user={user} locale={locale} onUserUpdated={setUser} onRefreshNav={refreshNavData} />
        )}
      </div>

      <AuthModal open={authModalOpen} site={site} onClose={() => setAuthModalOpen(false)} onAuthenticated={handleAuthenticated} />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <PureProductionShell />
    </ToastProvider>
  );
}
