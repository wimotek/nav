import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Folder,
  FolderPlus,
  Globe,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  PanelsTopLeft,
  Plus,
  Search,
  Sparkles,
  SquareStack,
  Unlink,
  User,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import type {
  HomepageTemplate,
  Locale,
  PublicUser,
  ResolvedBookmark,
  ResolvedGroup,
  ScopeType,
} from '../types/nav';
import { BookmarkCard } from './BookmarkCard';
import { useToast } from './ToastProvider';

interface PortalWorkspaceProps {
  user: PublicUser | null;
  locale: Locale;
  siteGroups: ResolvedGroup[];
  siteBookmarks: ResolvedBookmark[];
  mineGroups: ResolvedGroup[];
  mineBookmarks: ResolvedBookmark[];
  scope: ScopeType;
  template: HomepageTemplate;
  searchIncludeSite: boolean;
  onChangeScope: (scope: ScopeType) => void;
  onChangeTemplate: (tpl: HomepageTemplate) => void;
  onToggleSearchIncludeSite: (val: boolean) => void;
  onRefresh: () => Promise<void>;
  onOpenAuth: () => void;
  onVisitProfile: (username: string) => void;
}

export function PortalWorkspace({
  user,
  locale,
  siteGroups,
  siteBookmarks,
  mineGroups,
  mineBookmarks,
  scope,
  template,
  searchIncludeSite,
  onChangeScope,
  onChangeTemplate,
  onToggleSearchIncludeSite,
  onRefresh,
  onOpenAuth,
  onVisitProfile,
}: PortalWorkspaceProps) {
  const toast = useToast();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [probingId, setProbingId] = useState<number | null>(null);
  const [draggedId, setDraggedId] = useState<number | null>(null);

  // Bookmark Modal state
  const [bmModalOpen, setBmModalOpen] = useState(false);
  const [editingBm, setEditingBm] = useState<ResolvedBookmark | null>(null);
  const [bmTitle, setBmTitle] = useState('');
  const [bmUrl, setBmUrl] = useState('');
  const [bmDesc, setBmDesc] = useState('');
  const [bmIcon, setBmIcon] = useState('');
  const [bmPublic, setBmPublic] = useState(true);
  const [bmPinned, setBmPinned] = useState(false);
  const [bmGroupIds, setBmGroupIds] = useState<number[]>([]);
  const [bmFetching, setBmFetching] = useState(false);
  const [bmSaving, setBmSaving] = useState(false);
  const [bmFormError, setBmFormError] = useState<string | null>(null);

  // Group / Mount Modal state
  const [grpModalOpen, setGrpModalOpen] = useState(false);
  const [grpName, setGrpName] = useState('');
  const [grpDesc, setGrpDesc] = useState('');
  const [grpParentId, setGrpParentId] = useState<string>('');
  const [grpMountSourceId, setGrpMountSourceId] = useState<string>('');
  const [grpAlias, setGrpAlias] = useState('');
  const [grpSaving, setGrpSaving] = useState(false);
  const [grpFormError, setGrpFormError] = useState<string | null>(null);

  const isAdmin = user?.role === 'owner' || user?.role === 'admin';
  const activeGroups = scope === 'site' ? siteGroups : mineGroups;
  const activeBookmarks = scope === 'site' ? siteBookmarks : mineBookmarks;
  const canEditCurrentScope = scope === 'site' ? Boolean(isAdmin) : Boolean(user);

  // Keyboard shortcut: press "/" to focus command search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Reset selected group when switching scope
  useEffect(() => {
    setSelectedGroupId(null);
  }, [scope]);

  // Build descendant set when a parent group is selected so clicking a parent shows its subgroup items too
  const selectedGroupTreeIds = useMemo(() => {
    if (selectedGroupId === null) return null;
    const set = new Set<number>([selectedGroupId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const g of activeGroups) {
        if (g.parent_id !== null && set.has(g.parent_id) && !set.has(g.id)) {
          set.add(g.id);
          grew = true;
        }
      }
    }
    return set;
  }, [selectedGroupId, activeGroups]);

  // Filtered bookmarks (honoring search_include_site when searching in 'mine' scope!)
  const visibleBookmarks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (b: ResolvedBookmark) =>
      !q ||
      b.title.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q);

    let list = activeBookmarks.filter((b) => {
      if (selectedGroupTreeIds && !b.group_ids.some((gid) => selectedGroupTreeIds.has(gid))) {
        return false;
      }
      return matchesQuery(b);
    });

    if (q && scope === 'mine' && searchIncludeSite) {
      const seenCanon = new Set(list.map((b) => b.canonical_url));
      const siteHits = siteBookmarks.filter((b) => matchesQuery(b) && !seenCanon.has(b.canonical_url));
      list = [...list, ...siteHits];
    }

    return list;
  }, [activeBookmarks, siteBookmarks, query, scope, searchIncludeSite, selectedGroupTreeIds]);

  const pinnedBookmarks = useMemo(
    () => (query.trim() ? [] : visibleBookmarks.filter((b) => b.is_pinned)),
    [visibleBookmarks, query],
  );

  // Organize groups into hierarchical flat list with indentation depth
  const orderedGroupTree = useMemo(() => {
    const byParent = new Map<number | null, ResolvedGroup[]>();
    for (const g of activeGroups) {
      const pid = activeGroups.some((x) => x.id === g.parent_id) ? g.parent_id : null;
      const list = byParent.get(pid) ?? [];
      list.push(g);
      byParent.set(pid, list);
    }
    const result: Array<{ group: ResolvedGroup; depth: number }> = [];
    const walk = (pid: number | null, depth: number) => {
      const kids = byParent.get(pid) ?? [];
      for (const k of kids) {
        result.push({ group: k, depth });
        walk(k.id, depth + 1);
      }
    };
    walk(null, 0);
    return result;
  }, [activeGroups]);

  const openCreateBookmark = () => {
    if (!user) {
      onOpenAuth();
      return;
    }
    setEditingBm(null);
    setBmTitle('');
    setBmUrl('');
    setBmDesc('');
    setBmIcon('');
    setBmPublic(true);
    setBmPinned(false);
    setBmGroupIds(selectedGroupId && selectedGroupId > 0 ? [selectedGroupId] : []);
    setBmFormError(null);
    setBmModalOpen(true);
  };

  const openEditBookmark = (bm: ResolvedBookmark) => {
    setEditingBm(bm);
    setBmTitle(bm.title);
    setBmUrl(bm.url);
    setBmDesc(bm.description);
    setBmIcon(bm.icon_url);
    setBmPublic(bm.is_public);
    setBmPinned(bm.is_pinned);
    setBmGroupIds(bm.group_ids.filter((id) => id > 0));
    setBmFormError(null);
    setBmModalOpen(true);
  };

  const handleAutoFetchMeta = async () => {
    if (!bmUrl.trim()) {
      setBmFormError('请先输入有效的 http:// 或 https:// 网址');
      return;
    }
    setBmFormError(null);
    setBmFetching(true);
    try {
      const meta = await apiRequest<{
        title: string;
        description: string;
        iconUrl: string;
        usedFallbackIcon: boolean;
      }>('/api/bookmarks/fetch-meta', {
        method: 'POST',
        body: { url: bmUrl.trim() },
      });
      setBmTitle(meta.title);
      if (meta.description) setBmDesc(meta.description);
      setBmIcon(meta.iconUrl);
      toast.success(meta.usedFallbackIcon ? '已抓取标题，并自动生成首字母 SVG 图标' : '已自动抓取网页标题、描述与图标');
    } catch (err) {
      setBmFormError(err instanceof Error ? err.message : '抓取失败');
    } finally {
      setBmFetching(false);
    }
  };

  const handleSubmitBookmark = async (e: React.FormEvent) => {
    e.preventDefault();
    setBmFormError(null);
    if (!bmUrl.trim().startsWith('http://') && !bmUrl.trim().startsWith('https://')) {
      setBmFormError('仅支持 http:// 或 https:// 协议网址');
      return;
    }
    setBmSaving(true);
    try {
      if (editingBm) {
        const res = await apiRequest<{ detachedFromSoftLink: boolean }>(`/api/bookmarks/${editingBm.id}`, {
          method: 'PUT',
          body: {
            title: bmTitle.trim(),
            url: bmUrl.trim(),
            description: bmDesc.trim(),
            icon_url: bmIcon.trim(),
            is_public: bmPublic,
            is_pinned: bmPinned,
            group_ids: bmGroupIds,
          },
        });
        toast.success(
          res.detachedFromSoftLink
            ? '已保存并触发 Copy-on-Write，解绑为独立书签'
            : '书签已更新',
        );
      } else {
        await apiRequest('/api/bookmarks', {
          method: 'POST',
          body: {
            scope,
            title: bmTitle.trim(),
            url: bmUrl.trim(),
            description: bmDesc.trim(),
            icon_url: bmIcon.trim(),
            is_public: bmPublic,
            is_pinned: bmPinned,
            group_ids: bmGroupIds,
            auto_fetch: !bmTitle.trim() || !bmIcon.trim(),
          },
        });
        toast.success('书签已添加');
      }
      setBmModalOpen(false);
      await onRefresh();
    } catch (err) {
      setBmFormError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBmSaving(false);
    }
  };

  const handleSaveSoftLink = async (bm: ResolvedBookmark) => {
    if (!user) {
      onOpenAuth();
      return;
    }
    try {
      const res = await apiRequest<{ deduplicated: boolean }>(`/api/bookmarks/${bm.id}/save`, {
        method: 'POST',
        body: {},
      });
      toast.success(
        res.deduplicated
          ? `「${bm.title}」已在你的个人收藏中（已按规范化 URL 去重）`
          : `已创建实时软链接收藏「${bm.title}」至我的收藏`,
      );
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '收藏失败');
    }
  };

  const handleProbeBookmark = async (bm: ResolvedBookmark) => {
    if (!user) {
      onOpenAuth();
      return;
    }
    setProbingId(bm.id);
    try {
      const res = await apiRequest<{
        health_status: string;
        probe: { ok: boolean; statusCode: number | null; methodUsed: string; latencyMs: number; error: string | null };
      }>(`/api/bookmarks/${bm.id}/probe`, { method: 'POST' });
      if (res.probe.ok) {
        toast.success(`探测可达：${bm.title} (${res.probe.methodUsed} ${res.probe.statusCode}, ${res.probe.latencyMs}ms)`);
      } else {
        toast.warning(`探测不可达：${bm.title} (${res.probe.error || res.probe.statusCode})`);
      }
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探测请求失败');
    } finally {
      setProbingId(null);
    }
  };

  const handleDeleteBookmark = async (bm: ResolvedBookmark) => {
    try {
      const res = await apiRequest<{ materializedCount: number }>(`/api/bookmarks/${bm.id}`, {
        method: 'DELETE',
      });
      toast.success(
        res.materializedCount > 0
          ? `已删除「${bm.title}」，并自动物化 ${res.materializedCount} 条关联软链接`
          : `已删除「${bm.title}」`,
      );
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleDropReorder = async (targetId: number) => {
    if (!draggedId || draggedId === targetId || !canEditCurrentScope) return;
    const ids = activeBookmarks.filter((b) => !b.is_projected).map((b) => b.id);
    const fromIdx = ids.indexOf(draggedId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, draggedId);
    setDraggedId(null);
    try {
      await apiRequest('/api/bookmarks/reorder', {
        method: 'POST',
        body: { ordered_ids: ids },
      });
      toast.success('拖拽排序已保存');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '排序保存失败');
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setGrpFormError(null);
    if (!grpName.trim() && !grpMountSourceId) {
      setGrpFormError('请输入分组名称，或选择要挂载的源分组');
      return;
    }
    setGrpSaving(true);
    try {
      await apiRequest('/api/groups', {
        method: 'POST',
        body: {
          scope,
          name: grpName.trim(),
          description: grpDesc.trim(),
          parent_id: grpParentId ? Number(grpParentId) : null,
          source_group_id: grpMountSourceId ? Number(grpMountSourceId) : null,
          alias_name: grpAlias.trim() || null,
        },
      });
      toast.success(grpMountSourceId ? '已挂载分组并启用实时公开投影' : '分组已创建');
      setGrpModalOpen(false);
      setGrpName('');
      setGrpDesc('');
      setGrpParentId('');
      setGrpMountSourceId('');
      setGrpAlias('');
      await onRefresh();
    } catch (err) {
      setGrpFormError(err instanceof Error ? err.message : '创建分组失败');
    } finally {
      setGrpSaving(false);
    }
  };

  const handleDetachGroup = async (g: ResolvedGroup) => {
    try {
      await apiRequest(`/api/groups/${g.id}/detach`, { method: 'POST' });
      toast.success(`已取消挂载「${g.effective_name}」，名称与图标已保留`);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消挂载失败');
    }
  };

  const renderGroupBookmarks = (groupBookmarks: ResolvedBookmark[]) => {
    if (groupBookmarks.length === 0) {
      return (
        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 px-6 py-10 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">{t(locale, 'emptyBookmarks')}</p>
        </div>
      );
    }
    if (template === 'compact') {
      return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {groupBookmarks.map((bm) => (
            <BookmarkCard
              key={`${bm.id}-${bm.is_projected ? 'p' : 'o'}-${bm.group_ids.join('_')}`}
              bookmark={bm}
              template="compact"
              locale={locale}
              canEdit={canEditCurrentScope}
              canSaveToMine={scope === 'site'}
              probingId={probingId}
              onSaveSoftLink={handleSaveSoftLink}
              onProbe={handleProbeBookmark}
              onEdit={openEditBookmark}
              onDelete={handleDeleteBookmark}
              draggable={canEditCurrentScope}
              onDragStart={setDraggedId}
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDropReorder}
            />
          ))}
        </div>
      );
    }

    const gridCols =
      template === 'bento'
        ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4'
        : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5';

    return (
      <div className={`grid ${gridCols}`}>
        {groupBookmarks.map((bm) => (
          <BookmarkCard
            key={`${bm.id}-${bm.is_projected ? 'p' : 'o'}-${bm.group_ids.join('_')}`}
            bookmark={bm}
            template={template}
            locale={locale}
            canEdit={canEditCurrentScope}
            canSaveToMine={scope === 'site'}
            probingId={probingId}
            onSaveSoftLink={handleSaveSoftLink}
            onProbe={handleProbeBookmark}
            onEdit={openEditBookmark}
            onDelete={handleDeleteBookmark}
            draggable={canEditCurrentScope}
            onDragStart={setDraggedId}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDropReorder}
          />
        ))}
      </div>
    );
  };

  // Sections grouped by category when viewing "All Groups" (for Command / Bento / Directory clarity)
  const groupedSections = useMemo(() => {
    if (selectedGroupId !== null || query.trim()) {
      return null;
    }
    const sections: Array<{ group: ResolvedGroup; items: ResolvedBookmark[] }> = [];
    const assigned = new Set<string>();

    for (const { group } of orderedGroupTree) {
      const items = visibleBookmarks.filter((b) => b.group_ids.includes(group.id));
      if (items.length > 0 || group.is_mounted) {
        sections.push({ group, items });
        items.forEach((b) => assigned.add(`${b.id}:${b.is_projected ? 'p' : 'o'}`));
      }
    }

    const ungrouped = visibleBookmarks.filter((b) => !assigned.has(`${b.id}:${b.is_projected ? 'p' : 'o'}`));
    if (ungrouped.length > 0) {
      sections.push({
        group: {
          id: 0,
          user_id: scope === 'site' ? 0 : user?.id || 0,
          parent_id: null,
          name: '未分组',
          icon: 'folder',
          description: '',
          sort_order: 999,
          source_group_id: null,
          alias_name: null,
          effective_name: locale === 'en-US' ? 'Uncategorized' : '未分组',
          effective_icon: 'folder',
          is_mounted: false,
        },
        items: ungrouped,
      });
    }
    return sections;
  }, [orderedGroupTree, visibleBookmarks, selectedGroupId, query, scope, user, locale]);

  const templates: Array<{ id: HomepageTemplate; label: string; icon: React.ReactNode }> = [
    { id: 'command', label: t(locale, 'templateCommand'), icon: <PanelsTopLeft className="w-3.5 h-3.5" /> },
    { id: 'bento', label: t(locale, 'templateBento'), icon: <LayoutGrid className="w-3.5 h-3.5" /> },
    { id: 'directory', label: t(locale, 'templateDirectory'), icon: <SquareStack className="w-3.5 h-3.5" /> },
    { id: 'compact', label: t(locale, 'templateCompact'), icon: <List className="w-3.5 h-3.5" /> },
  ];

  const showSidebarTree = template === 'directory' || orderedGroupTree.length > 0;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Workspace Command Bar (Scope switcher + Command Search + Template selector) */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Scope Segmented Control: Physically distinguishes Company Public Nav (user_id=0) vs Personal Bookmarks */}
          <div className="flex items-center flex-wrap gap-3">
            <div
              role="tablist"
              aria-label="Navigation Scope"
              className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90"
            >
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'site'}
                onClick={() => onChangeScope('site')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  scope === 'site'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                {t(locale, 'publicNav')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'mine'}
                onClick={() => {
                  if (!user) {
                    onOpenAuth();
                    return;
                  }
                  onChangeScope('mine');
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  scope === 'mine'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                {t(locale, 'myBookmarks')}
              </button>
            </div>

            {user && scope === 'mine' && (
              <button
                type="button"
                onClick={() => onVisitProfile(user.username)}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                /{user.username} 公开主页 →
              </button>
            )}
          </div>

          {/* Template Switcher + Actions */}
          <div className="flex items-center flex-wrap gap-2.5">
            <div
              role="group"
              aria-label="Homepage Templates"
              className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90"
            >
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onChangeTemplate(tpl.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    template === tpl.id
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tpl.icon}
                  <span className="hidden sm:inline">{tpl.label}</span>
                </button>
              ))}
            </div>

            {canEditCurrentScope && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setGrpFormError(null);
                    setGrpModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  {t(locale, 'addGroup')}
                </button>
                <button
                  type="button"
                  onClick={openCreateBookmark}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t(locale, 'addBookmark')}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Ergonomic Search Row */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="relative ergo-input">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(locale, 'searchPlaceholder')}
              aria-label={t(locale, 'searchPlaceholder')}
              className="w-full pl-10 pr-9 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {scope === 'mine' && user && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={searchIncludeSite}
                onChange={(e) => onToggleSearchIncludeSite(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
              />
              {t(locale, 'includeSiteInSearch')}
            </label>
          )}

          {user && user.usage && user.limits && scope === 'mine' && (
            <div className="sm:ml-auto text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
              {user.tier.toUpperCase()} · {user.usage.bookmarks}/
              {user.limits.bookmarks === 0 ? '∞' : user.limits.bookmarks} 书签 · {user.usage.groups}/
              {user.limits.groups === 0 ? '∞' : user.limits.groups} 分组
            </div>
          )}
        </div>
      </section>

      {/* Main Split Workspace: Unlimited-Depth Group Tree + Bookmark Grid */}
      <div className={`grid grid-cols-1 ${showSidebarTree ? 'lg:grid-cols-[248px_minmax(0,1fr)]' : ''} gap-6 items-start`}>
        {showSidebarTree && (
          <aside className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1 lg:sticky lg:top-20">
            <button
              type="button"
              onClick={() => setSelectedGroupId(null)}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                selectedGroupId === null
                  ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="truncate">{t(locale, 'allGroups')}</span>
              <span className="text-xs font-mono tabular-nums text-slate-400">{activeBookmarks.length}</span>
            </button>

            <div className="pt-1 space-y-0.5">
              {orderedGroupTree.map(({ group, depth }) => {
                const count = activeBookmarks.filter((b) => b.group_ids.includes(group.id)).length;
                const isSelected = selectedGroupId === group.id;
                return (
                  <div
                    key={group.id}
                    className="flex items-center gap-1"
                    style={{ paddingLeft: `${Math.min(depth, 4) * 14}px` }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(group.id)}
                      className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs sm:text-sm transition-colors ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {depth > 0 && <ChevronRight className="w-3 h-3 text-slate-400 shrink-0" />}
                        {group.is_mounted ? (
                          <Link2 className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">{group.effective_name}</span>
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">{count}</span>
                    </button>
                    {canEditCurrentScope && group.is_mounted && !group.is_virtual && (
                      <button
                        type="button"
                        onClick={() => handleDetachGroup(group)}
                        title={t(locale, 'detachMount')}
                        aria-label={`${t(locale, 'detachMount')} ${group.effective_name}`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 shrink-0"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        <main className="space-y-6 min-w-0">
          {/* Pinned Quick Launch strip */}
          {pinnedBookmarks.length > 0 && selectedGroupId === null && template !== 'compact' && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide">
                  {t(locale, 'pinnedSection')}
                </h2>
                <span className="text-xs text-slate-400 tabular-nums">{pinnedBookmarks.length}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3">
                {pinnedBookmarks.map((bm) => (
                  <a
                    key={`pin-${bm.id}`}
                    href={`/go/${bm.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-blue-400 dark:hover:border-blue-600 transition-colors min-w-0"
                  >
                    <img
                      src={bm.icon_url}
                      alt={bm.title}
                      referrerPolicy="no-referrer"
                      className="w-7 h-7 rounded-md shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {bm.title}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate font-mono tabular-nums">
                        {bm.click_count} {t(locale, 'clicks')}
                      </p>
                    </div>
                  </a>
                ))}
              </div>
            </section>
          )}

          {/* Grouped View or Filtered Group View */}
          {groupedSections ? (
            <div className="space-y-7">
              {groupedSections.map(({ group, items }) => (
                <section key={`sec-${group.id}`} className="space-y-3">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 dark:border-slate-800 pb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {group.effective_name}
                      </h2>
                      {group.is_mounted && (
                        <span className="text-xs text-indigo-600 dark:text-indigo-400 truncate">
                          · {group.mounted_from_label || 'Mounted'}
                        </span>
                      )}
                      {group.description && (
                        <span className="hidden md:inline text-xs text-slate-400 truncate">
                          · {group.description}
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                      {items.length}
                    </span>
                  </div>
                  {renderGroupBookmarks(items)}
                </section>
              ))}
            </div>
          ) : (
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 pb-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {query.trim()
                    ? `搜索结果: “${query.trim()}”`
                    : activeGroups.find((g) => g.id === selectedGroupId)?.effective_name || t(locale, 'allGroups')}
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-400">{visibleBookmarks.length}</span>
              </div>
              {renderGroupBookmarks(visibleBookmarks)}
            </section>
          )}
        </main>
      </div>

      {/* Centered Dialog: Add / Edit Bookmark (Inputs allowed 100% full width inside centered modal!) */}
      {bmModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editingBm ? 'Edit Bookmark' : 'Add Bookmark'}
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingBm ? '编辑书签' : scope === 'site' ? '新增公共导航条目' : '新增个人书签'}
              </h3>
              <button
                type="button"
                onClick={() => setBmModalOpen(false)}
                aria-label={t(locale, 'close')}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitBookmark} className="p-5 space-y-4">
              {editingBm?.is_soft_link && (
                <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 text-xs text-blue-800 dark:text-blue-200">
                  此条目为实时软链接。修改标题、网址或描述将自动触发 Copy-on-Write，解绑为你自己的独立书签。
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="bm-url" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  目标网址 (URL)
                </label>
                <div className="flex gap-2">
                  <input
                    id="bm-url"
                    type="url"
                    required
                    value={bmUrl}
                    onChange={(e) => setBmUrl(e.target.value)}
                    placeholder="https://example.com"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                  />
                  <button
                    type="button"
                    disabled={bmFetching}
                    onClick={handleAutoFetchMeta}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    {bmFetching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    自动抓取
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="bm-title" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  标题
                </label>
                <input
                  id="bm-title"
                  type="text"
                  value={bmTitle}
                  onChange={(e) => setBmTitle(e.target.value)}
                  placeholder="留空则保存时自动抓取网页标题"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="bm-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  描述
                </label>
                <input
                  id="bm-desc"
                  type="text"
                  value={bmDesc}
                  onChange={(e) => setBmDesc(e.target.value)}
                  placeholder="简要说明用途或团队归属"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>

              {/* Multi-group M:N selector */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  所属分组（支持多选，一条收藏可归属多个分组）
                </span>
                <div className="max-h-32 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 p-2 grid grid-cols-2 gap-1.5 bg-slate-50 dark:bg-slate-950">
                  {activeGroups
                    .filter((g) => !g.is_virtual)
                    .map((g) => {
                      const checked = bmGroupIds.includes(g.id);
                      return (
                        <label
                          key={g.id}
                          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setBmGroupIds((prev) =>
                                e.target.checked ? [...prev, g.id] : prev.filter((id) => id !== g.id),
                              );
                            }}
                          />
                          <span className="truncate">{g.effective_name}</span>
                        </label>
                      );
                    })}
                </div>
              </div>

              <div className="flex items-center gap-6 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bmPublic}
                    onChange={(e) => setBmPublic(e.target.checked)}
                  />
                  公开可见（允许 /:username 访客与分组挂载投影）
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bmPinned}
                    onChange={(e) => setBmPinned(e.target.checked)}
                  />
                  置顶展示
                </label>
              </div>

              {bmFormError && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {bmFormError}
                </p>
              )}

              <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setBmModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {t(locale, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={bmSaving}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                >
                  {bmSaving ? '保存中…' : t(locale, 'save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Centered Dialog: Create or Mount Group */}
      {grpModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create or Mount Group"
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                新建分组 / 挂载外部或公共分组
              </h3>
              <button
                type="button"
                onClick={() => setGrpModalOpen(false)}
                aria-label={t(locale, 'close')}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateGroup} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="grp-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  分组名称
                </label>
                <input
                  id="grp-name"
                  type="text"
                  value={grpName}
                  onChange={(e) => setGrpName(e.target.value)}
                  placeholder="例如：生产运维工具（挂载分组时可留空继承原名）"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="grp-parent" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  上级父分组（无级嵌套，可选）
                </label>
                <select
                  id="grp-parent"
                  value={grpParentId}
                  onChange={(e) => setGrpParentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value="">顶级分组</option>
                  {activeGroups
                    .filter((g) => !g.is_virtual)
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.effective_name}
                      </option>
                    ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="grp-mount" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  挂载源分组（分组合并 / 叠加模式，自动环检测）
                </label>
                <select
                  id="grp-mount"
                  value={grpMountSourceId}
                  onChange={(e) => setGrpMountSourceId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value="">不挂载（创建独立分组）</option>
                  {siteGroups
                    .filter((g) => !g.is_virtual)
                    .map((g) => (
                      <option key={`s-${g.id}`} value={g.id}>
                        [公共导航] {g.effective_name}
                      </option>
                    ))}
                </select>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  挂载后仅实时投影源分组内的公开书签并递归展开子分组；支持在组内叠加本地条目覆盖投影项。
                </p>
              </div>

              {grpMountSourceId && (
                <div className="space-y-1.5">
                  <label htmlFor="grp-alias" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    挂载别名（可选）
                  </label>
                  <input
                    id="grp-alias"
                    type="text"
                    value={grpAlias}
                    onChange={(e) => setGrpAlias(e.target.value)}
                    placeholder="自定义此挂载分组的显示名称"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="grp-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  备注描述
                </label>
                <input
                  id="grp-desc"
                  type="text"
                  value={grpDesc}
                  onChange={(e) => setGrpDesc(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              {grpFormError && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {grpFormError}
                </p>
              )}

              <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setGrpModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                >
                  {t(locale, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={grpSaving}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                >
                  {grpSaving ? '创建中…' : t(locale, 'create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
