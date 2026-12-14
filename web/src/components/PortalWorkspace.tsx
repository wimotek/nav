import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  ChevronRight,
  Folder,
  FolderPlus,
  Globe,
  Home,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  PanelsTopLeft,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  SquareStack,
  Star,
  Unlink,
  Unlock,
  User,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import { compareBookmarks, getRatingSourceFullLabel } from '../lib/qualitySort';
import type {
  BookmarkSortMode,
  HomepageTemplate,
  Locale,
  PublicUser,
  ResolvedBookmark,
  ResolvedGroup,
  ScopeType,
} from '../types/nav';
import { BookmarkCard } from './BookmarkCard';
import { DesktopDashboard } from './DesktopDashboard';
import { EndpointEditorList, type EndpointEditorItem } from './EndpointIcons';
import { useToast } from './ToastProvider';

interface PortalWorkspaceProps {
  user: PublicUser | null;
  locale: Locale;
  isDarkTheme: boolean;
  siteGroups: ResolvedGroup[];
  siteBookmarks: ResolvedBookmark[];
  mineGroups: ResolvedGroup[];
  mineBookmarks: ResolvedBookmark[];
  scope: ScopeType;
  template: HomepageTemplate;
  defaultTemplate: HomepageTemplate | null;
  immersiveMode: boolean;
  searchIncludeSite: boolean;
  onChangeScope: (scope: ScopeType) => void;
  onChangeTemplate: (tpl: HomepageTemplate) => void;
  onSetDefaultTemplate: (tpl: HomepageTemplate) => Promise<void>;
  onToggleImmersive: () => void;
  onUserUpdated: (user: PublicUser) => void;
  onToggleSearchIncludeSite: (val: boolean) => void;
  onRefresh: () => Promise<void>;
  onOpenAuth: () => void;
  onVisitProfile: (username: string) => void;
}

export function PortalWorkspace({
  user,
  locale,
  isDarkTheme,
  siteGroups,
  siteBookmarks,
  mineGroups,
  mineBookmarks,
  scope,
  template,
  defaultTemplate,
  immersiveMode,
  searchIncludeSite,
  onChangeScope,
  onChangeTemplate,
  onSetDefaultTemplate,
  onToggleImmersive,
  onUserUpdated,
  onToggleSearchIncludeSite,
  onRefresh,
  onOpenAuth,
  onVisitProfile,
}: PortalWorkspaceProps) {
  const toast = useToast();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [sortMode, setSortMode] = useState<BookmarkSortMode>('quality');
  const [qualityFilter, setQualityFilter] = useState<'all' | 'pinned' | 'high' | 'manual' | 'machine' | 'unrated'>('all');
  const [probingId, setProbingId] = useState<number | null>(null);
  const [draggedId, setDraggedId] = useState<number | null>(null);

  // Bookmark Modal state
  const [bmModalOpen, setBmModalOpen] = useState(false);
  const [editingBm, setEditingBm] = useState<ResolvedBookmark | null>(null);
  const [bmTitle, setBmTitle] = useState('');
  const [bmLinks, setBmLinks] = useState<EndpointEditorItem[]>([
    { url: '', label: '主入口', note: '', icon: 'number', is_default: true, skip_health_check: false },
  ]);
  const [probingLinkId, setProbingLinkId] = useState<number | null>(null);
  const [bmDesc, setBmDesc] = useState('');
  const [bmIcon, setBmIcon] = useState('');
  const [bmPublic, setBmPublic] = useState(true);
  const [bmPinned, setBmPinned] = useState(false);
  const [bmRating, setBmRating] = useState<number>(0);
  const [bmRatingNote, setBmRatingNote] = useState('');
  const [bmRatingTouched, setBmRatingTouched] = useState(false);
  const [bmUnlocking, setBmUnlocking] = useState(false);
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

  // Filtered & sorted bookmarks (honoring search_include_site when searching in 'mine' scope!)
  const visibleBookmarks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (b: ResolvedBookmark) =>
      !q ||
      b.title.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q) ||
      (b.rating_note || '').toLowerCase().includes(q) ||
      (b.links ?? []).some(
        (l) =>
          l.url.toLowerCase().includes(q) ||
          l.label.toLowerCase().includes(q) ||
          l.note.toLowerCase().includes(q),
      );

    const matchesQuality = (b: ResolvedBookmark) => {
      switch (qualityFilter) {
        case 'pinned':
          return b.is_pinned;
        case 'high':
          return b.rating >= 4;
        case 'manual':
          return b.rating_source === 'manual';
        case 'machine':
          return b.rating_source === 'ai' || b.rating_source === 'auto';
        case 'unrated':
          return b.rating === 0 || b.rating_source === 'none';
        default:
          return true;
      }
    };

    let list = activeBookmarks.filter((b) => {
      if (selectedGroupTreeIds && !b.group_ids.some((gid) => selectedGroupTreeIds.has(gid))) {
        return false;
      }
      return matchesQuery(b) && matchesQuality(b);
    });

    if (q && scope === 'mine' && searchIncludeSite) {
      const seenCanon = new Set(list.map((b) => b.canonical_url));
      const siteHits = siteBookmarks.filter(
        (b) => matchesQuery(b) && matchesQuality(b) && !seenCanon.has(b.canonical_url),
      );
      list = [...list, ...siteHits];
    }

    return [...list].sort((a, b) => compareBookmarks(a, b, sortMode));
  }, [activeBookmarks, siteBookmarks, query, scope, searchIncludeSite, selectedGroupTreeIds, qualityFilter, sortMode]);

  const pinnedBookmarks = useMemo(
    () => (query.trim() || qualityFilter !== 'all' ? [] : visibleBookmarks.filter((b) => b.is_pinned)),
    [visibleBookmarks, query, qualityFilter],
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
    setBmLinks([
      { url: '', label: '主入口', note: '', icon: 'number', is_default: true, skip_health_check: false },
    ]);
    setBmDesc('');
    setBmIcon('');
    setBmPublic(true);
    setBmPinned(false);
    setBmRating(0);
    setBmRatingNote('');
    setBmRatingTouched(false);
    setBmGroupIds(selectedGroupId && selectedGroupId > 0 ? [selectedGroupId] : []);
    setBmFormError(null);
    setBmModalOpen(true);
  };

  const openEditBookmark = (bm: ResolvedBookmark) => {
    setEditingBm(bm);
    setBmTitle(bm.title);
    setBmLinks(
      bm.links && bm.links.length > 0
        ? bm.links.map((l) => ({
            id: l.id,
            url: l.url,
            label: l.label,
            note: l.note,
            icon: l.icon,
            is_default: l.is_default,
            skip_health_check: l.skip_health_check,
            health_status: l.health_status,
            health_code: l.health_code,
            health_error: l.health_error,
            latency_ms: l.latency_ms,
          }))
        : [{ url: bm.url, label: '主入口', note: '', icon: 'number', is_default: true, skip_health_check: false }],
    );
    setBmDesc(bm.description);
    setBmIcon(bm.icon_url);
    setBmPublic(bm.is_public);
    setBmPinned(bm.is_pinned);
    setBmRating(bm.rating);
    setBmRatingNote(bm.rating_note || '');
    setBmRatingTouched(false);
    setBmGroupIds(bm.group_ids.filter((id) => id > 0));
    setBmFormError(null);
    setBmModalOpen(true);
  };

  const handleAutoFetchMeta = async () => {
    const defaultRow = bmLinks.find((l) => l.is_default) ?? bmLinks[0];
    const targetUrl = defaultRow?.url?.trim() || '';
    if (!targetUrl) {
      setBmFormError('请先在默认连接地址中输入有效的 http:// 或 https:// 网址');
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
        body: { url: targetUrl },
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

  const handleProbeSingleLink = async (linkId: number) => {
    if (!editingBm) return;
    setProbingLinkId(linkId);
    try {
      const res = await apiRequest<{
        health_status: string;
        links: ResolvedBookmark['links'];
      }>(`/api/bookmarks/${editingBm.id}/probe`, {
        method: 'POST',
        body: { link_id: linkId },
      });
      if (Array.isArray(res.links)) {
        const byId = new Map(res.links.map((l) => [l.id, l]));
        setBmLinks((prev) =>
          prev.map((row) => {
            const fresh = row.id ? byId.get(row.id) : undefined;
            if (!fresh) return row;
            return {
              ...row,
              health_status: fresh.health_status,
              health_code: fresh.health_code,
              health_error: fresh.health_error,
              latency_ms: fresh.latency_ms,
            };
          }),
        );
        const probed = byId.get(linkId);
        if (probed?.health_status === 'ok') {
          toast.success(`线路可达：${probed.label || probed.url}${probed.latency_ms != null ? ` (${probed.latency_ms}ms)` : ''}`);
        } else if (probed?.health_status === 'skipped') {
          toast.info(`已跳过检测：${probed.label || probed.url} (${probed.health_error || '内网限制'})`);
        } else {
          toast.warning(`线路不可达：${probed?.label || linkId} (${probed?.health_error || probed?.health_code || '连接失败'})`);
        }
      }
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '单线路探测失败');
    } finally {
      setProbingLinkId(null);
    }
  };

  const handleSetDefaultLink = async (bm: ResolvedBookmark, linkId: number) => {
    if (!user) {
      onOpenAuth();
      return;
    }
    try {
      const res = await apiRequest<{ detachedFromSoftLink: boolean; bookmark: ResolvedBookmark }>(
        `/api/bookmarks/${bm.id}/default-link`,
        {
          method: 'PUT',
          body: { link_id: linkId },
        },
      );
      toast.success(
        res.detachedFromSoftLink
          ? `已切换「${bm.title}」默认入口，并触发断链落地（未修改原公共书签）`
          : `已切换「${bm.title}」的默认连接地址`,
      );
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换默认地址失败');
    }
  };

  const handleSubmitBookmark = async (e: React.FormEvent) => {
    e.preventDefault();
    setBmFormError(null);
    const cleanedLinks = bmLinks
      .map((row) => ({
        id: row.id,
        url: row.url.trim(),
        label: (row.label || '').trim(),
        note: (row.note || '').trim(),
        icon: row.icon || 'number',
        is_default: Boolean(row.is_default),
        skip_health_check: Boolean(row.skip_health_check),
      }))
      .filter((row) => row.url.length > 0);

    if (cleanedLinks.length === 0) {
      setBmFormError('请至少填写一个有效的 http:// 或 https:// 连接地址');
      return;
    }
    for (const row of cleanedLinks) {
      if (!row.url.startsWith('http://') && !row.url.startsWith('https://')) {
        setBmFormError(`仅支持 http:// 或 https:// 协议网址：${row.url}`);
        return;
      }
    }
    if (!cleanedLinks.some((r) => r.is_default)) {
      cleanedLinks[0].is_default = true;
    }
    const defaultRow = cleanedLinks.find((r) => r.is_default) ?? cleanedLinks[0];

    setBmSaving(true);
    try {
      if (editingBm) {
        const patchBody: Record<string, unknown> = {
          title: bmTitle.trim(),
          url: defaultRow.url,
          links: cleanedLinks,
          description: bmDesc.trim(),
          icon_url: bmIcon.trim(),
          is_public: bmPublic,
          is_pinned: bmPinned,
          group_ids: bmGroupIds,
        };
        if (bmRatingTouched) {
          patchBody['rating'] = bmRating;
          patchBody['rating_note'] = bmRatingNote.trim();
        }
        const res = await apiRequest<{ detachedFromSoftLink: boolean }>(`/api/bookmarks/${editingBm.id}`, {
          method: 'PUT',
          body: patchBody,
        });
        toast.success(
          res.detachedFromSoftLink
            ? '已保存并触发 Copy-on-Write，解绑为独立书签（原公共记录不受影响）'
            : bmRatingTouched
              ? '书签与人工精修评分已保存'
              : '书签已更新',
        );
      } else {
        await apiRequest('/api/bookmarks', {
          method: 'POST',
          body: {
            scope,
            title: bmTitle.trim(),
            url: defaultRow.url,
            links: cleanedLinks,
            description: bmDesc.trim(),
            icon_url: bmIcon.trim(),
            is_public: bmPublic,
            is_pinned: bmPinned,
            rating: bmRating > 0 ? bmRating : undefined,
            rating_note: bmRatingNote.trim() || undefined,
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

  const handleQuickRate = async (bm: ResolvedBookmark, rating: number) => {
    try {
      await apiRequest(`/api/bookmarks/${bm.id}/rating`, {
        method: 'PUT',
        body: { rating, channel: 'manual' },
      });
      toast.success(`已人工精修评价「${bm.title}」为 ${rating}★（机器评分将自动跳过）`);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '评分失败');
    }
  };

  const handleTogglePin = async (bm: ResolvedBookmark) => {
    try {
      const nextPinned = !bm.is_pinned;
      await apiRequest(`/api/bookmarks/${bm.id}/pin`, {
        method: 'PUT',
        body: { is_pinned: nextPinned, channel: 'manual' },
      });
      toast.success(nextPinned ? `已人工置顶「${bm.title}」` : `已取消置顶「${bm.title}」`);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新置顶失败');
    }
  };

  const handleUnlockEditingRating = async () => {
    if (!editingBm) return;
    setBmUnlocking(true);
    try {
      const res = await apiRequest<{ bookmark: ResolvedBookmark }>(`/api/bookmarks/${editingBm.id}/rating/lock`, {
        method: 'DELETE',
      });
      setEditingBm(res.bookmark);
      setBmRating(res.bookmark.rating);
      setBmRatingTouched(false);
      toast.success('已解除人工评分锁定，后续允许规则或 AI 自动重新评估');
      await onRefresh();
    } catch (err) {
      setBmFormError(err instanceof Error ? err.message : '解除锁定失败');
    } finally {
      setBmUnlocking(false);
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
        health_status: 'ok' | 'degraded' | 'unreachable' | 'unknown';
        aggregated?: {
          okCount: number;
          unreachableCount: number;
          skippedCount: number;
          error: string;
          code: number | null;
        };
        probe?: { ok: boolean; statusCode: number | null; methodUsed: string; latencyMs: number; error: string | null };
      }>(`/api/bookmarks/${bm.id}/probe`, { method: 'POST' });
      if (res.health_status === 'ok') {
        const extra = res.probe?.statusCode ? ` (${res.probe.methodUsed} ${res.probe.statusCode}, ${res.probe.latencyMs}ms)` : '';
        toast.success(`探测可达：${bm.title}${extra}`);
      } else if (res.health_status === 'degraded') {
        toast.warning(`部分线路异常：${bm.title}（${res.aggregated?.error || '存在不可达备用线路'}）`);
      } else if (res.health_status === 'unknown') {
        toast.info(`已跳过探测：${bm.title}（全部线路已设为跳过或受内网策略限制）`);
      } else {
        toast.warning(`探测不可达：${bm.title} (${res.aggregated?.error || res.probe?.error || res.probe?.statusCode || '连接失败'})`);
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

  const handlePinToDashboard = async (bm: ResolvedBookmark) => {
    if (!user) {
      onOpenAuth();
      return;
    }
    try {
      const res = await apiRequest<{ deduplicated: boolean }>('/api/dashboard/items/from-bookmark', {
        method: 'POST',
        body: { bookmark_id: bm.id },
      });
      toast.success(
        res.deduplicated
          ? `「${bm.title}」已在你的默认个人桌面中`
          : `已将「${bm.title}」加入个人桌面`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加入个人桌面失败');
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
      setSortMode('manual');
      toast.success('拖拽排序已保存');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '排序保存失败');
    }
  };

  const handleMoveBookmarkStep = async (bm: ResolvedBookmark, delta: number) => {
    if (!canEditCurrentScope || bm.is_projected) return;
    const ids = visibleBookmarks.filter((b) => !b.is_projected).map((b) => b.id);
    const idx = ids.indexOf(bm.id);
    if (idx < 0) return;
    const targetIdx = Math.max(0, Math.min(ids.length - 1, idx + delta));
    if (targetIdx === idx) return;
    ids.splice(idx, 1);
    ids.splice(targetIdx, 0, bm.id);

    const remainingIds = activeBookmarks
      .filter((b) => !b.is_projected && !ids.includes(b.id))
      .map((b) => b.id);
    try {
      await apiRequest('/api/bookmarks/reorder', {
        method: 'POST',
        body: { ordered_ids: [...ids, ...remainingIds] },
      });
      toast.success(`已调整「${bm.title}」排序`);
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

    const showManualArrows = sortMode === 'manual' && canEditCurrentScope;

    if (template === 'compact') {
      return (
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="hidden md:grid grid-cols-[minmax(0,1.5fr)_minmax(130px,0.7fr)_96px_64px_196px] items-center gap-3 px-4 py-2 text-[11px] font-medium text-slate-400 dark:text-slate-500 bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200/80 dark:border-slate-800 rounded-t-xl">
            <span>名称与说明</span>
            <span>域名</span>
            <span className="text-right">质量评分</span>
            <span className="text-right">访问</span>
            <span className="text-right pr-1">操作</span>
          </div>
          {groupBookmarks.map((bm, idx) => (
            <BookmarkCard
              key={`${bm.id}-${bm.is_projected ? 'p' : 'o'}-${bm.group_ids.join('_')}`}
              bookmark={bm}
              template="compact"
              locale={locale}
              canEdit={canEditCurrentScope}
              canSaveToMine={scope === 'site'}
              canPinToDashboard={Boolean(user)}
              probingId={probingId}
              onSaveSoftLink={handleSaveSoftLink}
              onPinToDashboard={handlePinToDashboard}
              onProbe={handleProbeBookmark}
              onEdit={openEditBookmark}
              onDelete={handleDeleteBookmark}
              onQuickRate={handleQuickRate}
              onTogglePin={handleTogglePin}
              onSetDefaultLink={handleSetDefaultLink}
              draggable={canEditCurrentScope}
              showManualMove={showManualArrows}
              canMovePrev={idx > 0}
              canMoveNext={idx < groupBookmarks.length - 1}
              onMoveStep={handleMoveBookmarkStep}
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
        ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5'
        : template === 'directory'
          ? 'grid-cols-1 xl:grid-cols-2 gap-3'
          : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4';

    return (
      <div className={`grid ${gridCols}`}>
        {groupBookmarks.map((bm, idx) => (
          <BookmarkCard
            key={`${bm.id}-${bm.is_projected ? 'p' : 'o'}-${bm.group_ids.join('_')}`}
            bookmark={bm}
            template={template}
            locale={locale}
            canEdit={canEditCurrentScope}
            canSaveToMine={scope === 'site'}
            canPinToDashboard={Boolean(user)}
            probingId={probingId}
            onSaveSoftLink={handleSaveSoftLink}
            onPinToDashboard={handlePinToDashboard}
            onProbe={handleProbeBookmark}
            onEdit={openEditBookmark}
            onDelete={handleDeleteBookmark}
            onQuickRate={handleQuickRate}
            onTogglePin={handleTogglePin}
            onSetDefaultLink={handleSetDefaultLink}
            draggable={canEditCurrentScope}
            showManualMove={showManualArrows}
            canMovePrev={idx > 0}
            canMoveNext={idx < groupBookmarks.length - 1}
            onMoveStep={handleMoveBookmarkStep}
            onDragStart={setDraggedId}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDropReorder}
          />
        ))}
      </div>
    );
  };

  // Sections grouped by category when viewing "All Groups"
  const groupedSections = useMemo(() => {
    if (selectedGroupId !== null || query.trim() || qualityFilter !== 'all' || sortMode !== 'quality') {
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
  }, [orderedGroupTree, visibleBookmarks, selectedGroupId, query, qualityFilter, sortMode, scope, user, locale]);

  // Personal Multi-Desktop View: renders full-bleed edge-to-edge with animated bottom dot switcher
  if (template === 'desktop') {
    return (
      <DesktopDashboard
        user={user}
        locale={locale}
        isDarkTheme={isDarkTheme}
        siteBookmarks={siteBookmarks}
        mineBookmarks={mineBookmarks}
        isDefaultView={defaultTemplate === 'desktop'}
        immersiveMode={immersiveMode}
        onToggleImmersive={onToggleImmersive}
        onChangeTemplate={onChangeTemplate}
        onUserUpdated={onUserUpdated}
        onOpenAuth={onOpenAuth}
      />
    );
  }

  const templates: Array<{ id: HomepageTemplate; label: string; icon: React.ReactNode }> = [
    { id: 'desktop', label: t(locale, 'templateDesktop'), icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
    { id: 'command', label: t(locale, 'templateCommand'), icon: <PanelsTopLeft className="w-3.5 h-3.5" /> },
    { id: 'bento', label: t(locale, 'templateBento'), icon: <LayoutGrid className="w-3.5 h-3.5" /> },
    { id: 'directory', label: t(locale, 'templateDirectory'), icon: <SquareStack className="w-3.5 h-3.5" /> },
    { id: 'compact', label: t(locale, 'templateCompact'), icon: <List className="w-3.5 h-3.5" /> },
  ];

  // Clear layout differentiation: Directory & Compact use a left group tree sidebar; Command & Bento use full-width horizontal group tabs!
  const showSidebarTree = (template === 'directory' || template === 'compact') && orderedGroupTree.length > 0;
  const showHorizontalGroupTabs = (template === 'command' || template === 'bento') && orderedGroupTree.length > 0;
  const isCurrentDefault = Boolean(user && defaultTemplate === template);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-5 space-y-5">
      {/* Streamlined 2-Row Workspace Control Header */}
      <section className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-5 py-3.5 space-y-3">
        {/* Row 1: Scope + 5-Style Switcher + Default Toggle + Primary Actions */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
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
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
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
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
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

          <div className="flex items-center flex-wrap gap-2">
            <div
              role="group"
              aria-label="Homepage Templates"
              className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 overflow-x-auto max-w-full"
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
                  <span>{tpl.label}</span>
                </button>
              ))}
            </div>

            {user && (
              <button
                type="button"
                onClick={() => void onSetDefaultTemplate(template)}
                disabled={isCurrentDefault}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                  isCurrentDefault
                    ? 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 cursor-default'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {isCurrentDefault ? <Check className="w-3.5 h-3.5" /> : <Home className="w-3.5 h-3.5" />}
                {isCurrentDefault ? t(locale, 'isDefaultView') : t(locale, 'setAsDefaultView')}
              </button>
            )}

            {canEditCurrentScope && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setGrpFormError(null);
                    setGrpModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  {t(locale, 'addGroup')}
                </button>
                <button
                  type="button"
                  onClick={openCreateBookmark}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t(locale, 'addBookmark')}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Row 2: Compact Search + Inline Quality Filter + Sort Mode */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 min-w-0">
            <div className="relative w-full sm:max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t(locale, 'searchPlaceholder')}
                aria-label={t(locale, 'searchPlaceholder')}
                className="w-full pl-9 pr-8 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {scope === 'mine' && user && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={searchIncludeSite}
                  onChange={(e) => onToggleSearchIncludeSite(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
                />
                {t(locale, 'includeSiteInSearch')}
              </label>
            )}
          </div>

          <div className="flex items-center flex-wrap gap-2 justify-between lg:justify-end">
            <div role="group" aria-label="质量筛选" className="flex items-center flex-wrap gap-1">
              {(
                [
                  { id: 'all', label: t(locale, 'filterAll') },
                  { id: 'pinned', label: t(locale, 'filterPinned') },
                  { id: 'high', label: t(locale, 'filterHighRated') },
                  { id: 'manual', label: t(locale, 'filterManual') },
                  { id: 'machine', label: t(locale, 'filterMachine') },
                  { id: 'unrated', label: t(locale, 'filterUnrated') },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setQualityFilter(f.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    qualityFilter === f.id
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 pl-1">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <select
                aria-label="排序方式"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as BookmarkSortMode)}
                className="px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              >
                <option value="quality">{t(locale, 'sortQuality')}</option>
                <option value="rating">{t(locale, 'sortRating')}</option>
                <option value="clicks">{t(locale, 'sortClicks')}</option>
                <option value="manual">{t(locale, 'sortManual')}</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Horizontal Category Bar for Sidebar-Free Views (Command & Bento) */}
      {showHorizontalGroupTabs && (
        <div className="flex items-center justify-between gap-4 border-b border-slate-200/80 dark:border-slate-800 pb-2.5 overflow-x-auto">
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSelectedGroupId(null)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                selectedGroupId === null
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {t(locale, 'allGroups')}
              <span className="ml-1.5 font-mono tabular-nums opacity-75">{activeBookmarks.length}</span>
            </button>
            {orderedGroupTree.map(({ group, depth }) => {
              const count = activeBookmarks.filter((b) => b.group_ids.includes(group.id)).length;
              const isSelected = selectedGroupId === group.id;
              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => setSelectedGroupId(group.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                    isSelected
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {depth > 0 && <ChevronRight className="w-3 h-3 opacity-50" />}
                  {group.is_mounted && <Link2 className="w-3 h-3 text-indigo-500" />}
                  <span>{group.effective_name}</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-60">{count}</span>
                </button>
              );
            })}
          </div>

          {user && user.usage && user.limits && scope === 'mine' && (
            <span className="hidden md:inline text-xs text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0">
              {user.tier.toUpperCase()} · {user.usage.bookmarks}/
              {user.limits.bookmarks === 0 ? '∞' : user.limits.bookmarks} 书签
            </span>
          )}
        </div>
      )}

      {/* Main Content Layout: Split Sidebar (Directory / Compact) vs Full-Width (Command / Bento) */}
      <div
        className={`grid grid-cols-1 ${
          showSidebarTree
            ? template === 'compact'
              ? 'lg:grid-cols-[232px_minmax(0,1fr)]'
              : 'lg:grid-cols-[260px_minmax(0,1fr)]'
            : ''
        } gap-6 items-start`}
      >
        {showSidebarTree && (
          <aside className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1 lg:sticky lg:top-20">
            <div className="px-2.5 pb-1.5 mb-1 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">分组目录</span>
              <span className="text-[11px] font-mono tabular-nums text-slate-400">{orderedGroupTree.length}</span>
            </div>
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

        <main className="space-y-7 min-w-0">
          {/* Pinned Quick-Launch Strip (Refined horizontal launcher in Command mode) */}
          {pinnedBookmarks.length > 0 && selectedGroupId === null && template === 'command' && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide">
                  {t(locale, 'pinnedSection')}
                </h2>
                <span className="text-xs text-slate-400 font-mono tabular-nums">{pinnedBookmarks.length}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {pinnedBookmarks.map((bm) => (
                  <a
                    key={`pin-${bm.id}`}
                    href={`/go/${bm.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex items-center gap-3 p-3 rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-blue-400 dark:hover:border-blue-600 hover:shadow-xs transition-all min-w-0"
                  >
                    <div className="w-9 h-9 rounded-lg bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0 overflow-hidden">
                      <img
                        src={bm.icon_url}
                        alt={bm.title}
                        referrerPolicy="no-referrer"
                        className="w-6 h-6 rounded object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate">
                        {bm.title}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono tabular-nums flex items-center gap-1.5 mt-0.5">
                        {bm.rating > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-semibold">
                            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-500" />
                            {bm.rating}
                          </span>
                        )}
                        {bm.rating > 0 && <span aria-hidden="true">·</span>}
                        <span>
                          {bm.click_count} {t(locale, 'clicks')}
                        </span>
                      </p>
                    </div>
                  </a>
                ))}
              </div>
            </section>
          )}

          {/* Grouped View or Filtered Group View */}
          {groupedSections ? (
            <div className="space-y-8">
              {groupedSections.map(({ group, items }) => (
                <section key={`sec-${group.id}`} className="space-y-3.5">
                  <div className="flex items-center justify-between gap-3 pb-2 border-b border-slate-200/80 dark:border-slate-800">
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
            <section className="space-y-3.5">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200/80 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {query.trim()
                      ? `搜索结果: “${query.trim()}”`
                      : selectedGroupId !== null
                        ? activeGroups.find((g) => g.id === selectedGroupId)?.effective_name || t(locale, 'allGroups')
                        : qualityFilter !== 'all'
                          ? `质量筛选结果`
                          : sortMode === 'rating'
                            ? t(locale, 'sortRating')
                            : sortMode === 'clicks'
                              ? t(locale, 'sortClicks')
                              : t(locale, 'sortManual')}
                  </h2>
                  {sortMode === 'manual' && canEditCurrentScope && (
                    <span className="text-xs text-blue-600 dark:text-blue-400">
                      · 可拖拽卡片或点击上下箭头调整顺序
                    </span>
                  )}
                </div>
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
          <div className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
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
            <form onSubmit={handleSubmitBookmark} className="p-5 space-y-4 overflow-y-auto">
              {editingBm?.is_soft_link && (
                <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 text-xs text-blue-800 dark:text-blue-200">
                  此条目为实时软链接。修改评分、置顶或分组不会解绑；修改标题、连接地址、备注或切换默认线路时会立即触发 Copy-on-Write 断链落地为独立书签，绝不回写源公共记录。
                </div>
              )}

              <EndpointEditorList
                links={bmLinks}
                onChange={setBmLinks}
                showSkipHealth={true}
                onAutoFetchDefault={handleAutoFetchMeta}
                fetchingMeta={bmFetching}
                probingLinkId={probingLinkId}
                onProbeSingleLink={editingBm ? handleProbeSingleLink : undefined}
              />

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

              {/* Content Quality Rating & Provenance Section */}
              <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    内容质量评分（人工精修优先于机器评分）
                  </span>
                  {editingBm && (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                      {editingBm.rating_source === 'manual' && (
                        <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      )}
                      {getRatingSourceFullLabel(editingBm.rating_source)}
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1" role="group" aria-label="选择星级评分">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => {
                          setBmRating(star);
                          setBmRatingTouched(true);
                        }}
                        aria-label={`设为 ${star} 星`}
                        className="p-1 rounded-md hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors"
                      >
                        <Star
                          className={`w-5 h-5 ${
                            star <= bmRating
                              ? 'fill-amber-400 text-amber-500'
                              : 'text-slate-300 dark:text-slate-600'
                          }`}
                        />
                      </button>
                    ))}
                    <span className="ml-1.5 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {bmRating > 0 ? `${bmRating} / 5` : '未评分'}
                    </span>
                  </div>

                  {editingBm?.rating_source === 'manual' && (
                    <button
                      type="button"
                      disabled={bmUnlocking}
                      onClick={handleUnlockEditingRating}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Unlock className="w-3 h-3" />
                      {bmUnlocking ? '解除中…' : '解除人工锁定'}
                    </button>
                  )}
                </div>

                <input
                  type="text"
                  value={bmRatingNote}
                  onChange={(e) => {
                    setBmRatingNote(e.target.value);
                    setBmRatingTouched(true);
                  }}
                  placeholder="评价依据（可选），例如：核心生产平台，团队日均高频访问"
                  aria-label="评价依据"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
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
                  人工置顶推荐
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
