export function formatDropBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatRemainingTime(expiresAt: string | null | undefined): {
  label: string;
  expired: boolean;
} {
  if (!expiresAt) return { label: '长期保留', expired: false };
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs)) return { label: '—', expired: false };
  if (diffMs <= 0) return { label: '已过期（待清理）', expired: true };
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return { label: `剩余 ${Math.max(1, mins)} 分钟`, expired: false };
  const hours = Math.floor(mins / 60);
  if (hours < 48) return { label: `剩余 ${hours} 小时`, expired: false };
  const days = Math.floor(hours / 24);
  return { label: `剩余 ${days} 天`, expired: false };
}

export function buildDropShareUrl(code: string): string {
  if (typeof window === 'undefined') return `/d/${code}`;
  return `${window.location.origin}/d/${encodeURIComponent(code)}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function copyRichHtmlToClipboard(html: string, plainText: string): Promise<boolean> {
  try {
    if (
      typeof ClipboardItem !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function'
    ) {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return true;
    }
  } catch {
    // fallback to plain text
  }
  return copyTextToClipboard(plainText);
}

export function formatRetentionLabel(hours: number): string {
  if (hours < 24) return `${hours} 小时`;
  const days = Math.round((hours / 24) * 10) / 10;
  return `${days} 天`;
}
