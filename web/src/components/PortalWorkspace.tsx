import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Home,
  Keyboard,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  List,
  Lock,
  Maximize2,
  PanelsTopLeft,
  Plus,
  Search,
  ShieldCheck,
  SquareStack,
  Star,
  Trash2,
  Unlink,
  Unlock,
  User,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import { compareBookmarks, getRatingSourceFullLabel } from '../lib/qualitySort';
import { resolveSelectedGroupAfterLoad } from '../lib/viewPosition';
import {
  computeExpandedTreeIdsForActiveGroup,
  computeHorizontalGroupNav,
  detectHorizontalSwipe,
  getDescendantGroupIds,
  resolveFocusedGroupId,
  toggleTreeNodeExpanded,
  type NavigationShortcutsConfig,
} from '../lib/workspaceRules';
import type {
  BookmarkSortMode,
  DashboardDesktop,
  DashboardItem,
  HomepageTemplate,
  Locale,
  PublicUser,
  ResolvedBookmark,
  ResolvedGroup,
  ScopeType,
} from '../types/nav';
import { BookmarkCard } from './BookmarkCard';
import { ConfirmDialog } from './ConfirmDialog';
import { DesktopDashboard, type DesktopNavSignal } from './DesktopDashboard';
import { EndpointEditorList, type EndpointEditorItem } from './EndpointIcons';
import { IconSvgEditor } from './IconSvgEditor';
import { useToast } from './ToastProvider';
import { WorkbenchFocusHeader } from './WorkbenchFocusHeader';

interface PortalWorkspaceProps {
  user: PublicUser | null;
  authReady?: boolean;
  navDataReady?: boolean;
  locale: Locale;
  isDarkTheme: boolean;
  siteGroups: ResolvedGroup[];
  siteBookmarks: ResolvedBookmark[];
  mineGroups: ResolvedGroup[];
  mineBookmarks: ResolvedBookmark[];
  scope: ScopeType;
  template: HomepageTemplate;
  defaultTemplate: HomepageTemplate | null;
  defaultFocusMode?: boolean;
  immersiveMode: boolean;
  workbenchFocusMode?: boolean;
  rememberedFocusGroupId?: number | null;
  searchIncludeSite: boolean;
  shortcutsConfig?: NavigationShortcutsConfig;
  desktopNavSignal?: DesktopNavSignal | null;
  selectedGroupId: number | null;
  persistedDesktopId?: number | null;
  restoredScrollState?: {
    seq: number;
    scrollY: number;
    visibleSectionGroupId: number | null;
  };
  onSelectGroup: (groupId: number | null, options?: { preserveScroll?: boolean }) => void;
  onActiveDesktopChange?: (desktopId: number) => void;
  onPersistScrollPosition?: (scrollY: number, visibleSectionGroupId: number | null) => void;
  onChangeScope: (scope: ScopeType) => void;
  onChangeTemplate: (tpl: HomepageTemplate) => void;
  onSetDefaultTemplate: (tpl: HomepageTemplate) => Promise<void>;
  onSetDefaultFocusMode?: () => Promise<void>;
  onToggleImmersive: () => void;
  onToggleWorkbenchFocus?: (enabled: boolean) => void;
  onUserUpdated: (user: PublicUser) => void;
  onToggleSearchIncludeSite: (val: boolean) => void;
  onRefresh: () => Promise<void>;
  onOpenAuth: () => void;
  onVisitProfile: (username: string) => void;
  onOpenShortcuts?: () => void;
  onToggleDropBox?: () => void;
  onSyncShortcutsFromServer?: (rawJson: string) => void;
  onSwitchToWorkbench?: () => void;
  onSwitchToPublic?: () => void;
}

export function PortalWorkspace({
  user,
  authReady = true,
  navDataReady = true,
  locale,
  isDarkTheme,
  siteGroups,
  siteBookmarks,
  mineGroups,
  mineBookmarks,
  scope,
  template,
  defaultTemplate,
  defaultFocusMode = false,
  immersiveMode,
  workbenchFocusMode = false,
  rememberedFocusGroupId = null,
  searchIncludeSite,
  shortcutsConfig,
  desktopNavSignal,
  selectedGroupId,
  persistedDesktopId,
  restoredScrollState,
  onSelectGroup,
  onActiveDesktopChange,
  onPersistScrollPosition,
  onChangeScope,
  onChangeTemplate,
  onSetDefaultTemplate,
  onSetDefaultFocusMode,
  onToggleImmersive,
  onToggleWorkbenchFocus,
  onUserUpdated,
  onToggleSearchIncludeSite,
  onRefresh,
  onOpenAuth,
  onVisitProfile,
  onOpenShortcuts,
  onToggleDropBox,
  onSyncShortcutsFromServer,
  onSwitchToWorkbench,
  onSwitchToPublic,
}: PortalWorkspaceProps) {
  const toast = useToast();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const swipeTouchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const prevSortModeRef = useRef<BookmarkSortMode>('quality');
  const lastRestoredScrollSeqRef = useRef<number>(0);
  const scrollReadyRef = useRef<boolean>(false);

  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<BookmarkSortMode>('quality');
  const [qualityFilter, setQualityFilter] = useState<'all' | 'pinned' | 'high' | 'manual' | 'machine' | 'unrated'>('all');
  const [probingId, setProbingId] = useState<number | null>(null);
  const [draggedId, setDraggedId] = useState<number | null>(null);

  // Directory Tree: default ALL collapsed; selecting a group opens ONLY its ancestor branch
  const [expandedTreeIds, setExpandedTreeIds] = useState<number[]>([]);

  const setSelectedGroupId = (nextId: number | null) => {
    onSelectGroup(nextId);
  };

  // Multi-Desktop Target Picker Modal when clicking "添加到个人桌面"
  const [desktopPickerBookmark, setDesktopPickerBookmark] = useState<ResolvedBookmark | null>(null);
  const [desktopPickerList, setDesktopPickerList] = useState<DashboardDesktop[]>([]);
  const [desktopPickerExistingIds, setDesktopPickerExistingIds] = useState<number[]>([]);
  const [desktopPickerBusyId, setDesktopPickerBusyId] = useState<number | null>(null);

  // Confirm delete dialog state (replaces instant one-click delete!)
  const [confirmTarget, setConfirmTarget] = useState<
    { kind: 'bookmark'; item: ResolvedBookmark } | { kind: 'group'; item: ResolvedGroup } | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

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
  const [bmIconSvg, setBmIconSvg] = useState('');
  const [bmPublic, setBmPublic] = useState(true);
  const [bmPinned, setBmPinned] = useState(false);
  const [bmLocked, setBmLocked] = useState(false);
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
  const isFocusMode = Boolean(workbenchFocusMode && template !== 'desktop');

  const effectiveGroupId = useMemo(
    () =>
      isFocusMode
        ? resolveFocusedGroupId({
            selectedGroupId,
            rememberedFocusGroupId,
            groups: activeGroups,
            navDataReady,
          })
        : selectedGroupId,
    [isFocusMode, selectedGroupId, rememberedFocusGroupId, activeGroups, navDataReady],
  );

  const exitManualSortMode = () => {
    setDraggedId(null);
    setSortMode(prevSortModeRef.current === 'manual' ? 'quality' : prevSortModeRef.current);
  };

  // Keyboard shortcuts: "/" focuses search, "Escape" exits manual drag-sort edit mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (e.key === 'Escape' && sortMode === 'manual' && !bmModalOpen && !grpModalOpen && !confirmTarget) {
        e.preventDefault();
        exitManualSortMode();
        return;
      }
      if (
        !isFocusMode &&
        e.key === '/' &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        tag !== 'INPUT' &&
        tag !== 'TEXTAREA' &&
        tag !== 'SELECT'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFocusMode, sortMode, bmModalOpen, grpModalOpen, confirmTarget]);

  // Validate persisted selectedGroupId ONLY after nav data finishes loading
  useEffect(() => {
    const valid = resolveSelectedGroupAfterLoad(selectedGroupId, activeGroups, navDataReady);
    if (valid !== selectedGroupId) {
      onSelectGroup(valid, { preserveScroll: true });
    }
  }, [selectedGroupId, activeGroups, navDataReady, onSelectGroup]);

  // In Focus Mode, always lock and persist a concrete focused group (never leaving it on "All Groups")
  useEffect(() => {
    if (!isFocusMode || !navDataReady) return;
    if (effectiveGroupId !== null && selectedGroupId !== effectiveGroupId) {
      onSelectGroup(effectiveGroupId, { preserveScroll: true });
    }
  }, [isFocusMode, navDataReady, effectiveGroupId, selectedGroupId, onSelectGroup]);

  // When selecting a group, auto-expand ONLY that group's ancestor branch in the directory tree
  useEffect(() => {
    if (selectedGroupId === null) {
      setExpandedTreeIds([]);
    } else {
      setExpandedTreeIds(computeExpandedTreeIdsForActiveGroup(activeGroups, selectedGroupId));
    }
  }, [selectedGroupId, activeGroups]);

  // Ensure restored/active group node is visible in sidebar or horizontal tabs
  useEffect(() => {
    if (!navDataReady || template === 'desktop' || selectedGroupId === null) return;
    const rafId = window.requestAnimationFrame(() => {
      const targetEl =
        document.querySelector<HTMLElement>(`[data-testid="tree-node-${selectedGroupId}"]`) ??
        document.querySelector<HTMLElement>(
          `[data-testid="horizontal-child-group-${selectedGroupId}"], [data-testid="horizontal-root-group-${selectedGroupId}"]`,
        );
      targetEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [navDataReady, template, selectedGroupId, scope]);

  // Restore scroll position (or last visible group section) once nav data finishes rendering
  useEffect(() => {
    if (!navDataReady || template === 'desktop' || !restoredScrollState) return;
    if (lastRestoredScrollSeqRef.current === restoredScrollState.seq) return;
    lastRestoredScrollSeqRef.current = restoredScrollState.seq;
    scrollReadyRef.current = false;

    let innerRaf = 0;
    const outerRaf = window.requestAnimationFrame(() => {
      innerRaf = window.requestAnimationFrame(() => {
        if (restoredScrollState.scrollY > 0) {
          window.scrollTo({
            top: restoredScrollState.scrollY,
            behavior: 'instant' as ScrollBehavior,
          });
        } else if (selectedGroupId === null && restoredScrollState.visibleSectionGroupId) {
          const sectionEl = document.querySelector<HTMLElement>(
            `[data-group-section-id="${restoredScrollState.visibleSectionGroupId}"]`,
          );
          sectionEl?.scrollIntoView({
            block: 'start',
            behavior: 'instant' as ScrollBehavior,
          });
        }
        scrollReadyRef.current = true;
      });
    });

    return () => {
      window.cancelAnimationFrame(outerRaf);
      if (innerRaf) window.cancelAnimationFrame(innerRaf);
    };
  }, [navDataReady, template, restoredScrollState, selectedGroupId]);

  // Continuously persist workbench scroll position & topmost visible group section
  useEffect(() => {
    if (!navDataReady || template === 'desktop' || !onPersistScrollPosition) return;
    let timerId: number | null = null;

    const capturePosition = () => {
      if (!scrollReadyRef.current) return;
      const scrollY = Math.max(0, Math.round(window.scrollY));
      let visibleSectionGroupId: number | null = effectiveGroupId;
      if (!isFocusMode && effectiveGroupId === null) {
        const sections = Array.from(
          document.querySelectorAll<HTMLElement>('[data-group-section-id]'),
        );
        let bestId: number | null = null;
        for (const sec of sections) {
          const rect = sec.getBoundingClientRect();
          const gid = Number(sec.getAttribute('data-group-section-id'));
          if (!Number.isInteger(gid) || gid <= 0) continue;
          if (rect.top <= 160) {
            bestId = gid;
          } else {
            if (bestId === null) bestId = gid;
            break;
          }
        }
        visibleSectionGroupId = bestId;
      }
      onPersistScrollPosition(scrollY, visibleSectionGroupId);
    };

    const onScroll = () => {
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        timerId = null;
        capturePosition();
      }, 150);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', capturePosition);
    window.addEventListener('beforeunload', capturePosition);

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', capturePosition);
      window.removeEventListener('beforeunload', capturePosition);
    };
  }, [navDataReady, template, isFocusMode, effectiveGroupId, onPersistScrollPosition]);

  // Build descendant set when a parent group is selected so clicking a parent shows its subgroup items too
  const selectedGroupTreeIds = useMemo(() => {
    if (effectiveGroupId === null) return null;
    const set = new Set<number>([effectiveGroupId]);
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
  }, [effectiveGroupId, activeGroups]);

  // Filtered & sorted bookmarks (in Focus Mode, strictly show the focused group's cards unaffected by normal-mode search/filters)
  const visibleBookmarks = useMemo(() => {
    if (isFocusMode) {
      const list = activeBookmarks.filter((b) =>
        selectedGroupTreeIds ? b.group_ids.some((gid) => selectedGroupTreeIds.has(gid)) : true,
      );
      return [...list].sort((a, b) => compareBookmarks(a, b, sortMode));
    }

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
  }, [
    isFocusMode,
    activeBookmarks,
    siteBookmarks,
    query,
    scope,
    searchIncludeSite,
    selectedGroupTreeIds,
    qualityFilter,
    sortMode,
  ]);

  const pinnedBookmarks = useMemo(
    () => (isFocusMode || query.trim() || qualityFilter !== 'all' ? [] : visibleBookmarks.filter((b) => b.is_pinned)),
    [isFocusMode, visibleBookmarks, query, qualityFilter],
  );

  // Organize groups into hierarchical flat list with indentation depth & children indicator
  const orderedGroupTree = useMemo(() => {
    const byParent = new Map<number | null, ResolvedGroup[]>();
    for (const g of activeGroups) {
      const pid = activeGroups.some((x) => x.id === g.parent_id) ? g.parent_id : null;
      const list = byParent.get(pid) ?? [];
      list.push(g);
      byParent.set(pid, list);
    }
    const result: Array<{ group: ResolvedGroup; depth: number; hasChildren: boolean; ancestorIds: number[] }> = [];
    const walk = (pid: number | null, depth: number, ancestors: number[]) => {
      const kids = byParent.get(pid) ?? [];
      for (const k of kids) {
        const subKids = byParent.get(k.id) ?? [];
        result.push({ group: k, depth, hasChildren: subKids.length > 0, ancestorIds: ancestors });
        walk(k.id, depth + 1, [...ancestors, k.id]);
      }
    };
    walk(null, 0, []);
    return result;
  }, [activeGroups]);

  // Visible rows in the sidebar Directory Tree: children are hidden unless ALL their ancestors are expanded
  const visibleSidebarTreeRows = useMemo(() => {
    const expandedSet = new Set(expandedTreeIds);
    return orderedGroupTree.filter((row) => row.ancestorIds.every((aid) => expandedSet.has(aid)));
  }, [orderedGroupTree, expandedTreeIds]);

  // Linear O(G + B) direct & subtree bookmark count maps (eliminates O(G^3) & per-row filtering)
  const { directGroupCountMap, groupSubtreeCountMap } = useMemo(() => {
    const directMap = new Map<number, number>();
    const bookmarkIndicesByGroup = new Map<number, number[]>();
    const childrenMap = new Map<number, number[]>();

    for (const g of activeGroups) {
      if (g.parent_id !== null) {
        const list = childrenMap.get(g.parent_id) ?? [];
        list.push(g.id);
        childrenMap.set(g.parent_id, list);
      }
    }

    activeBookmarks.forEach((b, idx) => {
      for (const gid of b.group_ids) {
        directMap.set(gid, (directMap.get(gid) ?? 0) + 1);
        const list = bookmarkIndicesByGroup.get(gid) ?? [];
        list.push(idx);
        bookmarkIndicesByGroup.set(gid, list);
      }
    });

    const subtreeMap = new Map<number, number>();
    const visited = new Set<number>();
    const collectSet = (gid: number): Set<number> => {
      const set = new Set<number>(bookmarkIndicesByGroup.get(gid) ?? []);
      if (visited.has(gid)) return set;
      visited.add(gid);
      const kids = childrenMap.get(gid) ?? [];
      for (const kid of kids) {
        const kidSet = collectSet(kid);
        for (const bi of kidSet) set.add(bi);
      }
      subtreeMap.set(gid, set.size);
      return set;
    };

    for (const g of activeGroups) {
      if (!subtreeMap.has(g.id)) {
        visited.clear();
        collectSet(g.id);
      }
    }

    return { directGroupCountMap: directMap, groupSubtreeCountMap: subtreeMap };
  }, [activeGroups, activeBookmarks]);

  const groupHasChildrenSet = useMemo(() => {
    const set = new Set<number>();
    for (const row of orderedGroupTree) {
      if (row.hasChildren) set.add(row.group.id);
    }
    return set;
  }, [orderedGroupTree]);

  // Cascading horizontal group nav: Row 1 shows ONLY root categories; Row 2+ shows ONLY the selected branch's children
  const horizontalGroupNav = useMemo(
    () => computeHorizontalGroupNav(activeGroups, selectedGroupId),
    [activeGroups, selectedGroupId],
  );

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
    setBmIconSvg('');
    setBmPublic(true);
    setBmPinned(false);
    setBmLocked(false);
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
    setBmIconSvg('');
    setBmPublic(bm.is_public);
    setBmPinned(bm.is_pinned);
    setBmLocked(Boolean(bm.is_locked));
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
          icon_svg: bmIconSvg.trim() || undefined,
          is_public: bmPublic,
          is_pinned: bmPinned,
          is_locked: bmLocked,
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
            icon_svg: bmIconSvg.trim() || undefined,
            is_public: bmPublic,
            is_pinned: bmPinned,
            is_locked: bmLocked,
            rating: bmRating > 0 ? bmRating : undefined,
            rating_note: bmRatingNote.trim() || undefined,
            group_ids: bmGroupIds,
            auto_fetch: !bmTitle.trim() || (!bmIcon.trim() && !bmIconSvg.trim()),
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

  const handleToggleLockBookmark = async (bm: ResolvedBookmark) => {
    try {
      const nextLocked = !bm.is_locked;
      await apiRequest(`/api/bookmarks/${bm.id}/lock`, {
        method: 'PUT',
        body: { is_locked: nextLocked },
      });
      toast.success(nextLocked ? `已锁定「${bm.title}」（禁止删除）` : `已解锁「${bm.title}」`);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新锁定状态失败');
    }
  };

  const handleToggleLockGroup = async (g: ResolvedGroup) => {
    try {
      const nextLocked = !g.is_locked;
      await apiRequest(`/api/groups/${g.id}/lock`, {
        method: 'PUT',
        body: { is_locked: nextLocked },
      });
      toast.success(nextLocked ? `已锁定分组「${g.effective_name}」（禁止删除）` : `已解锁分组「${g.effective_name}」`);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新分组锁定状态失败');
    }
  };

  const handleRequestDeleteBookmark = (bm: ResolvedBookmark) => {
    if (bm.is_locked) {
      toast.warning(`「${bm.title}」已锁定禁止删除，请先点击锁图标解锁`);
      return;
    }
    setConfirmTarget({ kind: 'bookmark', item: bm });
  };

  const handleRequestDeleteGroup = (g: ResolvedGroup) => {
    if (g.is_locked) {
      toast.warning(`分组「${g.effective_name}」已锁定禁止删除，请先解锁`);
      return;
    }
    setConfirmTarget({ kind: 'group', item: g });
  };

  const handleConfirmDelete = async () => {
    if (!confirmTarget) return;
    setConfirmBusy(true);
    try {
      if (confirmTarget.kind === 'bookmark') {
        const bm = confirmTarget.item;
        const res = await apiRequest<{ materializedCount: number }>(`/api/bookmarks/${bm.id}`, {
          method: 'DELETE',
        });
        toast.success(
          res.materializedCount > 0
            ? `已删除「${bm.title}」，并自动物化 ${res.materializedCount} 条关联软链接`
            : `已删除「${bm.title}」`,
        );
      } else {
        const g = confirmTarget.item;
        await apiRequest(`/api/groups/${g.id}`, { method: 'DELETE' });
        if (selectedGroupId === g.id) setSelectedGroupId(null);
        toast.success(`已删除分组「${g.effective_name}」`);
      }
      setConfirmTarget(null);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setConfirmBusy(false);
    }
  };

  const addBookmarkToTargetDesktop = async (bm: ResolvedBookmark, desktopId?: number, desktopName?: string) => {
    const res = await apiRequest<{ deduplicated: boolean }>('/api/dashboard/items/from-bookmark', {
      method: 'POST',
      body: desktopId ? { bookmark_id: bm.id, desktop_id: desktopId } : { bookmark_id: bm.id },
    });
    const label = desktopName ? `「${desktopName}」` : '个人桌面';
    toast.success(
      res.deduplicated ? `「${bm.title}」已在${label}中` : `已将「${bm.title}」加入${label}`,
    );
    return res;
  };

  const handlePinToDashboard = async (bm: ResolvedBookmark) => {
    if (!user) {
      onOpenAuth();
      return;
    }
    try {
      const dash = await apiRequest<{ desktops?: DashboardDesktop[]; items?: DashboardItem[] }>('/api/dashboard');
      const desktops = Array.isArray(dash.desktops) ? dash.desktops : [];
      if (desktops.length > 1) {
        const items = Array.isArray(dash.items) ? dash.items : [];
        const normUrl = bm.url.replace(/\/+$/, '').toLowerCase();
        const existingDesktopIds = Array.from(
          new Set(
            items
              .filter((it) => it.bookmark_id === bm.id || it.url.replace(/\/+$/, '').toLowerCase() === normUrl)
              .map((it) => it.desktop_id),
          ),
        );
        setDesktopPickerList(desktops);
        setDesktopPickerExistingIds(existingDesktopIds);
        setDesktopPickerBookmark(bm);
        return;
      }
      await addBookmarkToTargetDesktop(bm, desktops[0]?.id, desktops[0]?.name);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加入个人桌面失败');
    }
  };

  const handleConfirmAddToDesktop = async (targetDesktop: DashboardDesktop) => {
    if (!desktopPickerBookmark) return;
    setDesktopPickerBusyId(targetDesktop.id);
    try {
      await addBookmarkToTargetDesktop(desktopPickerBookmark, targetDesktop.id, targetDesktop.name);
      setDesktopPickerBookmark(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加入个人桌面失败');
    } finally {
      setDesktopPickerBusyId(null);
    }
  };

  const handleDropReorder = async (targetId: number) => {
    if (!draggedId || draggedId === targetId || !canEditCurrentScope) return;
    const visIds = visibleBookmarks.filter((b) => !b.is_projected).map((b) => b.id);
    const fromIdx = visIds.indexOf(draggedId);
    const toIdx = visIds.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) {
      setDraggedId(null);
      return;
    }
    visIds.splice(fromIdx, 1);
    visIds.splice(toIdx, 0, draggedId);
    const remainingIds = activeBookmarks
      .filter((b) => !b.is_projected && !visIds.includes(b.id))
      .map((b) => b.id);
    const finalIds = [...visIds, ...remainingIds];
    setDraggedId(null);
    try {
      await apiRequest('/api/bookmarks/reorder', {
        method: 'POST',
        body: { ordered_ids: finalIds, ids: finalIds, scope },
      });
      if (sortMode !== 'manual') {
        prevSortModeRef.current = sortMode;
        setSortMode('manual');
      }
      toast.success('拖拽排序已保存（可按 Esc 或点击顶部横幅退出排序编辑）');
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
    const finalIds = [...ids, ...remainingIds];
    try {
      await apiRequest('/api/bookmarks/reorder', {
        method: 'POST',
        body: { ordered_ids: finalIds, ids: finalIds, scope },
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
      if (!navDataReady) {
        return <div className="min-h-[140px]" aria-busy="true" />;
      }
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
              onDelete={handleRequestDeleteBookmark}
              onToggleLock={handleToggleLockBookmark}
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
        ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-5'
        : template === 'directory'
          ? 'grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-3'
          : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4';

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
            onDelete={handleRequestDeleteBookmark}
            onToggleLock={handleToggleLockBookmark}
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
    if (isFocusMode || selectedGroupId !== null || query.trim() || qualityFilter !== 'all' || sortMode !== 'quality') {
      return null;
    }
    const sections: Array<{ group: ResolvedGroup; items: ResolvedBookmark[] }> = [];
    const assigned = new Set<string>();
    const byGroupId = new Map<number, ResolvedBookmark[]>();
    for (const b of visibleBookmarks) {
      for (const gid of b.group_ids) {
        const list = byGroupId.get(gid) ?? [];
        list.push(b);
        byGroupId.set(gid, list);
      }
    }

    for (const { group } of orderedGroupTree) {
      const items = byGroupId.get(group.id) ?? [];
      if (items.length > 0 || group.is_mounted) {
        sections.push({ group, items });
        for (const b of items) {
          assigned.add(`${b.id}:${b.is_projected ? 'p' : 'o'}`);
        }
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
          is_locked: false,
        },
        items: ungrouped,
      });
    }
    return sections;
  }, [isFocusMode, orderedGroupTree, visibleBookmarks, selectedGroupId, query, qualityFilter, sortMode, scope, user, locale]);

  // Personal Multi-Desktop View: renders full-bleed edge-to-edge with animated bottom dot switcher
  if (template === 'desktop') {
    return (
      <DesktopDashboard
        user={user}
        authReady={authReady}
        locale={locale}
        isDarkTheme={isDarkTheme}
        siteBookmarks={siteBookmarks}
        mineBookmarks={mineBookmarks}
        isDefaultView={defaultTemplate === 'desktop' && !defaultFocusMode}
        immersiveMode={immersiveMode}
        shortcutsConfig={shortcutsConfig}
        desktopNavSignal={desktopNavSignal}
        persistedDesktopId={persistedDesktopId}
        onActiveDesktopChange={onActiveDesktopChange}
        onToggleImmersive={onToggleImmersive}
        onChangeTemplate={onChangeTemplate}
        onUserUpdated={onUserUpdated}
        onOpenAuth={onOpenAuth}
        onOpenShortcuts={onOpenShortcuts}
        onToggleDropBox={onToggleDropBox}
        onSyncShortcutsFromServer={onSyncShortcutsFromServer}
        onOpenWorkbench={onSwitchToWorkbench}
        onOpenPublic={onSwitchToPublic}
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
  const showSidebarTree = !isFocusMode && (template === 'directory' || template === 'compact') && orderedGroupTree.length > 0;
  const showHorizontalGroupTabs = !isFocusMode && (template === 'command' || template === 'bento') && orderedGroupTree.length > 0;
  const isCurrentDefault = Boolean(user && !defaultFocusMode && defaultTemplate === template);
  const focusCycleKey = shortcutsConfig?.bindings.cycleFocusDesktop || 'Alt+Q';

  return (
    <div
      data-testid="workbench-root"
      data-focus-mode={isFocusMode ? 'true' : 'false'}
      onTouchStart={(e) => {
        if (!shortcutsConfig?.gestures.enabled || !shortcutsConfig.gestures.swipeCrossToWorkbench) return;
        const touch = e.touches[0];
        if (!touch) return;
        swipeTouchStartRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
      }}
      onTouchEnd={(e) => {
        if (!swipeTouchStartRef.current || !shortcutsConfig?.gestures.enabled || !shortcutsConfig.gestures.swipeCrossToWorkbench) {
          swipeTouchStartRef.current = null;
          return;
        }
        const touch = e.changedTouches[0];
        const start = swipeTouchStartRef.current;
        swipeTouchStartRef.current = null;
        if (!touch) return;
        const dir = detectHorizontalSwipe({
          deltaX: touch.clientX - start.x,
          deltaY: touch.clientY - start.y,
          thresholdPx: shortcutsConfig.gestures.swipeThresholdPx,
        });
        if (dir === 'right') {
          onChangeTemplate('desktop');
        }
      }}
      className={`w-full px-4 sm:px-6 lg:px-8 xl:px-10 ${isFocusMode ? 'py-6 space-y-6' : 'py-5 space-y-5'}`}
    >
      {isFocusMode ? (
        <WorkbenchFocusHeader
          user={user}
          locale={locale}
          scope={scope}
          groups={activeGroups}
          bookmarks={activeBookmarks}
          focusedGroupId={effectiveGroupId}
          sortMode={sortMode}
          groupSubtreeCountMap={groupSubtreeCountMap}
          groupHasChildrenSet={groupHasChildrenSet}
          onSelectGroup={(groupId) => onSelectGroup(groupId)}
          onChangeScope={onChangeScope}
          onExitFocusMode={() => onToggleWorkbenchFocus?.(false)}
          isDefaultFocus={Boolean(user && defaultFocusMode)}
          onSetDefaultFocus={onSetDefaultFocusMode ? () => void onSetDefaultFocusMode() : undefined}
          focusShortcut={focusCycleKey}
        />
      ) : (
        /* Streamlined 2-Row Workspace Control Header */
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
              className="flex flex-wrap items-center gap-0.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 max-w-full"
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

            {onToggleWorkbenchFocus && (
              <button
                type="button"
                data-testid="workbench-focus-enter-btn"
                onClick={() => onToggleWorkbenchFocus(true)}
                title={`隐藏顶栏与导航，仅专注查看一个分组（${focusCycleKey} 与桌面模式循环切换）`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>专注模式</span>
                <kbd className="hidden sm:inline text-[10px] font-mono text-slate-400 dark:text-slate-500">
                  {focusCycleKey}
                </kbd>
              </button>
            )}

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
                onChange={(e) => {
                  const next = e.target.value as BookmarkSortMode;
                  if (next === 'manual' && sortMode !== 'manual') {
                    prevSortModeRef.current = sortMode;
                  }
                  setSortMode(next);
                }}
                className="px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              >
                <option value="quality">{t(locale, 'sortQuality')}</option>
                <option value="rating">{t(locale, 'sortRating')}</option>
                <option value="clicks">{t(locale, 'sortClicks')}</option>
                <option value="manual">{t(locale, 'sortManual')}</option>
              </select>
              {onOpenShortcuts && (
                <button
                  type="button"
                  onClick={onOpenShortcuts}
                  title="快捷键与手势自定义 (Alt+/)"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Keyboard className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">快捷键</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
      )}

      {/* Cascading Root-First Horizontal Category Navigation (Command & Bento) */}
      {showHorizontalGroupTabs && (
        <div
          data-testid="horizontal-group-nav"
          className="space-y-2 border-b border-slate-200/80 dark:border-slate-800 pb-3"
        >
          {/* Tier 1: All Groups + Top-level Root Categories ONLY (child categories stay collapsed until parent clicked) */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <button
                type="button"
                data-testid="horizontal-nav-all"
                onClick={() => setSelectedGroupId(null)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  selectedGroupId === null
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {t(locale, 'allGroups')}
                <span className="ml-1.5 font-mono tabular-nums opacity-80">{activeBookmarks.length}</span>
              </button>
              {horizontalGroupNav.rootGroups.map((group) => {
                const count = groupSubtreeCountMap.get(group.id) ?? 0;
                const hasKids = groupHasChildrenSet.has(group.id);
                const isActiveBranch = horizontalGroupNav.activeAncestorIds.includes(group.id);
                const isExactSelected = selectedGroupId === group.id;
                return (
                  <button
                    key={group.id}
                    type="button"
                    data-testid={`horizontal-root-group-${group.id}`}
                    aria-expanded={hasKids ? isActiveBranch : undefined}
                    onClick={() => setSelectedGroupId(isExactSelected ? null : group.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      isActiveBranch
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold ring-1 ring-blue-200 dark:ring-blue-800/80'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {group.is_mounted && <Link2 className="w-3 h-3 text-indigo-500" />}
                    <span>{group.effective_name}</span>
                    <span className="font-mono tabular-nums text-[11px] opacity-65">{count}</span>
                    {hasKids &&
                      (isActiveBranch ? (
                        <ChevronDown className="w-3 h-3 opacity-75" />
                      ) : (
                        <ChevronRight className="w-3 h-3 opacity-55" />
                      ))}
                  </button>
                );
              })}
            </div>

            {user && user.usage && user.limits && scope === 'mine' && (
              <span className="hidden md:inline text-xs text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0 pt-1.5">
                {user.tier === 'enterprise' ? '旗舰版' : user.tier === 'pro' ? '专业版' : '免费版'} · {user.usage.bookmarks}/
                {user.limits.bookmarks === 0 ? '∞' : user.limits.bookmarks} 书签
              </span>
            )}
          </div>

          {/* Tier 2+: Contextual Child Categories — ONLY shown for the currently selected parent group */}
          {horizontalGroupNav.childTiers.map((tier, tierIdx) => (
            <div
              key={`tier-${tier.parentGroup.id}`}
              data-testid={`horizontal-child-tier-${tier.parentGroup.id}`}
              className="flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-xl bg-slate-50/90 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800"
            >
              <span className="text-[11px] font-medium text-slate-400 px-1.5 whitespace-nowrap">
                {tierIdx === 0 ? `${tier.parentGroup.effective_name} 子分类:` : `${tier.parentGroup.effective_name}:`}
              </span>
              <button
                type="button"
                onClick={() => setSelectedGroupId(tier.parentGroup.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  selectedGroupId === tier.parentGroup.id
                    ? 'bg-blue-600 text-white font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                全部
                <span className="ml-1 font-mono tabular-nums opacity-75">
                  {groupSubtreeCountMap.get(tier.parentGroup.id) ?? 0}
                </span>
              </button>
              {tier.children.map((child) => {
                const count = groupSubtreeCountMap.get(child.id) ?? 0;
                const childHasKids = groupHasChildrenSet.has(child.id);
                const isChildBranch = horizontalGroupNav.activeAncestorIds.includes(child.id);
                return (
                  <button
                    key={child.id}
                    type="button"
                    data-testid={`horizontal-child-group-${child.id}`}
                    onClick={() => setSelectedGroupId(child.id)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      isChildBranch
                        ? 'bg-blue-600 text-white font-semibold shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                    }`}
                  >
                    {child.is_mounted && <Link2 className="w-3 h-3 opacity-80" />}
                    <span>{child.effective_name}</span>
                    <span className="font-mono tabular-nums text-[11px] opacity-75">{count}</span>
                    {childHasKids &&
                      (isChildBranch ? (
                        <ChevronDown className="w-3 h-3 opacity-80" />
                      ) : (
                        <ChevronRight className="w-3 h-3 opacity-60" />
                      ))}
                  </button>
                );
              })}
            </div>
          ))}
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
          <aside
            data-testid="directory-tree-sidebar"
            className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1 lg:sticky lg:top-20"
          >
            <div className="px-2.5 pb-1.5 mb-1 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">分组目录</span>
                <span className="text-[11px] font-mono tabular-nums text-slate-400">{orderedGroupTree.length}</span>
              </div>
              {expandedTreeIds.length > 0 && (
                <button
                  type="button"
                  data-testid="tree-collapse-all-btn"
                  onClick={() => setExpandedTreeIds([])}
                  className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                >
                  收起全部
                </button>
              )}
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

            <div className="pt-1 space-y-0.5 max-h-[calc(100vh-14rem)] overflow-y-auto">
              {visibleSidebarTreeRows.map(({ group, depth, hasChildren }) => {
                const count = directGroupCountMap.get(group.id) ?? 0;
                const isSelected = selectedGroupId === group.id;
                const isExpanded = expandedTreeIds.includes(group.id);
                return (
                  <div
                    key={group.id}
                    data-testid={`tree-node-${group.id}`}
                    data-depth={depth}
                    className="group/tree flex items-center gap-0.5"
                    style={{ paddingLeft: `${Math.min(depth, 4) * 14}px` }}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        data-testid={`tree-toggle-${group.id}`}
                        aria-expanded={isExpanded}
                        aria-label={isExpanded ? `收起 ${group.effective_name}` : `展开 ${group.effective_name}`}
                        onClick={() => setExpandedTreeIds((prev) => toggleTreeNodeExpanded(prev, group.id))}
                        className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                    ) : (
                      <span className="w-5 shrink-0" aria-hidden="true" />
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(group.id)}
                      className={`flex-1 min-w-0 flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-xs sm:text-[13px] transition-colors ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        {group.is_mounted ? (
                          <Link2 className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                        ) : isExpanded || isSelected ? (
                          <FolderOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">{group.effective_name}</span>
                        {group.is_locked && (
                          <Lock className="w-3 h-3 text-amber-500 shrink-0" aria-label="已锁定" />
                        )}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">{count}</span>
                    </button>

                    {canEditCurrentScope && !group.is_virtual && group.id > 0 && (
                      <div className="flex items-center shrink-0 opacity-0 group-hover/tree:opacity-100 focus-within:opacity-100 transition-opacity">
                        {group.is_mounted && (
                          <button
                            type="button"
                            onClick={() => handleDetachGroup(group)}
                            title={t(locale, 'detachMount')}
                            aria-label={`${t(locale, 'detachMount')} ${group.effective_name}`}
                            className="p-1 rounded-md text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                          >
                            <Unlink className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleLockGroup(group)}
                          title={group.is_locked ? '解锁分组' : '锁定分组禁删'}
                          aria-label={`${group.is_locked ? '解锁' : '锁定'}分组 ${group.effective_name}`}
                          className={`p-1 rounded-md transition-colors ${
                            group.is_locked
                              ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                              : 'text-slate-400 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {group.is_locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(group.is_locked)}
                          onClick={() => handleRequestDeleteGroup(group)}
                          title={group.is_locked ? '分组已锁定，请先解锁后再删除' : '删除分组'}
                          aria-label={`删除分组 ${group.effective_name}`}
                          className="p-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        <main className="space-y-6 min-w-0">
          {/* Sticky Clear Exit Banner when in Manual Drag-Sort Edit Mode */}
          {sortMode === 'manual' && canEditCurrentScope && (
            <div
              role="status"
              data-testid="workbench-manual-sort-banner"
              className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-blue-600 text-white shadow-lg"
            >
              <div className="flex items-center gap-2 text-xs font-medium">
                <ArrowUpDown className="w-4 h-4 shrink-0" />
                <span>当前处于手动拖拽排序模式 · 拖动卡片或使用上下箭头调整顺序，自动保存</span>
              </div>
              <button
                type="button"
                data-testid="workbench-exit-sort-btn"
                onClick={exitManualSortMode}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white text-blue-700 hover:bg-blue-50 text-xs font-semibold shadow-xs whitespace-nowrap shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                退出排序编辑 (Esc)
              </button>
            </div>
          )}

          {/* Pinned Quick-Launch Strip (Refined horizontal launcher in Command mode) */}
          {pinnedBookmarks.length > 0 && selectedGroupId === null && template === 'command' && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide">
                  {t(locale, 'pinnedSection')}
                </h2>
                <span className="text-xs text-slate-400 font-mono tabular-nums">{pinnedBookmarks.length}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-3">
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
                        loading="lazy"
                        decoding="async"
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

          {/* Direct Card View by Group (or pure focused cards in Focus Mode) */}
          {isFocusMode ? (
            <section data-testid="focus-mode-cards-section" className="space-y-4">
              {renderGroupBookmarks(visibleBookmarks)}
            </section>
          ) : groupedSections ? (
            <div data-testid="grouped-cards-view" className="space-y-8">
              {groupedSections.map(({ group, items }) => (
                <section key={`sec-${group.id}`} data-group-section-id={group.id} className="space-y-3.5">
                  <div className="flex items-center justify-between gap-3 pb-2 border-b border-slate-200/80 dark:border-slate-800">
                    <div className="flex items-center gap-2 min-w-0">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {group.effective_name}
                      </h2>
                      {group.is_locked && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400 shrink-0">
                          <Lock className="w-3 h-3" />
                          已锁定
                        </span>
                      )}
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
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs font-mono tabular-nums text-slate-400 mr-1">{items.length}</span>
                      {canEditCurrentScope && !group.is_virtual && group.id > 0 && (
                        <>
                          <button
                            type="button"
                            data-testid={`group-lock-btn-${group.id}`}
                            onClick={() => void handleToggleLockGroup(group)}
                            title={group.is_locked ? '解锁分组' : '锁定分组禁删'}
                            aria-label={`${group.is_locked ? '解锁' : '锁定'}分组 ${group.effective_name}`}
                            className={`p-1.5 rounded-md transition-colors ${
                              group.is_locked
                                ? 'text-amber-500 bg-amber-50 dark:bg-amber-950/40'
                                : 'text-slate-400 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {group.is_locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            data-testid={`group-delete-btn-${group.id}`}
                            disabled={Boolean(group.is_locked)}
                            onClick={() => handleRequestDeleteGroup(group)}
                            title={group.is_locked ? '分组已锁定，请先解锁后再删除' : '删除分组'}
                            aria-label={`删除分组 ${group.effective_name}`}
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-30 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {renderGroupBookmarks(items)}
                </section>
              ))}
            </div>
          ) : (
            <section className="space-y-3.5">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200/80 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  {selectedGroupId !== null && (
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(null)}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      ← 全部
                    </button>
                  )}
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

              <IconSvgEditor
                iconUrl={bmIcon}
                iconSvg={bmIconSvg}
                onChangeIconUrl={setBmIcon}
                onChangeIconSvg={setBmIconSvg}
                onAutoFetch={handleAutoFetchMeta}
                fetching={bmFetching}
                mcpContext={{
                  targetType: scope === 'site' ? 'site_bookmark' : 'my_bookmark',
                  targetId: editingBm?.id ?? null,
                  title: bmTitle,
                }}
              />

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

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1">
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
                <label className="inline-flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bmLocked}
                    onChange={(e) => setBmLocked(e.target.checked)}
                  />
                  锁定禁删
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

      {/* Target Desktop Picker Modal when adding a bookmark to Personal Desktop */}
      {desktopPickerBookmark && (
        <div
          data-testid="add-to-desktop-modal"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="选择要加入的个人桌面"
          onClick={(e) => {
            if (e.target === e.currentTarget && desktopPickerBusyId === null) {
              setDesktopPickerBookmark(null);
            }
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">添加到个人桌面</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  选择将「{desktopPickerBookmark.title}」加入哪个桌面
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDesktopPickerBookmark(null)}
                aria-label="关闭桌面选择弹窗"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
              {desktopPickerList.map((desk) => {
                const alreadyIn = desktopPickerExistingIds.includes(desk.id);
                const busy = desktopPickerBusyId === desk.id;
                return (
                  <button
                    key={desk.id}
                    type="button"
                    data-testid={`pick-desktop-option-${desk.id}`}
                    disabled={desktopPickerBusyId !== null}
                    onClick={() => void handleConfirmAddToDesktop(desk)}
                    className={`w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-left transition-colors ${
                      alreadyIn
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 hover:bg-emerald-50 dark:hover:bg-emerald-950/35'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 hover:border-blue-400 dark:hover:border-blue-600 hover:bg-blue-50/40 dark:hover:bg-blue-950/25'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <LayoutDashboard className="w-4 h-4 text-blue-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {desk.name}
                          </span>
                          {desk.is_default && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 shrink-0">
                              默认
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-slate-400">
                          {desk.item_count ?? 0} 张卡片
                        </span>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-medium shrink-0 ${
                        alreadyIn
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-blue-600 dark:text-blue-400'
                      }`}
                    >
                      {busy ? (
                        '加入中…'
                      ) : alreadyIn ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          已在此桌面
                        </>
                      ) : (
                        <>
                          <Plus className="w-3.5 h-3.5" />
                          加入此桌面
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setDesktopPickerBookmark(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmTarget)}
        title={
          confirmTarget?.kind === 'group'
            ? `确认删除分组「${confirmTarget.item.effective_name}」？`
            : `确认删除书签「${confirmTarget?.item.title || ''}」？`
        }
        description={
          confirmTarget?.kind === 'group'
            ? '删除分组后该分组内的书签会保留在未分组中，此操作不可撤销。如需防误删，可先点击锁图标锁定分组。'
            : '删除后该书签将从当前列表中移除；如存在外部软链接引用，系统会自动将其物化保留。如需防误删，可先点击锁图标锁定。'
        }
        confirmLabel="确认删除"
        busy={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setConfirmTarget(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
