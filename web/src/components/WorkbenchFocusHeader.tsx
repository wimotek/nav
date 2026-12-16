import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  Globe,
  Layers,
  Link2,
  Minimize2,
  Star,
  User,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { compareBookmarks } from '../lib/qualitySort';
import {
  computeHorizontalGroupNav,
  getDescendantGroupIds,
  getGroupAncestorPath,
} from '../lib/workspaceRules';
import type {
  BookmarkSortMode,
  Locale,
  PublicUser,
  ResolvedBookmark,
  ResolvedGroup,
  ScopeType,
} from '../types/nav';

interface WorkbenchFocusHeaderProps {
  user: PublicUser | null;
  locale: Locale;
  scope: ScopeType;
  groups: ResolvedGroup[];
  bookmarks: ResolvedBookmark[];
  focusedGroupId: number | null;
  sortMode: BookmarkSortMode;
  groupSubtreeCountMap: Map<number, number>;
  groupHasChildrenSet: Set<number>;
  onSelectGroup: (groupId: number) => void;
  onChangeScope: (scope: ScopeType) => void;
  onExitFocusMode: () => void;
  isDefaultFocus?: boolean;
  onSetDefaultFocus?: () => void;
  focusShortcut?: string;
}

function getShortHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function WorkbenchFocusHeader({
  user,
  locale,
  scope,
  groups,
  bookmarks,
  focusedGroupId,
  sortMode,
  groupSubtreeCountMap,
  groupHasChildrenSet,
  onSelectGroup,
  onChangeScope,
  onExitFocusMode,
  isDefaultFocus = false,
  onSetDefaultFocus,
  focusShortcut = 'Alt+Q',
}: WorkbenchFocusHeaderProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!panelOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPanelOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPanelOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [panelOpen]);

  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const horizontalNav = useMemo(
    () => computeHorizontalGroupNav(groups, focusedGroupId),
    [groups, focusedGroupId],
  );

  const breadcrumbGroups = useMemo(() => {
    if (focusedGroupId === null) return [];
    return getGroupAncestorPath(groups, focusedGroupId)
      .map((id) => groupById.get(id))
      .filter((g): g is ResolvedGroup => Boolean(g));
  }, [groups, focusedGroupId, groupById]);

  const activeGroup = focusedGroupId !== null ? groupById.get(focusedGroupId) ?? null : null;

  const focusedBookmarks = useMemo(() => {
    if (focusedGroupId === null) return [];
    const ids = getDescendantGroupIds(groups, focusedGroupId);
    return bookmarks
      .filter((b) => b.group_ids.some((gid) => ids.has(gid)))
      .sort((a, b) => compareBookmarks(a, b, sortMode));
  }, [groups, bookmarks, focusedGroupId, sortMode]);

  const activeRootId = horizontalNav.activeAncestorIds[0] ?? null;

  return (
    <div
      ref={containerRef}
      data-testid="workbench-focus-header"
      className="relative flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80"
    >
      {/* Left: Single Group Categories Icon + Unboxed Breadcrumb */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          data-testid="focus-group-icon-btn"
          aria-label="分组分类与卡片"
          aria-expanded={panelOpen}
          aria-controls="workbench-focus-group-panel"
          title="点击切换分组、查看子类与卡片"
          onClick={() => setPanelOpen((v) => !v)}
          className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 ${
            panelOpen
              ? 'bg-blue-600 border-blue-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-blue-400 dark:hover:border-blue-600 hover:text-blue-600 dark:hover:text-blue-400'
          }`}
        >
          <Layers className="w-4 h-4" />
        </button>

        <div className="min-w-0 flex items-center gap-2 flex-wrap">
          {breadcrumbGroups.length > 0 ? (
            <nav aria-label="当前专注分组" className="flex items-center gap-1.5 min-w-0 text-sm">
              {breadcrumbGroups.map((grp, idx) => {
                const isLast = idx === breadcrumbGroups.length - 1;
                return (
                  <React.Fragment key={grp.id}>
                    {idx > 0 && (
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                        /
                      </span>
                    )}
                    {isLast ? (
                      <h1 className="font-semibold text-slate-900 dark:text-white truncate">
                        {grp.effective_name}
                      </h1>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelectGroup(grp.id)}
                        className="font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors truncate whitespace-nowrap"
                      >
                        {grp.effective_name}
                      </button>
                    )}
                  </React.Fragment>
                );
              })}
            </nav>
          ) : (
            <h1 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              {t(locale, 'allGroups')}
            </h1>
          )}

          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700 text-xs">
            ·
          </span>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
            {focusedBookmarks.length} 项
          </span>

          {activeGroup?.description && (
            <>
              <span aria-hidden="true" className="hidden md:inline text-slate-300 dark:text-slate-700 text-xs">
                ·
              </span>
              <span className="hidden md:inline text-xs text-slate-400 dark:text-slate-500 truncate max-w-md">
                {activeGroup.description}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Right: Set Default Focus + Clean Exit Focus Action */}
      <div className="flex items-center gap-2 shrink-0">
        {user && onSetDefaultFocus && (
          <button
            type="button"
            data-testid="workbench-focus-default-btn"
            onClick={onSetDefaultFocus}
            disabled={isDefaultFocus}
            title={isDefaultFocus ? '专注模式已是您的默认首页' : '将专注模式设为登录后默认首页'}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 ${
              isDefaultFocus
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 cursor-default'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-300 dark:hover:border-blue-700'
            }`}
          >
            {isDefaultFocus ? <Check className="w-3.5 h-3.5" /> : <Star className="w-3.5 h-3.5" />}
            <span>{isDefaultFocus ? '已设为默认' : '设为默认'}</span>
          </button>
        )}
        <button
          type="button"
          data-testid="workbench-focus-exit-btn"
          onClick={onExitFocusMode}
          title={`退出专注模式（${focusShortcut} 可与桌面模式循环切换）`}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40"
        >
          <Minimize2 className="w-3.5 h-3.5" />
          <span>退出专注</span>
          <kbd className="hidden sm:inline text-[10px] font-mono text-slate-400 dark:text-slate-500">
            {focusShortcut}
          </kbd>
        </button>
      </div>

      {/* Single-Icon Dropdown Panel: Root Categories + Subcategories + Cards */}
      {panelOpen && (
        <div
          id="workbench-focus-group-panel"
          data-testid="focus-group-panel"
          role="region"
          aria-label="分组分类与卡片选择面板"
          className="absolute left-0 top-full mt-2 z-40 w-[min(780px,calc(100vw-2rem))] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
        >
          {/* Panel Top Row: Scope Switch + Position Memory Confirmation + Close */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {user ? (
                <div
                  role="tablist"
                  aria-label="专注范围"
                  className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scope === 'site'}
                    onClick={() => onChangeScope('site')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      scope === 'site'
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Globe className="w-3 h-3" />
                    {t(locale, 'publicNav')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scope === 'mine'}
                    onClick={() => onChangeScope('mine')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      scope === 'mine'
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <User className="w-3 h-3" />
                    {t(locale, 'myBookmarks')}
                  </button>
                </div>
              ) : (
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {t(locale, 'publicNav')}
                </span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                选择即自动记住分组位置
              </span>
              <button
                type="button"
                aria-label="收起分组面板"
                onClick={() => setPanelOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Panel Body: 2-Column Root Categories + Subcategories & Cards */}
          {horizontalNav.rootGroups.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              当前范围暂无可用分组
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-[220px_minmax(0,1fr)]">
              {/* Column 1: Root Categories */}
              <div className="p-3 border-b sm:border-b-0 sm:border-r border-slate-100 dark:border-slate-800 max-h-[60vh] overflow-y-auto space-y-1">
                <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                  分组分类
                </p>
                {horizontalNav.rootGroups.map((group) => {
                  const count = groupSubtreeCountMap.get(group.id) ?? 0;
                  const hasKids = groupHasChildrenSet.has(group.id);
                  const isActiveBranch = activeRootId === group.id;
                  return (
                    <button
                      key={group.id}
                      type="button"
                      data-testid={`focus-panel-root-${group.id}`}
                      onClick={() => onSelectGroup(group.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors text-left ${
                        isActiveBranch
                          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {group.is_mounted ? (
                          <Link2 className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                        ) : isActiveBranch ? (
                          <FolderOpen className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">{group.effective_name}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0 text-[11px] font-mono tabular-nums opacity-70">
                        <span>{count}</span>
                        {hasKids && <ChevronRight className="w-3 h-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Column 2: Subcategories & Cards */}
              <div className="p-4 max-h-[60vh] overflow-y-auto space-y-4">
                {/* Subcategory Tiers */}
                {horizontalNav.childTiers.length > 0 && (
                  <div data-testid="focus-panel-subcategories" className="space-y-2.5">
                    {horizontalNav.childTiers.map((tier, tierIdx) => (
                      <div key={`focus-tier-${tier.parentGroup.id}`} className="space-y-1.5">
                        <p className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                          {tierIdx === 0
                            ? `${tier.parentGroup.effective_name} 子类`
                            : `${tier.parentGroup.effective_name} 下级分类`}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`focus-panel-tier-all-${tier.parentGroup.id}`}
                            onClick={() => onSelectGroup(tier.parentGroup.id)}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                              focusedGroupId === tier.parentGroup.id
                                ? 'bg-blue-600 text-white font-semibold'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                            }`}
                          >
                            全部
                            <span className="ml-1 font-mono tabular-nums opacity-80">
                              {groupSubtreeCountMap.get(tier.parentGroup.id) ?? 0}
                            </span>
                          </button>
                          {tier.children.map((child) => {
                            const count = groupSubtreeCountMap.get(child.id) ?? 0;
                            const isSelected = horizontalNav.activeAncestorIds.includes(child.id);
                            return (
                              <button
                                key={child.id}
                                type="button"
                                data-testid={`focus-panel-child-${child.id}`}
                                onClick={() => onSelectGroup(child.id)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                                  isSelected
                                    ? 'bg-blue-600 text-white font-semibold'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                                }`}
                              >
                                <span>{child.effective_name}</span>
                                <span className="font-mono tabular-nums text-[11px] opacity-80">
                                  {count}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Cards inside the Active Group / Subcategory */}
                <div data-testid="focus-panel-cards" className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">
                      {activeGroup?.effective_name || '当前分组'}
                      <span className="ml-2 font-mono font-normal tabular-nums text-slate-400">
                        {focusedBookmarks.length} 张卡片
                      </span>
                    </span>
                    <button
                      type="button"
                      data-testid="focus-panel-confirm-btn"
                      onClick={() => setPanelOpen(false)}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                    >
                      专注查看
                    </button>
                  </div>

                  {focusedBookmarks.length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-400 dark:text-slate-500">
                      该分组暂无书签卡片
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {focusedBookmarks.map((bm) => (
                        <a
                          key={`focus-card-${bm.id}-${bm.is_projected ? 'p' : 'o'}`}
                          href={`/go/${bm.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`focus-panel-card-${bm.id}`}
                          className="group flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-blue-400 dark:hover:border-blue-600 hover:bg-white dark:hover:bg-slate-900 transition-colors min-w-0"
                        >
                          <div className="w-8 h-8 rounded-lg bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/70 flex items-center justify-center shrink-0 overflow-hidden">
                            <img
                              src={bm.icon_url}
                              alt={bm.title}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="w-5 h-5 rounded object-cover"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate">
                              {bm.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {bm.description || getShortHost(bm.url)}
                            </p>
                          </div>
                          <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 group-hover:text-blue-500 shrink-0 transition-colors" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
