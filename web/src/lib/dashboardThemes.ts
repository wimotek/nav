import type { DashboardCardPalette, DashboardTileStyle, WallpaperPreset } from '../types/nav';

export interface ResolvedCardAppearance {
  cardClass: string;
  tabClass: string;
  titleClass: string;
  subClass: string;
  iconBgClass: string;
  isLightCard: boolean;
}

export interface CardPaletteOption {
  id: DashboardCardPalette;
  label: string;
  description: string;
  /** Preview chip colors [bg, accent, border] for dark backdrop */
  darkSwatches: [string, string, string];
  /** Preview chip colors [bg, accent, border] for light backdrop */
  lightSwatches: [string, string, string];
}

export interface TileStyleOption {
  id: DashboardTileStyle;
  label: string;
  darkSwatch: string;
  lightSwatch: string;
}

export interface WallpaperPresetOption {
  id: Exclude<WallpaperPreset, 'custom'>;
  label: string;
  subtitle: string;
  /** CSS fallback preview gradient */
  previewGradient: string;
  hasScenicImage: boolean;
}

export const CARD_PALETTE_OPTIONS: readonly CardPaletteOption[] = [
  {
    id: 'auto',
    label: '智能主题适配',
    description: '随深浅主题与壁纸明暗自动匹配',
    darkSwatches: ['#151e2e', '#38bdf8', '#2c3a52'],
    lightSwatches: ['#ffffff', '#2563eb', '#cbd5e1'],
  },
  {
    id: 'frosted_glass',
    label: '星雾磨砂',
    description: '通透毛玻璃质感，凸显风景背景',
    darkSwatches: ['#182336', '#94a3b8', '#475569'],
    lightSwatches: ['#f1f5f9', '#3b82f6', '#cbd5e1'],
  },
  {
    id: 'midnight_slate',
    label: '深邃岩灰',
    description: '低眩光深灰哑光卡片，沉稳护眼',
    darkSwatches: ['#161c28', '#64748b', '#2b3446'],
    lightSwatches: ['#1e2636', '#60a5fa', '#334155'],
  },
  {
    id: 'porcelain_mist',
    label: '柔光瓷白',
    description: '柔和微灰瓷白卡片，清爽不刺眼',
    darkSwatches: ['#e8eef5', '#3b82f6', '#cbd5e1'],
    lightSwatches: ['#ffffff', '#2563eb', '#e2e8f0'],
  },
  {
    id: 'aurora_tint',
    label: '极光靛蓝',
    description: '冷调靛蓝暗影与星海山脊呼应',
    darkSwatches: ['#12223d', '#38bdf8', '#254370'],
    lightSwatches: ['#edf4fc', '#0284c7', '#bfdbfe'],
  },
  {
    id: 'warm_sand',
    label: '暖砂雅灰',
    description: '温润中性暖灰，柔和自然观感',
    darkSwatches: ['#231f1c', '#d97706', '#423931'],
    lightSwatches: ['#faf6f0', '#b45309', '#e7dfd4'],
  },
] as const;

export const TILE_STYLE_OPTIONS: readonly TileStyleOption[] = [
  {
    id: 'auto',
    label: '跟随配色',
    darkSwatch: 'linear-gradient(135deg, #1b273b 0%, #263954 50%, #3b82f6 100%)',
    lightSwatch: 'linear-gradient(135deg, #ffffff 0%, #e2e8f0 55%, #3b82f6 100%)',
  },
  {
    id: 'glass',
    label: '通透磨砂',
    darkSwatch: 'linear-gradient(135deg, rgba(30,41,59,0.75), rgba(51,65,85,0.55))',
    lightSwatch: 'linear-gradient(135deg, rgba(255,255,255,0.85), rgba(226,232,240,0.75))',
  },
  {
    id: 'dark',
    label: '曜石深灰',
    darkSwatch: '#161c28',
    lightSwatch: '#1e2636',
  },
  {
    id: 'light',
    label: '柔光瓷白',
    darkSwatch: '#e8eef5',
    lightSwatch: '#ffffff',
  },
  {
    id: 'ocean',
    label: '海渊靛蓝',
    darkSwatch: '#122845',
    lightSwatch: '#e6f1fc',
  },
  {
    id: 'emerald',
    label: '松影翠青',
    darkSwatch: '#102c25',
    lightSwatch: '#e6f5ee',
  },
  {
    id: 'amber',
    label: '琥珀暖金',
    darkSwatch: '#312314',
    lightSwatch: '#faf1e1',
  },
  {
    id: 'violet',
    label: '暮云紫灰',
    darkSwatch: '#211c3b',
    lightSwatch: '#efecfb',
  },
] as const;

export const WALLPAPER_PRESET_OPTIONS: readonly WallpaperPresetOption[] = [
  {
    id: 'system_theme',
    label: '随主题实景',
    subtitle: '暗色星海 / 浅色晨雾',
    previewGradient: 'linear-gradient(135deg, #0b162a 0%, #1b3152 48%, #dce5ee 52%, #f4f7fa 100%)',
    hasScenicImage: true,
  },
  {
    id: 'starlit_ocean',
    label: '星海夜幕',
    subtitle: '月夜深海实景',
    previewGradient: 'linear-gradient(180deg, #070d1a 0%, #10203a 52%, #1d3554 74%, #0b1628 100%)',
    hasScenicImage: true,
  },
  {
    id: 'alpine_dusk',
    label: '暮色山脊',
    subtitle: '蓝调雾峰实景',
    previewGradient: 'linear-gradient(160deg, #13213c 0%, #2c385a 48%, #474166 76%, #141824 100%)',
    hasScenicImage: true,
  },
  {
    id: 'daylight_paper',
    label: '晨雾海平',
    subtitle: '北欧晨光实景',
    previewGradient: 'linear-gradient(180deg, #f3f6f9 0%, #dde6ef 62%, #c9d6e3 100%)',
    hasScenicImage: true,
  },
  {
    id: 'nordic_mist',
    label: '北欧雾蓝',
    subtitle: '极简柔雾渐变',
    previewGradient: 'linear-gradient(155deg, #142232 0%, #1f354b 52%, #2c4760 100%)',
    hasScenicImage: false,
  },
  {
    id: 'obsidian_carbon',
    label: '极简暗曜',
    subtitle: '纯色低噪背景',
    previewGradient: 'radial-gradient(circle at 50% 0%, #1f2735 0%, #0d121b 65%, #070a10 100%)',
    hasScenicImage: false,
  },
] as const;

/**
 * Determines whether the effective desktop canvas is light-toned (requiring dark foreground text/controls).
 */
export function resolveIsLightBackdrop(preset: WallpaperPreset, isDarkTheme: boolean): boolean {
  if (preset === 'daylight_paper') return true;
  if (preset === 'system_theme') return !isDarkTheme;
  return false;
}

const DARK_PALETTE_SURFACES: Record<DashboardCardPalette, ResolvedCardAppearance> = {
  auto: {
    cardClass:
      'bg-[#131c2c]/78 hover:bg-[#19253a]/88 backdrop-blur-xl border border-white/[0.11] hover:border-sky-300/30 shadow-[0_8px_24px_rgba(2,6,23,0.34)]',
    tabClass:
      'border-l border-white/[0.07] bg-white/[0.03] text-slate-300/80 group-hover:bg-sky-400/[0.12] group-hover:text-sky-200',
    titleClass: 'text-slate-100',
    subClass: 'text-slate-300/75',
    iconBgClass: 'bg-white/[0.09] ring-1 ring-white/[0.12]',
    isLightCard: false,
  },
  frosted_glass: {
    cardClass:
      'bg-slate-900/46 hover:bg-slate-900/62 backdrop-blur-xl border border-white/[0.16] hover:border-white/30 shadow-[0_8px_24px_rgba(2,6,23,0.28)]',
    tabClass:
      'border-l border-white/[0.10] bg-white/[0.05] text-white/80 group-hover:bg-white/[0.14] group-hover:text-white',
    titleClass: 'text-white',
    subClass: 'text-slate-200/80',
    iconBgClass: 'bg-white/[0.12] ring-1 ring-white/[0.16]',
    isLightCard: false,
  },
  midnight_slate: {
    cardClass:
      'bg-[#151b26]/92 hover:bg-[#1b2332]/96 backdrop-blur-md border border-slate-700/75 hover:border-slate-500/80 shadow-[0_8px_24px_rgba(2,6,23,0.4)]',
    tabClass:
      'border-l border-slate-700/60 bg-slate-800/45 text-slate-300 group-hover:bg-slate-700/70 group-hover:text-white',
    titleClass: 'text-slate-100',
    subClass: 'text-slate-400',
    iconBgClass: 'bg-slate-800/90 ring-1 ring-white/[0.08]',
    isLightCard: false,
  },
  porcelain_mist: {
    // Soft cool alabaster tint on dark backdrops to avoid blinding pure #FFFFFF glare
    cardClass:
      'bg-[#e9eff6]/92 hover:bg-[#f2f6fb]/96 backdrop-blur-xl border border-white/60 hover:border-white shadow-[0_10px_26px_rgba(2,6,23,0.32)]',
    tabClass:
      'border-l border-slate-300/65 bg-slate-200/55 text-slate-600 group-hover:bg-blue-500/12 group-hover:text-blue-700',
    titleClass: 'text-slate-900',
    subClass: 'text-slate-600',
    iconBgClass: 'bg-white/85 ring-1 ring-slate-200/90',
    isLightCard: true,
  },
  aurora_tint: {
    cardClass:
      'bg-[#10203a]/78 hover:bg-[#152a4c]/88 backdrop-blur-xl border border-sky-200/[0.15] hover:border-sky-300/35 shadow-[0_8px_26px_rgba(3,12,28,0.38)]',
    tabClass:
      'border-l border-sky-200/[0.10] bg-sky-300/[0.06] text-sky-200/80 group-hover:bg-sky-300/[0.16] group-hover:text-sky-100',
    titleClass: 'text-slate-50',
    subClass: 'text-sky-100/70',
    iconBgClass: 'bg-sky-200/[0.10] ring-1 ring-sky-200/[0.16]',
    isLightCard: false,
  },
  warm_sand: {
    cardClass:
      'bg-[#211d1a]/84 hover:bg-[#2b2521]/92 backdrop-blur-xl border border-amber-100/[0.12] hover:border-amber-200/28 shadow-[0_8px_24px_rgba(12,8,4,0.38)]',
    tabClass:
      'border-l border-amber-100/[0.08] bg-amber-100/[0.04] text-amber-100/75 group-hover:bg-amber-200/[0.14] group-hover:text-amber-50',
    titleClass: 'text-stone-100',
    subClass: 'text-stone-300/75',
    iconBgClass: 'bg-amber-100/[0.09] ring-1 ring-amber-100/[0.12]',
    isLightCard: false,
  },
};

const LIGHT_PALETTE_SURFACES: Record<DashboardCardPalette, ResolvedCardAppearance> = {
  auto: {
    cardClass:
      'bg-white/86 hover:bg-white/96 backdrop-blur-xl border border-slate-200/90 hover:border-blue-300/80 shadow-[0_8px_24px_rgba(15,23,42,0.07)]',
    tabClass:
      'border-l border-slate-200/75 bg-slate-50/75 text-slate-500 group-hover:bg-blue-50 group-hover:text-blue-600',
    titleClass: 'text-slate-900',
    subClass: 'text-slate-500',
    iconBgClass: 'bg-slate-100/90 ring-1 ring-slate-200/80',
    isLightCard: true,
  },
  frosted_glass: {
    cardClass:
      'bg-white/64 hover:bg-white/82 backdrop-blur-xl border border-white/80 hover:border-white shadow-[0_8px_24px_rgba(15,23,42,0.08)]',
    tabClass:
      'border-l border-slate-300/50 bg-white/40 text-slate-600 group-hover:bg-white/80 group-hover:text-slate-900',
    titleClass: 'text-slate-900',
    subClass: 'text-slate-600',
    iconBgClass: 'bg-white/80 ring-1 ring-slate-200/70',
    isLightCard: true,
  },
  midnight_slate: {
    cardClass:
      'bg-[#1b2333]/92 hover:bg-[#232d42]/96 backdrop-blur-md border border-slate-700/80 hover:border-slate-600 shadow-[0_10px_26px_rgba(15,23,42,0.18)]',
    tabClass:
      'border-l border-white/[0.08] bg-white/[0.04] text-slate-300 group-hover:bg-white/[0.12] group-hover:text-white',
    titleClass: 'text-slate-100',
    subClass: 'text-slate-300/80',
    iconBgClass: 'bg-white/[0.10] ring-1 ring-white/[0.12]',
    isLightCard: false,
  },
  porcelain_mist: {
    cardClass:
      'bg-white/94 hover:bg-white backdrop-blur-md border border-slate-200/90 hover:border-slate-300 shadow-[0_6px_20px_rgba(15,23,42,0.06)]',
    tabClass:
      'border-l border-slate-100 bg-slate-50/90 text-slate-500 group-hover:bg-slate-100 group-hover:text-slate-800',
    titleClass: 'text-slate-900',
    subClass: 'text-slate-500',
    iconBgClass: 'bg-slate-100/85 ring-1 ring-slate-200/75',
    isLightCard: true,
  },
  aurora_tint: {
    cardClass:
      'bg-[#edf4fc]/88 hover:bg-[#f4f9ff]/96 backdrop-blur-xl border border-sky-200/85 hover:border-sky-300 shadow-[0_8px_22px_rgba(14,52,102,0.07)]',
    tabClass:
      'border-l border-sky-200/70 bg-sky-100/50 text-sky-700/80 group-hover:bg-sky-200/60 group-hover:text-sky-900',
    titleClass: 'text-slate-900',
    subClass: 'text-slate-600',
    iconBgClass: 'bg-white/85 ring-1 ring-sky-200/75',
    isLightCard: true,
  },
  warm_sand: {
    cardClass:
      'bg-[#faf6f0]/90 hover:bg-[#fdfaf5]/98 backdrop-blur-xl border border-stone-200/90 hover:border-amber-300/80 shadow-[0_8px_22px_rgba(68,48,24,0.06)]',
    tabClass:
      'border-l border-stone-200/80 bg-stone-100/70 text-stone-600 group-hover:bg-amber-100/70 group-hover:text-amber-800',
    titleClass: 'text-stone-900',
    subClass: 'text-stone-600',
    iconBgClass: 'bg-white/85 ring-1 ring-stone-200/80',
    isLightCard: true,
  },
};

const DARK_TILE_OVERRIDES: Record<Exclude<DashboardTileStyle, 'auto'>, ResolvedCardAppearance> = {
  glass: DARK_PALETTE_SURFACES.frosted_glass,
  dark: DARK_PALETTE_SURFACES.midnight_slate,
  light: DARK_PALETTE_SURFACES.porcelain_mist,
  ocean: {
    cardClass:
      'bg-[#102542]/82 hover:bg-[#153156]/90 backdrop-blur-xl border border-sky-300/[0.18] hover:border-sky-300/38 shadow-[0_8px_26px_rgba(2,12,27,0.36)]',
    tabClass:
      'border-l border-sky-200/[0.10] bg-sky-300/[0.06] text-sky-200/85 group-hover:bg-sky-300/[0.18] group-hover:text-white',
    titleClass: 'text-sky-50',
    subClass: 'text-sky-200/75',
    iconBgClass: 'bg-sky-200/[0.11] ring-1 ring-sky-200/[0.16]',
    isLightCard: false,
  },
  emerald: {
    cardClass:
      'bg-[#0f2922]/82 hover:bg-[#14362d]/90 backdrop-blur-xl border border-emerald-300/[0.18] hover:border-emerald-300/38 shadow-[0_8px_26px_rgba(2,20,14,0.36)]',
    tabClass:
      'border-l border-emerald-200/[0.10] bg-emerald-300/[0.06] text-emerald-200/85 group-hover:bg-emerald-300/[0.18] group-hover:text-white',
    titleClass: 'text-emerald-50',
    subClass: 'text-emerald-200/75',
    iconBgClass: 'bg-emerald-200/[0.11] ring-1 ring-emerald-200/[0.16]',
    isLightCard: false,
  },
  amber: {
    cardClass:
      'bg-[#2d2012]/84 hover:bg-[#3a2a18]/92 backdrop-blur-xl border border-amber-300/[0.18] hover:border-amber-300/38 shadow-[0_8px_26px_rgba(24,14,4,0.36)]',
    tabClass:
      'border-l border-amber-200/[0.10] bg-amber-300/[0.06] text-amber-200/85 group-hover:bg-amber-300/[0.18] group-hover:text-amber-50',
    titleClass: 'text-amber-50',
    subClass: 'text-amber-200/75',
    iconBgClass: 'bg-amber-200/[0.11] ring-1 ring-amber-200/[0.16]',
    isLightCard: false,
  },
  violet: {
    cardClass:
      'bg-[#1f1a38]/82 hover:bg-[#29234a]/90 backdrop-blur-xl border border-violet-300/[0.18] hover:border-violet-300/38 shadow-[0_8px_26px_rgba(14,8,30,0.36)]',
    tabClass:
      'border-l border-violet-200/[0.10] bg-violet-300/[0.06] text-violet-200/85 group-hover:bg-violet-300/[0.18] group-hover:text-white',
    titleClass: 'text-violet-50',
    subClass: 'text-violet-200/75',
    iconBgClass: 'bg-violet-200/[0.11] ring-1 ring-violet-200/[0.16]',
    isLightCard: false,
  },
};

const LIGHT_TILE_OVERRIDES: Record<Exclude<DashboardTileStyle, 'auto'>, ResolvedCardAppearance> = {
  glass: LIGHT_PALETTE_SURFACES.frosted_glass,
  dark: LIGHT_PALETTE_SURFACES.midnight_slate,
  light: LIGHT_PALETTE_SURFACES.porcelain_mist,
  ocean: {
    cardClass:
      'bg-[#e9f3fd]/90 hover:bg-[#f2f8ff]/96 backdrop-blur-xl border border-sky-200/90 hover:border-sky-300 shadow-[0_8px_22px_rgba(14,52,102,0.07)]',
    tabClass:
      'border-l border-sky-200/75 bg-sky-100/55 text-sky-700 group-hover:bg-sky-200/65 group-hover:text-sky-900',
    titleClass: 'text-slate-900',
    subClass: 'text-sky-900/70',
    iconBgClass: 'bg-white/85 ring-1 ring-sky-200/80',
    isLightCard: true,
  },
  emerald: {
    cardClass:
      'bg-[#e9f6f0]/90 hover:bg-[#f2fbf6]/96 backdrop-blur-xl border border-emerald-200/90 hover:border-emerald-300 shadow-[0_8px_22px_rgba(6,78,59,0.07)]',
    tabClass:
      'border-l border-emerald-200/75 bg-emerald-100/55 text-emerald-700 group-hover:bg-emerald-200/65 group-hover:text-emerald-900',
    titleClass: 'text-slate-900',
    subClass: 'text-emerald-900/70',
    iconBgClass: 'bg-white/85 ring-1 ring-emerald-200/80',
    isLightCard: true,
  },
  amber: {
    cardClass:
      'bg-[#fbf3e4]/92 hover:bg-[#fef8ed]/98 backdrop-blur-xl border border-amber-200/90 hover:border-amber-300 shadow-[0_8px_22px_rgba(120,53,15,0.07)]',
    tabClass:
      'border-l border-amber-200/75 bg-amber-100/55 text-amber-800 group-hover:bg-amber-200/65 group-hover:text-amber-950',
    titleClass: 'text-stone-900',
    subClass: 'text-amber-950/70',
    iconBgClass: 'bg-white/85 ring-1 ring-amber-200/80',
    isLightCard: true,
  },
  violet: {
    cardClass:
      'bg-[#f1effd]/90 hover:bg-[#f7f5ff]/96 backdrop-blur-xl border border-violet-200/90 hover:border-violet-300 shadow-[0_8px_22px_rgba(46,16,101,0.07)]',
    tabClass:
      'border-l border-violet-200/75 bg-violet-100/55 text-violet-700 group-hover:bg-violet-200/65 group-hover:text-violet-900',
    titleClass: 'text-slate-900',
    subClass: 'text-violet-950/70',
    iconBgClass: 'bg-white/85 ring-1 ring-violet-200/80',
    isLightCard: true,
  },
};

/**
 * Resolves the exact theme-harmonized styling for a dashboard card based on:
 * - cardStyle: 'auto' (follows palette) or a custom per-card accent style
 * - palette: user's coordinated dashboard card palette
 * - isLightBackdrop: whether the current wallpaper / theme backdrop is light
 */
export function resolveCardAppearance(
  cardStyle: DashboardTileStyle | undefined,
  palette: DashboardCardPalette | undefined,
  isLightBackdrop: boolean,
): ResolvedCardAppearance {
  const safePalette: DashboardCardPalette = palette ?? 'auto';
  const safeStyle: DashboardTileStyle = cardStyle ?? 'auto';

  if (safeStyle === 'auto') {
    return isLightBackdrop
      ? (LIGHT_PALETTE_SURFACES[safePalette] ?? LIGHT_PALETTE_SURFACES.auto)
      : (DARK_PALETTE_SURFACES[safePalette] ?? DARK_PALETTE_SURFACES.auto);
  }

  return isLightBackdrop
    ? (LIGHT_TILE_OVERRIDES[safeStyle] ?? LIGHT_PALETTE_SURFACES.auto)
    : (DARK_TILE_OVERRIDES[safeStyle] ?? DARK_PALETTE_SURFACES.auto);
}
