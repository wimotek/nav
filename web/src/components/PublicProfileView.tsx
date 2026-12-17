import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Eye, Globe, LayoutGrid, Lock, LogIn, Search, User } from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import type { Locale, PublicUser, ResolvedBookmark, ResolvedGroup } from '../types/nav';
import { BookmarkCard } from './BookmarkCard';
import { useToast } from './ToastProvider';

interface PublicProfileViewProps {
  username: string;
  customDomain?: string | null;
  viewer: PublicUser | null;
  locale: Locale;
  onBack: () => void;
  onOpenAuth?: () => void;
  onEnterDesktop?: () => void;
  onRefreshGlobal: () => Promise<void>;
}

interface ProfileResponse {
  matched?: boolean;
  domain?: string;
  user: {
    id: number;
    username: string;
    display_name: string;
    role: string;
    tier: string;
  };
  can_see_private: boolean;
  groups: ResolvedGroup[];
  bookmarks: ResolvedBookmark[];
}

export function PublicProfileView({
  username,
  customDomain,
  viewer,
  locale,
  onBack,
  onOpenAuth,
  onEnterDesktop,
  onRefreshGlobal,
}: PublicProfileViewProps) {
  const toast = useToast();
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const cleanUsername = username.trim();
  const needsAuthPrompt = !customDomain && !cleanUsername;

  useEffect(() => {
    if (needsAuthPrompt) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    const endpoint = customDomain
      ? `/api/domain/resolve?domain=${encodeURIComponent(customDomain)}`
      : `/api/profiles/${encodeURIComponent(cleanUsername)}`;

    apiRequest<ProfileResponse>(endpoint)
      .then((res) => {
        if (!active) return;
        if (customDomain && res.matched === false) {
          setError(`域名 ${customDomain} 尚未完成绑定或 DNS 解析验证`);
          setData(null);
          return;
        }
        setData(res);
      })
      .catch((err) => {
        if (active) {
          setData(null);
          setError(err instanceof Error ? err.message : 'Profile not found');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cleanUsername, customDomain, needsAuthPrompt, viewer?.id]);

  const filteredBookmarks = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    if (!q) return data.bookmarks;
    return data.bookmarks.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.url.toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q),
    );
  }, [data, query]);

  const handleSaveSoftLink = async (bm: ResolvedBookmark) => {
    try {
      const res = await apiRequest<{ deduplicated: boolean }>(`/api/bookmarks/${bm.id}/save`, {
        method: 'POST',
        body: {},
      });
      toast.success(
        res.deduplicated
          ? `「${bm.title}」已在你的收藏中`
          : `已软链接收藏「${bm.title}」到我的个人收藏`,
      );
      await onRefreshGlobal();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    }
  };

  const privateCount = data ? data.bookmarks.filter((b) => !b.is_public).length : 0;

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
        >
          <ArrowLeft className="w-4 h-4" />
          {t(locale, 'backToPortal')}
        </button>

        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 font-mono">
          {customDomain ? (
            <span className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400">
              <Globe className="w-3.5 h-3.5" />
              {customDomain}
            </span>
          ) : cleanUsername ? (
            <span>/{cleanUsername}</span>
          ) : null}
        </div>
      </div>

      {needsAuthPrompt && (
        <section
          data-testid="public-profile-login-prompt"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-4"
        >
          <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 mx-auto flex items-center justify-center text-slate-600 dark:text-slate-300">
            <Lock className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-slate-900 dark:text-white">请先登录以查看您的个人公开页</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              登录后可访问您的专属公开收藏主页，或通过访问具体用户路径（如 /username）浏览他人的公开收藏。
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            {onOpenAuth && (
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white"
              >
                <LogIn className="w-3.5 h-3.5" />
                {t(locale, 'signIn')}
              </button>
            )}
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {t(locale, 'backToPortal')}
            </button>
          </div>
        </section>
      )}

      {loading && !needsAuthPrompt && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-sm text-slate-500">
          正在加载 {customDomain ? customDomain : `/${cleanUsername}`} 收藏页…
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 p-8 space-y-3">
          <p className="text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            请确认域名已在控制台完成绑定并通过 DNS 解析验证（TXT 或 CNAME 记录生效）。
          </p>
        </div>
      )}

      {data && (
        <>
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="flex items-center gap-4 min-w-0">
              <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0">
                {customDomain ? <Globe className="w-6 h-6 text-blue-600 dark:text-blue-400" /> : <User className="w-6 h-6" />}
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-bold text-slate-900 dark:text-white truncate">
                  {data.user.display_name}
                  {customDomain && (
                    <span className="ml-2 text-xs font-mono font-normal text-blue-600 dark:text-blue-400">
                      · {customDomain}
                    </span>
                  )}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  @{data.user.username} · {data.bookmarks.length} 条可见书签
                  {data.can_see_private && privateCount > 0 ? `（含 ${privateCount} 条私有收藏）` : ''} · {data.groups.length} 个分组
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {data.can_see_private ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                    <Eye className="w-3.5 h-3.5" />
                    完整个人收藏页（含私有）
                  </span>
                  {onEnterDesktop && viewer?.id === data.user.id && (
                    <button
                      type="button"
                      onClick={onEnterDesktop}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      进入个人桌面
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <Lock className="w-3.5 h-3.5" />
                    个人公开页（仅展示公开收藏）
                  </span>
                  {!viewer && onOpenAuth && (
                    <button
                      type="button"
                      onClick={onOpenAuth}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white whitespace-nowrap"
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      登录查看全部收藏
                    </button>
                  )}
                </>
              )}
            </div>
          </section>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {customDomain
                ? data.can_see_private
                  ? `当前通过自定义域名 ${customDomain} 访问，已识别为本人登录状态，自动呈现全部个人收藏。`
                  : `当前通过自定义域名 ${customDomain} 访问公开页；域名所有者登录后将自动解锁全部私有收藏。`
                : t(locale, 'publicProfileHint')}
            </p>
            <div className="relative w-full sm:w-64 shrink-0">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选当前页面收藏…"
                aria-label="Filter collection"
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="space-y-6">
            {data.groups.map((grp) => {
              const items = filteredBookmarks.filter((b) => b.group_ids.includes(grp.id));
              if (items.length === 0) return null;
              return (
                <section key={grp.id} className="space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {grp.effective_name}
                      {grp.is_mounted && (
                        <span className="ml-2 text-xs font-normal text-indigo-600 dark:text-indigo-400">
                          · {grp.mounted_from_label}
                        </span>
                      )}
                    </h2>
                    <span className="text-xs font-mono tabular-nums text-slate-400">{items.length}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {items.map((bm) => (
                      <BookmarkCard
                        key={`${grp.id}-${bm.id}-${bm.is_projected ? 'p' : 'o'}`}
                        bookmark={bm}
                        template="command"
                        locale={locale}
                        canEdit={false}
                        canSaveToMine={Boolean(viewer && viewer.id !== data.user.id)}
                        probingId={null}
                        onSaveSoftLink={handleSaveSoftLink}
                      />
                    ))}
                  </div>
                </section>
              );
            })}

            {filteredBookmarks.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 p-10 text-center text-sm text-slate-500">
                当前筛选条件下没有可显示的收藏条目
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
