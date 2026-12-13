import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, Lock, User } from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import type { Locale, PublicUser, ResolvedBookmark, ResolvedGroup } from '../types/nav';
import { BookmarkCard } from './BookmarkCard';
import { useToast } from './ToastProvider';

interface PublicProfileViewProps {
  username: string;
  viewer: PublicUser | null;
  locale: Locale;
  onBack: () => void;
  onRefreshGlobal: () => Promise<void>;
}

interface ProfileResponse {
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
  viewer,
  locale,
  onBack,
  onRefreshGlobal,
}: PublicProfileViewProps) {
  const toast = useToast();
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<ProfileResponse>(`/api/profiles/${encodeURIComponent(username)}`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Profile not found');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [username, viewer?.id]);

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

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
        >
          <ArrowLeft className="w-4 h-4" />
          {t(locale, 'backToPortal')}
        </button>
        <div className="text-xs text-slate-500 dark:text-slate-400">
          /{username}
        </div>
      </div>

      {loading && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-sm text-slate-500">
          正在加载 /{username} 收藏夹…
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-8 text-sm text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {data && (
        <>
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200">
                <User className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                  {data.user.display_name}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  @{data.user.username} · {data.bookmarks.length} 条可见书签 · {data.groups.length} 个分组
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              {data.can_see_private ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                  <Eye className="w-3.5 h-3.5" />
                  本人 / 管理员视图（含私有条目）
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                  <Lock className="w-3.5 h-3.5" />
                  公开访客视图（仅显示 is_public=1 条目）
                </span>
              )}
            </div>
          </section>

          <p className="text-xs text-slate-500 dark:text-slate-400">{t(locale, 'publicProfileHint')}</p>

          <div className="space-y-6">
            {data.groups.map((grp) => {
              const items = data.bookmarks.filter((b) => b.group_ids.includes(grp.id));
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
          </div>
        </>
      )}
    </div>
  );
}
