import type { BookmarkSortMode, PinSource, RatingSource, ResolvedBookmark } from '../types/nav';

const RATING_SOURCE_RANK: Record<RatingSource, number> = {
  manual: 3,
  ai: 2,
  auto: 1,
  none: 0,
};

const PIN_SOURCE_RANK: Record<PinSource, number> = {
  manual: 3,
  ai: 2,
  auto: 1,
  none: 0,
};

export function compareBookmarks(
  a: ResolvedBookmark,
  b: ResolvedBookmark,
  mode: BookmarkSortMode = 'quality',
): number {
  if (mode === 'manual') {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.id - b.id;
  }

  if (mode === 'clicks') {
    if (a.click_count !== b.click_count) return b.click_count - a.click_count;
    if (a.rating !== b.rating) return b.rating - a.rating;
    return a.id - b.id;
  }

  if (mode === 'recent') {
    if (a.updated_at !== b.updated_at) return b.updated_at.localeCompare(a.updated_at);
    return b.id - a.id;
  }

  if (mode === 'rating') {
    if (a.rating !== b.rating) return b.rating - a.rating;
    const rankDiff = (RATING_SOURCE_RANK[b.rating_source] ?? 0) - (RATING_SOURCE_RANK[a.rating_source] ?? 0);
    if (rankDiff !== 0) return rankDiff;
    if (a.is_pinned !== b.is_pinned) return Number(b.is_pinned) - Number(a.is_pinned);
    if (a.click_count !== b.click_count) return b.click_count - a.click_count;
    return a.id - b.id;
  }

  // Default 'quality' ordering:
  // 1. Pinned first
  if (a.is_pinned !== b.is_pinned) return Number(b.is_pinned) - Number(a.is_pinned);
  // 2. Among pinned items: manual > ai > auto
  if (a.is_pinned && b.is_pinned) {
    const pinRankDiff = (PIN_SOURCE_RANK[b.pin_source] ?? 0) - (PIN_SOURCE_RANK[a.pin_source] ?? 0);
    if (pinRankDiff !== 0) return pinRankDiff;
  }
  // 3. Rating DESC
  if (a.rating !== b.rating) return b.rating - a.rating;
  // 4. Same rating: manual > ai > auto > none
  const srcRankDiff = (RATING_SOURCE_RANK[b.rating_source] ?? 0) - (RATING_SOURCE_RANK[a.rating_source] ?? 0);
  if (srcRankDiff !== 0) return srcRankDiff;
  // 5. Explicit sort order ASC
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  // 6. Clicks DESC
  if (a.click_count !== b.click_count) return b.click_count - a.click_count;
  // 7. Stable ID ASC
  return a.id - b.id;
}

export function getRatingSourceFullLabel(source: RatingSource): string {
  switch (source) {
    case 'manual':
      return '人工精修锁定';
    case 'ai':
      return 'AI 评估';
    case 'auto':
      return '规则自动';
    default:
      return '尚未评分';
  }
}
