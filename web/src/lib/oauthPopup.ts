export interface CenteredPopupInput {
  width?: number;
  height?: number;
  screenLeft?: number;
  screenTop?: number;
  outerWidth?: number;
  outerHeight?: number;
  innerWidth?: number;
  innerHeight?: number;
  availWidth?: number;
  availHeight?: number;
}

export interface CenteredPopupGeometry {
  width: number;
  height: number;
  left: number;
  top: number;
}

/**
 * Pure geometry calculator for opening an OAuth popup centered on the current browser window
 * (supports multi-monitor offsets and gracefully clamps on compact viewports).
 */
export function computeCenteredPopupGeometry(input: CenteredPopupInput = {}): CenteredPopupGeometry {
  const desiredWidth = Math.max(320, Math.round(input.width ?? 560));
  const desiredHeight = Math.max(420, Math.round(input.height ?? 680));

  const baseWidth =
    (input.outerWidth && input.outerWidth > 0 ? input.outerWidth : 0) ||
    (input.innerWidth && input.innerWidth > 0 ? input.innerWidth : 0) ||
    (input.availWidth && input.availWidth > 0 ? input.availWidth : 0) ||
    1280;

  const baseHeight =
    (input.outerHeight && input.outerHeight > 0 ? input.outerHeight : 0) ||
    (input.innerHeight && input.innerHeight > 0 ? input.innerHeight : 0) ||
    (input.availHeight && input.availHeight > 0 ? input.availHeight : 0) ||
    800;

  const maxAllowedWidth = Math.max(320, Math.round(baseWidth - 32));
  const maxAllowedHeight = Math.max(420, Math.round(baseHeight - 48));
  const width = Math.min(desiredWidth, maxAllowedWidth);
  const height = Math.min(desiredHeight, maxAllowedHeight);

  const originLeft = Number.isFinite(input.screenLeft) ? Number(input.screenLeft) : 0;
  const originTop = Number.isFinite(input.screenTop) ? Number(input.screenTop) : 0;

  const rawLeft = Math.round(originLeft + (baseWidth - width) / 2);
  const rawTop = Math.round(originTop + (baseHeight - height) / 2);

  // Preserve negative monitor offsets on multi-monitor setups where secondary screen is left/above primary,
  // while clamping against going off the current window origin.
  const left = originLeft >= 0 ? Math.max(0, rawLeft) : rawLeft;
  const top = originTop >= 0 ? Math.max(0, rawTop) : rawTop;

  return { width, height, left, top };
}

export function computeCenteredPopupFeatures(input: CenteredPopupInput = {}): string {
  const { width, height, left, top } = computeCenteredPopupGeometry(input);
  return `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`;
}

/**
 * Opens an OAuth authorization URL in a screen-centered popup window and focuses it.
 */
export function openCenteredOAuthPopup(
  url: string,
  name: string,
  opts: { width?: number; height?: number } = {},
): Window | null {
  if (typeof window === 'undefined') return null;

  const win = window;
  const screenLeft = typeof win.screenLeft === 'number' ? win.screenLeft : win.screenX;
  const screenTop = typeof win.screenTop === 'number' ? win.screenTop : win.screenY;

  const features = computeCenteredPopupFeatures({
    width: opts.width ?? 560,
    height: opts.height ?? 680,
    screenLeft,
    screenTop,
    outerWidth: win.outerWidth,
    outerHeight: win.outerHeight,
    innerWidth: win.innerWidth,
    innerHeight: win.innerHeight,
    availWidth: win.screen?.availWidth,
    availHeight: win.screen?.availHeight,
  });

  const popup = win.open(url, name, features);
  if (popup) {
    try {
      popup.focus();
    } catch {
      // Cross-origin focus may throw in strict sandboxes; ignore safely
    }
  }
  return popup;
}

export const OAUTH_BROADCAST_CHANNEL = 'nav_oauth_result';

export type ParsedOAuthBridgeMessage =
  | { kind: 'auth_success'; returnTo?: string }
  | { kind: 'link_success'; returnTo?: string }
  | {
      kind: 'pending_onboarding';
      pendingToken: string;
      allowNewUserRegistration?: boolean;
      returnTo?: string;
      profile?: {
        provider: string;
        email: string;
        name: string;
        preferred_username: string;
      };
    }
  | { kind: 'error'; error: string; isLinkError: boolean };

/**
 * Normalizes OAuth callback messages from both Node and Go backends
 * (supporting postMessage and same-origin BroadcastChannel, plus legacy field names).
 */
export function parseOAuthBridgeMessage(raw: unknown): ParsedOAuthBridgeMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const type = typeof data['type'] === 'string' ? data['type'] : '';
  const returnTo = typeof data['returnTo'] === 'string' ? data['returnTo'] : undefined;

  if (type === 'OAUTH_AUTH_SUCCESS') {
    return { kind: 'auth_success', returnTo };
  }
  if (type === 'OAUTH_LINK_SUCCESS') {
    return { kind: 'link_success', returnTo };
  }
  if (type === 'OAUTH_PENDING_ONBOARDING' || type === 'OAUTH_ONBOARDING_REQUIRED') {
    const token =
      typeof data['pendingToken'] === 'string' && data['pendingToken'].trim()
        ? data['pendingToken'].trim()
        : typeof data['pending_token'] === 'string' && data['pending_token'].trim()
          ? data['pending_token'].trim()
          : '';
    if (!token) return null;

    const rawProfile =
      data['profile'] && typeof data['profile'] === 'object'
        ? (data['profile'] as Record<string, unknown>)
        : null;
    const profile = rawProfile
      ? {
          provider: String(rawProfile['provider'] || 'wimotek'),
          email: String(rawProfile['email'] || ''),
          name: String(rawProfile['name'] || ''),
          preferred_username: String(rawProfile['preferred_username'] || ''),
        }
      : undefined;

    const allowNewUserRegistration =
      typeof data['allowNewUserRegistration'] === 'boolean'
        ? data['allowNewUserRegistration']
        : typeof data['allow_registration'] === 'boolean'
          ? data['allow_registration']
          : undefined;

    return {
      kind: 'pending_onboarding',
      pendingToken: token,
      allowNewUserRegistration,
      returnTo,
      profile,
    };
  }
  if (type === 'OAUTH_AUTH_ERROR' || type === 'OAUTH_LINK_ERROR') {
    return {
      kind: 'error',
      error: typeof data['error'] === 'string' && data['error'].trim() ? data['error'].trim() : 'wimotek/OAuth 认证失败',
      isLinkError: type === 'OAUTH_LINK_ERROR',
    };
  }
  return null;
}
