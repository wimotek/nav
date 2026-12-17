/**
 * Pure, testable frontend domain helpers for:
 * 1. Directory tree default-collapsed state & active-branch auto-expansion
 * 2. Cascading horizontal group navigation (root groups only by default; expand ONLY selected branch's children)
 * 3. Customizable keyboard shortcuts (Alt+W view cycling, no Alt+D) & touch/wheel swipe gesture matching
 */

export interface TreeGroupNode {
  id: number;
  parent_id: number | null;
}

/**
 * Returns the ancestor chain IDs (from root down to the group itself) for a target group.
 */
export function getGroupAncestorPath(groups: TreeGroupNode[], targetGroupId: number | null): number[] {
  if (targetGroupId === null) return [];
  const byId = new Map<number, TreeGroupNode>(groups.map((g) => [g.id, g]));
  const path: number[] = [];
  const visited = new Set<number>();
  let cur: number | null = targetGroupId;
  while (cur !== null && !visited.has(cur)) {
    visited.add(cur);
    const node = byId.get(cur);
    if (!node) break;
    path.unshift(node.id);
    cur = node.parent_id;
  }
  return path;
}

/**
 * Returns the set of a group ID plus all of its descendant group IDs.
 */
export function getDescendantGroupIds(groups: TreeGroupNode[], rootGroupId: number): Set<number> {
  const childrenByParent = new Map<number | null, number[]>();
  for (const g of groups) {
    const pid = g.parent_id !== null && groups.some((x) => x.id === g.parent_id) ? g.parent_id : null;
    const list = childrenByParent.get(pid) ?? [];
    list.push(g.id);
    childrenByParent.set(pid, list);
  }
  const result = new Set<number>([rootGroupId]);
  const queue = [rootGroupId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const kids = childrenByParent.get(cur) ?? [];
    for (const kid of kids) {
      if (!result.has(kid)) {
        result.add(kid);
        queue.push(kid);
      }
    }
  }
  return result;
}

/**
 * Computes which directory tree nodes should be expanded when selecting a group.
 * By default ("只展开当前组"), ONLY the selected group and its ancestors are expanded.
 */
export function computeExpandedTreeIdsForActiveGroup(
  groups: TreeGroupNode[],
  activeGroupId: number | null,
): number[] {
  if (activeGroupId === null) return [];
  return getGroupAncestorPath(groups, activeGroupId);
}

/**
 * Toggles a single node in the tree's expanded ID set.
 */
export function toggleTreeNodeExpanded(expandedIds: number[], groupId: number): number[] {
  const set = new Set(expandedIds);
  if (set.has(groupId)) {
    set.delete(groupId);
  } else {
    set.add(groupId);
  }
  return Array.from(set);
}

export interface HorizontalGroupNavTier<T extends TreeGroupNode = TreeGroupNode> {
  parentGroup: T;
  children: T[];
}

export interface HorizontalGroupNavState<T extends TreeGroupNode = TreeGroupNode> {
  rootGroups: T[];
  activeAncestorIds: number[];
  /**
   * Contextual child rows for the active branch ONLY.
   * Empty when "全部分组" (selectedGroupId === null) is active or when the selected root group has no children.
   */
  childTiers: HorizontalGroupNavTier<T>[];
}

/**
 * Computes the cascading horizontal group navigation rows:
 * - Row 1: Top-level (root) groups ONLY (no sprawling flattened child tabs).
 * - Row 2+: ONLY the children of the currently selected group's ancestor branch.
 */
export function computeHorizontalGroupNav<T extends TreeGroupNode>(
  groups: T[],
  selectedGroupId: number | null,
): HorizontalGroupNavState<T> {
  const validIds = new Set(groups.map((g) => g.id));
  const byId = new Map<number, T>(groups.map((g) => [g.id, g]));
  const childrenByParent = new Map<number | null, T[]>();

  for (const g of groups) {
    const pid = g.parent_id !== null && validIds.has(g.parent_id) ? g.parent_id : null;
    const list = childrenByParent.get(pid) ?? [];
    list.push(g);
    childrenByParent.set(pid, list);
  }

  const rootGroups = childrenByParent.get(null) ?? [];
  const activeAncestorIds = getGroupAncestorPath(groups, selectedGroupId);
  const childTiers: HorizontalGroupNavTier<T>[] = [];

  for (const ancId of activeAncestorIds) {
    const parentGroup = byId.get(ancId);
    const kids = childrenByParent.get(ancId) ?? [];
    if (parentGroup && kids.length > 0) {
      childTiers.push({ parentGroup, children: kids });
    }
  }

  return { rootGroups, activeAncestorIds, childTiers };
}

/**
 * Resolves the single active group ID to display in Workbench Focus Mode.
 * Priority:
 * 1. Explicit selectedGroupId if valid in groups (or while navDataReady is false)
 * 2. Last remembered focusedGroupId for this scope if valid in groups
 * 3. First top-level root group (or first group overall) so Focus Mode always focuses one concrete group
 */
export function resolveFocusedGroupId<T extends TreeGroupNode>(params: {
  selectedGroupId: number | null;
  rememberedFocusGroupId: number | null;
  groups: ReadonlyArray<T>;
  navDataReady: boolean;
}): number | null {
  const { selectedGroupId, rememberedFocusGroupId, groups, navDataReady } = params;
  if (!navDataReady) {
    return selectedGroupId ?? rememberedFocusGroupId ?? null;
  }
  if (groups.length === 0) return null;
  const validIds = new Set(groups.map((g) => g.id));
  if (selectedGroupId !== null && validIds.has(selectedGroupId)) {
    return selectedGroupId;
  }
  if (rememberedFocusGroupId !== null && validIds.has(rememberedFocusGroupId)) {
    return rememberedFocusGroupId;
  }
  const firstRoot = groups.find((g) => g.parent_id === null || !validIds.has(g.parent_id));
  return firstRoot ? firstRoot.id : groups[0].id;
}

// ============================================================
// View Cycling Logic (Alt+W)
// ============================================================

export type CycledViewTarget = 'desktop' | 'workbench' | 'public';

/**
 * Determines the next view when pressing the global cycle shortcut (default Alt+W):
 * - Logged-in: Personal Desktop -> Personal Workbench -> Public Browse -> Personal Desktop
 * - Guest: Home Desktop -> Public Browse -> Home Desktop
 */
export function getNextCycledViewTarget(params: {
  page: string;
  template: string;
  scope: 'site' | 'mine';
  isLoggedIn: boolean;
}): CycledViewTarget {
  const { page, template, scope, isLoggedIn } = params;
  if (!isLoggedIn) {
    if (page === 'portal' && template === 'desktop') return 'public';
    return 'desktop';
  }
  if (page === 'portal' && template === 'desktop') {
    return 'workbench';
  }
  if (page === 'portal' && template !== 'desktop' && scope === 'mine') {
    return 'public';
  }
  return 'desktop';
}

export type FocusDesktopTarget = 'focus' | 'desktop';

/**
 * Determines the next mode when pressing the Focus/Desktop cycle shortcut (default Alt+Q):
 * - Currently in Workbench Focus Mode -> switch to Desktop Mode
 * - Otherwise (Desktop, standard Workbench, or Admin/Public) -> enter Workbench Focus Mode
 */
export function getNextFocusDesktopTarget(params: {
  page: string;
  template: string;
  workbenchFocusMode: boolean;
}): FocusDesktopTarget {
  if (params.page === 'portal' && params.template !== 'desktop' && params.workbenchFocusMode) {
    return 'desktop';
  }
  return 'focus';
}

// ============================================================
// Customizable Shortcuts & Gestures Configuration
// ============================================================

export type ShortcutActionId =
  | 'toggleDropBox'
  | 'cycleView'
  | 'cycleFocusDesktop'
  | 'switchToPublic'
  | 'prevDesktop'
  | 'nextDesktop'
  | 'openShortcutGuide';

export interface ShortcutBindings {
  /** Enter or exit the Remote Delivery Box overlay (default Alt+E) */
  toggleDropBox: string;
  /** Cycle between Personal Desktop -> Personal Workbench -> Public Browse */
  cycleView: string;
  /** Enter Focus Mode and cycle between Focus Mode <-> Desktop Mode */
  cycleFocusDesktop: string;
  switchToPublic: string;
  prevDesktop: string;
  nextDesktop: string;
  openShortcutGuide: string;
}

export interface GestureConfig {
  enabled: boolean;
  /** Allow horizontal trackpad wheel or touch swipe on desktop to switch desktops/views */
  swipeSwitchDesktop: boolean;
  /** Allow swiping past the last desktop to enter Workbench, or right-edge swipe to switch views */
  swipeCrossToWorkbench: boolean;
  /** Minimum horizontal swipe distance in pixels (touch) */
  swipeThresholdPx: number;
}

export interface NavigationShortcutsConfig {
  enabled: boolean;
  /** Alt+1..9 jump directly to desktop #1..#9 */
  enableDesktopDigitKeys: boolean;
  bindings: ShortcutBindings;
  gestures: GestureConfig;
}

export const DEFAULT_NAVIGATION_SHORTCUTS: NavigationShortcutsConfig = {
  enabled: true,
  enableDesktopDigitKeys: true,
  bindings: {
    toggleDropBox: 'Alt+E',
    cycleView: 'Alt+W',
    cycleFocusDesktop: 'Alt+Q',
    switchToPublic: 'Alt+P',
    prevDesktop: 'Alt+ArrowLeft',
    nextDesktop: 'Alt+ArrowRight',
    openShortcutGuide: 'Alt+/',
  },
  gestures: {
    enabled: true,
    swipeSwitchDesktop: true,
    swipeCrossToWorkbench: true,
    swipeThresholdPx: 72,
  },
};

export interface ParsedShortcut {
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  key: string; // normalized lowercase key name, e.g. 'w', 'arrowleft', '/'
}

const KEY_ALIASES: Record<string, string> = {
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  esc: 'escape',
  space: ' ',
  slash: '/',
  question: '?',
};

export function normalizeShortcutKey(rawKey: string): string {
  const clean = rawKey.trim().toLowerCase();
  return KEY_ALIASES[clean] ?? clean;
}

/**
 * Parses a human-readable shortcut string like "Alt+Shift+W" or "Ctrl+ArrowLeft".
 */
export function parseShortcut(combo: string): ParsedShortcut | null {
  const clean = String(combo || '').trim();
  if (!clean) return null;
  const parts = clean.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  let alt = false;
  let ctrl = false;
  let meta = false;
  let shift = false;
  let mainKey = '';

  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'alt' || low === 'option') {
      alt = true;
    } else if (low === 'ctrl' || low === 'control') {
      ctrl = true;
    } else if (low === 'meta' || low === 'cmd' || low === 'command') {
      meta = true;
    } else if (low === 'shift') {
      shift = true;
    } else {
      mainKey = normalizeShortcutKey(part);
    }
  }

  if (!mainKey) return null;
  return { alt, ctrl, meta, shift, key: mainKey };
}

/**
 * Formats a KeyboardEvent-like object into a canonical shortcut string (e.g. "Alt+W").
 */
export function formatShortcutFromEvent(ev: {
  key: string;
  code?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}): string | null {
  const rawKey = ev.key;
  if (!rawKey || ['Alt', 'Control', 'Meta', 'Shift', 'Dead', 'Process'].includes(rawKey)) {
    return null;
  }

  let displayKey = rawKey;
  if (ev.altKey && ev.code) {
    if (/^Key[A-Z]$/.test(ev.code)) {
      displayKey = ev.code.slice(3);
    } else if (/^Digit[0-9]$/.test(ev.code)) {
      displayKey = ev.code.slice(5);
    } else if (ev.code === 'Slash') {
      displayKey = '/';
    } else if (ev.code === 'BracketLeft') {
      displayKey = '[';
    } else if (ev.code === 'BracketRight') {
      displayKey = ']';
    }
  } else if (displayKey.length === 1) {
    displayKey = displayKey.toUpperCase();
  }

  const mods: string[] = [];
  if (ev.ctrlKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey) mods.push('Meta');

  return mods.length > 0 ? `${mods.join('+')}+${displayKey}` : displayKey;
}

export interface KeyEventLike {
  key: string;
  code?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Checks whether a keyboard event matches a configured shortcut string.
 */
export function matchesShortcutEvent(combo: string, ev: KeyEventLike): boolean {
  const parsed = parseShortcut(combo);
  if (!parsed) return false;
  if (Boolean(ev.altKey) !== parsed.alt) return false;
  if (Boolean(ev.ctrlKey) !== parsed.ctrl) return false;
  if (Boolean(ev.metaKey) !== parsed.meta) return false;
  if (Boolean(ev.shiftKey) !== parsed.shift) return false;

  const eventKey = normalizeShortcutKey(ev.key || '');
  if (eventKey === parsed.key) return true;

  if (ev.altKey && ev.code) {
    if (/^Key[A-Z]$/.test(ev.code) && ev.code.slice(3).toLowerCase() === parsed.key) {
      return true;
    }
    if (/^Digit[0-9]$/.test(ev.code) && ev.code.slice(5) === parsed.key) {
      return true;
    }
    if (ev.code === 'Slash' && parsed.key === '/') {
      return true;
    }
  }
  return false;
}

/**
 * Checks if event is Alt+1..Alt+9 (without Ctrl/Meta/Shift) and returns 1-based desktop index.
 */
export function matchDesktopDigitShortcut(ev: KeyEventLike): number | null {
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return null;
  if (ev.code && /^Digit[1-9]$/.test(ev.code)) {
    return Number(ev.code.slice(5));
  }
  if (/^[1-9]$/.test(ev.key)) {
    return Number(ev.key);
  }
  return null;
}

/**
 * Evaluates a horizontal touch/pointer swipe vector.
 * Returns 'left' (finger moved left -> next desktop/view), 'right' (finger moved right -> prev), or null.
 */
export function detectHorizontalSwipe(params: {
  deltaX: number;
  deltaY: number;
  thresholdPx: number;
}): 'left' | 'right' | null {
  const absX = Math.abs(params.deltaX);
  const absY = Math.abs(params.deltaY);
  const threshold = Math.max(36, params.thresholdPx);
  if (absX < threshold || absX <= absY * 1.5) return null;
  return params.deltaX < 0 ? 'left' : 'right';
}

/**
 * Normalizes / merges a partial or JSON-stored shortcuts config safely with defaults.
 * Migrates legacy switchToWorkbench into cycleView and drops removed Alt+D (switchToDesktop).
 */
export function normalizeNavigationShortcutsConfig(raw: unknown): NavigationShortcutsConfig {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) {
    return {
      ...DEFAULT_NAVIGATION_SHORTCUTS,
      bindings: { ...DEFAULT_NAVIGATION_SHORTCUTS.bindings },
      gestures: { ...DEFAULT_NAVIGATION_SHORTCUTS.gestures },
    };
  }

  const rawBindings =
    obj['bindings'] && typeof obj['bindings'] === 'object' && !Array.isArray(obj['bindings'])
      ? (obj['bindings'] as Record<string, unknown>)
      : {};
  const rawGestures =
    obj['gestures'] && typeof obj['gestures'] === 'object' && !Array.isArray(obj['gestures'])
      ? (obj['gestures'] as Record<string, unknown>)
      : {};

  const pickBinding = (k: ShortcutActionId, legacyKey?: string): string => {
    const val = rawBindings[k] ?? (legacyKey ? rawBindings[legacyKey] : undefined);
    if (typeof val === 'string' && val.trim() && parseShortcut(val.trim())) {
      return val.trim();
    }
    return DEFAULT_NAVIGATION_SHORTCUTS.bindings[k];
  };

  const thresholdRaw = Number(rawGestures['swipeThresholdPx']);
  const swipeThresholdPx = Number.isFinite(thresholdRaw)
    ? Math.max(40, Math.min(200, Math.round(thresholdRaw)))
    : DEFAULT_NAVIGATION_SHORTCUTS.gestures.swipeThresholdPx;

  return {
    enabled: obj['enabled'] !== false,
    enableDesktopDigitKeys: obj['enableDesktopDigitKeys'] !== false,
    bindings: {
      toggleDropBox: pickBinding('toggleDropBox'),
      cycleView: pickBinding('cycleView', 'switchToWorkbench'),
      cycleFocusDesktop: pickBinding('cycleFocusDesktop'),
      switchToPublic: pickBinding('switchToPublic'),
      prevDesktop: pickBinding('prevDesktop'),
      nextDesktop: pickBinding('nextDesktop'),
      openShortcutGuide: pickBinding('openShortcutGuide'),
    },
    gestures: {
      enabled: rawGestures['enabled'] !== false,
      swipeSwitchDesktop: rawGestures['swipeSwitchDesktop'] !== false,
      swipeCrossToWorkbench: rawGestures['swipeCrossToWorkbench'] !== false,
      swipeThresholdPx,
    },
  };
}
