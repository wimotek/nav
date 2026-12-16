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
