import type { HomepageTemplate, ScopeType } from '../types/nav';

export const VIEW_POSITION_STORAGE_KEY = 'nav_view_position_v1';

export interface PersistedViewPosition {
  template: HomepageTemplate;
  scope: ScopeType;
  immersiveMode: boolean;
  workbenchFocusMode: boolean;
  selectedGroupByScope: {
    site: number | null;
    mine: number | null;
  };
  focusedGroupByScope: {
    site: number | null;
    mine: number | null;
  };
  activeDesktopId: number | null;
  scrollY: number;
  visibleSectionGroupId: number | null;
  updatedAt: number;
}

export interface StoredViewPositionMap {
  lastActiveKey: string;
  byUser: Record<string, PersistedViewPosition>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getViewPositionUserKey(userId: number | null | undefined): string {
  if (typeof userId === 'number' && Number.isInteger(userId) && userId > 0) {
    return `user:${userId}`;
  }
  return 'guest';
}

export function normalizeTemplateSafe(raw?: string | null): HomepageTemplate {
  if (raw === 'command' || raw === 'bento' || raw === 'directory' || raw === 'compact' || raw === 'desktop') {
    return raw;
  }
  return 'desktop';
}

export function normalizeScopeSafe(raw?: string | null): ScopeType {
  return raw === 'mine' ? 'mine' : 'site';
}

function normalizePositiveId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  return null;
}

function normalizeNonNegativeInt(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw);
  }
  return 0;
}

export function createDefaultViewPosition(
  overrides: Partial<PersistedViewPosition> = {},
): PersistedViewPosition {
  const template = normalizeTemplateSafe(overrides.template);
  const scope = normalizeScopeSafe(overrides.scope);
  const immersiveMode =
    typeof overrides.immersiveMode === 'boolean' ? overrides.immersiveMode : template === 'desktop';
  const workbenchFocusMode =
    typeof overrides.workbenchFocusMode === 'boolean' ? overrides.workbenchFocusMode : false;

  const selectedSite = normalizePositiveId(overrides.selectedGroupByScope?.site);
  const selectedMine = normalizePositiveId(overrides.selectedGroupByScope?.mine);

  return {
    template,
    scope,
    immersiveMode,
    workbenchFocusMode,
    selectedGroupByScope: {
      site: selectedSite,
      mine: selectedMine,
    },
    focusedGroupByScope: {
      site: normalizePositiveId(overrides.focusedGroupByScope?.site) ?? selectedSite,
      mine: normalizePositiveId(overrides.focusedGroupByScope?.mine) ?? selectedMine,
    },
    activeDesktopId: normalizePositiveId(overrides.activeDesktopId),
    scrollY: normalizeNonNegativeInt(overrides.scrollY),
    visibleSectionGroupId: normalizePositiveId(overrides.visibleSectionGroupId),
    updatedAt: typeof overrides.updatedAt === 'number' && Number.isFinite(overrides.updatedAt)
      ? overrides.updatedAt
      : Date.now(),
  };
}

export function normalizePersistedViewPosition(raw: unknown): PersistedViewPosition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const rawGroups =
    obj['selectedGroupByScope'] &&
    typeof obj['selectedGroupByScope'] === 'object' &&
    !Array.isArray(obj['selectedGroupByScope'])
      ? (obj['selectedGroupByScope'] as Record<string, unknown>)
      : {};
  const rawFocusedGroups =
    obj['focusedGroupByScope'] &&
    typeof obj['focusedGroupByScope'] === 'object' &&
    !Array.isArray(obj['focusedGroupByScope'])
      ? (obj['focusedGroupByScope'] as Record<string, unknown>)
      : {};

  const template = normalizeTemplateSafe(typeof obj['template'] === 'string' ? obj['template'] : null);
  const scope = normalizeScopeSafe(typeof obj['scope'] === 'string' ? obj['scope'] : null);
  const selectedSite = normalizePositiveId(rawGroups['site']);
  const selectedMine = normalizePositiveId(rawGroups['mine']);

  return {
    template,
    scope,
    immersiveMode:
      typeof obj['immersiveMode'] === 'boolean' ? obj['immersiveMode'] : template === 'desktop',
    workbenchFocusMode:
      typeof obj['workbenchFocusMode'] === 'boolean' ? obj['workbenchFocusMode'] : false,
    selectedGroupByScope: {
      site: selectedSite,
      mine: selectedMine,
    },
    focusedGroupByScope: {
      site: normalizePositiveId(rawFocusedGroups['site']) ?? selectedSite,
      mine: normalizePositiveId(rawFocusedGroups['mine']) ?? selectedMine,
    },
    activeDesktopId: normalizePositiveId(obj['activeDesktopId']),
    scrollY: normalizeNonNegativeInt(obj['scrollY']),
    visibleSectionGroupId: normalizePositiveId(obj['visibleSectionGroupId']),
    updatedAt:
      typeof obj['updatedAt'] === 'number' && Number.isFinite(obj['updatedAt'])
        ? obj['updatedAt']
        : 0,
  };
}

export function parseStoredViewPositionMap(raw: string | null): StoredViewPositionMap {
  if (!raw || !raw.trim()) {
    return { lastActiveKey: 'guest', byUser: {} };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { lastActiveKey: 'guest', byUser: {} };
    }
    const obj = parsed as Record<string, unknown>;
    const lastActiveKey =
      typeof obj['lastActiveKey'] === 'string' && obj['lastActiveKey'].trim()
        ? obj['lastActiveKey'].trim()
        : 'guest';
    const rawByUser =
      obj['byUser'] && typeof obj['byUser'] === 'object' && !Array.isArray(obj['byUser'])
        ? (obj['byUser'] as Record<string, unknown>)
        : {};
    const byUser: Record<string, PersistedViewPosition> = {};
    for (const [k, v] of Object.entries(rawByUser)) {
      const normalized = normalizePersistedViewPosition(v);
      if (normalized) {
        byUser[k] = normalized;
      }
    }
    return { lastActiveKey, byUser };
  } catch {
    return { lastActiveKey: 'guest', byUser: {} };
  }
}

/**
 * Reads the last active saved position synchronously on first render so there is
 * no flash of the default Desktop homepage before /api/me finishes.
 */
export function getInitialHydratedViewPosition(
  stored: StoredViewPositionMap,
): PersistedViewPosition | null {
  return stored.byUser[stored.lastActiveKey] ?? null;
}

/**
 * Resolves the active view position after /api/me (or login/user-switch) resolves.
 * Preserves the user's last viewed template, scope, group, desktop, and scroll position
 * instead of resetting back to homepage_template / default_scope.
 */
export function resolveBootstrappedViewPosition(params: {
  stored: StoredViewPositionMap;
  user: {
    id: number;
    default_scope: ScopeType;
    homepage_template: string;
    default_focus_mode?: boolean;
  } | null;
}): PersistedViewPosition {
  const { stored, user } = params;
  const userKey = getViewPositionUserKey(user?.id);
  const existing = stored.byUser[userKey];

  if (existing) {
    const safeScope: ScopeType = user ? existing.scope : 'site';
    return {
      ...existing,
      scope: safeScope,
      immersiveMode: existing.template === 'desktop' ? existing.immersiveMode : false,
      workbenchFocusMode: Boolean(existing.workbenchFocusMode),
      selectedGroupByScope: { ...existing.selectedGroupByScope },
      focusedGroupByScope: { ...existing.focusedGroupByScope },
    };
  }

  if (user) {
    const tpl = normalizeTemplateSafe(user.homepage_template);
    if (user.default_focus_mode) {
      return createDefaultViewPosition({
        template: tpl !== 'desktop' ? tpl : 'command',
        scope: normalizeScopeSafe(user.default_scope),
        immersiveMode: false,
        workbenchFocusMode: true,
      });
    }
    return createDefaultViewPosition({
      template: tpl,
      scope: normalizeScopeSafe(user.default_scope),
      immersiveMode: tpl === 'desktop',
      workbenchFocusMode: false,
    });
  }

  return createDefaultViewPosition({
    template: 'command',
    scope: 'site',
    immersiveMode: false,
    workbenchFocusMode: false,
  });
}

/**
 * Validates the persisted selectedGroupId ONLY after nav data finishes loading,
 * preventing empty initial group arrays from wiping the restored group.
 */
export function resolveSelectedGroupAfterLoad(
  selectedGroupId: number | null,
  groups: ReadonlyArray<{ id: number }>,
  navDataReady: boolean,
): number | null {
  if (!navDataReady) return selectedGroupId;
  if (selectedGroupId === null) return null;
  return groups.some((g) => g.id === selectedGroupId) ? selectedGroupId : null;
}

/**
 * Resolves which Personal Multi-Desktop tab should be active after /api/dashboard loads.
 * Prioritizes current in-session selection -> persisted last desktop -> server default -> first desktop.
 */
export function resolveActiveDesktopId(params: {
  currentId: number;
  persistedId: number | null;
  serverDefaultId?: number | null;
  desktops: ReadonlyArray<{ id: number }>;
}): number {
  const { currentId, persistedId, serverDefaultId, desktops } = params;
  if (desktops.length === 0) return 0;
  if (currentId > 0 && desktops.some((d) => d.id === currentId)) {
    return currentId;
  }
  if (persistedId != null && persistedId > 0 && desktops.some((d) => d.id === persistedId)) {
    return persistedId;
  }
  if (serverDefaultId != null && desktops.some((d) => d.id === serverDefaultId)) {
    return serverDefaultId;
  }
  return desktops[0].id;
}

export function upsertStoredViewPosition(
  stored: StoredViewPositionMap,
  userKey: string,
  patch: Partial<PersistedViewPosition>,
): StoredViewPositionMap {
  const prev = stored.byUser[userKey] ?? createDefaultViewPosition();
  const nextTemplate = patch.template ? normalizeTemplateSafe(patch.template) : prev.template;
  const nextScope = patch.scope ? normalizeScopeSafe(patch.scope) : prev.scope;
  const nextImmersive =
    typeof patch.immersiveMode === 'boolean'
      ? patch.immersiveMode
      : patch.template && patch.template !== 'desktop'
        ? false
        : prev.immersiveMode;
  const nextWorkbenchFocus =
    typeof patch.workbenchFocusMode === 'boolean'
      ? patch.workbenchFocusMode
      : prev.workbenchFocusMode;

  const nextSelectedGroups = patch.selectedGroupByScope
    ? {
        site: normalizePositiveId(patch.selectedGroupByScope.site),
        mine: normalizePositiveId(patch.selectedGroupByScope.mine),
      }
    : { ...prev.selectedGroupByScope };

  const nextFocusedGroups = patch.focusedGroupByScope
    ? {
        site: normalizePositiveId(patch.focusedGroupByScope.site),
        mine: normalizePositiveId(patch.focusedGroupByScope.mine),
      }
    : {
        site: nextSelectedGroups.site ?? prev.focusedGroupByScope.site,
        mine: nextSelectedGroups.mine ?? prev.focusedGroupByScope.mine,
      };

  const nextEntry: PersistedViewPosition = {
    template: nextTemplate,
    scope: nextScope,
    immersiveMode: nextImmersive,
    workbenchFocusMode: nextWorkbenchFocus,
    selectedGroupByScope: nextSelectedGroups,
    focusedGroupByScope: nextFocusedGroups,
    activeDesktopId:
      patch.activeDesktopId !== undefined
        ? normalizePositiveId(patch.activeDesktopId)
        : prev.activeDesktopId,
    scrollY:
      patch.scrollY !== undefined ? normalizeNonNegativeInt(patch.scrollY) : prev.scrollY,
    visibleSectionGroupId:
      patch.visibleSectionGroupId !== undefined
        ? normalizePositiveId(patch.visibleSectionGroupId)
        : prev.visibleSectionGroupId,
    updatedAt: patch.updatedAt ?? Date.now(),
  };

  return {
    lastActiveKey: userKey,
    byUser: {
      ...stored.byUser,
      [userKey]: nextEntry,
    },
  };
}

export function loadViewPositionMap(storage?: StorageLike | null): StoredViewPositionMap {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return { lastActiveKey: 'guest', byUser: {} };
    return parseStoredViewPositionMap(store.getItem(VIEW_POSITION_STORAGE_KEY));
  } catch {
    return { lastActiveKey: 'guest', byUser: {} };
  }
}

export function saveViewPositionMap(
  map: StoredViewPositionMap,
  storage?: StorageLike | null,
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return;
    store.setItem(VIEW_POSITION_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-browsing failures
  }
}

export function patchPersistedViewPosition(
  userId: number | null | undefined,
  patch: Partial<PersistedViewPosition>,
  storage?: StorageLike | null,
): StoredViewPositionMap {
  const userKey = getViewPositionUserKey(userId);
  const current = loadViewPositionMap(storage);
  const updated = upsertStoredViewPosition(current, userKey, patch);
  saveViewPositionMap(updated, storage);
  return updated;
}
