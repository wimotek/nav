export type ThemeMode = 'system' | 'light' | 'dark';

export function normalizeThemeMode(raw?: string | null): ThemeMode {
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'system';
}

export function resolveIsDarkTheme(mode: ThemeMode, systemPrefersDark: boolean): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return systemPrefersDark;
}

export function getNextThemeMode(current: ThemeMode): ThemeMode {
  if (current === 'system') return 'light';
  if (current === 'light') return 'dark';
  return 'system';
}

export function getThemeModeLabel(mode: ThemeMode): string {
  if (mode === 'light') return '亮色主题';
  if (mode === 'dark') return '暗色主题';
  return '跟随系统外观';
}
