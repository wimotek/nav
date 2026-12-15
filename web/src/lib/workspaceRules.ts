/**
 * Pure, testable frontend domain helpers for:
 * 1. Directory tree default-collapsed state & active-branch auto-expansion
 * 2. Multi-group "全部分组" accordion & overview hub state
 * 3. Customizable keyboard shortcuts & touch/wheel swipe gesture matching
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

export type GroupDisplayMode = 'accordion' | 'cards' | 'expanded';

/**
 * In accordion mode, clicking a collapsed group expands ONLY that group (auto-collapsing others);
 * clicking the already-expanded group collapses it back to all-collapsed.
 */
export function toggleAccordionGroup(currentOpenId: number | null, clickedGroupId: number): number | null {
  return currentOpenId === clickedGroupId ? null : clickedGroupId;
}

// ============================================================
// Customizable Shortcuts & Gestures Configuration
// ============================================================

export type ShortcutActionId =
  | 'switchToDesktop'
  | 'switchToWorkbench'
  | 'switchToPublic'
  | 'prevDesktop'
  | 'nextDesktop'
  | 'openShortcutGuide';

export interface ShortcutBindings {
  switchToDesktop: string;
  switchToWorkbench: string;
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
    switchToDesktop: 'Alt+D',
    switchToWorkbench: 'Alt+W',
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
  key: string; // normalized lowercase key name, e.g. 'd', 'w', 'arrowleft', '/'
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

  // On macOS Option+Key produces special unicode characters (e.g. Option+W -> "∑"),
  // so recover the physical Latin letter/digit from `code` when Alt is pressed.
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

  // Fallback for macOS Option+Letter unicode output via ev.code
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
  // Require strongly horizontal gesture (|dx| >= threshold and |dx| > 1.5 * |dy|)
  if (absX < threshold || absX <= absY * 1.5) return null;
  return params.deltaX < 0 ? 'left' : 'right';
}

/**
 * Normalizes / merges a partial or JSON-stored shortcuts config safely with defaults.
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
  if (!obj) return {
    ...DEFAULT_NAVIGATION_SHORTCUTS,
    bindings: { ...DEFAULT_NAVIGATION_SHORTCUTS.bindings },
    gestures: { ...DEFAULT_NAVIGATION_SHORTCUTS.gestures },
  };

  const rawBindings =
    obj['bindings'] && typeof obj['bindings'] === 'object' && !Array.isArray(obj['bindings'])
      ? (obj['bindings'] as Record<string, unknown>)
      : {};
  const rawGestures =
    obj['gestures'] && typeof obj['gestures'] === 'object' && !Array.isArray(obj['gestures'])
      ? (obj['gestures'] as Record<string, unknown>)
      : {};

  const pickBinding = (k: ShortcutActionId): string => {
    const val = rawBindings[k];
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
      switchToDesktop: pickBinding('switchToDesktop'),
      switchToWorkbench: pickBinding('switchToWorkbench'),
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
