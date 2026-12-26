import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Globe, Keyboard, LogIn, LogOut, Monitor, Moon, Send, Sun } from 'lucide-react';
import { AdminConsoleView } from './components/AdminConsoleView';
import { AuthModal } from './components/AuthModal';
import { type DesktopNavSignal } from './components/DesktopDashboard';
import { DropBoxModal } from './components/DropBoxModal';
import { DropShareView } from './components/DropShareView';
import { ImportExportView } from './components/ImportExportView';
import { PortalWorkspace } from './components/PortalWorkspace';
import { PublicProfileView } from './components/PublicProfileView';
import { SetupWizardView } from './components/SetupWizardView';
import { ShortcutGestureModal } from './components/ShortcutGestureModal';
import { ToastProvider, useToast } from './components/ToastProvider';
import { t } from './i18n/translations';
import { apiRequest, setAuthToken } from './lib/api';
import { formatDocumentTitle } from './lib/documentTitle';
import {
  getNextThemeMode,
  getThemeModeLabel,
  normalizeThemeMode,
  resolveIsDarkTheme,
  type ThemeMode,
} from './lib/themeRules';
import {
  getInitialHydratedViewPosition,
  loadViewPositionMap,
  normalizeTemplateSafe,
  patchPersistedViewPosition,
  resolveBootstrappedViewPosition,
  type PersistedViewPosition,
} from './lib/viewPosition';
import {
  DEFAULT_NAVIGATION_SHORTCUTS,
  getNextCycledViewTarget,
  getNextFocusDesktopTarget,
  matchDesktopDigitShortcut,
  matchesShortcutEvent,
  normalizeNavigationShortcutsConfig,
  type NavigationShortcutsConfig,
} from './lib/workspaceRules';
import type {
  HomepageTemplate,
  Locale,
  PublicUser,
  ResolvedBookmark,
  ResolvedGroup,
  ScopeType,
  SiteInfo,
} from './types/nav';

type AppPage = 'portal' | 'profile' | 'tools' | 'admin' | 'setup' | 'drop_share';
const SHORTCUTS_STORAGE_KEY = 'nav_shortcuts_config_v1';

function loadCachedShortcuts(): NavigationShortcutsConfig {
  try {
    const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
    if (!raw) return DEFAULT_NAVIGATION_SHORTCUTS;
    return normalizeNavigationShortcutsConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_NAVIGATION_SHORTCUTS;
  }
}

function sanitizeClientReturnTo(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return null;
  return trimmed;
}

function parseInitialRoute(): {
  page: AppPage;
  profileUser: string;
  queryDomain: string | null;
  openLogin: boolean;
  returnTo: string | null;
  oidcPendingToken: string | null;
  verifyEmailToken: string | null;
  resetPasswordToken: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  const queryDomain = params.get('domain')?.trim() || null;
  const openLogin = params.get('login') === '1';
  const returnTo = sanitizeClientReturnTo(params.get('returnTo'));
  const oidcPendingToken =
    params.get('oidc_pending')?.trim() || params.get('oidc_onboarding')?.trim() || null;
  const verifyEmailToken = params.get('verify_email')?.trim() || null;
  const resetPasswordToken = params.get('reset_password')?.trim() || null;
  if (params.get('setup') === '1') {
    return { page: 'setup', profileUser: '', queryDomain: null, openLogin: false, returnTo: null, oidcPendingToken: null, verifyEmailToken: null, resetPasswordToken: null };
  }
  if (queryDomain) {
    return { page: 'profile', profileUser: '', queryDomain, openLogin, returnTo, oidcPendingToken, verifyEmailToken, resetPasswordToken };
  }
  const cleanPath = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!cleanPath || cleanPath === 'index.html') {
    return { page: 'portal', profileUser: '', queryDomain: null, openLogin, returnTo, oidcPendingToken, verifyEmailToken, resetPasswordToken };
  }
  if (cleanPath === 'admin') {
    return { page: 'admin', profileUser: '', queryDomain: null, openLogin, returnTo, oidcPendingToken, verifyEmailToken, resetPasswordToken };
  }
  if (cleanPath === 'tools') {
    return { page: 'tools', profileUser: '', queryDomain: null, openLogin, returnTo, oidcPendingToken, verifyEmailToken, resetPasswordToken };
  }
  if (cleanPath === 'setup') {
    return { page: 'setup', profileUser: '', queryDomain: null, openLogin: false, returnTo: null, oidcPendingToken: null, verifyEmailToken: null, resetPasswordToken: null };
  }
  if (cleanPath.startsWith('d/') && cleanPath.length > 2) {
    return {
      page: 'drop_share',
      profileUser: decodeURIComponent(cleanPath.slice(2)),
      queryDomain: null,
      openLogin,
      returnTo,
      oidcPendingToken,
      verifyEmailToken,
      resetPasswordToken,
    };
  }
  return {
    page: 'profile',
    profileUser: decodeURIComponent(cleanPath),
    queryDomain: null,
    openLogin,
    returnTo,
    oidcPendingToken,
    verifyEmailToken,
    resetPasswordToken,
  };
}

function NavAppShell() {
  const toast = useToast();
  const initialRoute = parseInitialRoute();
  const initialViewPos = useMemo(() => getInitialHydratedViewPosition(loadViewPositionMap()), []);

  const [page, setPage] = useState<AppPage>(initialRoute.page);
  const [profileUsername, setProfileUsername] = useState<string>(initialRoute.profileUser);
  const [activeCustomDomain, setActiveCustomDomain] = useState<string | null>(initialRoute.queryDomain);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authBootstrapped, setAuthBootstrapped] = useState(false);
  const [navDataReady, setNavDataReady] = useState(false);
  const [site, setSite] = useState<SiteInfo | null>(null);

  const [siteGroups, setSiteGroups] = useState<ResolvedGroup[]>([]);
  const [siteBookmarks, setSiteBookmarks] = useState<ResolvedBookmark[]>([]);
  const [mineGroups, setMineGroups] = useState<ResolvedGroup[]>([]);
  const [mineBookmarks, setMineBookmarks] = useState<ResolvedBookmark[]>([]);

  const [scope, setScope] = useState<ScopeType>(initialViewPos?.scope ?? 'site');
  const [template, setTemplate] = useState<HomepageTemplate>(initialViewPos?.template ?? 'command');
  // Unauthenticated first visit lands on Workbench (top bar visible); Personal Desktop hides top bar by default
  const [immersiveMode, setImmersiveMode] = useState<boolean>(
    initialViewPos ? (initialViewPos.template === 'desktop' ? initialViewPos.immersiveMode : false) : false,
  );
  const [workbenchFocusMode, setWorkbenchFocusMode] = useState<boolean>(
    initialViewPos?.workbenchFocusMode ?? false,
  );
  const [selectedGroupByScope, setSelectedGroupByScope] = useState<{
    site: number | null;
    mine: number | null;
  }>(initialViewPos?.selectedGroupByScope ?? { site: null, mine: null });
  const [focusedGroupByScope, setFocusedGroupByScope] = useState<{
    site: number | null;
    mine: number | null;
  }>(initialViewPos?.focusedGroupByScope ?? { site: null, mine: null });
  const [persistedDesktopId, setPersistedDesktopId] = useState<number | null>(
    initialViewPos?.activeDesktopId ?? null,
  );
  const [restoredScrollState, setRestoredScrollState] = useState<{
    seq: number;
    scrollY: number;
    visibleSectionGroupId: number | null;
  }>({
    seq: 1,
    scrollY: initialViewPos?.scrollY ?? 0,
    visibleSectionGroupId: initialViewPos?.visibleSectionGroupId ?? null,
  });
  const [searchIncludeSite, setSearchIncludeSite] = useState(true);

  const [shortcutsConfig, setShortcutsConfig] = useState<NavigationShortcutsConfig>(loadCachedShortcuts);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [dropBoxOpen, setDropBoxOpen] = useState(false);
  const [savingShortcuts, setSavingShortcuts] = useState(false);
  const [desktopNavSignal, setDesktopNavSignal] = useState<DesktopNavSignal | null>(null);
  const userIdRef = useRef<number | null>(null);
  userIdRef.current = user?.id ?? null;
  const templateRef = useRef<HomepageTemplate>(template);
  templateRef.current = template;
  const lastWorkbenchTemplateRef = useRef<HomepageTemplate>(
    initialViewPos?.template && initialViewPos.template !== 'desktop' ? initialViewPos.template : 'command',
  );
  if (template !== 'desktop') {
    lastWorkbenchTemplateRef.current = template;
  }

  // System theme defaults to following OS appearance ('system')
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      return normalizeThemeMode(localStorage.getItem('nav_theme'));
    } catch {
      return 'system';
    }
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;
    } catch {
      return false;
    }
  });
  const dark = resolveIsDarkTheme(themeMode, systemPrefersDark);

  const [locale, setLocale] = useState<Locale>(() => {
    try {
      const saved = localStorage.getItem('nav_locale');
      if (saved === 'en-US' || saved === 'ja-JP' || saved === 'zh-CN') return saved;
    } catch {
      // ignore
    }
    return 'zh-CN';
  });

  const [authModalOpen, setAuthModalOpen] = useState<boolean>(
    Boolean(initialRoute.openLogin || initialRoute.oidcPendingToken || initialRoute.resetPasswordToken),
  );
  const [pendingOidcToken, setPendingOidcToken] = useState<string | null>(initialRoute.oidcPendingToken);
  const [pendingResetToken, setPendingResetToken] = useState<string | null>(initialRoute.resetPasswordToken);
  const [pendingReturnTo, setPendingReturnTo] = useState<string | null>(initialRoute.returnTo);

  const safeUpdateUser = useCallback((nextUser?: PublicUser | null) => {
    if (nextUser && typeof nextUser.id === 'number') {
      setUser(nextUser);
    }
  }, []);

  // Listen for live OS color-scheme changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemPrefersDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Sync Tailwind v4 .dark class on <html> and persist selected theme mode
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('nav_theme', themeMode);
    } catch {
      // ignore
    }
  }, [dark, themeMode]);

  // Clean one-shot auth handoff query params from the address bar after capturing them
  useEffect(() => {
    if (
      !initialRoute.openLogin &&
      !initialRoute.oidcPendingToken &&
      !initialRoute.verifyEmailToken &&
      !initialRoute.resetPasswordToken
    ) {
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('login');
    url.searchParams.delete('oidc_pending');
    url.searchParams.delete('oidc_onboarding');
    url.searchParams.delete('verify_email');
    url.searchParams.delete('reset_password');
    if (url.searchParams.has('returnTo')) {
      url.searchParams.delete('returnTo');
    }
    const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState({}, '', cleanUrl || '/');
  }, [
    initialRoute.openLogin,
    initialRoute.oidcPendingToken,
    initialRoute.verifyEmailToken,
    initialRoute.resetPasswordToken,
  ]);

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      localStorage.setItem('nav_locale', locale);
    } catch {
      // ignore
    }
  }, [locale]);

  // Dynamically sync browser tab title and mobile/OpenGraph/Twitter meta tags with site_name & active view
  useEffect(() => {
    const cleanSiteName = (site?.site_name || '').trim() || 'nav';
    const nextTitle = formatDocumentTitle({
      siteName: cleanSiteName,
      siteTagline: site?.site_tagline,
      page,
      profileUsername,
      customDomain: activeCustomDomain,
    });
    document.title = nextTitle;
    const upsertMeta = (attr: 'name' | 'property', key: string, value: string) => {
      let el = document.querySelector(`meta[${attr}="${key}"]`);
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', value);
    };
    upsertMeta('name', 'application-name', cleanSiteName);
    upsertMeta('name', 'apple-mobile-web-app-title', cleanSiteName);
    upsertMeta('property', 'og:site_name', cleanSiteName);
    upsertMeta('property', 'og:title', nextTitle);
    upsertMeta('name', 'twitter:title', nextTitle);
    const nextDesc = site?.site_tagline?.trim();
    if (nextDesc) {
      upsertMeta('name', 'description', nextDesc);
      upsertMeta('property', 'og:description', nextDesc);
      upsertMeta('name', 'twitter:description', nextDesc);
    }
  }, [site?.site_name, site?.site_tagline, page, profileUsername, activeCustomDomain]);

  const navigateTo = useCallback((nextPage: AppPage, username = '') => {
    setPage(nextPage);
    setProfileUsername(username);
    setActiveCustomDomain(null);
    if (nextPage === 'portal') {
      setImmersiveMode(templateRef.current === 'desktop');
    }
    const nextPath =
      nextPage === 'portal'
        ? '/'
        : nextPage === 'profile'
          ? `/${encodeURIComponent(username)}`
          : nextPage === 'drop_share'
            ? `/d/${encodeURIComponent(username)}`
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

  const applyResolvedViewPosition = useCallback((pos: PersistedViewPosition) => {
    setScope(pos.scope);
    setTemplate(pos.template);
    setImmersiveMode(pos.template === 'desktop' ? pos.immersiveMode : false);
    setWorkbenchFocusMode(Boolean(pos.workbenchFocusMode));
    setSelectedGroupByScope(pos.selectedGroupByScope);
    setFocusedGroupByScope(pos.focusedGroupByScope);
    setPersistedDesktopId(pos.activeDesktopId);
    setRestoredScrollState((prev) => ({
      seq: prev.seq + 1,
      scrollY: pos.scrollY,
      visibleSectionGroupId: pos.visibleSectionGroupId,
    }));
  }, []);

  // Persist portal view position whenever user navigates views, scopes, groups, focus mode, or desktops
  useEffect(() => {
    if (!authBootstrapped) return;
    patchPersistedViewPosition(user?.id ?? null, {
      template,
      scope,
      immersiveMode,
      workbenchFocusMode,
      selectedGroupByScope,
      focusedGroupByScope,
      activeDesktopId: persistedDesktopId,
    });
  }, [
    authBootstrapped,
    user?.id,
    template,
    scope,
    immersiveMode,
    workbenchFocusMode,
    selectedGroupByScope,
    focusedGroupByScope,
    persistedDesktopId,
  ]);

  const handleSelectGroup = useCallback(
    (groupId: number | null, options?: { preserveScroll?: boolean }) => {
      setSelectedGroupByScope((prev) => {
        if (prev[scope] === groupId) return prev;
        return { ...prev, [scope]: groupId };
      });
      if (groupId !== null) {
        setFocusedGroupByScope((prev) => {
          if (prev[scope] === groupId) return prev;
          return { ...prev, [scope]: groupId };
        });
      }
      if (!options?.preserveScroll) {
        patchPersistedViewPosition(userIdRef.current, {
          scrollY: 0,
          visibleSectionGroupId: groupId,
        });
      }
    },
    [scope],
  );

  const handleActiveDesktopChange = useCallback((desktopId: number) => {
    if (!Number.isInteger(desktopId) || desktopId <= 0) return;
    setPersistedDesktopId((prev) => (prev === desktopId ? prev : desktopId));
  }, []);

  const handlePersistScrollPosition = useCallback(
    (scrollY: number, visibleSectionGroupId: number | null) => {
      if (!authBootstrapped) return;
      patchPersistedViewPosition(userIdRef.current, {
        scrollY,
        visibleSectionGroupId,
      });
    },
    [authBootstrapped],
  );

  const refreshNavData = useCallback(async () => {
    const navRes = await apiRequest<{
      site: { groups: ResolvedGroup[]; bookmarks: ResolvedBookmark[] };
      mine: { groups: ResolvedGroup[]; bookmarks: ResolvedBookmark[] };
    }>('/api/nav');
    setSiteGroups(navRes.site.groups);
    setSiteBookmarks(navRes.site.bookmarks);
    setMineGroups(navRes.mine.groups);
    setMineBookmarks(navRes.mine.bookmarks);
    setNavDataReady(true);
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
        setSearchIncludeSite(meRes.user.search_include_site);
        setThemeMode(normalizeThemeMode(meRes.user.theme));
      }

      const resolvedPos = resolveBootstrappedViewPosition({
        stored: loadViewPositionMap(),
        user: meRes.user,
      });
      applyResolvedViewPosition(resolvedPos);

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
    } finally {
      setAuthBootstrapped(true);
    }
  }, [applyResolvedViewPosition, refreshNavData, toast]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const navigateByReturnTo = useCallback(
    (rawReturnTo?: string | null): boolean => {
      const safe = sanitizeClientReturnTo(rawReturnTo);
      if (!safe || safe === '/') return false;
      const cleanPath = safe.split('?')[0].replace(/^\/+|\/+$/g, '');
      if (cleanPath === 'admin') {
        navigateTo('admin');
        return true;
      }
      if (cleanPath === 'tools') {
        navigateTo('tools');
        return true;
      }
      if (cleanPath && cleanPath !== 'setup') {
        navigateTo('profile', decodeURIComponent(cleanPath));
        return true;
      }
      return false;
    },
    [navigateTo],
  );

  const handleAuthenticated = async (authedUser: PublicUser, returnToOverride?: string) => {
    setUser(authedUser);
    setAuthBootstrapped(true);
    setSearchIncludeSite(authedUser.search_include_site);
    setThemeMode(normalizeThemeMode(authedUser.theme));
    setPendingOidcToken(null);
    setAuthModalOpen(false);

    const resolvedPos = resolveBootstrappedViewPosition({
      stored: loadViewPositionMap(),
      user: authedUser,
    });
    applyResolvedViewPosition(resolvedPos);

    const targetReturnTo = returnToOverride || pendingReturnTo;
    setPendingReturnTo(null);
    if (targetReturnTo && navigateByReturnTo(targetReturnTo)) {
      void refreshNavData().catch(() => {
        // Non-fatal background refresh
      });
      return;
    }
    if (page === 'setup') {
      navigateTo('portal');
    } else if (!activeCustomDomain && page !== 'admin' && page !== 'tools' && page !== 'profile') {
      navigateTo('portal');
    }

    // Refresh personal & site navigation data in the background without blocking workspace entry
    void refreshNavData().catch(() => {
      // Non-fatal: keep login/bind completion instantaneous
    });
  };

  // Auto-verify email activation token when landing via /?verify_email=<token>
  const verifyEmailHandledRef = useRef(false);
  useEffect(() => {
    const token = initialRoute.verifyEmailToken;
    if (!token || verifyEmailHandledRef.current) return;
    verifyEmailHandledRef.current = true;
    void apiRequest<{ token: string; user: PublicUser }>('/api/auth/verify-email', {
      method: 'POST',
      body: { token, remember_device: true },
    })
      .then(async (res) => {
        setAuthToken(res.token);
        toast.success(`邮箱验证成功，已为您自动登录：${res.user.display_name}`);
        await handleAuthenticated(res.user);
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : '邮箱验证链接无效或已过期');
        setAuthModalOpen(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRoute.verifyEmailToken]);

  const handleLogout = async () => {
    let sloUrl: string | null = null;
    try {
      const res = await apiRequest<{ ok: boolean; slo_url?: string | null }>('/api/auth/logout', {
        method: 'POST',
      });
      sloUrl = res.slo_url || null;
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setUser(null);
    const resolvedGuestPos = resolveBootstrappedViewPosition({
      stored: loadViewPositionMap(),
      user: null,
    });
    applyResolvedViewPosition(resolvedGuestPos);
    if (page === 'admin') navigateTo('portal');
    await refreshNavData();
    if (sloUrl && typeof window !== 'undefined' && window.top === window.self) {
      window.location.assign(sloUrl);
      return;
    }
    toast.info('已安全退出登录');
  };

  const handleToggleTheme = () => {
    const nextMode = getNextThemeMode(themeMode);
    setThemeMode(nextMode);
    if (user) {
      void apiRequest<{ user?: PublicUser }>('/api/me', {
        method: 'PUT',
        body: { theme: nextMode },
      })
        .then((res) => safeUpdateUser(res.user))
        .catch(() => {
          // ignore
        });
    }
  };

  const handleApplyThemePref = (nextThemeMode: 'light' | 'dark' | 'system') => {
    setThemeMode(normalizeThemeMode(nextThemeMode));
  };

  const handleChangeTemplate = (nextTpl: HomepageTemplate) => {
    setTemplate(nextTpl);
    if (nextTpl === 'desktop') {
      setImmersiveMode(true);
    }
  };

  const handleSwitchToDesktop = useCallback(() => {
    navigateTo('portal');
    setTemplate('desktop');
    setScope(user ? 'mine' : 'site');
    setImmersiveMode(true);
    setWorkbenchFocusMode(false);
  }, [navigateTo, user]);

  const handleSwitchToWorkbench = useCallback(() => {
    navigateTo('portal');
    setTemplate(lastWorkbenchTemplateRef.current);
    setScope(user ? 'mine' : 'site');
    setImmersiveMode(false);
    setWorkbenchFocusMode(false);
  }, [navigateTo, user]);

  const handleSwitchToPublic = useCallback(() => {
    navigateTo('portal');
    setTemplate('command');
    setScope('site');
    setImmersiveMode(false);
    setWorkbenchFocusMode(false);
  }, [navigateTo]);

  const handleCycleFocusDesktop = useCallback(() => {
    const next = getNextFocusDesktopTarget({
      page,
      template,
      workbenchFocusMode,
    });
    if (next === 'desktop') {
      handleSwitchToDesktop();
    } else {
      navigateTo('portal');
      const targetTpl = template !== 'desktop' ? template : lastWorkbenchTemplateRef.current;
      setTemplate(targetTpl);
      setScope(user ? 'mine' : 'site');
      setImmersiveMode(false);
      setWorkbenchFocusMode(true);
    }
  }, [page, template, workbenchFocusMode, handleSwitchToDesktop, navigateTo, user]);

  const handleCycleView = useCallback(() => {
    const next = getNextCycledViewTarget({
      page,
      template,
      scope,
      isLoggedIn: Boolean(user),
    });
    if (next === 'desktop') {
      handleSwitchToDesktop();
    } else if (next === 'workbench') {
      handleSwitchToWorkbench();
    } else {
      handleSwitchToPublic();
    }
  }, [page, template, scope, user, handleSwitchToDesktop, handleSwitchToWorkbench, handleSwitchToPublic]);

  const handleSetDefaultTemplate = async (nextTpl: HomepageTemplate) => {
    setTemplate(nextTpl);
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiRequest<{ user?: PublicUser }>('/api/me', {
        method: 'PUT',
        body: { homepage_template: nextTpl, default_focus_mode: false },
      });
      safeUpdateUser(res.user);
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

  const handleSetDefaultFocusMode = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiRequest<{ user?: PublicUser }>('/api/me', {
        method: 'PUT',
        body: { homepage_template: 'focus', default_focus_mode: true },
      });
      safeUpdateUser(res.user);
      toast.success('已将「专注模式」设为默认首页');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存默认显示失败');
    }
  };

  const handleToggleSearchIncludeSite = async (val: boolean) => {
    setSearchIncludeSite(val);
    if (user) {
      try {
        const res = await apiRequest<{ user?: PublicUser }>('/api/me', {
          method: 'PUT',
          body: { search_include_site: val },
        });
        safeUpdateUser(res.user);
      } catch {
        // ignore
      }
    }
  };

  const syncShortcutsFromServer = useCallback((rawJson?: string | null) => {
    if (!rawJson || !rawJson.trim()) return;
    try {
      const normalized = normalizeNavigationShortcutsConfig(JSON.parse(rawJson));
      setShortcutsConfig(normalized);
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore invalid remote payload
    }
  }, []);

  const handleSaveShortcuts = async (next: NavigationShortcutsConfig) => {
    const normalized = normalizeNavigationShortcutsConfig(next);
    setShortcutsConfig(normalized);
    try {
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore storage failure
    }
    if (user) {
      setSavingShortcuts(true);
      try {
        const res = await apiRequest<{ user?: PublicUser }>('/api/dashboard/settings', {
          method: 'PUT',
          body: { shortcuts_json: JSON.stringify(normalized) },
        });
        safeUpdateUser(res.user);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '云端同步快捷键失败，已保存在本地');
        setSavingShortcuts(false);
        return;
      } finally {
        setSavingShortcuts(false);
      }
    }
    toast.success('快捷键与手势设置已保存');
    setShortcutsModalOpen(false);
  };

  // Global customizable keyboard shortcuts for Desktop / Workbench / Public Browser switching
  useEffect(() => {
    if (!shortcutsConfig.enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (authModalOpen || shortcutsModalOpen) return;

      // Alt+E (toggleDropBox) ALWAYS enters & exits the Delivery Box cleanly, even when typing inside the box
      if (matchesShortcutEvent(shortcutsConfig.bindings.toggleDropBox, e)) {
        e.preventDefault();
        setDropBoxOpen((prev) => !prev);
        return;
      }

      if (dropBoxOpen) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (matchesShortcutEvent(shortcutsConfig.bindings.openShortcutGuide, e)) {
        e.preventDefault();
        setShortcutsModalOpen(true);
        return;
      }
      if (matchesShortcutEvent(shortcutsConfig.bindings.cycleView, e)) {
        e.preventDefault();
        handleCycleView();
        return;
      }
      if (matchesShortcutEvent(shortcutsConfig.bindings.cycleFocusDesktop, e)) {
        e.preventDefault();
        handleCycleFocusDesktop();
        return;
      }
      if (matchesShortcutEvent(shortcutsConfig.bindings.switchToPublic, e)) {
        e.preventDefault();
        handleSwitchToPublic();
        return;
      }
      if (matchesShortcutEvent(shortcutsConfig.bindings.prevDesktop, e)) {
        e.preventDefault();
        if (page !== 'portal' || template !== 'desktop') {
          handleSwitchToDesktop();
        }
        setDesktopNavSignal((prev) => ({ seq: (prev?.seq || 0) + 1, kind: 'prev' }));
        return;
      }
      if (matchesShortcutEvent(shortcutsConfig.bindings.nextDesktop, e)) {
        e.preventDefault();
        if (page !== 'portal' || template !== 'desktop') {
          handleSwitchToDesktop();
        }
        setDesktopNavSignal((prev) => ({ seq: (prev?.seq || 0) + 1, kind: 'next' }));
        return;
      }
      if (shortcutsConfig.enableDesktopDigitKeys) {
        const idx = matchDesktopDigitShortcut(e);
        if (idx !== null) {
          e.preventDefault();
          if (page !== 'portal' || template !== 'desktop') {
            handleSwitchToDesktop();
          }
          setDesktopNavSignal((prev) => ({ seq: (prev?.seq || 0) + 1, kind: 'index', index: idx }));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    authModalOpen,
    shortcutsModalOpen,
    dropBoxOpen,
    shortcutsConfig,
    page,
    template,
    handleCycleView,
    handleCycleFocusDesktop,
    handleSwitchToDesktop,
    handleSwitchToPublic,
  ]);

  const cycleLocale = () => {
    const order: Locale[] = ['zh-CN', 'en-US', 'ja-JP'];
    const next = order[(order.indexOf(locale) + 1) % order.length];
    setLocale(next);
  };

  const isDesktopPortal = page === 'portal' && template === 'desktop';
  const isWorkbenchFocusPortal = page === 'portal' && template !== 'desktop' && workbenchFocusMode;
  const hideChrome = (isDesktopPortal && immersiveMode) || isWorkbenchFocusPortal;
  const hideFooter = isDesktopPortal || isWorkbenchFocusPortal;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract (Full-Screen Adaptive Width) */}
      {!hideChrome && (
        <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
          <div className="w-full px-4 sm:px-6 lg:px-8 xl:px-10 h-14 flex items-center justify-between gap-6">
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
                onClick={() => {
                  if (!user) {
                    toast.info('请先登录后查看您的个人公开页');
                    setAuthModalOpen(true);
                    return;
                  }
                  navigateTo('profile', user.username);
                }}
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

            {/* Zone 3: DropBox, Shortcuts, Theme, Language & Primary Account Action */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="topbar-drop-box-btn"
                onClick={() => setDropBoxOpen((v) => !v)}
                aria-label="打开远程投递盒子"
                title={`远程投递盒子 (${shortcutsConfig.bindings.toggleDropBox})`}
                className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Send className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setShortcutsModalOpen(true)}
                aria-label="快捷键与手势设置"
                title={`快捷键与手势 (${shortcutsConfig.bindings.openShortcutGuide})`}
                className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Keyboard className="w-4 h-4" />
              </button>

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
                data-testid="theme-cycle-btn"
                title={`主题：${getThemeModeLabel(themeMode)}（点击切换）`}
                aria-label={`当前主题：${getThemeModeLabel(themeMode)}，点击切换`}
                className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {themeMode === 'system' ? (
                  <Monitor className="w-4 h-4" />
                ) : themeMode === 'light' ? (
                  <Sun className="w-4 h-4" />
                ) : (
                  <Moon className="w-4 h-4" />
                )}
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
              onClick={() => {
                if (!user) {
                  toast.info('请先登录后查看您的个人公开页');
                  setAuthModalOpen(true);
                  return;
                }
                navigateTo('profile', user.username);
              }}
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
            authReady={authBootstrapped}
            navDataReady={navDataReady}
            locale={locale}
            isDarkTheme={dark}
            siteGroups={siteGroups}
            siteBookmarks={siteBookmarks}
            mineGroups={mineGroups}
            mineBookmarks={mineBookmarks}
            scope={scope}
            template={template}
            defaultTemplate={user ? normalizeTemplateSafe(user.homepage_template) : null}
            defaultFocusMode={Boolean(user?.default_focus_mode)}
            immersiveMode={immersiveMode}
            workbenchFocusMode={workbenchFocusMode}
            searchIncludeSite={searchIncludeSite}
            shortcutsConfig={shortcutsConfig}
            desktopNavSignal={desktopNavSignal}
            selectedGroupId={selectedGroupByScope[scope]}
            rememberedFocusGroupId={focusedGroupByScope[scope]}
            persistedDesktopId={persistedDesktopId}
            restoredScrollState={restoredScrollState}
            onSelectGroup={handleSelectGroup}
            onToggleWorkbenchFocus={setWorkbenchFocusMode}
            onActiveDesktopChange={handleActiveDesktopChange}
            onPersistScrollPosition={handlePersistScrollPosition}
            onChangeScope={setScope}
            onChangeTemplate={handleChangeTemplate}
            onSetDefaultTemplate={handleSetDefaultTemplate}
            onSetDefaultFocusMode={handleSetDefaultFocusMode}
            onToggleImmersive={() => setImmersiveMode((v) => !v)}
            onUserUpdated={safeUpdateUser}
            onToggleSearchIncludeSite={handleToggleSearchIncludeSite}
            onRefresh={refreshNavData}
            onOpenAuth={() => setAuthModalOpen(true)}
            onVisitProfile={(uname) => navigateTo('profile', uname)}
            onOpenShortcuts={() => setShortcutsModalOpen(true)}
            onToggleDropBox={() => setDropBoxOpen((v) => !v)}
            onSyncShortcutsFromServer={syncShortcutsFromServer}
            onSwitchToWorkbench={handleSwitchToWorkbench}
            onSwitchToPublic={handleSwitchToPublic}
          />
        )}

        {page === 'drop_share' && (
          <DropShareView
            shareCode={profileUsername}
            onBack={() => navigateTo('portal')}
          />
        )}

        {page === 'profile' && (
          <PublicProfileView
            username={profileUsername}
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
              const prevDefaultScope = user?.default_scope;
              const prevDefaultTpl = user?.homepage_template;
              const prevDefaultFocus = Boolean(user?.default_focus_mode);
              const nextDefaultFocus = Boolean(nextUser.default_focus_mode);
              safeUpdateUser(nextUser);
              if (nextUser.default_scope !== prevDefaultScope) {
                setScope(nextUser.default_scope);
              }
              if (nextUser.homepage_template !== prevDefaultTpl) {
                setTemplate(normalizeTemplateSafe(nextUser.homepage_template));
              }
              if (nextDefaultFocus !== prevDefaultFocus) {
                setWorkbenchFocusMode(nextDefaultFocus);
                if (nextDefaultFocus) {
                  const safeTpl = normalizeTemplateSafe(nextUser.homepage_template);
                  setTemplate(safeTpl !== 'desktop' ? safeTpl : 'command');
                  setImmersiveMode(false);
                }
              }
              setSearchIncludeSite(nextUser.search_include_site);
            }}
            onSiteUpdated={(updated) => {
              setSite((prev) => {
                if (!prev) return prev;
                const linked = Boolean(updated.oauth_linked);
                const configured = Boolean(linked && updated.wimotek_env_ready);
                return {
                  ...prev,
                  site_name: updated.site_name,
                  site_tagline: updated.site_tagline,
                  registration_enabled: updated.registration_enabled,
                  email_verification_required: Boolean(updated.email_verification_required),
                  smtp_configured: Boolean(updated.smtp_ready),
                  remember_login_days: updated.remember_login_days,
                  turnstile_enabled: updated.turnstile_enabled,
                  turnstile_site_key: updated.turnstile_site_key,
                  oauth_linked: linked,
                  wimotek_oauth_enabled: configured,
                  wimotek_issuer: updated.oauth_issuer || updated.wimotek_issuer || prev.wimotek_issuer,
                  wimotek_redirect_uri:
                    updated.wimotek_redirect_uri || updated.oauth_redirect_uri || prev.wimotek_redirect_uri,
                  oauth_allow_registration: Boolean(
                    updated.registration_enabled && updated.oauth_allow_registration !== false,
                  ),
                  wimotek_env_ready: configured,
                  wimotek_configured: configured,
                };
              });
            }}
            onThemeChange={handleApplyThemePref}
            onVisitCustomDomain={visitCustomDomain}
            onOpenSharePage={(code) => navigateTo('drop_share', code)}
            onRefreshNav={refreshNavData}
          />
        )}
      </div>

      {/* Neutral Adaptive Footer (hidden in full-bleed Personal Desktop & Workbench Focus Mode) */}
      {!hideFooter && (
        <footer className="border-t border-slate-200/80 dark:border-slate-800/80 mt-10">
          <div className="w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{site?.site_name || 'nav'} · 导航工作台</span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setShortcutsModalOpen(true)}
                className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <Keyboard className="w-3.5 h-3.5" />
                快捷键与手势
              </button>
              <button
                type="button"
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <ArrowUp className="w-3.5 h-3.5" />
                返回顶部
              </button>
            </div>
          </div>
        </footer>
      )}

      <AuthModal
        open={authModalOpen}
        site={site}
        initialPendingToken={pendingOidcToken}
        initialResetToken={pendingResetToken}
        returnTo={pendingReturnTo}
        onClearPendingToken={() => setPendingOidcToken(null)}
        onClearResetToken={() => setPendingResetToken(null)}
        onClose={() => {
          setAuthModalOpen(false);
          setPendingOidcToken(null);
          setPendingResetToken(null);
        }}
        onAuthenticated={handleAuthenticated}
      />

      <ShortcutGestureModal
        open={shortcutsModalOpen}
        config={shortcutsConfig}
        saving={savingShortcuts}
        onClose={() => setShortcutsModalOpen(false)}
        onSave={handleSaveShortcuts}
      />

      <DropBoxModal
        open={dropBoxOpen}
        user={user}
        shortcutLabel={shortcutsConfig.bindings.toggleDropBox}
        onClose={() => setDropBoxOpen(false)}
        onOpenAuth={() => setAuthModalOpen(true)}
        onOpenSharePage={(code) => navigateTo('drop_share', code)}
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
