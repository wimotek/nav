import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeftRight,
  ArrowRightToLine,
  ArrowUpRight,
  ArrowUpToLine,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  GripHorizontal,
  Home,
  Image as ImageIcon,
  Keyboard,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Palette,
  PanelsTopLeft,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  SquareStack,
  Star,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import {
  CARD_PALETTE_OPTIONS,
  TILE_STYLE_OPTIONS,
  WALLPAPER_PRESET_OPTIONS,
  resolveCardAppearance,
  resolveIsLightBackdrop,
} from '../lib/dashboardThemes';
import { getPresetWallpaperImage } from '../lib/wallpaperAssets';
import { resolveActiveDesktopId } from '../lib/viewPosition';
import {
  detectHorizontalSwipe,
  type NavigationShortcutsConfig,
} from '../lib/workspaceRules';
import type {
  DashboardCardPalette,
  DashboardDesktop,
  DashboardItem,
  DashboardResponse,
  DashboardSettings,
  DashboardTileStyle,
  HomepageTemplate,
  Locale,
  PublicUser,
  ResolvedBookmark,
} from '../types/nav';
import { ConfirmDialog } from './ConfirmDialog';
import { EndpointEditorList, EndpointIconStrip, type EndpointEditorItem } from './EndpointIcons';
import { IconSvgEditor } from './IconSvgEditor';
import { useToast } from './ToastProvider';

export interface DesktopNavSignal {
  seq: number;
  kind: 'prev' | 'next' | 'index';
  index?: number;
}

interface DesktopDashboardProps {
  user: PublicUser | null;
  authReady?: boolean;
  locale: Locale;
  isDarkTheme: boolean;
  siteBookmarks: ResolvedBookmark[];
  mineBookmarks: ResolvedBookmark[];
  isDefaultView: boolean;
  immersiveMode: boolean;
  shortcutsConfig?: NavigationShortcutsConfig;
  desktopNavSignal?: DesktopNavSignal | null;
  persistedDesktopId?: number | null;
  onActiveDesktopChange?: (desktopId: number) => void;
  onToggleImmersive: () => void;
  onChangeTemplate: (tpl: HomepageTemplate) => void;
  onUserUpdated: (user: PublicUser) => void;
  onOpenAuth: () => void;
  onOpenShortcuts?: () => void;
  onToggleDropBox?: () => void;
  onSyncShortcutsFromServer?: (rawJson: string) => void;
  onOpenWorkbench?: () => void;
  onOpenPublic?: () => void;
}

const DEFAULT_SETTINGS: DashboardSettings = {
  wallpaper_preset: 'system_theme',
  wallpaper_url: '',
  wallpaper_dim: 28,
  wallpaper_blur: 0,
  card_palette: 'auto',
  columns: 4,
  show_search: true,
  show_clock: false,
  card_density: 'comfortable',
};

async function compressWallpaperFileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择 JPG、PNG 或 WebP 格式的图片文件');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('图片文件过大，请选择 12MB 以内的图片');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解析该图片文件'));
      el.src = objectUrl;
    });
    const maxW = 1920;
    const maxH = 1200;
    let w = img.naturalWidth || maxW;
    let h = img.naturalHeight || maxH;
    const scale = Math.min(1, maxW / w, maxH / h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('浏览器不支持画布压缩');
    }
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    if (dataUrl.length > 2_400_000) {
      return canvas.toDataURL('image/jpeg', 0.68);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

type SearchEngineId = 'local' | 'google' | 'bing' | 'github';

const SEARCH_ENGINES: Array<{ id: SearchEngineId; label: string; buildUrl: (q: string) => string }> = [
  { id: 'local', label: '桌面与书签', buildUrl: () => '' },
  { id: 'google', label: 'Google', buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}` },
  { id: 'bing', label: 'Bing', buildUrl: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}` },
  { id: 'github', label: 'GitHub', buildUrl: (q) => `https://github.com/search?q=${encodeURIComponent(q)}` },
];

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function DesktopDashboard({
  user,
  authReady = true,
  locale,
  isDarkTheme,
  siteBookmarks,
  mineBookmarks,
  isDefaultView,
  immersiveMode,
  shortcutsConfig,
  desktopNavSignal,
  persistedDesktopId,
  onActiveDesktopChange,
  onToggleImmersive,
  onChangeTemplate,
  onUserUpdated,
  onOpenAuth,
  onOpenShortcuts,
  onToggleDropBox,
  onSyncShortcutsFromServer,
  onOpenWorkbench,
  onOpenPublic,
}: DesktopDashboardProps) {
  const toast = useToast();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const swipeTouchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const wheelSwipeLockRef = useRef<number>(0);
  const persistedDesktopIdRef = useRef<number | null>(persistedDesktopId ?? null);
  persistedDesktopIdRef.current = persistedDesktopId ?? null;
  const prevLoadedUserIdRef = useRef<number | null | undefined>(undefined);

  const [desktops, setDesktops] = useState<DashboardDesktop[]>([]);
  const [activeDesktopId, setActiveDesktopId] = useState<number>(0);
  const [slideDirection, setSlideDirection] = useState<number>(1);
  const [hoveredDotId, setHoveredDotId] = useState<number | null>(null);

  const [items, setItems] = useState<DashboardItem[]>([]);
  const [settings, setSettings] = useState<DashboardSettings>(DEFAULT_SETTINGS);
  const [readOnly, setReadOnly] = useState(false);
  const [loading, setLoading] = useState(true);

  const [reorderMode, setReorderMode] = useState(false);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const dragJustEndedRef = useRef(false);
  const dragEndTimerRef = useRef<number | null>(null);
  const [draggedDesktopId, setDraggedDesktopId] = useState<number | null>(null);
  const [dragOverDesktopId, setDragOverDesktopId] = useState<number | null>(null);
  const [savingDesktopOrder, setSavingDesktopOrder] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchEngine, setSearchEngine] = useState<SearchEngineId>('local');
  const [searchFocused, setSearchFocused] = useState(false);
  const [nowText, setNowText] = useState('');
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);

  // Confirm delete dialog state (replaces instant one-click delete!)
  const [confirmTarget, setConfirmTarget] = useState<
    { kind: 'card'; item: DashboardItem } | { kind: 'desktop'; item: DashboardDesktop } | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Move card to another desktop modal state
  const [movingItem, setMovingItem] = useState<DashboardItem | null>(null);
  const [movingBusyDesktopId, setMovingBusyDesktopId] = useState<number | null>(null);

  // Multi-Desktop Manager Popover / Modal
  const [desktopManagerOpen, setDesktopManagerOpen] = useState(false);
  const [newDesktopName, setNewDesktopName] = useState('');
  const [creatingDesktop, setCreatingDesktop] = useState(false);
  const [renamingDesktopId, setRenamingDesktopId] = useState<number | null>(null);
  const [renamingValue, setRenamingValue] = useState('');

  // Add / Edit Card Modal
  const [cardModalOpen, setCardModalOpen] = useState(false);
  const [cardModalTab, setCardModalTab] = useState<'manual' | 'import'>('manual');
  const [editingItem, setEditingItem] = useState<DashboardItem | null>(null);
  const [formDesktopId, setFormDesktopId] = useState<number>(0);
  const [formLinks, setFormLinks] = useState<EndpointEditorItem[]>([
    { url: '', label: '主入口', note: '', icon: 'number', is_default: true },
  ]);
  const [formTitle, setFormTitle] = useState('');
  const [formSubtitle, setFormSubtitle] = useState('');
  const [formIcon, setFormIcon] = useState('');
  const [formIconSvg, setFormIconSvg] = useState('');
  const [formStyle, setFormStyle] = useState<DashboardTileStyle>('auto');
  const [formNewTab, setFormNewTab] = useState(true);
  const [formLocked, setFormLocked] = useState(false);
  const [formFetching, setFormFetching] = useState(false);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [importSearch, setImportSearch] = useState('');
  const [importingId, setImportingId] = useState<number | null>(null);

  // Settings Drawer
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customWallpaperInput, setCustomWallpaperInput] = useState('');
  const [uploadingWallpaper, setUploadingWallpaper] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [customWallpaperBroken, setCustomWallpaperBroken] = useState(false);
  const wallpaperFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<DashboardResponse>('/api/dashboard');
      const safeDesktops = Array.isArray(res.desktops) ? res.desktops : [];
      const safeItems = Array.isArray(res.items) ? res.items : [];
      setDesktops(safeDesktops);
      setItems(safeItems);
      const mergedSettings: DashboardSettings = { ...DEFAULT_SETTINGS, ...(res.settings || {}) };
      setSettings(mergedSettings);
      if (mergedSettings.shortcuts_json && onSyncShortcutsFromServer) {
        onSyncShortcutsFromServer(mergedSettings.shortcuts_json);
      }
      setCustomWallpaperInput(
        mergedSettings.wallpaper_url && !mergedSettings.wallpaper_url.startsWith('data:image/')
          ? mergedSettings.wallpaper_url
          : '',
      );
      setReadOnly(Boolean(res.read_only));
      const userChanged = prevLoadedUserIdRef.current !== (user?.id ?? null);
      prevLoadedUserIdRef.current = user?.id ?? null;
      setActiveDesktopId((prev) =>
        resolveActiveDesktopId({
          currentId: userChanged ? 0 : prev,
          persistedId: persistedDesktopIdRef.current,
          serverDefaultId: res.active_desktop_id ?? null,
          desktops: safeDesktops,
        }),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载个人桌面失败');
    } finally {
      setLoading(false);
    }
  }, [toast, onSyncShortcutsFromServer, user?.id]);

  useEffect(() => {
    if (!authReady) return;
    void loadDashboard();
  }, [loadDashboard, user?.id, authReady]);

  // Clean up drag-click guard timer on unmount
  useEffect(() => {
    return () => {
      if (dragEndTimerRef.current !== null) {
        window.clearTimeout(dragEndTimerRef.current);
      }
    };
  }, []);

  // Persist active desktop selection so refreshing lands directly on the last desktop
  useEffect(() => {
    if (!authReady || activeDesktopId <= 0) return;
    if (desktops.some((d) => d.id === activeDesktopId)) {
      onActiveDesktopChange?.(activeDesktopId);
    }
  }, [authReady, activeDesktopId, desktops, onActiveDesktopChange]);

  // Respond to global shortcut desktop navigation signals from App.tsx
  useEffect(() => {
    if (!desktopNavSignal || desktops.length === 0) return;
    const idx = desktops.findIndex((d) => d.id === activeDesktopId);
    if (desktopNavSignal.kind === 'prev') {
      if (idx > 0) {
        setSlideDirection(-1);
        setActiveDesktopId(desktops[idx - 1].id);
      }
    } else if (desktopNavSignal.kind === 'next') {
      if (idx >= 0 && idx < desktops.length - 1) {
        setSlideDirection(1);
        setActiveDesktopId(desktops[idx + 1].id);
      }
    } else if (desktopNavSignal.kind === 'index' && typeof desktopNavSignal.index === 'number') {
      const target = desktops[desktopNavSignal.index];
      if (target && target.id !== activeDesktopId) {
        setSlideDirection(desktopNavSignal.index >= idx ? 1 : -1);
        setActiveDesktopId(target.id);
      }
    }
  }, [desktopNavSignal?.seq]);

  // Press "/" to focus desktop search bar, "Escape" to exit reorder mode, and Left/Right arrows to switch desktops
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && reorderMode && !cardModalOpen && !settingsOpen && !desktopManagerOpen && !confirmTarget) {
        e.preventDefault();
        setReorderMode(false);
        setDraggedId(null);
        setDragOverId(null);
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === '/' && !e.altKey && !e.ctrlKey && !e.metaKey && settings.show_search) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'ArrowRight' && desktops.length > 1 && !cardModalOpen && !settingsOpen && !desktopManagerOpen) {
        const idx = desktops.findIndex((d) => d.id === activeDesktopId);
        if (idx >= 0 && idx < desktops.length - 1) {
          setSlideDirection(1);
          setActiveDesktopId(desktops[idx + 1].id);
        }
      } else if (e.key === 'ArrowLeft' && desktops.length > 1 && !cardModalOpen && !settingsOpen && !desktopManagerOpen) {
        const idx = desktops.findIndex((d) => d.id === activeDesktopId);
        if (idx > 0) {
          setSlideDirection(-1);
          setActiveDesktopId(desktops[idx - 1].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settings.show_search, desktops, activeDesktopId, cardModalOpen, settingsOpen, desktopManagerOpen, reorderMode, confirmTarget]);

  // Minimal clock updater
  useEffect(() => {
    if (!settings.show_clock) return;
    const fmt = () => {
      const d = new Date();
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      setNowText(`${hh}:${mm}`);
    };
    fmt();
    const timer = window.setInterval(fmt, 15000);
    return () => window.clearInterval(timer);
  }, [settings.show_clock]);

  const activeDesktop = useMemo(
    () => desktops.find((d) => d.id === activeDesktopId) ?? desktops[0] ?? null,
    [desktops, activeDesktopId],
  );

  const activeDesktopItems = useMemo(() => {
    if (readOnly || desktops.length === 0) return items;
    return items.filter((it) => it.desktop_id === activeDesktopId);
  }, [items, activeDesktopId, readOnly, desktops.length]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeDesktopItems;
    return activeDesktopItems.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.url.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q) ||
        (it.links ?? []).some(
          (l) =>
            l.url.toLowerCase().includes(q) ||
            l.label.toLowerCase().includes(q) ||
            l.note.toLowerCase().includes(q),
        ),
    );
  }, [activeDesktopItems, searchQuery]);

  // Cross-desktop & bookmark quick matches when typing in the desktop search bar
  const quickSearchSuggestions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return { otherDesktopCards: [] as Array<DashboardItem & { desktopName: string }>, bookmarkHits: [] as ResolvedBookmark[] };

    const desktopNameMap = new Map(desktops.map((d) => [d.id, d.name]));
    const otherDesktopCards = items
      .filter(
        (it) =>
          it.desktop_id !== activeDesktopId &&
          (it.title.toLowerCase().includes(q) ||
            it.url.toLowerCase().includes(q) ||
            it.subtitle.toLowerCase().includes(q) ||
            (it.links ?? []).some(
              (l) =>
                l.url.toLowerCase().includes(q) ||
                l.label.toLowerCase().includes(q) ||
                l.note.toLowerCase().includes(q),
            )),
      )
      .slice(0, 4)
      .map((it) => ({ ...it, desktopName: desktopNameMap.get(it.desktop_id) || '其他桌面' }));

    const combinedBms = [...mineBookmarks, ...siteBookmarks].filter((b) => !b.is_projected);
    const seen = new Set<string>();
    const bookmarkHits: ResolvedBookmark[] = [];
    for (const b of combinedBms) {
      if (seen.has(b.canonical_url)) continue;
      if (
        b.title.toLowerCase().includes(q) ||
        b.url.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q) ||
        (b.links ?? []).some(
          (l) =>
            l.url.toLowerCase().includes(q) ||
            l.label.toLowerCase().includes(q) ||
            l.note.toLowerCase().includes(q),
        )
      ) {
        seen.add(b.canonical_url);
        bookmarkHits.push(b);
        if (bookmarkHits.length >= 5) break;
      }
    }

    return { otherDesktopCards, bookmarkHits };
  }, [searchQuery, desktops, items, activeDesktopId, mineBookmarks, siteBookmarks]);

  const importableBookmarks = useMemo(() => {
    const combined = [...mineBookmarks, ...siteBookmarks].filter((b) => !b.is_projected);
    const seen = new Set<string>();
    const deduped: ResolvedBookmark[] = [];
    for (const b of combined) {
      if (!seen.has(b.canonical_url)) {
        seen.add(b.canonical_url);
        deduped.push(b);
      }
    }
    const q = importSearch.trim().toLowerCase();
    if (!q) return deduped;
    return deduped.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.url.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q) ||
        (b.links ?? []).some(
          (l) =>
            l.url.toLowerCase().includes(q) ||
            l.label.toLowerCase().includes(q) ||
            l.note.toLowerCase().includes(q),
        ),
    );
  }, [mineBookmarks, siteBookmarks, importSearch]);

  const existingUrlSet = useMemo(() => {
    const s = new Set<string>();
    for (const it of activeDesktopItems) {
      s.add(it.url.replace(/\/+$/, '').toLowerCase());
    }
    return s;
  }, [activeDesktopItems]);

  const requireSignedIn = (): boolean => {
    if (!authReady) return false;
    if (!user || readOnly) {
      toast.info('请先登录账号以自定义个人多桌面与卡片');
      onOpenAuth();
      return false;
    }
    return true;
  };

  const handleHorizontalSwipeAction = (dir: 'left' | 'right') => {
    if (!shortcutsConfig?.gestures.enabled) return;
    if (cardModalOpen || settingsOpen || desktopManagerOpen || confirmTarget || reorderMode) return;
    const idx = desktops.findIndex((d) => d.id === activeDesktopId);
    if (dir === 'left') {
      if (shortcutsConfig.gestures.swipeSwitchDesktop && idx >= 0 && idx < desktops.length - 1) {
        setSlideDirection(1);
        setActiveDesktopId(desktops[idx + 1].id);
      } else if (shortcutsConfig.gestures.swipeCrossToWorkbench) {
        if (onOpenWorkbench) onOpenWorkbench();
        else onChangeTemplate('command');
      }
    } else if (dir === 'right') {
      if (shortcutsConfig.gestures.swipeSwitchDesktop && idx > 0) {
        setSlideDirection(-1);
        setActiveDesktopId(desktops[idx - 1].id);
      } else if (shortcutsConfig.gestures.swipeCrossToWorkbench && onOpenPublic) {
        onOpenPublic();
      }
    }
  };

  const handleSelectDesktop = (targetId: number) => {
    if (targetId === activeDesktopId) return;
    const fromIdx = desktops.findIndex((d) => d.id === activeDesktopId);
    const toIdx = desktops.findIndex((d) => d.id === targetId);
    setSlideDirection(toIdx >= fromIdx ? 1 : -1);
    setActiveDesktopId(targetId);
  };

  const handleCreateDesktop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireSignedIn()) return;
    const clean = newDesktopName.trim();
    if (!clean) return;
    setCreatingDesktop(true);
    try {
      const res = await apiRequest<{ desktop: DashboardDesktop; desktops: DashboardDesktop[] }>(
        '/api/dashboard/desktops',
        {
          method: 'POST',
          body: { name: clean },
        },
      );
      setDesktops(res.desktops);
      setSlideDirection(1);
      setActiveDesktopId(res.desktop.id);
      setNewDesktopName('');
      toast.success(`已创建桌面「${res.desktop.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建桌面失败');
    } finally {
      setCreatingDesktop(false);
    }
  };

  const handleRenameDesktop = async (desktopId: number) => {
    if (!requireSignedIn()) return;
    const clean = renamingValue.trim();
    if (!clean) {
      setRenamingDesktopId(null);
      return;
    }
    try {
      const res = await apiRequest<{ desktop: DashboardDesktop; desktops: DashboardDesktop[] }>(
        `/api/dashboard/desktops/${desktopId}`,
        {
          method: 'PUT',
          body: { name: clean },
        },
      );
      setDesktops(res.desktops);
      setRenamingDesktopId(null);
      toast.success(`已重命名为「${res.desktop.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleSetDefaultDesktop = async (desktopId: number) => {
    if (!requireSignedIn()) return;
    try {
      const res = await apiRequest<{ desktop: DashboardDesktop; desktops: DashboardDesktop[] }>(
        `/api/dashboard/desktops/${desktopId}`,
        {
          method: 'PUT',
          body: { is_default: true },
        },
      );
      setDesktops(res.desktops);
      toast.success(`已将「${res.desktop.name}」设为默认进入桌面`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '设置默认桌面失败');
    }
  };

  const handleToggleLockDesktop = async (desktop: DashboardDesktop) => {
    if (!requireSignedIn()) return;
    try {
      const nextLocked = !desktop.is_locked;
      const res = await apiRequest<{ desktop: DashboardDesktop; desktops: DashboardDesktop[] }>(
        `/api/dashboard/desktops/${desktop.id}`,
        {
          method: 'PUT',
          body: { is_locked: nextLocked },
        },
      );
      setDesktops(res.desktops);
      toast.success(nextLocked ? `已锁定桌面「${desktop.name}」（禁止删除）` : `已解锁桌面「${desktop.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新桌面锁定状态失败');
    }
  };

  const handleRequestDeleteDesktop = (desktop: DashboardDesktop) => {
    if (!requireSignedIn()) return;
    if (desktop.is_locked) {
      toast.warning(`桌面「${desktop.name}」已锁定禁止删除，请先解锁`);
      return;
    }
    setConfirmTarget({ kind: 'desktop', item: desktop });
  };

  const openCreateModal = () => {
    if (!requireSignedIn()) return;
    setEditingItem(null);
    setCardModalTab('manual');
    setFormDesktopId(activeDesktopId || desktops[0]?.id || 0);
    setFormLinks([{ url: '', label: '主入口', note: '', icon: 'number', is_default: true }]);
    setFormTitle('');
    setFormSubtitle('');
    setFormIcon('');
    setFormIconSvg('');
    setFormStyle('auto');
    setFormNewTab(true);
    setFormLocked(false);
    setFormError(null);
    setImportSearch('');
    setCardModalOpen(true);
  };

  const openEditModal = (item: DashboardItem) => {
    if (!requireSignedIn()) return;
    setEditingItem(item);
    setCardModalTab('manual');
    setFormDesktopId(item.desktop_id);
    setFormLinks(
      item.links && item.links.length > 0
        ? item.links.map((l) => ({
            id: l.id,
            url: l.url,
            label: l.label,
            note: l.note,
            icon: l.icon,
            is_default: l.is_default,
            health_status: l.health_status,
            health_code: l.health_code,
            latency_ms: l.latency_ms,
          }))
        : [{ url: item.url, label: '主入口', note: '', icon: 'number', is_default: true }],
    );
    setFormTitle(item.title);
    setFormSubtitle(item.subtitle);
    setFormIcon(item.icon_url);
    setFormIconSvg('');
    setFormStyle(item.tile_style);
    setFormNewTab(item.open_in_new_tab);
    setFormLocked(Boolean(item.is_locked));
    setFormError(null);
    setCardModalOpen(true);
  };

  const handleAutoFetchMeta = async () => {
    const defaultRow = formLinks.find((l) => l.is_default) ?? formLinks[0];
    const targetUrl = defaultRow?.url?.trim() || '';
    if (!targetUrl) {
      setFormError('请先在默认连接地址中输入有效的 http:// 或 https:// 网址');
      return;
    }
    setFormError(null);
    setFormFetching(true);
    try {
      const meta = await apiRequest<{
        title: string;
        description: string;
        iconUrl: string;
      }>('/api/bookmarks/fetch-meta', {
        method: 'POST',
        body: { url: targetUrl },
      });
      if (meta.title) setFormTitle(meta.title);
      if (meta.description && !formSubtitle) setFormSubtitle(meta.description.slice(0, 42));
      if (meta.iconUrl) setFormIcon(meta.iconUrl);
      toast.success('已自动识别网站标题与图标');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '元数据抓取失败');
    } finally {
      setFormFetching(false);
    }
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanedLinks = formLinks
      .map((row) => ({
        url: row.url.trim(),
        label: (row.label || '').trim(),
        note: (row.note || '').trim(),
        icon: row.icon || 'number',
        is_default: Boolean(row.is_default),
      }))
      .filter((row) => row.url.length > 0);

    if (cleanedLinks.length === 0) {
      setFormError('请至少输入一个以 http:// 或 https:// 开头的完整网址');
      return;
    }
    for (const row of cleanedLinks) {
      if (!row.url.startsWith('http://') && !row.url.startsWith('https://')) {
        setFormError(`请输入以 http:// 或 https:// 开头的完整网址：${row.url}`);
        return;
      }
    }
    if (!cleanedLinks.some((r) => r.is_default)) {
      cleanedLinks[0].is_default = true;
    }
    const cleanUrl = (cleanedLinks.find((r) => r.is_default) ?? cleanedLinks[0]).url;

    setFormSaving(true);
    try {
      if (editingItem) {
        const res = await apiRequest<{ item: DashboardItem; desktops?: DashboardDesktop[] }>(
          `/api/dashboard/items/${editingItem.id}`,
          {
            method: 'PUT',
            body: {
              desktop_id: formDesktopId || activeDesktopId,
              title: formTitle.trim(),
              url: cleanUrl,
              links: cleanedLinks,
              subtitle: formSubtitle.trim(),
              icon_url: formIcon.trim(),
              icon_svg: formIconSvg.trim() || undefined,
              tile_style: formStyle,
              open_in_new_tab: formNewTab,
              is_locked: formLocked,
            },
          },
        );
        setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
        if (res.desktops) setDesktops(res.desktops);
        toast.success(`已更新卡片「${res.item.title}」`);
      } else {
        const res = await apiRequest<{ item: DashboardItem; desktops?: DashboardDesktop[] }>('/api/dashboard/items', {
          method: 'POST',
          body: {
            desktop_id: formDesktopId || activeDesktopId,
            title: formTitle.trim(),
            url: cleanUrl,
            links: cleanedLinks,
            subtitle: formSubtitle.trim(),
            icon_url: formIcon.trim(),
            icon_svg: formIconSvg.trim() || undefined,
            tile_style: formStyle,
            open_in_new_tab: formNewTab,
            is_locked: formLocked,
            auto_fetch: !formTitle.trim() || (!formIcon.trim() && !formIconSvg.trim()),
          },
        });
        setItems((prev) => [...prev, res.item]);
        if (res.desktops) setDesktops(res.desktops);
        toast.success(`已添加卡片「${res.item.title}」`);
      }
      setCardModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setFormSaving(false);
    }
  };

  const handleImportBookmark = async (bm: ResolvedBookmark) => {
    if (!requireSignedIn()) return;
    const targetDesktopId = formDesktopId || activeDesktopId;
    const targetDesktopName = desktops.find((d) => d.id === targetDesktopId)?.name || activeDesktop?.name || '个人桌面';
    setImportingId(bm.id);
    try {
      const res = await apiRequest<{
        item: DashboardItem;
        deduplicated: boolean;
        desktops?: DashboardDesktop[];
      }>('/api/dashboard/items/from-bookmark', {
        method: 'POST',
        body: { bookmark_id: bm.id, desktop_id: targetDesktopId },
      });
      if (res.deduplicated) {
        toast.info(`「${bm.title}」已在「${targetDesktopName}」中`);
      } else {
        setItems((prev) => [...prev, res.item]);
        if (res.desktops) setDesktops(res.desktops);
        toast.success(`已添加「${res.item.title}」到「${targetDesktopName}」`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingId(null);
    }
  };

  const handleMoveCardToDesktop = async (item: DashboardItem, targetDesktop: DashboardDesktop) => {
    if (!requireSignedIn()) return;
    if (item.desktop_id === targetDesktop.id) {
      setMovingItem(null);
      return;
    }
    setMovingBusyDesktopId(targetDesktop.id);
    try {
      const res = await apiRequest<{ item: DashboardItem; desktops?: DashboardDesktop[] }>(
        `/api/dashboard/items/${item.id}`,
        {
          method: 'PUT',
          body: { desktop_id: targetDesktop.id },
        },
      );
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      if (res.desktops) setDesktops(res.desktops);
      setMovingItem(null);
      toast.success(`已将「${item.title}」移动到「${targetDesktop.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '移动卡片失败');
    } finally {
      setMovingBusyDesktopId(null);
    }
  };

  const handleToggleLockCard = async (item: DashboardItem) => {
    if (!requireSignedIn()) return;
    try {
      const nextLocked = !item.is_locked;
      const res = await apiRequest<{ item: DashboardItem }>(`/api/dashboard/items/${item.id}/lock`, {
        method: 'PUT',
        body: { is_locked: nextLocked },
      });
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      toast.success(nextLocked ? `已锁定卡片「${item.title}」（禁止删除）` : `已解锁卡片「${item.title}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新卡片锁定状态失败');
    }
  };

  const handleRequestDeleteCard = (item: DashboardItem) => {
    if (!requireSignedIn()) return;
    if (item.is_locked) {
      toast.warning(`卡片「${item.title}」已锁定禁止删除，请先解锁`);
      return;
    }
    setConfirmTarget({ kind: 'card', item });
  };

  const handleConfirmDelete = async () => {
    if (!confirmTarget) return;
    setConfirmBusy(true);
    try {
      if (confirmTarget.kind === 'card') {
        const item = confirmTarget.item;
        const res = await apiRequest<{ ok: boolean; desktops?: DashboardDesktop[] }>(`/api/dashboard/items/${item.id}`, {
          method: 'DELETE',
        });
        setItems((prev) => prev.filter((it) => it.id !== item.id));
        if (res.desktops) setDesktops(res.desktops);
        toast.success(`已移除卡片「${item.title}」`);
      } else {
        const desktop = confirmTarget.item;
        const res = await apiRequest<{
          ok: boolean;
          deleted_id: number;
          next_default_id: number;
          desktops: DashboardDesktop[];
        }>(`/api/dashboard/desktops/${desktop.id}`, {
          method: 'DELETE',
        });
        setDesktops(res.desktops);
        setItems((prev) => prev.filter((it) => it.desktop_id !== desktop.id));
        if (activeDesktopId === desktop.id) {
          setSlideDirection(-1);
          setActiveDesktopId(res.next_default_id);
        }
        toast.success(`已删除桌面「${desktop.name}」`);
      }
      setConfirmTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setConfirmBusy(false);
    }
  };

  const persistOrder = async (nextDesktopItems: DashboardItem[]) => {
    const orderedIds = nextDesktopItems.map((it) => it.id);
    const otherItems = items.filter((it) => it.desktop_id !== activeDesktopId);
    setItems([...otherItems, ...nextDesktopItems]);
    if (!user || readOnly) return;
    setSavingOrder(true);
    try {
      const res = await apiRequest<{ items?: DashboardItem[] }>('/api/dashboard/reorder', {
        method: 'POST',
        body: { ordered_ids: orderedIds, ids: orderedIds, desktop_id: activeDesktopId },
      });
      if (Array.isArray(res.items) && res.items.length > 0) {
        setItems(res.items);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '排序保存失败');
      await loadDashboard();
    } finally {
      setSavingOrder(false);
    }
  };

  const handleMoveItem = (itemId: number, delta: number) => {
    if (!requireSignedIn()) return;
    const idx = activeDesktopItems.findIndex((i) => i.id === itemId);
    if (idx < 0) return;
    const targetIdx = Math.max(0, Math.min(activeDesktopItems.length - 1, idx + delta));
    if (targetIdx === idx) return;
    const next = [...activeDesktopItems];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    void persistOrder(next);
  };

  const handleMoveToTop = (itemId: number) => {
    if (!requireSignedIn()) return;
    const idx = activeDesktopItems.findIndex((i) => i.id === itemId);
    if (idx <= 0) return;
    const next = [...activeDesktopItems];
    const [moved] = next.splice(idx, 1);
    next.unshift(moved);
    void persistOrder(next);
    toast.success(`已将「${moved.title}」移至首位`);
  };

  const markDragJustEnded = () => {
    dragJustEndedRef.current = true;
    if (dragEndTimerRef.current !== null) {
      window.clearTimeout(dragEndTimerRef.current);
    }
    dragEndTimerRef.current = window.setTimeout(() => {
      dragJustEndedRef.current = false;
      dragEndTimerRef.current = null;
    }, 120);
  };

  const handleDropOnCard = (targetId: number, explicitSourceId?: number | null) => {
    setDragOverId(null);
    const sourceId = explicitSourceId ?? draggedId;
    setDraggedId(null);
    if (!sourceId || sourceId === targetId) {
      return;
    }
    if (!requireSignedIn()) {
      return;
    }
    const fromIdx = activeDesktopItems.findIndex((i) => i.id === sourceId);
    const toIdx = activeDesktopItems.findIndex((i) => i.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...activeDesktopItems];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    void persistOrder(next);
    toast.success('卡片顺序已保存');
  };

  const handleDropOnDesktop = async (targetDesktopId: number, explicitSourceId?: number | null) => {
    setDragOverDesktopId(null);
    const sourceId = explicitSourceId ?? draggedDesktopId;
    setDraggedDesktopId(null);
    if (!sourceId || sourceId === targetDesktopId) return;
    if (!requireSignedIn()) return;
    const fromIdx = desktops.findIndex((d) => d.id === sourceId);
    const toIdx = desktops.findIndex((d) => d.id === targetDesktopId);
    if (fromIdx < 0 || toIdx < 0) return;
    const prevDesktops = desktops;
    const next = [...desktops];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    const normalized = next.map((d, idx) => ({ ...d, sort_order: idx + 1 }));
    setDesktops(normalized);
    setSavingDesktopOrder(true);
    try {
      let latestDesktops = normalized;
      for (let i = 0; i < normalized.length; i += 1) {
        const d = normalized[i];
        const prevItem = prevDesktops.find((p) => p.id === d.id);
        if (prevItem && prevItem.sort_order === d.sort_order) continue;
        const res = await apiRequest<{ desktop: DashboardDesktop; desktops: DashboardDesktop[] }>(
          `/api/dashboard/desktops/${d.id}`,
          {
            method: 'PUT',
            body: { sort_order: d.sort_order },
          },
        );
        if (Array.isArray(res.desktops)) {
          latestDesktops = res.desktops;
        }
      }
      setDesktops(latestDesktops);
      toast.success('桌面顺序已保存');
    } catch (err) {
      setDesktops(prevDesktops);
      toast.error(err instanceof Error ? err.message : '桌面排序保存失败');
    } finally {
      setSavingDesktopOrder(false);
    }
  };

  const handleUpdateSettings = async (
    patch: Partial<DashboardSettings> & { set_as_default?: boolean; apply_palette_to_all?: boolean },
    successMsg?: string,
  ) => {
    if (!requireSignedIn()) return;
    const prevSettings = settings;
    const { set_as_default: nextDefaultFlag, apply_palette_to_all: _ignoreApplyAll, ...settingsFields } = patch;
    if (Object.keys(settingsFields).length > 0) {
      setSettings((curr) => ({ ...curr, ...settingsFields }));
    }
    setSavingSettings(true);
    try {
      const res = await apiRequest<{
        settings?: DashboardSettings;
        items?: DashboardItem[];
        is_default?: boolean;
        user?: PublicUser;
      }>('/api/dashboard/settings', {
        method: 'PUT',
        body: patch,
      });
      if (res.settings) {
        setSettings({ ...DEFAULT_SETTINGS, ...res.settings });
      }
      if (Array.isArray(res.items)) {
        setItems(res.items);
      }
      // CRITICAL GUARD: never wipe user state if backend omits res.user
      if (res.user && typeof res.user.id === 'number') {
        onUserUpdated(res.user);
      } else if (typeof nextDefaultFlag === 'boolean' && user) {
        onUserUpdated({
          ...user,
          homepage_template: nextDefaultFlag ? 'desktop' : 'command',
          default_focus_mode: nextDefaultFlag ? false : user.default_focus_mode,
        });
      }
      if (successMsg) toast.success(successMsg);
    } catch (err) {
      setSettings(prevSettings);
      toast.error(err instanceof Error ? err.message : '设置保存失败');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleUploadWallpaperFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!requireSignedIn()) return;
    setUploadingWallpaper(true);
    try {
      const dataUrl = await compressWallpaperFileToDataUrl(file);
      setCustomWallpaperBroken(false);
      setCustomWallpaperInput('');
      await handleUpdateSettings(
        { wallpaper_preset: 'custom', wallpaper_url: dataUrl },
        '已上传并应用自定义桌面背景图',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上传背景图失败');
    } finally {
      setUploadingWallpaper(false);
    }
  };

  const handleToggleDefault = () => {
    const nextDefault = !isDefaultView;
    void handleUpdateSettings(
      { set_as_default: nextDefault },
      nextDefault ? '已将个人桌面设为默认首页' : '已取消默认个人桌面，恢复工作台视图',
    );
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    if (searchEngine !== 'local') {
      const engine = SEARCH_ENGINES.find((en) => en.id === searchEngine);
      if (engine) {
        const a = document.createElement('a');
        a.href = engine.buildUrl(q);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.click();
      }
    }
  };

  // Determine whether the effective desktop canvas is light or dark
  const isLightBackdrop = resolveIsLightBackdrop(settings.wallpaper_preset, isDarkTheme);
  const showCustomWallpaper =
    settings.wallpaper_preset === 'custom' && Boolean(settings.wallpaper_url) && !customWallpaperBroken;
  const presetWallpaperSrc = getPresetWallpaperImage(settings.wallpaper_preset, isDarkTheme);
  const activeWallpaperSrc = showCustomWallpaper ? settings.wallpaper_url : presetWallpaperSrc;
  const hasCustomCardOverride = useMemo(() => items.some((it) => it.tile_style !== 'auto'), [items]);

  const gridColumnsClass =
    settings.columns === 3
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
      : settings.columns === 5
        ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
        : settings.columns >= 6
          ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6'
          : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4';

  const tileHeightClass = settings.card_density === 'compact' ? 'h-[72px]' : 'h-[84px]';

  const otherTemplates: Array<{ id: HomepageTemplate; label: string; icon: React.ReactNode }> = [
    { id: 'command', label: t(locale, 'templateCommand'), icon: <PanelsTopLeft className="w-3.5 h-3.5" /> },
    { id: 'bento', label: t(locale, 'templateBento'), icon: <LayoutGrid className="w-3.5 h-3.5" /> },
    { id: 'directory', label: t(locale, 'templateDirectory'), icon: <SquareStack className="w-3.5 h-3.5" /> },
    { id: 'compact', label: t(locale, 'templateCompact'), icon: <List className="w-3.5 h-3.5" /> },
  ];

  const hasQuickMatches =
    searchQuery.trim().length > 0 &&
    (quickSearchSuggestions.otherDesktopCards.length > 0 || quickSearchSuggestions.bookmarkHits.length > 0);

  const dimAlpha = Math.max(0, Math.min(0.75, (settings.wallpaper_dim ?? 28) / 100));
  const blurPx = Math.max(0, Math.min(20, settings.wallpaper_blur ?? 0));

  return (
    <div
      data-testid="personal-desktop"
      data-card-palette={settings.card_palette}
      data-wallpaper-preset={settings.wallpaper_preset}
      onTouchStart={(e) => {
        if (!shortcutsConfig?.gestures.enabled) return;
        const touch = e.touches[0];
        if (!touch) return;
        swipeTouchStartRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
      }}
      onTouchEnd={(e) => {
        if (!swipeTouchStartRef.current || !shortcutsConfig?.gestures.enabled) {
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
        if (dir) handleHorizontalSwipeAction(dir);
      }}
      onWheel={(e) => {
        if (!shortcutsConfig?.gestures.enabled) return;
        if (Math.abs(e.deltaX) < 55 || Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.8) return;
        const now = Date.now();
        if (now - wheelSwipeLockRef.current < 550) return;
        wheelSwipeLockRef.current = now;
        handleHorizontalSwipeAction(e.deltaX > 0 ? 'left' : 'right');
      }}
      className={`relative w-full overflow-hidden flex flex-col justify-between transition-colors duration-300 ${
        immersiveMode ? 'min-h-screen' : 'min-h-[calc(100vh-3.5rem)]'
      }`}
    >
      {/* Layer 1: Scenic & Custom Desktop Wallpaper with Adaptive Contrast Scrim */}
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none select-none overflow-hidden">
        {/* Base atmospheric gradient fallback */}
        <div
          className="absolute inset-0 transition-colors duration-300"
          style={
            settings.wallpaper_preset === 'nordic_mist'
              ? {
                  background:
                    'radial-gradient(ellipse at 50% 18%, rgba(148,184,212,0.22) 0%, transparent 55%), linear-gradient(165deg, #121d2b 0%, #1e3145 50%, #273e54 100%)',
                }
              : settings.wallpaper_preset === 'obsidian_carbon'
                ? {
                    background: 'radial-gradient(circle at 50% 10%, #1c2432 0%, #0d1118 58%, #070a0f 100%)',
                  }
                : isLightBackdrop
                  ? {
                      background: 'radial-gradient(circle at 50% 0%, #ffffff 0%, #eef3f8 58%, #dde6f0 100%)',
                    }
                  : {
                      background:
                        'radial-gradient(ellipse 80% 45% at 50% 0%, rgba(30, 58, 108, 0.25) 0%, transparent 70%), linear-gradient(180deg, #060b17 0%, #0e1a30 55%, #07101f 100%)',
                    }
          }
        />

        {/* Scenic preset or user-uploaded/custom wallpaper image */}
        {activeWallpaperSrc && (
          <img
            data-testid="desktop-wallpaper-image"
            src={activeWallpaperSrc}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => {
              if (showCustomWallpaper) setCustomWallpaperBroken(true);
            }}
            className="absolute inset-0 w-full h-full object-cover"
            style={
              blurPx > 0
                ? { filter: `blur(${blurPx}px)`, transform: 'scale(1.06)' }
                : undefined
            }
          />
        )}

        {/* Measured contrast scrim so cards & search bar always stay crisp and legible */}
        {activeWallpaperSrc && (
          <div
            className="absolute inset-0 transition-opacity duration-300"
            style={{
              background: isLightBackdrop
                ? `linear-gradient(180deg, rgba(248,250,252,${Math.min(0.72, dimAlpha * 0.95 + 0.12)}) 0%, rgba(241,245,249,${Math.min(0.65, dimAlpha * 0.8 + 0.08)}) 100%)`
                : `linear-gradient(180deg, rgba(6,10,20,${Math.min(0.8, dimAlpha + 0.08)}) 0%, rgba(6,10,20,${Math.max(0.12, dimAlpha * 0.72)}) 50%, rgba(4,8,16,${Math.min(0.84, dimAlpha + 0.16)}) 100%)`,
            }}
          />
        )}
      </div>

      {/* Layer 2: Quiet Full-Width Top Context Bar */}
      <div className="relative z-20 w-full px-4 sm:px-6 lg:px-10 xl:px-14 pr-36 sm:pr-44 pt-5 pb-1 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center flex-wrap gap-2.5">
          {immersiveMode && (
            <button
              type="button"
              data-testid="show-topbar-btn"
              onClick={onToggleImmersive}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium backdrop-blur-md transition-colors whitespace-nowrap ${
                isLightBackdrop
                  ? 'bg-white/85 text-slate-700 border border-slate-200 hover:bg-white'
                  : 'bg-slate-900/70 text-slate-200 border border-white/12 hover:bg-slate-900/90'
              }`}
            >
              <Minimize2 className="w-3.5 h-3.5" />
              显示顶栏
            </button>
          )}

          {activeDesktop && (
            <button
              type="button"
              data-testid="desktop-topleft-workbench-btn"
              onClick={() => {
                if (onOpenWorkbench) onOpenWorkbench();
                else onChangeTemplate('command');
              }}
              title="点击一键切换到工作台（分类书签与分组管理）"
              className={`group/wb inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium backdrop-blur-xs border transition-colors whitespace-nowrap ${
                isLightBackdrop
                  ? 'bg-white/90 border-slate-200/90 text-slate-600 hover:bg-white hover:border-blue-400 hover:text-blue-700 shadow-xs'
                  : 'bg-slate-900/82 border-white/12 text-slate-300 hover:bg-slate-900/95 hover:border-blue-400/50 hover:text-white shadow-xs'
              }`}
            >
              <Monitor className="w-3.5 h-3.5 opacity-80 shrink-0" />
              <span
                data-testid="active-desktop-name"
                className={`font-semibold ${isLightBackdrop ? 'text-slate-900' : 'text-white'}`}
              >
                {activeDesktop.name}
              </span>
              <span aria-hidden="true" className="opacity-50">·</span>
              <span className="font-mono tabular-nums opacity-80">{activeDesktopItems.length} 项</span>
              <span aria-hidden="true" className="opacity-35">|</span>
              <span className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400 group-hover/wb:translate-x-0.5 transition-transform">
                <PanelsTopLeft className="w-3.5 h-3.5 shrink-0" />
                工作台
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Fixed High-Visibility Exit Bar when in Drag/Reorder Edit Mode */}
      {reorderMode && (
        <div
          role="status"
          data-testid="desktop-reorder-exit-bar"
          className={`fixed left-1/2 -translate-x-1/2 z-40 inline-flex items-center gap-3 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium shadow-2xl border border-blue-400/40 backdrop-blur-md max-w-[calc(100vw-2rem)] transition-[top] duration-200 ${
            immersiveMode ? 'top-4' : 'top-[6.75rem]'
          }`}
        >
          <span className="truncate">排序编辑模式 · 拖动卡片或点击箭头调整顺序</span>
          {savingOrder && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
          <button
            type="button"
            data-testid="desktop-exit-reorder-btn"
            onClick={() => {
              setReorderMode(false);
              setDraggedId(null);
              setDragOverId(null);
            }}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-white text-blue-700 hover:bg-blue-50 font-semibold whitespace-nowrap shrink-0 shadow-xs"
          >
            <X className="w-3.5 h-3.5" />
            退出编辑模式 (Esc)
          </button>
        </div>
      )}

      {/* Top-Right Action (Only shown when desktop is NOT yet default or for guest sign-in; hidden once set as default) */}
      {((!readOnly && user && !isDefaultView) || readOnly) && (
        <div
          className={`fixed right-4 sm:right-5 z-30 flex items-center gap-2 transition-[top] duration-200 ${
            immersiveMode ? 'top-4' : 'top-[6.75rem]'
          }`}
        >
          {!readOnly && user && !isDefaultView && (
            <button
              type="button"
              data-testid="desktop-default-badge"
              onClick={handleToggleDefault}
              disabled={savingSettings}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md transition-colors whitespace-nowrap shadow-xs ${
                isLightBackdrop
                  ? 'bg-white/90 text-slate-700 border border-slate-200 hover:bg-white'
                  : 'bg-slate-900/75 text-slate-200 border border-white/15 hover:bg-slate-900/90'
              }`}
            >
              <Home className="w-3.5 h-3.5 shrink-0" />
              <span>{t(locale, 'setAsDefaultView')}</span>
            </button>
          )}

          {readOnly && (
            <button
              type="button"
              onClick={onOpenAuth}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md transition-colors whitespace-nowrap shadow-xs ${
                isLightBackdrop
                  ? 'bg-white/90 text-slate-800 border border-slate-200 hover:bg-white'
                  : 'bg-slate-900/75 text-slate-100 border border-white/15 hover:bg-slate-900/90'
              }`}
            >
              登录后自定义多桌面与卡片
            </button>
          )}
        </div>
      )}

      {/* Layer 3: Full-Screen Adaptive Main Canvas (Theme-Consistent Search + Animated Multi-Desktop Cards) */}
      <main className="relative z-10 flex-1 flex flex-col items-center justify-center w-full px-4 sm:px-6 lg:px-10 xl:px-14 pt-6 pb-36 sm:pb-24">
        {/* Optional Minimal Clock & Theme-Consistent Search Bar (Toggleable in Settings) */}
        {(settings.show_clock || settings.show_search) && (
          <div className="w-full max-w-2xl mx-auto mb-9 flex flex-col items-center gap-4">
            {settings.show_clock && (
              <div
                className={`text-4xl sm:text-5xl font-semibold font-mono tabular-nums tracking-tight ${
                  isLightBackdrop ? 'text-slate-800' : 'text-white/95 drop-shadow-sm'
                }`}
              >
                {nowText}
              </div>
            )}

            {settings.show_search && (
              <div className="relative w-full" data-testid="desktop-search-container">
                <form
                  onSubmit={handleSearchSubmit}
                  className={`flex items-center rounded-2xl border backdrop-blur-xs transition-colors ${
                    isLightBackdrop
                      ? 'bg-white/95 border-slate-200/90 text-slate-900 shadow-[0_8px_24px_rgba(15,23,42,0.06)] focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20'
                      : 'bg-slate-900/88 border-white/12 text-slate-100 shadow-[0_10px_28px_rgba(0,0,0,0.34)] focus-within:border-blue-400/60 focus-within:ring-2 focus-within:ring-blue-500/25'
                  }`}
                >
                  <select
                    aria-label="搜索引擎"
                    value={searchEngine}
                    onChange={(e) => setSearchEngine(e.target.value as SearchEngineId)}
                    className={`pl-3.5 pr-2 py-3 text-xs font-medium bg-transparent border-r focus:outline-none cursor-pointer shrink-0 ${
                      isLightBackdrop
                        ? 'text-slate-600 border-slate-200'
                        : 'text-slate-300 border-white/10'
                    }`}
                  >
                    {SEARCH_ENGINES.map((en) => (
                      <option
                        key={en.id}
                        value={en.id}
                        className={isLightBackdrop ? 'bg-white text-slate-900' : 'bg-slate-900 text-slate-100'}
                      >
                        {en.label}
                      </option>
                    ))}
                  </select>

                  <div className="relative flex-1 flex items-center min-w-0">
                    <Search
                      className={`w-4 h-4 ml-3.5 shrink-0 pointer-events-none ${
                        isLightBackdrop ? 'text-slate-400' : 'text-slate-400'
                      }`}
                    />
                    <input
                      ref={searchInputRef}
                      data-testid="desktop-search-input"
                      type="search"
                      value={searchQuery}
                      onFocus={() => setSearchFocused(true)}
                      onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        searchEngine === 'local'
                          ? `搜索「${activeDesktop?.name || '个人桌面'}」或全站书签… (按 / 聚焦)`
                          : `使用 ${SEARCH_ENGINES.find((en) => en.id === searchEngine)?.label} 搜索并按回车…`
                      }
                      aria-label="桌面搜索"
                      className={`w-full px-3 py-3 text-sm bg-transparent focus:outline-none ${
                        isLightBackdrop
                          ? 'text-slate-900 placeholder:text-slate-400'
                          : 'text-slate-100 placeholder:text-slate-400'
                      }`}
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="清空搜索"
                        className={`p-1.5 mr-2 rounded-md transition-colors ${
                          isLightBackdrop
                            ? 'text-slate-400 hover:text-slate-700'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {searchEngine !== 'local' && searchQuery.trim() && (
                      <button
                        type="submit"
                        className="mr-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shrink-0"
                      >
                        搜索
                      </button>
                    )}
                  </div>
                </form>

                {/* Cross-Desktop & Bookmark Quick Jump Dropdown */}
                {searchFocused && hasQuickMatches && (
                  <div
                    className={`absolute left-0 right-0 top-full mt-2 rounded-2xl border backdrop-blur-xl shadow-2xl overflow-hidden z-30 ${
                      isLightBackdrop
                        ? 'bg-white/95 border-slate-200 text-slate-900'
                        : 'bg-slate-900/95 border-white/12 text-slate-100'
                    }`}
                  >
                    {quickSearchSuggestions.otherDesktopCards.length > 0 && (
                      <div className="p-2 border-b border-slate-200/60 dark:border-white/10">
                        <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400">其他桌面匹配项</div>
                        {quickSearchSuggestions.otherDesktopCards.map((card) => (
                          <button
                            key={`other-${card.id}`}
                            type="button"
                            onMouseDown={() => handleSelectDesktop(card.desktop_id)}
                            className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left text-xs transition-colors ${
                              isLightBackdrop ? 'hover:bg-slate-100' : 'hover:bg-white/10'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img src={card.icon_url} alt="" className="w-5 h-5 rounded object-cover shrink-0" />
                              <span className="font-medium truncate">{card.title}</span>
                              <span className="text-[11px] text-slate-400 truncate">{getHostname(card.url)}</span>
                            </div>
                            <span className="text-[11px] text-blue-500 shrink-0">切换至「{card.desktopName}」</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {quickSearchSuggestions.bookmarkHits.length > 0 && (
                      <div className="p-2">
                        <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400">收藏夹直达</div>
                        {quickSearchSuggestions.bookmarkHits.map((bm) => (
                          <a
                            key={`bm-${bm.id}`}
                            href={`/go/${bm.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                              isLightBackdrop ? 'hover:bg-slate-100' : 'hover:bg-white/10'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img src={bm.icon_url} alt="" className="w-5 h-5 rounded object-cover shrink-0" />
                              <span className="font-medium truncate">{bm.title}</span>
                              <span className="text-[11px] text-slate-400 truncate">{getHostname(bm.url)}</span>
                            </div>
                            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Loading Skeleton */}
        {loading ? (
          <div className={`w-full grid ${gridColumnsClass} gap-4 sm:gap-5`}>
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                className={`${tileHeightClass} rounded-xl animate-pulse border ${
                  isLightBackdrop ? 'bg-slate-200/70 border-slate-300/60' : 'bg-white/8 border-white/10'
                }`}
              />
            ))}
          </div>
        ) : (
          /* Lightweight Multi-Desktop Switch Container */
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={activeDesktopId}
              initial={{ opacity: 0, x: slideDirection * 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: slideDirection * -18 }}
              transition={{ duration: 0.14, ease: 'easeOut' }}
              className="w-full flex justify-center"
            >
              {filteredItems.length === 0 ? (
                <div
                  className={`rounded-2xl border px-8 py-12 text-center max-w-md backdrop-blur-md space-y-4 ${
                    isLightBackdrop
                      ? 'bg-white/90 border-slate-200 text-slate-800 shadow-sm'
                      : 'bg-slate-900/65 border-white/12 text-white'
                  }`}
                >
                  <p className="text-base font-semibold">
                    {searchQuery
                      ? `「${activeDesktop?.name || '当前桌面'}」未找到匹配「${searchQuery}」的卡片`
                      : `「${activeDesktop?.name || '个人桌面'}」还没有快捷卡片`}
                  </p>
                  <p className={`text-xs leading-relaxed ${isLightBackdrop ? 'text-slate-500' : 'text-slate-300'}`}>
                    {searchQuery
                      ? '可以清空筛选词，或直接查看下方搜索建议中的其他桌面与书签。'
                      : '点击下方按钮添加常用服务网址，或从个人/公共收藏夹一键导入到此桌面。'}
                  </p>
                  <div className="flex items-center justify-center gap-2.5 pt-1">
                    {searchQuery ? (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        清空搜索
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={openCreateModal}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        <Plus className="w-4 h-4" />
                        添加第一张卡片
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  data-testid="desktop-card-grid"
                  className={`w-full grid ${gridColumnsClass} gap-4 sm:gap-5`}
                >
                  {filteredItems.map((item, idx) => {
                    const styleCfg = resolveCardAppearance(item.tile_style, settings.card_palette, isLightBackdrop);
                    const isDragging = draggedId === item.id;
                    const isDropTarget = dragOverId === item.id && draggedId !== item.id;
                    const href = item.bookmark_id ? `/go/${item.bookmark_id}` : item.url;
                    const tileLinks = item.links ?? [];
                    const hasExtraTileLinks = tileLinks.filter((l) => !l.is_default).length > 0;
                    const defaultTileEp = tileLinks.find((l) => l.is_default) ?? tileLinks[0];
                    const mainTileTip =
                      defaultTileEp && (defaultTileEp.label || defaultTileEp.note)
                        ? [item.title, defaultTileEp.label, defaultTileEp.note].filter(Boolean).join(' · ')
                        : item.title;

                    const canDragCard = !readOnly && Boolean(user) && (reorderMode || activeDesktopItems.length > 1);

                    return (
                      <div
                        key={item.id}
                        data-testid="desktop-card"
                        data-card-id={item.id}
                        data-card-title={item.title}
                        data-tile-style={item.tile_style}
                        data-locked={item.is_locked ? 'true' : 'false'}
                        draggable={canDragCard}
                        onDragStart={(e) => {
                          if (!canDragCard) return;
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', String(item.id));
                          dragJustEndedRef.current = false;
                          setDraggedId(item.id);
                        }}
                        onDragOver={(e) => {
                          if (!canDragCard) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (dragOverId !== item.id) setDragOverId(item.id);
                        }}
                        onDragLeave={(e) => {
                          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                          if (dragOverId === item.id) setDragOverId(null);
                        }}
                        onDrop={(e) => {
                          if (!canDragCard) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const rawId = Number(e.dataTransfer.getData('text/plain'));
                          const sourceId = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
                          markDragJustEnded();
                          handleDropOnCard(item.id, sourceId);
                        }}
                        onDragEnd={() => {
                          markDragJustEnded();
                          setDraggedId(null);
                          setDragOverId(null);
                        }}
                        className={`w-full ${reorderMode ? 'h-[96px]' : tileHeightClass} group relative hover:z-30 focus-within:z-30 rounded-2xl overflow-visible transition-[transform,border-color,background-color,box-shadow] duration-150 ${
                          styleCfg.cardClass
                        } ${
                          reorderMode
                            ? 'cursor-grab active:cursor-grabbing ring-1 ring-blue-400/40'
                            : canDragCard
                              ? 'hover:-translate-y-0.5 hover:shadow-[0_10px_24px_rgba(2,6,23,0.24)] active:cursor-grabbing'
                              : 'hover:-translate-y-0.5 hover:shadow-[0_10px_24px_rgba(2,6,23,0.24)]'
                        } ${isDragging ? 'opacity-45 scale-[0.98]' : ''} ${
                          isDropTarget ? 'ring-2 ring-blue-400 scale-[1.02]' : ''
                        }`}
                      >
                        {reorderMode ? (
                          <div className="w-full h-full flex flex-col justify-between px-3.5 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <GripHorizontal
                                className={`w-4 h-4 shrink-0 opacity-60 ${styleCfg.titleClass}`}
                              />
                              <img
                                src={item.icon_url}
                                alt={item.title}
                                draggable={false}
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                                className={`w-7 h-7 rounded-lg object-cover shrink-0 ${styleCfg.iconBgClass}`}
                              />
                              <p className={`text-sm font-semibold truncate flex-1 ${styleCfg.titleClass}`}>
                                {item.title}
                              </p>
                              {item.is_locked && (
                                <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-label="已锁定" />
                              )}
                              <span
                                className={`text-[11px] font-mono tabular-nums shrink-0 px-1.5 py-0.5 rounded ${
                                  styleCfg.isLightCard
                                    ? 'bg-slate-200/80 text-slate-600'
                                    : 'bg-white/10 text-white/75'
                                }`}
                              >
                                #{idx + 1}
                              </span>
                            </div>

                            <div
                              className={`flex items-center justify-between pt-1.5 border-t ${
                                styleCfg.isLightCard ? 'border-slate-200/80' : 'border-white/10'
                              }`}
                            >
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveToTop(item.id)}
                                  aria-label={`置顶 ${item.title}`}
                                  title="移至首位"
                                  className={`p-1 rounded-md transition-colors disabled:opacity-25 ${
                                    styleCfg.isLightCard
                                      ? 'text-slate-600 hover:bg-slate-200/80'
                                      : 'text-white/80 hover:bg-white/15'
                                  }`}
                                >
                                  <ArrowUpToLine className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveItem(item.id, -1)}
                                  aria-label={`前移 ${item.title}`}
                                  title="前移一位"
                                  className={`p-1 rounded-md transition-colors disabled:opacity-25 ${
                                    styleCfg.isLightCard
                                      ? 'text-slate-600 hover:bg-slate-200/80'
                                      : 'text-white/80 hover:bg-white/15'
                                  }`}
                                >
                                  <ChevronLeft className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === filteredItems.length - 1}
                                  onClick={() => handleMoveItem(item.id, 1)}
                                  aria-label={`后移 ${item.title}`}
                                  title="后移一位"
                                  className={`p-1 rounded-md transition-colors disabled:opacity-25 ${
                                    styleCfg.isLightCard
                                      ? 'text-slate-600 hover:bg-slate-200/80'
                                      : 'text-white/80 hover:bg-white/15'
                                  }`}
                                >
                                  <ChevronRight className="w-4 h-4" />
                                </button>
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  data-testid={`desktop-card-lock-btn-${item.id}`}
                                  onClick={() => void handleToggleLockCard(item)}
                                  aria-label={`${item.is_locked ? '解锁' : '锁定禁删'} ${item.title}`}
                                  title={item.is_locked ? '已锁定禁删（点击解锁）' : '锁定卡片禁删'}
                                  className={`p-1 rounded-md transition-colors ${
                                    item.is_locked
                                      ? 'text-amber-500 bg-amber-500/15 hover:bg-amber-500/25'
                                      : styleCfg.isLightCard
                                        ? 'text-slate-600 hover:bg-slate-200/80'
                                        : 'text-white/80 hover:bg-white/15'
                                  }`}
                                >
                                  {item.is_locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                                </button>
                                {desktops.length > 1 && (
                                  <button
                                    type="button"
                                    data-testid={`desktop-card-move-btn-${item.id}`}
                                    onClick={() => setMovingItem(item)}
                                    aria-label={`移动卡片 ${item.title} 到其他桌面`}
                                    title="移动到其他桌面"
                                    className={`p-1 rounded-md transition-colors ${
                                      styleCfg.isLightCard
                                        ? 'text-slate-600 hover:bg-slate-200/80'
                                        : 'text-white/80 hover:bg-white/15'
                                    }`}
                                  >
                                    <ArrowLeftRight className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openEditModal(item)}
                                  aria-label={`编辑卡片 ${item.title}`}
                                  title="编辑卡片 / 图标 / 配色 / 移动桌面"
                                  className={`p-1 rounded-md transition-colors ${
                                    styleCfg.isLightCard
                                      ? 'text-slate-600 hover:bg-slate-200/80'
                                      : 'text-white/80 hover:bg-white/15'
                                  }`}
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  data-testid={`desktop-card-delete-btn-${item.id}`}
                                  disabled={Boolean(item.is_locked)}
                                  onClick={() => handleRequestDeleteCard(item)}
                                  aria-label={`移除卡片 ${item.title}`}
                                  title={item.is_locked ? '卡片已锁定禁删，请先解锁' : '移除卡片'}
                                  className="p-1 rounded-md text-red-400 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="w-full h-full flex items-center justify-between pl-4 pr-0 relative">
                            {canDragCard && (
                              <span
                                aria-hidden="true"
                                title="按住拖动调整顺序"
                                className={`pointer-events-none absolute left-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-45 transition-opacity ${styleCfg.titleClass}`}
                              >
                                <GripHorizontal className="w-3 h-3 rotate-90" />
                              </span>
                            )}
                            <a
                              href={href}
                              draggable={false}
                              target={item.open_in_new_tab ? '_blank' : '_self'}
                              rel={item.open_in_new_tab ? 'noopener noreferrer' : undefined}
                              title={mainTileTip}
                              onClick={(e) => {
                                if (dragJustEndedRef.current || draggedId !== null) {
                                  e.preventDefault();
                                }
                              }}
                              className="flex items-center gap-3 min-w-0 flex-1 h-full pr-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded-l-2xl"
                            >
                              <div
                                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 overflow-hidden p-1 transition-transform duration-200 group-hover:scale-[1.03] ${styleCfg.iconBgClass}`}
                              >
                                <img
                                  src={item.icon_url}
                                  alt={item.title}
                                  draggable={false}
                                  loading="lazy"
                                  decoding="async"
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full rounded-lg object-cover"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <h3 className={`text-[15px] font-semibold leading-snug truncate ${styleCfg.titleClass}`}>
                                    {item.title}
                                  </h3>
                                  {item.is_locked && (
                                    <Lock
                                      className="w-3 h-3 text-amber-400 shrink-0"
                                      aria-label="已锁定禁删"
                                    />
                                  )}
                                  {item.health_status === 'degraded' && (
                                    <span
                                      title="部分线路不可达"
                                      data-testid="tile-health-degraded"
                                      className="w-2 h-2 rounded-full bg-amber-400 ring-2 ring-amber-400/30 shrink-0"
                                    />
                                  )}
                                  {item.health_status === 'unreachable' && (
                                    <span
                                      title="线路不可达"
                                      data-testid="tile-health-unreachable"
                                      className="w-2 h-2 rounded-full bg-red-500 ring-2 ring-red-500/30 shrink-0"
                                    />
                                  )}
                                </div>
                                {item.subtitle && (
                                  <p className={`text-xs truncate mt-0.5 ${styleCfg.subClass}`}>{item.subtitle}</p>
                                )}
                              </div>
                            </a>

                            {hasExtraTileLinks && (
                              <div className="shrink-0 pr-2 flex items-center">
                                <EndpointIconStrip
                                  links={tileLinks}
                                  bookmarkId={item.bookmark_id}
                                  maxVisible={2}
                                  tone={styleCfg.isLightCard ? 'tile-light' : 'tile-dark'}
                                  align="right"
                                />
                              </div>
                            )}

                            <a
                              href={href}
                              draggable={false}
                              target={item.open_in_new_tab ? '_blank' : '_self'}
                              rel={item.open_in_new_tab ? 'noopener noreferrer' : undefined}
                              aria-label={`打开 ${item.title}`}
                              onClick={(e) => {
                                if (dragJustEndedRef.current || draggedId !== null) {
                                  e.preventDefault();
                                }
                              }}
                              className={`w-9 h-full flex items-center justify-center shrink-0 rounded-r-2xl transition-all duration-200 ${styleCfg.tabClass}`}
                            >
                              <ArrowRightToLine className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                            </a>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        )}
      </main>

      {/* Layer 4: Animated Bottom-Center Multi-Desktop Dot Switcher */}
      {desktops.length > 0 && (
        <nav
          aria-label="切换个人桌面"
          data-testid="desktop-dot-switcher"
          className="fixed bottom-[74px] sm:bottom-5 left-1/2 -translate-x-1/2 z-30 flex items-center"
        >
          <div
            className={`relative flex items-center gap-2 px-3.5 py-2 rounded-full backdrop-blur-sm border shadow-xl transition-colors ${
              isLightBackdrop
                ? 'bg-white/94 border-slate-200/90 text-slate-800 shadow-[0_10px_28px_rgba(15,23,42,0.12)]'
                : 'bg-slate-900/90 border-white/15 text-slate-100 shadow-[0_12px_32px_rgba(0,0,0,0.45)]'
            }`}
          >
            {/* Active desktop label */}
            <button
              type="button"
              onClick={() => {
                if (!requireSignedIn()) return;
                setDesktopManagerOpen((v) => !v);
              }}
              title="管理多桌面名称与默认桌面"
              className={`hidden sm:inline-flex items-center gap-1.5 pr-2.5 mr-0.5 border-r text-xs font-medium transition-colors whitespace-nowrap ${
                isLightBackdrop
                  ? 'border-slate-200 text-slate-700 hover:text-blue-600'
                  : 'border-white/12 text-slate-200 hover:text-white'
              }`}
            >
              <FolderKanban className="w-3.5 h-3.5 opacity-75" />
              <span className="max-w-[144px] truncate">{activeDesktop?.name || 'Home Dashboard'}</span>
            </button>

            {/* Row of Animated Morphing Dots */}
            <div className="flex items-center gap-2 px-1">
              {desktops.map((desktop) => {
                const isActive = desktop.id === activeDesktopId;
                const isHovered = hoveredDotId === desktop.id;
                return (
                  <div
                    key={desktop.id}
                    className="relative flex items-center justify-center"
                    onMouseEnter={() => setHoveredDotId(desktop.id)}
                    onMouseLeave={() => setHoveredDotId((cur) => (cur === desktop.id ? null : cur))}
                  >
                    {/* Animated hover tooltip */}
                    <AnimatePresence>
                      {isHovered && (
                        <motion.div
                          initial={{ opacity: 0, y: 6, scale: 0.94 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 4, scale: 0.94 }}
                          transition={{ duration: 0.14 }}
                          className={`pointer-events-none absolute bottom-full mb-3 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap shadow-xl border ${
                            isLightBackdrop
                              ? 'bg-slate-900 text-white border-slate-800'
                              : 'bg-slate-800/95 text-slate-100 border-white/15'
                          }`}
                        >
                          <span>{desktop.name}</span>
                          <span className="ml-1.5 font-mono tabular-nums opacity-65">{desktop.item_count}</span>
                          {desktop.is_default && <span className="ml-1.5 text-emerald-400">默认</span>}
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <motion.button
                      type="button"
                      data-testid={`desktop-dot-${desktop.id}`}
                      data-desktop-name={desktop.name}
                      aria-label={`切换到桌面 ${desktop.name}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => handleSelectDesktop(desktop.id)}
                      whileHover={{ scale: isActive ? 1.05 : 1.35 }}
                      whileTap={{ scale: 0.9 }}
                      className="relative h-5 flex items-center justify-center px-0.5 cursor-pointer focus:outline-none"
                    >
                      {isActive ? (
                        <motion.span
                          layoutId="active-desktop-dot"
                          transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                          className={`block h-2.5 w-7 rounded-full ${
                            isLightBackdrop
                              ? 'bg-blue-600 shadow-[0_0_12px_rgba(37,99,235,0.45)]'
                              : 'bg-blue-400 shadow-[0_0_14px_rgba(96,165,250,0.75)]'
                          }`}
                        />
                      ) : (
                        <span
                          className={`block w-2.5 h-2.5 rounded-full transition-colors ${
                            isLightBackdrop
                              ? 'bg-slate-300 hover:bg-slate-500'
                              : 'bg-white/30 hover:bg-white/70'
                          }`}
                        />
                      )}
                    </motion.button>
                  </div>
                );
              })}
            </div>

            {/* Add / Manage Desktops Trigger */}
            {!readOnly && user && (
              <button
                type="button"
                data-testid="open-desktop-manager-btn"
                onClick={() => setDesktopManagerOpen((v) => !v)}
                aria-label="新增或管理多桌面"
                title="新增桌面 / 重命名 / 设为默认"
                className={`ml-0.5 w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                  desktopManagerOpen
                    ? 'bg-blue-600 text-white'
                    : isLightBackdrop
                      ? 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                      : 'bg-white/10 text-slate-300 hover:bg-white/20 hover:text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </nav>
      )}

      {/* Multi-Desktop Management Popover */}
      <AnimatePresence>
        {desktopManagerOpen && !readOnly && user && (
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
            transition={{ duration: 0.16 }}
            data-testid="desktop-manager-popover"
            className="fixed bottom-28 sm:bottom-20 left-1/2 -translate-x-1/2 z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  多桌面管理
                  {savingDesktopOrder && <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  拖动列表可调整顺序，支持重命名与默认桌面设置
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDesktopManagerOpen(false)}
                aria-label="关闭桌面管理"
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 space-y-1.5 max-h-60 overflow-y-auto">
              {desktops.map((d) => {
                const isEditing = renamingDesktopId === d.id;
                const canDragDesktop = desktops.length > 1 && !isEditing;
                const isDraggingDesk = draggedDesktopId === d.id;
                const isDropTargetDesk = dragOverDesktopId === d.id && draggedDesktopId !== d.id;
                return (
                  <div
                    key={d.id}
                    data-testid={`desktop-manager-row-${d.id}`}
                    draggable={canDragDesktop}
                    onDragStart={(e) => {
                      if (!canDragDesktop) return;
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(d.id));
                      setDraggedDesktopId(d.id);
                    }}
                    onDragOver={(e) => {
                      if (!canDragDesktop) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverDesktopId !== d.id) setDragOverDesktopId(d.id);
                    }}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      if (dragOverDesktopId === d.id) setDragOverDesktopId(null);
                    }}
                    onDrop={(e) => {
                      if (!canDragDesktop) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const rawId = Number(e.dataTransfer.getData('text/plain'));
                      const sourceId = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
                      void handleDropOnDesktop(d.id, sourceId);
                    }}
                    onDragEnd={() => {
                      setDraggedDesktopId(null);
                      setDragOverDesktopId(null);
                    }}
                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition-all ${
                      d.id === activeDesktopId
                        ? 'border-blue-500/50 bg-blue-50/70 dark:bg-blue-950/30'
                        : 'border-slate-200/70 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    } ${canDragDesktop ? 'cursor-grab active:cursor-grabbing' : ''} ${
                      isDraggingDesk ? 'opacity-45 scale-[0.98]' : ''
                    } ${isDropTargetDesk ? 'ring-2 ring-blue-500 border-blue-500' : ''}`}
                  >
                    {isEditing ? (
                      <form
                        className="flex-1 flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameDesktop(d.id);
                        }}
                      >
                        <input
                          type="text"
                          value={renamingValue}
                          onChange={(e) => setRenamingValue(e.target.value)}
                          autoFocus
                          maxLength={24}
                          className="flex-1 min-w-0 px-2 py-1 text-xs rounded-md border border-blue-500 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="px-2 py-1 rounded-md text-xs font-medium bg-blue-600 text-white"
                        >
                          保存
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleSelectDesktop(d.id)}
                          className="flex-1 min-w-0 text-left flex items-center gap-2"
                        >
                          {desktops.length > 1 && (
                            <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                          )}
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {d.name}
                          </span>
                          <span className="text-[11px] font-mono tabular-nums text-slate-400">{d.item_count}</span>
                          {d.is_default && (
                            <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                              · 默认
                            </span>
                          )}
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {!d.is_default && (
                            <button
                              type="button"
                              onClick={() => void handleSetDefaultDesktop(d.id)}
                              title="设为默认桌面"
                              className="p-1 rounded-md text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Star className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleToggleLockDesktop(d)}
                            title={d.is_locked ? '已锁定禁删（点击解锁）' : '锁定桌面禁删'}
                            aria-label={`${d.is_locked ? '解锁' : '锁定'}桌面 ${d.name}`}
                            className={`p-1 rounded-md transition-colors ${
                              d.is_locked
                                ? 'text-amber-500 bg-amber-50 dark:bg-amber-950/40'
                                : 'text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {d.is_locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingDesktopId(d.id);
                              setRenamingValue(d.name);
                            }}
                            title="重命名桌面"
                            aria-label={`重命名桌面 ${d.name}`}
                            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {desktops.length > 1 && (
                            <button
                              type="button"
                              disabled={Boolean(d.is_locked)}
                              onClick={() => handleRequestDeleteDesktop(d)}
                              title={d.is_locked ? '桌面已锁定，请先解锁后再删除' : '删除桌面'}
                              aria-label={`删除桌面 ${d.name}`}
                              className="p-1 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-30 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={handleCreateDesktop}
              className="p-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 bg-slate-50/70 dark:bg-slate-950/40"
            >
              <input
                data-testid="new-desktop-name-input"
                type="text"
                value={newDesktopName}
                onChange={(e) => setNewDesktopName(e.target.value)}
                maxLength={24}
                placeholder="输入新桌面名称（如：研发工具）"
                className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              />
              <button
                data-testid="create-desktop-submit-btn"
                type="submit"
                disabled={creatingDesktop || !newDesktopName.trim()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 shrink-0"
              >
                {creatingDesktop ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                新增
              </button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Layer 5: Floating Utility Dock (Theme-Consistent) */}
      <aside
        aria-label="个人桌面工具栏"
        className={`fixed bottom-3 left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-4 sm:bottom-4 z-30 flex flex-row sm:flex-col rounded-xl overflow-hidden backdrop-blur-xl border shadow-2xl ${
          isLightBackdrop
            ? 'bg-white/92 border-slate-200/90 text-slate-700'
            : 'bg-slate-950/88 border-white/15 text-slate-300'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            if (!requireSignedIn()) return;
            setReorderMode((v) => !v);
            setLayoutMenuOpen(false);
          }}
          aria-label="管理卡片顺序与编辑"
          aria-pressed={reorderMode}
          title={reorderMode ? '退出排序管理' : '管理顺序与编辑卡片（卡片也支持直接拖动排序）'}
          className={`w-11 h-11 flex items-center justify-center transition-colors border-r sm:border-r-0 sm:border-b ${
            isLightBackdrop ? 'border-slate-200' : 'border-white/10'
          } ${
            reorderMode
              ? 'bg-blue-600 text-white'
              : isLightBackdrop
                ? 'hover:bg-slate-100 hover:text-slate-900'
                : 'hover:bg-white/10 hover:text-white'
          }`}
        >
          <ArrowLeftRight className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            setLayoutMenuOpen(false);
            openCreateModal();
          }}
          aria-label="添加桌面卡片"
          title="手动添加卡片 / 导入书签"
          className={`w-11 h-11 flex items-center justify-center transition-colors border-r sm:border-r-0 sm:border-b ${
            isLightBackdrop
              ? 'border-slate-200 hover:bg-slate-100 hover:text-slate-900'
              : 'border-white/10 hover:bg-white/10 hover:text-white'
          }`}
        >
          <Plus className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setLayoutMenuOpen((v) => !v)}
          aria-label="切换显示样式"
          aria-expanded={layoutMenuOpen}
          title="切换其他显示样式"
          className={`w-11 h-11 flex items-center justify-center transition-colors border-r sm:border-r-0 sm:border-b ${
            isLightBackdrop ? 'border-slate-200' : 'border-white/10'
          } ${
            layoutMenuOpen
              ? isLightBackdrop
                ? 'bg-slate-100 text-slate-900'
                : 'bg-white/15 text-white'
              : isLightBackdrop
                ? 'hover:bg-slate-100 hover:text-slate-900'
                : 'hover:bg-white/10 hover:text-white'
          }`}
        >
          <LayoutGrid className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onToggleImmersive}
          aria-label={immersiveMode ? '退出沉浸专注' : '沉浸专注模式'}
          title={immersiveMode ? '恢复顶部导航栏' : '隐藏顶栏，纯桌面沉浸模式'}
          className={`w-11 h-11 flex items-center justify-center transition-colors border-r sm:border-r-0 sm:border-b ${
            isLightBackdrop ? 'border-slate-200' : 'border-white/10'
          } ${
            immersiveMode
              ? isLightBackdrop
                ? 'bg-slate-100 text-slate-900'
                : 'bg-white/15 text-white'
              : isLightBackdrop
                ? 'hover:bg-slate-100 hover:text-slate-900'
                : 'hover:bg-white/10 hover:text-white'
          }`}
        >
          {immersiveMode ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>

        {onToggleDropBox && (
          <button
            type="button"
            data-testid="desktop-drop-box-btn"
            onClick={() => {
              setLayoutMenuOpen(false);
              onToggleDropBox();
            }}
            aria-label="远程投递盒子"
            title={`远程投递盒子 (${shortcutsConfig?.bindings.toggleDropBox || 'Alt+E'})`}
            className={`w-11 h-11 flex items-center justify-center transition-colors border-r sm:border-r-0 sm:border-b ${
              isLightBackdrop
                ? 'border-slate-200 hover:bg-slate-100 hover:text-blue-600'
                : 'border-white/10 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Send className="w-4 h-4" />
          </button>
        )}

        {onOpenShortcuts && (
          <button
            type="button"
            data-testid="desktop-shortcuts-btn"
            onClick={() => {
              setLayoutMenuOpen(false);
              onOpenShortcuts();
            }}
            aria-label="快捷键与手势设置"
            title="自定义桌面快捷键与手势切换 (Alt+/)"
            className={`w-11 h-11 flex items-center justify-center transition-colors border-r sm:border-r-0 sm:border-b ${
              isLightBackdrop
                ? 'border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                : 'border-white/10 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Keyboard className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          data-testid="desktop-settings-btn"
          onClick={() => {
            setLayoutMenuOpen(false);
            if (!requireSignedIn()) return;
            setSettingsOpen(true);
          }}
          aria-label="桌面外观与搜索设置"
          title="搜索栏开关、背景主题、列数与默认显示设置"
          className={`w-11 h-11 flex items-center justify-center transition-colors ${
            isLightBackdrop ? 'hover:bg-slate-100 hover:text-slate-900' : 'hover:bg-white/10 hover:text-white'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" />
        </button>
      </aside>

      {/* Quick Layout Switcher Popover */}
      {layoutMenuOpen && (
        <div
          role="menu"
          aria-label="选择视图样式"
          className={`fixed bottom-[64px] left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-[68px] sm:bottom-16 z-30 w-44 rounded-xl backdrop-blur-xl border shadow-2xl p-1.5 space-y-0.5 ${
            isLightBackdrop
              ? 'bg-white/95 border-slate-200 text-slate-800'
              : 'bg-slate-950/92 border-white/15 text-slate-200'
          }`}
        >
          <div className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">切换显示样式</div>
          {otherTemplates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setLayoutMenuOpen(false);
                onChangeTemplate(tpl.id);
              }}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                isLightBackdrop ? 'hover:bg-slate-100 text-slate-700' : 'hover:bg-white/10 hover:text-white'
              }`}
            >
              {tpl.icon}
              <span>{tpl.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Add / Edit Card Modal */}
      {cardModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={editingItem ? '编辑桌面卡片' : '添加桌面卡片'}
        >
          <div className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {editingItem ? '编辑快捷卡片' : '添加卡片到个人桌面'}
              </h2>
              <button
                type="button"
                onClick={() => setCardModalOpen(false)}
                aria-label="关闭弹窗"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!editingItem && (
              <div className="px-6 pt-4 shrink-0">
                <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 w-full">
                  <button
                    type="button"
                    onClick={() => setCardModalTab('manual')}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      cardModalTab === 'manual'
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    手动添加网址
                  </button>
                  <button
                    type="button"
                    onClick={() => setCardModalTab('import')}
                    className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      cardModalTab === 'import'
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    从已有书签导入
                  </button>
                </div>
              </div>
            )}

            {cardModalTab === 'manual' ? (
              <form onSubmit={handleSaveCard} className="p-6 space-y-4 overflow-y-auto">
                {editingItem?.bookmark_id && (
                  <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2 text-xs text-blue-800 dark:text-blue-200">
                    此磁贴关联自书签。编辑下方连接地址仅保存在当前磁贴本地，不会回写修改原始书签记录。
                  </div>
                )}

                {desktops.length > 0 && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      所属桌面
                    </label>
                    <select
                      value={formDesktopId}
                      onChange={(e) => setFormDesktopId(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      {desktops.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} {d.is_default ? '(默认)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <EndpointEditorList
                  links={formLinks}
                  onChange={setFormLinks}
                  showSkipHealth={false}
                  onAutoFetchDefault={handleAutoFetchMeta}
                  fetchingMeta={formFetching}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      卡片名称
                    </label>
                    <input
                      type="text"
                      value={formTitle}
                      onChange={(e) => setFormTitle(e.target.value)}
                      placeholder="留空则自动识别"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      副标题（可选）
                    </label>
                    <input
                      type="text"
                      value={formSubtitle}
                      onChange={(e) => setFormSubtitle(e.target.value)}
                      placeholder="例如：内网集群监控"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <IconSvgEditor
                  iconUrl={formIcon}
                  iconSvg={formIconSvg}
                  onChangeIconUrl={setFormIcon}
                  onChangeIconSvg={setFormIconSvg}
                  onAutoFetch={handleAutoFetchMeta}
                  fetching={formFetching}
                  mcpContext={{
                    targetType: 'desktop_card',
                    targetId: editingItem?.id ?? null,
                    title: formTitle,
                  }}
                />

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      卡片配色（自动适配深浅主题）
                    </label>
                    <span className="text-[11px] text-slate-400">
                      推荐选择「跟随配色」与桌面保持成套协调
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {TILE_STYLE_OPTIONS.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setFormStyle(st.id)}
                        className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border text-[11px] font-medium transition-all ${
                          formStyle === st.id
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <span
                          className="w-7 h-5 rounded-md border border-slate-400/35 shadow-inner"
                          style={{ background: isLightBackdrop ? st.lightSwatch : st.darkSwatch }}
                        />
                        <span className="whitespace-nowrap">{st.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formNewTab}
                      onChange={(e) => setFormNewTab(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    在新标签页中打开
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formLocked}
                      onChange={(e) => setFormLocked(e.target.checked)}
                      className="rounded border-slate-300 text-amber-600"
                    />
                    锁定禁删
                  </label>
                </div>

                {formError && (
                  <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-lg px-3 py-2">
                    {formError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setCardModalOpen(false)}
                    className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    {t(locale, 'cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={formSaving}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                  >
                    {formSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                    {t(locale, 'save')}
                  </button>
                </div>
              </form>
            ) : (
              <div className="p-6 space-y-4">
                {desktops.length > 1 && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      添加到目标桌面
                    </label>
                    <select
                      data-testid="import-target-desktop-select"
                      value={formDesktopId || activeDesktopId}
                      onChange={(e) => setFormDesktopId(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      {desktops.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                          {d.is_default ? '（默认）' : ''} · {items.filter((it) => it.desktop_id === d.id).length} 张卡片
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={importSearch}
                    onChange={(e) => setImportSearch(e.target.value)}
                    placeholder="搜索个人书签或公共导航…"
                    className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>

                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                  {importableBookmarks.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400">未找到匹配的书签</div>
                  ) : (
                    importableBookmarks.map((bm) => {
                      const targetDeskId = formDesktopId || activeDesktopId;
                      const bmNormUrl = bm.url.replace(/\/+$/, '').toLowerCase();
                      const alreadyAdded = items.some(
                        (it) =>
                          it.desktop_id === targetDeskId &&
                          (it.bookmark_id === bm.id || it.url.replace(/\/+$/, '').toLowerCase() === bmNormUrl),
                      );
                      return (
                        <div
                          key={bm.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <img
                              src={bm.icon_url}
                              alt={bm.title}
                              referrerPolicy="no-referrer"
                              className="w-7 h-7 rounded-md object-cover bg-slate-100 dark:bg-slate-800 shrink-0"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {bm.title}
                              </p>
                              <p className="text-[11px] text-slate-400 truncate font-mono">{getHostname(bm.url)}</p>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={alreadyAdded || importingId === bm.id}
                            onClick={() => void handleImportBookmark(bm)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium shrink-0 transition-colors ${
                              alreadyAdded
                                ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 cursor-default'
                                : 'bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50'
                            }`}
                          >
                            {importingId === bm.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : alreadyAdded ? (
                              <>
                                <Check className="w-3 h-3" />
                                已添加
                              </>
                            ) : (
                              <>
                                <Plus className="w-3 h-3" />
                                加入
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setCardModalOpen(false)}
                    className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    完成
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Personal Desktop Appearance, Search & Default Settings Drawer */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="个人桌面设置"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false);
          }}
        >
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 h-full border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">个人桌面设置</h2>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭设置"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* Default Homepage Toggle */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/70 dark:bg-slate-950/50">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">登录后默认进入个人桌面</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      开启后每次免登录自动直达默认桌面
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label="登录后默认进入个人桌面"
                    aria-checked={isDefaultView}
                    disabled={savingSettings}
                    onClick={handleToggleDefault}
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${
                      isDefaultView ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform mt-0.5 ${
                        isDefaultView ? 'translate-x-5.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Search Bar & Clock Toggles */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">搜索与桌面组件</p>
                <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                  <div>
                    <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                      显示桌面搜索栏
                    </span>
                    <span className="block text-[11px] text-slate-400 mt-0.5">
                      与系统主题一致，支持跨桌面与网页检索
                    </span>
                  </div>
                  <input
                    data-testid="toggle-desktop-search-checkbox"
                    type="checkbox"
                    checked={settings.show_search}
                    onChange={(e) =>
                      void handleUpdateSettings(
                        { show_search: e.target.checked },
                        e.target.checked ? '已开启桌面搜索栏' : '已隐藏桌面搜索栏',
                      )
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                  <span className="text-xs font-medium text-slate-800 dark:text-slate-200">显示极简时钟</span>
                  <input
                    type="checkbox"
                    checked={settings.show_clock}
                    onChange={(e) => void handleUpdateSettings({ show_clock: e.target.checked })}
                    className="rounded border-slate-300 text-blue-600"
                  />
                </label>
              </div>

              {/* Coordinated Card Palette Presets */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Palette className="w-3.5 h-3.5 text-blue-500" />
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">成套卡片配色方案</p>
                  </div>
                  {hasCustomCardOverride && (
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={() =>
                        void handleUpdateSettings(
                          { apply_palette_to_all: true },
                          '已将全部卡片同步为当前成套配色',
                        )
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      同步全部卡片
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {CARD_PALETTE_OPTIONS.map((pal) => {
                    const active = settings.card_palette === pal.id;
                    const swatches = isLightBackdrop ? pal.lightSwatches : pal.darkSwatches;
                    return (
                      <button
                        key={pal.id}
                        type="button"
                        data-testid={`palette-option-${pal.id}`}
                        onClick={() =>
                          void handleUpdateSettings(
                            { card_palette: pal.id as DashboardCardPalette },
                            `已应用「${pal.label}」成套卡片配色`,
                          )
                        }
                        className={`rounded-xl border p-2.5 text-left transition-all ${
                          active
                            ? 'border-blue-600 bg-blue-50/60 dark:bg-blue-950/35 ring-2 ring-blue-600/25'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="flex items-center gap-1">
                            {swatches.map((hex, i) => (
                              <span
                                key={i}
                                className="w-4 h-4 rounded-md border border-slate-400/30"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        </div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                          {pal.label}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">
                          {pal.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Wallpaper Presets & Custom Image Upload / URL */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-blue-500" />
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">桌面背景图</p>
                  </div>
                  {settings.wallpaper_preset === 'custom' && (
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={() => {
                        setCustomWallpaperBroken(false);
                        setCustomWallpaperInput('');
                        void handleUpdateSettings(
                          { wallpaper_preset: 'system_theme', wallpaper_url: '' },
                          '已恢复默认实景壁纸',
                        );
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复默认
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  {WALLPAPER_PRESET_OPTIONS.map((wp) => {
                    const active = settings.wallpaper_preset === wp.id;
                    const thumbSrc = getPresetWallpaperImage(wp.id, isDarkTheme);
                    return (
                      <button
                        key={wp.id}
                        type="button"
                        data-testid={`wallpaper-preset-${wp.id}`}
                        onClick={() => {
                          setCustomWallpaperBroken(false);
                          void handleUpdateSettings({ wallpaper_preset: wp.id }, `已切换为「${wp.label}」`);
                        }}
                        className={`group relative rounded-xl overflow-hidden border text-left transition-all ${
                          active
                            ? 'border-blue-600 ring-2 ring-blue-600/30'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'
                        }`}
                      >
                        <div className="relative h-14 w-full overflow-hidden" style={{ background: wp.previewGradient }}>
                          {thumbSrc && (
                            <img
                              src={thumbSrc}
                              alt={wp.label}
                              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                          )}
                        </div>
                        <div className="px-2.5 py-1.5 bg-white dark:bg-slate-900 flex items-center justify-between gap-1">
                          <div className="min-w-0">
                            <span className="block text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                              {wp.label}
                            </span>
                            <span className="block text-[10px] text-slate-400 truncate">{wp.subtitle}</span>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Upload Local Custom Wallpaper OR Paste Image URL */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2.5 bg-slate-50/60 dark:bg-slate-950/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">自定义背景图片</span>
                    <input
                      ref={wallpaperFileInputRef}
                      data-testid="custom-wallpaper-file-input"
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/avif"
                      onChange={(e) => void handleUploadWallpaperFile(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingWallpaper || savingSettings}
                      onClick={() => wallpaperFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 whitespace-nowrap"
                    >
                      {uploadingWallpaper ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      本地上传图片
                    </button>
                  </div>

                  <div className="flex gap-2">
                    <input
                      data-testid="custom-wallpaper-url-input"
                      type="url"
                      value={customWallpaperInput}
                      onChange={(e) => setCustomWallpaperInput(e.target.value)}
                      placeholder="或粘贴图片链接 https://..."
                      className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      data-testid="apply-custom-wallpaper-btn"
                      disabled={savingSettings || !customWallpaperInput.trim()}
                      onClick={() => {
                        setCustomWallpaperBroken(false);
                        void handleUpdateSettings(
                          { wallpaper_preset: 'custom', wallpaper_url: customWallpaperInput.trim() },
                          '已应用自定义壁纸',
                        );
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-50 whitespace-nowrap"
                    >
                      应用
                    </button>
                  </div>

                  {settings.wallpaper_preset === 'custom' && settings.wallpaper_url && (
                    <div className="flex items-center justify-between text-[11px] text-emerald-600 dark:text-emerald-400">
                      <span>
                        {customWallpaperBroken
                          ? '当前图片链接加载失败，已自动回退至主题背景'
                          : settings.wallpaper_url.startsWith('data:image/')
                            ? '当前正在使用本地上传的自定义背景图'
                            : '当前正在使用自定义 URL 背景图'}
                      </span>
                    </div>
                  )}

                  {/* Backdrop Contrast Scrim & Blur Sliders */}
                  {activeWallpaperSrc && (
                    <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5">
                      <div>
                        <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                          <span>背景压暗 / 柔光遮罩</span>
                          <span className="font-mono tabular-nums">{settings.wallpaper_dim}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={75}
                          step={5}
                          aria-label="背景压暗遮罩"
                          value={settings.wallpaper_dim}
                          onChange={(e) =>
                            setSettings((curr) => ({ ...curr, wallpaper_dim: Number(e.target.value) }))
                          }
                          onMouseUp={(e) =>
                            void handleUpdateSettings({ wallpaper_dim: Number((e.target as HTMLInputElement).value) })
                          }
                          onTouchEnd={(e) =>
                            void handleUpdateSettings({ wallpaper_dim: Number((e.target as HTMLInputElement).value) })
                          }
                          onKeyUp={(e) =>
                            void handleUpdateSettings({ wallpaper_dim: Number((e.target as HTMLInputElement).value) })
                          }
                          className="w-full accent-blue-600 cursor-pointer"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                          <span>背景柔化模糊</span>
                          <span className="font-mono tabular-nums">{settings.wallpaper_blur}px</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={18}
                          step={2}
                          aria-label="背景柔化模糊"
                          value={settings.wallpaper_blur}
                          onChange={(e) =>
                            setSettings((curr) => ({ ...curr, wallpaper_blur: Number(e.target.value) }))
                          }
                          onMouseUp={(e) =>
                            void handleUpdateSettings({ wallpaper_blur: Number((e.target as HTMLInputElement).value) })
                          }
                          onTouchEnd={(e) =>
                            void handleUpdateSettings({ wallpaper_blur: Number((e.target as HTMLInputElement).value) })
                          }
                          onKeyUp={(e) =>
                            void handleUpdateSettings({ wallpaper_blur: Number((e.target as HTMLInputElement).value) })
                          }
                          className="w-full accent-blue-600 cursor-pointer"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Columns & Card Density */}
              <div className="space-y-3">
                <div>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">桌面每行卡片数</p>
                  <div className="grid grid-cols-4 gap-2">
                    {[3, 4, 5, 6].map((cols) => (
                      <button
                        key={cols}
                        type="button"
                        onClick={() => void handleUpdateSettings({ columns: cols })}
                        className={`py-2 rounded-lg text-xs font-semibold border font-mono tabular-nums transition-colors ${
                          settings.columns === cols
                            ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {cols} 列
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">卡片高度密度</p>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'comfortable', label: '舒适' },
                        { id: 'compact', label: '紧凑' },
                      ] as const
                    ).map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => void handleUpdateSettings({ card_density: d.id })}
                        className={`py-2 rounded-lg text-xs font-semibold border transition-colors ${
                          settings.card_density === d.id
                            ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                {onOpenShortcuts && (
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      onOpenShortcuts();
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Keyboard className="w-4 h-4 text-blue-500" />
                    自定义快捷键与滑动手势
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Move Card to Another Desktop Modal */}
      {movingItem && (
        <div
          data-testid="move-card-desktop-modal"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="移动卡片到其他桌面"
          onClick={(e) => {
            if (e.target === e.currentTarget && movingBusyDesktopId === null) {
              setMovingItem(null);
            }
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">移动到其他桌面</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  选择卡片「{movingItem.title}」的新目标桌面
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMovingItem(null)}
                aria-label="关闭移动弹窗"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
              {desktops.map((desk) => {
                const isCurrent = desk.id === movingItem.desktop_id;
                const busy = movingBusyDesktopId === desk.id;
                const deskCount = items.filter((it) => it.desktop_id === desk.id).length;
                return (
                  <button
                    key={desk.id}
                    type="button"
                    data-testid={`move-to-desktop-option-${desk.id}`}
                    disabled={isCurrent || movingBusyDesktopId !== null}
                    onClick={() => void handleMoveCardToDesktop(movingItem, desk)}
                    className={`w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-left transition-colors ${
                      isCurrent
                        ? 'border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/40 opacity-65 cursor-default'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 hover:border-blue-400 dark:hover:border-blue-600 hover:bg-blue-50/40 dark:hover:bg-blue-950/25'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Monitor className="w-4 h-4 text-blue-500 shrink-0" />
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
                          {deskCount} 张卡片
                        </span>
                      </div>
                    </div>
                    <span className="text-xs font-medium shrink-0 text-blue-600 dark:text-blue-400">
                      {busy ? '移动中…' : isCurrent ? '当前桌面' : '移到此桌面'}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setMovingItem(null)}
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
          confirmTarget?.kind === 'desktop'
            ? `确认删除桌面「${confirmTarget.item.name}」？`
            : `确认移除卡片「${confirmTarget?.item.title || ''}」？`
        }
        description={
          confirmTarget?.kind === 'desktop'
            ? '删除桌面后，该桌面内的所有快捷卡片也将一并移除（不会删除书签库原记录）。如需保护桌面，可先点击锁图标锁定。'
            : '移除后该卡片将从当前桌面中消失（原书签记录不受影响）。如需防误删，可先点击锁图标锁定卡片。'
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
