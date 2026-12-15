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

function normalizeTemplate(raw?: string | null): HomepageTemplate {
  if (raw === 'command' || raw === 'bento' || raw === 'directory' || raw === 'compact' || raw === 'desktop') {
    return raw;
  }
  return 'desktop';
}

function parseInitialRoute(): { page: AppPage; profileUser: string; queryDomain: string | null } {
  const params = new URLSearchParams(window.location.search);
  const queryDomain = params.get('domain')?.trim() || null;
  if (params.get('setup') === '1') {
    return { page: 'setup', profileUser: '', queryDomain: null };
  }
  if (queryDomain) {
    return { page: 'profile', profileUser: '', queryDomain };
  }
  const cleanPath = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!cleanPath || cleanPath === 'index.html') return { page: 'portal', profileUser: '', queryDomain: null };
  if (cleanPath === 'admin') return { page: 'admin', profileUser: '', queryDomain: null };
  if (cleanPath === 'tools') return { page: 'tools', profileUser: '', queryDomain: null };
  if (cleanPath === 'setup') return { page: 'setup', profileUser: '', queryDomain: null };
  return { page: 'profile', profileUser: decodeURIComponent(cleanPath), queryDomain: null };
}

function NavAppShell() {
  const toast = useToast();
  const initialRoute = parseInitialRoute();

  const [page, setPage] = useState<AppPage>(initialRoute.page);
  const [profileUsername, setProfileUsername] = useState<string>(initialRoute.profileUser);
  const [activeCustomDomain, setActiveCustomDomain] = useState<string | null>(initialRoute.queryDomain);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [site, setSite] = useState<SiteInfo | null>(null);

  const [siteGroups, setSiteGroups] = useState<ResolvedGroup[]>([]);
  const [siteBookmarks, setSiteBookmarks] = useState<ResolvedBookmark[]>([]);
  const [mineGroups, setMineGroups] = useState<ResolvedGroup[]>([]);
  const [mineBookmarks, setMineBookmarks] = useState<ResolvedBookmark[]>([]);

  const [scope, setScope] = useState<ScopeType>('site');
  const [template, setTemplate] = useState<HomepageTemplate>('desktop');
  // Personal Desktop hides the top bar by default; users can expand it via "显示顶栏"
  const [immersiveMode, setImmersiveMode] = useState(true);
  const [searchIncludeSite, setSearchIncludeSite] = useState(true);

  // Default to dark theme unless user explicitly chose light
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('nav_theme') !== 'light';
    } catch {
      return true;
    }
  });
  const [locale, setLocale] = useState<Locale>(() => {
    try {
      const saved = localStorage.getItem('nav_locale');
      if (saved === 'en-US' || saved === 'ja-JP' || saved === 'zh-CN') return saved;
    } catch {
      // ignore
    }
    return 'zh-CN';
  });

  const [authModalOpen, setAuthModalOpen] = useState(false);

  // Sync Tailwind v4 .dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('nav_theme', dark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [dark]);

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      localStorage.setItem('nav_locale', locale);
    } catch {
      // ignore
    }
  }, [locale]);

  const navigateTo = useCallback((nextPage: AppPage, username = '') => {
    setPage(nextPage);
    setProfileUsername(username);
    setActiveCustomDomain(null);
    if (nextPage === 'portal') {
      setImmersiveMode(true);
    }
    const nextPath =
      nextPage === 'portal'
        ? '/'
        : nextPage === 'profile'
          ? `/${encodeURIComponent(username)}`
          : `/${nextPage}`;
    if (window.location.pathname !== nextPath || window.location.search) {
      window.history.pushState({}, '', nextPath);
    }
  }, []);

  const visitCustomDomain = useCallback((domain: string) => {
    const clean = domain.trim().toLowerCase();
    if (!clean) return;
    setActiveCustomDomain(clean);
    setProfileUsername('');
    setPage('profile');
    const nextUrl = `/?domain=${encodeURIComponent(clean)}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseInitialRoute();
      setPage(parsed.page);
      setProfileUsername(parsed.profileUser);
      setActiveCustomDomain(parsed.queryDomain);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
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
      if (!meRes.site.initialized) {
        setPage('setup');
      }
      if (meRes.user) {
        setScope(meRes.user.default_scope);
        setTemplate(normalizeTemplate(meRes.user.homepage_template));
        setSearchIncludeSite(meRes.user.search_include_site);
      }

      // Check real Host header custom domain routing when landing on root without explicit ?domain=
      const parsed = parseInitialRoute();
      if (!parsed.queryDomain && parsed.page === 'portal' && meRes.site.initialized) {
        try {
          const domRes = await apiRequest<{ matched: boolean; domain?: string }>('/api/domain/resolve');
          if (domRes.matched && domRes.domain) {
            setActiveCustomDomain(domRes.domain);
            setPage('profile');
          }
        } catch {
          // Ignore non-custom host
        }
      }

      await refreshNavData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '初始化数据加载失败');
    }
  }, [refreshNavData, toast]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleAuthenticated = async (authedUser: PublicUser) => {
    setUser(authedUser);
    setScope(authedUser.default_scope);
    const nextTpl = normalizeTemplate(authedUser.homepage_template);
    setTemplate(nextTpl);
    if (nextTpl === 'desktop') {
      setImmersiveMode(true);
    }
    setSearchIncludeSite(authedUser.search_include_site);
    try {
      await refreshNavData();
    } catch {
      // Non-fatal: keep login completion responsive
    }
    // Stay on custom domain page if viewing one (it will auto-upgrade to full personal collection for the owner!)
    if (page === 'setup') {
      navigateTo('portal');
    } else if (!activeCustomDomain && page !== 'admin' && page !== 'tools' && page !== 'profile') {
      navigateTo('portal');
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setUser(null);
    setScope('site');
    setImmersiveMode(true);
    if (page === 'admin') navigateTo('portal');
    await refreshNavData();
    toast.info('已安全退出登录');
  };

  const handleToggleTheme = () => {
    const nextDark = !dark;
    setDark(nextDark);
    if (user) {
      void apiRequest<{ user: PublicUser }>('/api/me', {
        method: 'PUT',
        body: { theme: nextDark ? 'dark' : 'light' },
      })
        .then((res) => setUser(res.user))
        .catch(() => {
          // ignore
        });
    }
  };

  const handleApplyThemePref = (themeMode: 'light' | 'dark' | 'system') => {
    if (themeMode === 'light') {
      setDark(false);
    } else if (themeMode === 'dark') {
      setDark(true);
    } else {
      const prefersDark =
        typeof window !== 'undefined' && window.matchMedia
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
          : true;
      setDark(prefersDark);
    }
  };

  const handleChangeTemplate = (nextTpl: HomepageTemplate) => {
    setTemplate(nextTpl);
    if (nextTpl === 'desktop') {
      setImmersiveMode(true);
    }
  };

  const handleSetDefaultTemplate = async (nextTpl: HomepageTemplate) => {
    setTemplate(nextTpl);
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/me', {
        method: 'PUT',
        body: { homepage_template: nextTpl },
      });
      setUser(res.user);
      const labelMap: Record<HomepageTemplate, string> = {
        desktop: t(locale, 'templateDesktop'),
        command: t(locale, 'templateCommand'),
        bento: t(locale, 'templateBento'),
        directory: t(locale, 'templateDirectory'),
        compact: t(locale, 'templateCompact'),
      };
      toast.success(`已将「${labelMap[nextTpl]}」设为默认显示`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存默认显示失败');
    }
  };

  const handleToggleSearchIncludeSite = async (val: boolean) => {
    setSearchIncludeSite(val);
    if (user) {
      try {
        const res = await apiRequest<{ user: PublicUser }>('/api/me', {
          method: 'PUT',
          body: { search_include_site: val },
        });
        setUser(res.user);
      } catch {
        // ignore
      }
    }
  };

  const cycleLocale = () => {
    const order: Locale[] = ['zh-CN', 'en-US', 'ja-JP'];
    const next = order[(order.indexOf(locale) + 1) % order.length];
    setLocale(next);
  };

  const isDesktopPortal = page === 'portal' && template === 'desktop';
  const hideChrome = isDesktopPortal && immersiveMode;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      {!hideChrome && (
        <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-8">
            {/* Zone 1: Single-line Brand Wordmark */}
            <button
              type="button"
              onClick={() => navigateTo('portal')}
              className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
            >
              {site?.site_name || 'nav'}
            </button>

            {/* Zone 2: 4 Clean Single-Line Nav Links */}
            <nav aria-label="Main Navigation" className="hidden md:flex items-center gap-6 text-sm font-medium">
              <button
                type="button"
                onClick={() => navigateTo('portal')}
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  page === 'portal'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t(locale, 'navHome')}
              </button>
              <button
                type="button"
                onClick={() => navigateTo('profile', user?.username || 'alice')}
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  page === 'profile'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t(locale, 'navPublicProfile')}
              </button>
              <button
                type="button"
                onClick={() => navigateTo('tools')}
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  page === 'tools'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t(locale, 'navTools')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    setAuthModalOpen(true);
                    return;
                  }
                  navigateTo('admin');
                }}
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  page === 'admin'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t(locale, 'navAdmin')}
              </button>
            </nav>

            {/* Zone 3: Theme, Language & Primary Account Action */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={cycleLocale}
                aria-label="Switch language"
                title="切换语言 (ZH / EN / JA)"
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-mono text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Globe className="w-3.5 h-3.5" />
                {locale.split('-')[0].toUpperCase()}
              </button>

              <button
                type="button"
                onClick={handleToggleTheme}
                aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
                className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              {user ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigateTo('admin')}
                    className="hidden sm:inline text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-blue-600 max-w-[140px] truncate"
                  >
                    {user.display_name}
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    aria-label={t(locale, 'signOut')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{t(locale, 'signOut')}</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  {t(locale, 'signIn')}
                </button>
              )}
            </div>
          </div>

          {/* Mobile compact secondary nav row */}
          <nav
            aria-label="Mobile Navigation"
            className="md:hidden border-t border-slate-100 dark:border-slate-800 px-4 py-1.5 flex items-center justify-around text-xs font-medium"
          >
            <button
              type="button"
              onClick={() => navigateTo('portal')}
              className={page === 'portal' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}
            >
              {t(locale, 'navHome')}
            </button>
            <button
              type="button"
              onClick={() => navigateTo('profile', user?.username || 'alice')}
              className={page === 'profile' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}
            >
              {t(locale, 'navPublicProfile')}
            </button>
            <button
              type="button"
              onClick={() => navigateTo('tools')}
              className={page === 'tools' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}
            >
              {t(locale, 'navTools')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  setAuthModalOpen(true);
                  return;
                }
                navigateTo('admin');
              }}
              className={page === 'admin' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}
            >
              {t(locale, 'navAdmin')}
            </button>
          </nav>
        </header>
      )}

      {/* Main Viewport */}
      <div className="flex-1">
        {page === 'setup' && (
          <SetupWizardView
            isAlreadyInitialized={Boolean(site?.initialized)}
            onCompleted={async (ownerUser) => {
              await handleAuthenticated(ownerUser);
              await bootstrap();
              navigateTo('portal');
            }}
            onExitPreview={site?.initialized ? () => navigateTo('portal') : undefined}
          />
        )}

        {page === 'portal' && (
          <PortalWorkspace
            user={user}
            locale={locale}
            isDarkTheme={dark}
            siteGroups={siteGroups}
            siteBookmarks={siteBookmarks}
            mineGroups={mineGroups}
            mineBookmarks={mineBookmarks}
            scope={scope}
            template={template}
            defaultTemplate={user ? normalizeTemplate(user.homepage_template) : null}
            immersiveMode={immersiveMode}
            searchIncludeSite={searchIncludeSite}
            onChangeScope={setScope}
            onChangeTemplate={handleChangeTemplate}
            onSetDefaultTemplate={handleSetDefaultTemplate}
            onToggleImmersive={() => setImmersiveMode((v) => !v)}
            onUserUpdated={(nextUser) => {
              setUser(nextUser);
            }}
            onToggleSearchIncludeSite={handleToggleSearchIncludeSite}
            onRefresh={refreshNavData}
            onOpenAuth={() => setAuthModalOpen(true)}
            onVisitProfile={(uname) => navigateTo('profile', uname)}
          />
        )}

        {page === 'profile' && (
          <PublicProfileView
            username={profileUsername || 'alice'}
            customDomain={activeCustomDomain}
            viewer={user}
            locale={locale}
            onBack={() => navigateTo('portal')}
            onOpenAuth={() => setAuthModalOpen(true)}
            onEnterDesktop={() => {
              setActiveCustomDomain(null);
              setTemplate('desktop');
              setScope('mine');
              setImmersiveMode(true);
              navigateTo('portal');
            }}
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
          <AdminConsoleView
            user={user}
            site={site}
            locale={locale}
            onUserUpdated={(nextUser) => {
              setUser(nextUser);
              setScope(nextUser.default_scope);
              setTemplate(normalizeTemplate(nextUser.homepage_template));
              setSearchIncludeSite(nextUser.search_include_site);
            }}
            onSiteUpdated={(updated) => {
              setSite((prev) =>
                prev
                  ? {
                      ...prev,
                      site_name: updated.site_name,
                      site_tagline: updated.site_tagline,
                      registration_enabled: updated.registration_enabled,
                      remember_login_days: updated.remember_login_days,
                      turnstile_enabled: updated.turnstile_enabled,
                      turnstile_site_key: updated.turnstile_site_key,
                    }
                  : prev,
              );
            }}
            onThemeChange={handleApplyThemePref}
            onVisitCustomDomain={visitCustomDomain}
            onRefreshNav={refreshNavData}
          />
        )}
      </div>

      {/* Quiet Enterprise Footer (hidden in full-bleed Personal Desktop) */}
      {!isDesktopPortal && (
        <footer className="border-t border-slate-200/80 dark:border-slate-800/80 mt-10">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{site?.site_name || 'nav'} · Enterprise Navigation Portal</span>
            <div className="flex items-center gap-4">
              <button type="button" onClick={() => navigateTo('profile', 'alice')} className="hover:text-slate-900 dark:hover:text-white">
                /alice 公开示例
              </button>
              <button type="button" onClick={() => navigateTo('tools')} className="hover:text-slate-900 dark:hover:text-white">
                导入与导出
              </button>
            </div>
          </div>
        </footer>
      )}

      <AuthModal
        open={authModalOpen}
        site={site}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 p-6">
          <div className="max-w-md w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-lg">
            <h1 className="text-lg font-bold">页面加载遇到异常</h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 break-words">
              {this.state.error.message || '未知渲染错误'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
            >
              重新加载页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <ToastProvider>
        <NavAppShell />
      </ToastProvider>
    </AppErrorBoundary>
  );
}
