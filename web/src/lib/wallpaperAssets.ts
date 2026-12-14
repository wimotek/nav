import starlitSeaImg from '../assets/images/wallpaper_starlit_sea_1797152359311.jpg';
import alpineTwilightImg from '../assets/images/wallpaper_alpine_twilight_1797152353633.jpg';
import morningMistImg from '../assets/images/wallpaper_morning_mist_1797152355144.jpg';
import type { WallpaperPreset } from '../types/nav';

export const SCENIC_WALLPAPERS = {
  starlit_ocean: starlitSeaImg,
  alpine_dusk: alpineTwilightImg,
  daylight_paper: morningMistImg,
} as const;

export function getPresetWallpaperImage(preset: WallpaperPreset, isDarkTheme: boolean): string | null {
  switch (preset) {
    case 'system_theme':
      return isDarkTheme ? SCENIC_WALLPAPERS.starlit_ocean : SCENIC_WALLPAPERS.daylight_paper;
    case 'starlit_ocean':
      return SCENIC_WALLPAPERS.starlit_ocean;
    case 'alpine_dusk':
      return SCENIC_WALLPAPERS.alpine_dusk;
    case 'daylight_paper':
      return SCENIC_WALLPAPERS.daylight_paper;
    default:
      return null;
  }
}
