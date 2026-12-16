import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookmarkPlus,
  GripVertical,
  LayoutDashboard,
  Link2,
  Lock,
  Pencil,
  Pin,
  ShieldCheck,
  Star,
  Trash2,
  Unlock,
} from 'lucide-react';
import { t } from '../i18n/translations';
import type { HomepageTemplate, Locale, ResolvedBookmark } from '../types/nav';
import { EndpointIconStrip } from './EndpointIcons';

interface BookmarkCardProps {
  bookmark: ResolvedBookmark;
  template: HomepageTemplate;
  locale: Locale;
  canEdit: boolean;
  canSaveToMine: boolean;
  canPinToDashboard?: boolean;
  probingId: number | null;
  onSaveSoftLink?: (bm: ResolvedBookmark) => void;
  onPinToDashboard?: (bm: ResolvedBookmark) => void;
  onProbe?: (bm: ResolvedBookmark) => void;
  onEdit?: (bm: ResolvedBookmark) => void;
  onDelete?: (bm: ResolvedBookmark) => void;
  onToggleLock?: (bm: ResolvedBookmark) => void;
  onQuickRate?: (bm: ResolvedBookmark, rating: number) => void;
  onTogglePin?: (bm: ResolvedBookmark) => void;
  onSetDefaultLink?: (bm: ResolvedBookmark, linkId: number) => void;
  draggable?: boolean;
  showManualMove?: boolean;
  canMovePrev?: boolean;
  canMoveNext?: boolean;
  onMoveStep?: (bm: ResolvedBookmark, delta: number) => void;
  onDragStart?: (id: number) => void;
  onDragOver?: (e: React.DragEvent, id: number) => void;
  onDrop?: (targetId: number) => void;
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const BookmarkCard = React.memo(function BookmarkCard({
  bookmark,
  template,
  locale,
  canEdit,
  canSaveToMine,
  canPinToDashboard,
  probingId,
  onSaveSoftLink,
  onPinToDashboard,
  onProbe,
  onEdit,
  onDelete,
  onToggleLock,
  onQuickRate,
  onTogglePin,
  onSetDefaultLink,
  draggable,
  showManualMove,
  canMovePrev,
  canMoveNext,
  onMoveStep,
  onDragStart,
  onDragOver,
  onDrop,
}: BookmarkCardProps) {
  const [ratingPickerOpen, setRatingPickerOpen] = useState(false);
  const isUnreachable = bookmark.health_status === 'unreachable';
  const isDegraded = bookmark.health_status === 'degraded';
  const isProbing = probingId === bookmark.id;
  const host = getHostname(bookmark.url);
  const goHref = `/go/${bookmark.id}`;
  const allLinks = bookmark.links ?? [];
  const hasExtraLinks = allLinks.filter((l) => !l.is_default).length > 0;
  const defaultLink = allLinks.find((l) => l.is_default) ?? allLinks[0];
  const mainLinkTitle =
    defaultLink && (defaultLink.label || defaultLink.note)
      ? [bookmark.title, defaultLink.label, defaultLink.note].filter(Boolean).join(' · ')
      : bookmark.title;
  const canSwitchDefault = Boolean(canEdit && !bookmark.is_projected && onSetDefaultLink);

  const sourceShortLabel =
    bookmark.rating_source === 'manual'
      ? t(locale, 'ratingManualShort')
      : bookmark.rating_source === 'ai'
        ? t(locale, 'ratingAiShort')
        : bookmark.rating_source === 'auto'
          ? t(locale, 'ratingAutoShort')
          : null;

  const ratingTitle =
    bookmark.rating > 0
      ? `${bookmark.rating}★ (${sourceShortLabel || ''})${bookmark.rating_note ? ` — ${bookmark.rating_note}` : ''}${bookmark.rating_inherited ? ' [继承自源书签]' : ''}`
      : t(locale, 'ratingUnrated');

  const renderRatingInline = () => {
    if (bookmark.rating > 0) {
      return (
        <span
          title={ratingTitle}
          className="inline-flex items-center gap-1 font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
        >
          <Star className="w-3 h-3 fill-amber-400 text-amber-500 shrink-0" />
          <span className="font-semibold">{bookmark.rating}</span>
          {sourceShortLabel && (
            <span
              className={`font-sans text-[11px] inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 ${
                bookmark.rating_source === 'manual'
                  ? 'text-blue-700 dark:text-blue-400 font-medium'
                  : 'text-slate-400 dark:text-slate-500'
              }`}
            >
              {bookmark.rating_source === 'manual' && <ShieldCheck className="w-3 h-3 shrink-0" />}
              {sourceShortLabel}
            </span>
          )}
        </span>
      );
    }
    return (
      <span title={ratingTitle} className="text-[11px] text-slate-400 dark:text-slate-500 whitespace-nowrap shrink-0">
        {t(locale, 'ratingUnrated')}
      </span>
    );
  };

  const renderStatusText = () => {
    const flags: React.ReactNode[] = [];
    if (bookmark.is_pinned) {
      flags.push(
        <span
          key="pin"
          title={bookmark.pin_source === 'manual' ? '人工置顶锁定' : '已置顶'}
          className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-medium shrink-0"
        >
          <Pin className="w-3 h-3 shrink-0" />
        </span>,
      );
    }
    if (bookmark.is_locked) {
      flags.push(
        <span
          key="locked"
          data-testid="bookmark-locked-badge"
          title="已锁定禁删，需先解锁后才能删除"
          className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-medium whitespace-nowrap shrink-0"
        >
          <Lock className="w-3 h-3 shrink-0" />
          已锁定
        </span>,
      );
    }
    if (bookmark.is_soft_link) {
      flags.push(
        <span key="soft" className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 font-medium whitespace-nowrap shrink-0">
          <Link2 className="w-3 h-3 shrink-0" />
          {t(locale, 'softLinkLabel')}
        </span>,
      );
    }
    if (bookmark.is_projected) {
      flags.push(
        <span key="proj" className="text-indigo-600 dark:text-indigo-400 font-medium whitespace-nowrap shrink-0">
          {t(locale, 'projectedLabel')}
        </span>,
      );
    }
    if (!bookmark.is_public) {
      flags.push(
        <span key="priv" className="inline-flex items-center gap-0.5 text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
          <Lock className="w-3 h-3 shrink-0" />
          {t(locale, 'privateLabel')}
        </span>,
      );
    }
    if (isDegraded) {
      flags.push(
        <span
          key="deg"
          title={bookmark.health_error || '部分线路不可达'}
          data-testid="health-degraded-badge"
          className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium whitespace-nowrap shrink-0"
        >
          <AlertTriangle className="w-3 h-3 shrink-0" />
          {t(locale, 'degradedLabel')}
        </span>,
      );
    }
    if (isUnreachable) {
      flags.push(
        <span
          key="err"
          title={bookmark.health_error || 'Unreachable'}
          className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium whitespace-nowrap shrink-0"
        >
          <AlertTriangle className="w-3 h-3 shrink-0" />
          {t(locale, 'unreachableLabel')}
          {bookmark.health_code ? ` (${bookmark.health_code})` : ''}
        </span>,
      );
    }
    return flags;
  };

  const renderQuickRatePopover = () => {
    if (!ratingPickerOpen || !canEdit || bookmark.is_projected || !onQuickRate) return null;
    return (
      <div
        role="group"
        aria-label={`快捷评分 ${bookmark.title}`}
        className="absolute right-3 top-11 z-30 flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 shadow-xl"
      >
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            onClick={() => {
              onQuickRate(bookmark, star);
              setRatingPickerOpen(false);
            }}
            aria-label={`给 ${bookmark.title} 评 ${star} 星`}
            title={`${star}★ 人工精修评分`}
            className="p-0.5 rounded hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors"
          >
            <Star
              className={`w-4 h-4 ${
                star <= bookmark.rating
                  ? 'fill-amber-400 text-amber-500'
                  : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
              }`}
            />
          </button>
        ))}
      </div>
    );
  };

  const renderActions = (alwaysVisible = false, floatingOverlay = false) => (
    <div
      className={`items-center gap-0.5 shrink-0 transition-opacity duration-150 ${
        floatingOverlay && !alwaysVisible
          ? 'flex justify-end sm:hidden sm:group-hover:flex sm:group-focus-within:flex sm:bg-white/95 sm:dark:bg-slate-900/95 sm:backdrop-blur-xs sm:rounded-lg sm:border sm:border-slate-200/90 sm:dark:border-slate-700/80 sm:shadow-md sm:px-1 sm:py-0.5'
          : alwaysVisible
            ? 'flex opacity-100'
            : 'flex opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100'
      }`}
    >
      {showManualMove && canEdit && !bookmark.is_projected && onMoveStep && (
        <>
          <button
            type="button"
            disabled={!canMovePrev}
            onClick={() => onMoveStep(bookmark, -1)}
            aria-label={`前移 ${bookmark.title}`}
            title="前移一位"
            className="p-1.5 rounded-md text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 disabled:opacity-25 transition-colors"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canMoveNext}
            onClick={() => onMoveStep(bookmark, 1)}
            aria-label={`后移 ${bookmark.title}`}
            title="后移一位"
            className="p-1.5 rounded-md text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 disabled:opacity-25 transition-colors"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
        </>
      )}
      {canPinToDashboard && onPinToDashboard && (
        <button
          type="button"
          onClick={() => onPinToDashboard(bookmark)}
          aria-label={`${t(locale, 'pinToDashboard')} ${bookmark.title}`}
          title={t(locale, 'pinToDashboard')}
          className="p-1.5 rounded-md text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:text-slate-400 dark:hover:text-indigo-400 dark:hover:bg-indigo-950/40 transition-colors"
        >
          <LayoutDashboard className="w-3.5 h-3.5" />
        </button>
      )}
      {canEdit && !bookmark.is_projected && onQuickRate && (
        <button
          type="button"
          onClick={() => setRatingPickerOpen((v) => !v)}
          aria-expanded={ratingPickerOpen}
          aria-label={`${t(locale, 'rateAction')} ${bookmark.title}`}
          title={`${t(locale, 'rateAction')} (人工精修锁定)`}
          className={`p-1.5 rounded-md transition-colors ${
            ratingPickerOpen
              ? 'text-amber-600 bg-amber-50 dark:text-amber-400 dark:bg-amber-950/40'
              : 'text-slate-500 hover:text-amber-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-amber-400 dark:hover:bg-slate-800'
          }`}
        >
          <Star className={`w-3.5 h-3.5 ${bookmark.rating > 0 ? 'fill-amber-400 text-amber-500' : ''}`} />
        </button>
      )}
      {canEdit && !bookmark.is_projected && onTogglePin && (
        <button
          type="button"
          onClick={() => onTogglePin(bookmark)}
          aria-label={`${bookmark.is_pinned ? t(locale, 'unpinAction') : t(locale, 'pinAction')} ${bookmark.title}`}
          title={bookmark.is_pinned ? t(locale, 'unpinAction') : t(locale, 'pinAction')}
          className={`p-1.5 rounded-md transition-colors ${
            bookmark.is_pinned
              ? 'text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'
              : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>
      )}
      {canSaveToMine && onSaveSoftLink && (
        <button
          type="button"
          onClick={() => onSaveSoftLink(bookmark)}
          aria-label={`${t(locale, 'saveToMine')} ${bookmark.title}`}
          title={t(locale, 'saveToMine')}
          className="p-1.5 rounded-md text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 transition-colors"
        >
          <BookmarkPlus className="w-3.5 h-3.5" />
        </button>
      )}
      {onProbe && (
        <button
          type="button"
          disabled={isProbing}
          onClick={() => onProbe(bookmark)}
          aria-label={`${t(locale, 'probeHealth')} ${bookmark.title}`}
          title={t(locale, 'probeHealth')}
          className={`p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors ${
            isProbing ? 'animate-spin text-blue-600' : ''
          }`}
        >
          <Activity className="w-3.5 h-3.5" />
        </button>
      )}
      {canEdit && !bookmark.is_projected && onToggleLock && (
        <button
          type="button"
          data-testid={`bookmark-lock-btn-${bookmark.id}`}
          onClick={() => onToggleLock(bookmark)}
          aria-label={`${bookmark.is_locked ? '解锁' : '锁定禁删'} ${bookmark.title}`}
          title={bookmark.is_locked ? '已锁定禁删（点击解锁）' : '锁定以禁止删除'}
          className={`p-1.5 rounded-md transition-colors ${
            bookmark.is_locked
              ? 'text-amber-600 dark:text-amber-400 bg-amber-50/70 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/60'
              : 'text-slate-500 hover:text-amber-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-amber-400 dark:hover:bg-slate-800'
          }`}
        >
          {bookmark.is_locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
        </button>
      )}
      {canEdit && !bookmark.is_projected && onEdit && (
        <button
          type="button"
          onClick={() => onEdit(bookmark)}
          aria-label={`${t(locale, 'edit')} ${bookmark.title}`}
          title={t(locale, 'edit')}
          className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      )}
      {canEdit && !bookmark.is_projected && onDelete && (
        <button
          type="button"
          data-testid={`bookmark-delete-btn-${bookmark.id}`}
          disabled={Boolean(bookmark.is_locked)}
          onClick={() => {
            if (!bookmark.is_locked) onDelete(bookmark);
          }}
          aria-label={`${t(locale, 'delete')} ${bookmark.title}`}
          title={bookmark.is_locked ? '已锁定禁删，请先解锁后再删除' : t(locale, 'delete')}
          className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/40 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  // =========================================================================
  // STYLE 1: COMPACT LEDGER ROW (High-density, aligned tabular columns)
  // =========================================================================
  if (template === 'compact') {
    const statusFlags = renderStatusText();
    return (
      <div
        draggable={draggable && !bookmark.is_projected}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(bookmark.id));
          onDragStart?.(bookmark.id);
        }}
        onDragOver={(e) => onDragOver?.(e, bookmark.id)}
        onDrop={(e) => {
          e.preventDefault();
          onDrop?.(bookmark.id);
        }}
        className={`group relative hover:z-30 focus-within:z-30 grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1.5fr)_minmax(130px,0.7fr)_96px_64px_196px] items-center gap-3 px-4 py-2.5 border-b last:border-b-0 border-slate-100 dark:border-slate-800/80 hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors ${
          isUnreachable
            ? 'bg-red-50/40 dark:bg-red-950/15'
            : isDegraded
              ? 'bg-amber-50/35 dark:bg-amber-950/15'
              : ''
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {draggable && !bookmark.is_projected && (
            <GripVertical className="w-3.5 h-3.5 text-slate-300 dark:text-slate-700 cursor-grab shrink-0" />
          )}
          <img
            src={bookmark.icon_url}
            alt={bookmark.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="w-5 h-5 rounded object-cover shrink-0 bg-slate-100 dark:bg-slate-800"
          />
          <a
            href={goHref}
            target="_blank"
            rel="noopener noreferrer"
            title={mainLinkTitle}
            className="text-sm font-medium text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 truncate"
          >
            {bookmark.title}
          </a>
          {hasExtraLinks && (
            <EndpointIconStrip
              links={allLinks}
              bookmarkId={bookmark.id}
              tone="card"
              align="left"
              canSetDefault={canSwitchDefault}
              onSetDefault={onSetDefaultLink ? (linkId) => onSetDefaultLink(bookmark, linkId) : undefined}
              className="shrink-0"
            />
          )}
          {statusFlags.length > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] shrink-0">
              {statusFlags}
            </span>
          )}
          {bookmark.description && (
            <span className="hidden xl:inline text-xs text-slate-400 dark:text-slate-500 truncate">
              — {bookmark.description}
            </span>
          )}
        </div>

        <span className="hidden md:block text-xs font-mono text-slate-400 dark:text-slate-500 truncate">
          {host}
        </span>

        <div className="hidden md:flex items-center justify-end text-xs">
          {renderRatingInline()}
        </div>

        <span className="hidden md:block text-right text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500">
          {bookmark.click_count}
        </span>

        <div className="flex items-center justify-end">{renderActions(showManualMove)}</div>
        {renderQuickRatePopover()}
      </div>
    );
  }

  // =========================================================================
  // STYLE 2: DIRECTORY INDEX CARD (Clean horizontal 2-col directory strip)
  // =========================================================================
  if (template === 'directory') {
    const statusFlags = renderStatusText();
    return (
      <div
        draggable={draggable && !bookmark.is_projected}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(bookmark.id));
          onDragStart?.(bookmark.id);
        }}
        onDragOver={(e) => onDragOver?.(e, bookmark.id)}
        onDrop={(e) => {
          e.preventDefault();
          onDrop?.(bookmark.id);
        }}
        className={`group relative hover:z-30 focus-within:z-30 flex items-center justify-between gap-3.5 px-4 py-3 rounded-xl border transition-colors duration-150 ${
          isUnreachable
            ? 'bg-red-50/40 dark:bg-red-950/15 border-red-200 dark:border-red-900/70'
            : isDegraded
              ? 'bg-amber-50/35 dark:bg-amber-950/15 border-amber-200/90 dark:border-amber-900/60'
              : 'bg-white dark:bg-slate-900 border-slate-200/85 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700/70 hover:bg-slate-50/50 dark:hover:bg-slate-900'
        }`}
      >
        <div className="flex items-center gap-3.5 min-w-0 flex-1">
          {draggable && !bookmark.is_projected && (
            <GripVertical className="w-3.5 h-3.5 text-slate-300 dark:text-slate-700 cursor-grab shrink-0 hidden sm:block" />
          )}
          <a
            href={goHref}
            target="_blank"
            rel="noopener noreferrer"
            title={mainLinkTitle}
            aria-label={`Open ${bookmark.title}`}
            className="w-9 h-9 rounded-lg bg-slate-100/90 dark:bg-slate-800 flex items-center justify-center shrink-0 overflow-hidden"
          >
            <img
              src={bookmark.icon_url}
              alt={bookmark.title}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-md object-cover"
            />
          </a>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <a
                href={goHref}
                target="_blank"
                rel="noopener noreferrer"
                title={mainLinkTitle}
                className="text-sm font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 truncate"
              >
                {bookmark.title}
              </a>
              {hasExtraLinks && (
                <EndpointIconStrip
                  links={allLinks}
                  bookmarkId={bookmark.id}
                  tone="card"
                  align="left"
                  canSetDefault={canSwitchDefault}
                  onSetDefault={onSetDefaultLink ? (linkId) => onSetDefaultLink(bookmark, linkId) : undefined}
                  className="shrink-0"
                />
              )}
              <span className="hidden sm:inline text-xs font-mono text-slate-400 dark:text-slate-500 truncate">
                {host}
              </span>
              {statusFlags.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[11px] shrink-0">
                  {statusFlags}
                </span>
              )}
            </div>
            {bookmark.description && (
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {bookmark.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400">
            {renderRatingInline()}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{bookmark.click_count}</span>
          </div>
          {showManualMove && renderActions(true, false)}
        </div>
        {!showManualMove && (
          <div className="sm:absolute sm:right-3 sm:top-1/2 sm:-translate-y-1/2 z-20">
            {renderActions(false, true)}
          </div>
        )}
        {renderQuickRatePopover()}
      </div>
    );
  }

  // =========================================================================
  // STYLE 3: BENTO EDITORIAL GALLERY CARD (Spacious, elevated, zero clutter)
  // =========================================================================
  if (template === 'bento') {
    const statusFlags = renderStatusText();
    return (
      <div
        draggable={draggable && !bookmark.is_projected}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(bookmark.id));
          onDragStart?.(bookmark.id);
        }}
        onDragOver={(e) => onDragOver?.(e, bookmark.id)}
        onDrop={(e) => {
          e.preventDefault();
          onDrop?.(bookmark.id);
        }}
        className={`group relative hover:z-30 focus-within:z-30 flex flex-col justify-between rounded-2xl border p-5 gap-4 transition-[border-color,box-shadow,transform] duration-150 ${
          isUnreachable
            ? 'bg-red-50/40 dark:bg-red-950/15 border-red-200 dark:border-red-900/70'
            : isDegraded
              ? 'bg-amber-50/35 dark:bg-amber-950/15 border-amber-200/90 dark:border-amber-900/60'
              : 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:shadow-[0_10px_28px_rgba(15,23,42,0.06)] dark:hover:shadow-[0_10px_28px_rgba(0,0,0,0.3)] hover:-translate-y-0.5'
        }`}
      >
        <div className="space-y-3.5">
          {/* Top Row: Large framed icon + quiet rating / hover actions */}
          <div className="flex items-start justify-between gap-3">
            <a
              href={goHref}
              target="_blank"
              rel="noopener noreferrer"
              title={mainLinkTitle}
              aria-label={`Open ${bookmark.title}`}
              className="w-12 h-12 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-200/70 dark:border-slate-700/70 flex items-center justify-center shrink-0 overflow-hidden"
            >
              <img
                src={bookmark.icon_url}
                alt={bookmark.title}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-lg object-cover"
              />
            </a>
            <div className="flex items-center gap-2">
              {renderActions(showManualMove)}
              <a
                href={goHref}
                target="_blank"
                rel="noopener noreferrer"
                title={mainLinkTitle}
                aria-label={`打开 ${bookmark.title}`}
                className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>
          </div>

          {/* Primary Title & Readable 2-Line Description */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <a
                href={goHref}
                target="_blank"
                rel="noopener noreferrer"
                title={mainLinkTitle}
                className="block text-[15px] font-semibold text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 truncate"
              >
                {bookmark.title}
              </a>
              {hasExtraLinks && (
                <EndpointIconStrip
                  links={allLinks}
                  bookmarkId={bookmark.id}
                  tone="card"
                  align="right"
                  canSetDefault={canSwitchDefault}
                  onSetDefault={onSetDefaultLink ? (linkId) => onSetDefaultLink(bookmark, linkId) : undefined}
                  className="shrink-0"
                />
              )}
            </div>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 line-clamp-2 min-h-[2.25rem]">
              {bookmark.description || host}
            </p>
          </div>
        </div>

        {/* Clean Unboxed Footer (Zero-Pill Discipline) */}
        <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800/80 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <span className="font-mono text-[11px] truncate">{host}</span>
            {statusFlags.map((flag, i) => (
              <React.Fragment key={i}>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                  ·
                </span>
                {flag}
              </React.Fragment>
            ))}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {renderRatingInline()}
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              ·
            </span>
            <span className="font-mono tabular-nums text-[11px] text-slate-400">
              {bookmark.click_count}
            </span>
          </div>
        </div>
        {renderQuickRatePopover()}
      </div>
    );
  }

  // =========================================================================
  // STYLE 4: COMMAND DESK CARD (Refined fast-scan enterprise launcher card)
  // =========================================================================
  const statusFlags = renderStatusText();
  return (
    <div
      draggable={draggable && !bookmark.is_projected}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(bookmark.id));
        onDragStart?.(bookmark.id);
      }}
      onDragOver={(e) => onDragOver?.(e, bookmark.id)}
      onDrop={(e) => {
        e.preventDefault();
        onDrop?.(bookmark.id);
      }}
      className={`group relative hover:z-30 focus-within:z-30 flex flex-col justify-between rounded-xl border p-4 gap-3 transition-[border-color,box-shadow] duration-150 ${
        isUnreachable
          ? 'bg-red-50/40 dark:bg-red-950/15 border-red-200 dark:border-red-900/70'
          : isDegraded
            ? 'bg-amber-50/35 dark:bg-amber-950/15 border-amber-200/90 dark:border-amber-900/60'
            : 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-800 hover:border-blue-300/90 dark:hover:border-blue-700/70 hover:shadow-sm'
      }`}
    >
      <div className="flex items-start gap-3 min-w-0">
        <a
          href={goHref}
          target="_blank"
          rel="noopener noreferrer"
          title={mainLinkTitle}
          aria-label={`Open ${bookmark.title}`}
          className="w-10 h-10 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-200/60 dark:border-slate-700/60 flex items-center justify-center shrink-0 overflow-hidden"
        >
          <img
            src={bookmark.icon_url}
            alt={bookmark.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="w-7 h-7 rounded-md object-cover"
          />
        </a>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <a
              href={goHref}
              target="_blank"
              rel="noopener noreferrer"
              title={mainLinkTitle}
              className="text-sm font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 truncate inline-flex items-center gap-1"
            >
              <span className="truncate">{bookmark.title}</span>
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-70 transition-opacity shrink-0" />
            </a>
            <div className="flex items-center gap-1 shrink-0">
              {hasExtraLinks && (
                <EndpointIconStrip
                  links={allLinks}
                  bookmarkId={bookmark.id}
                  tone="card"
                  align="right"
                  canSetDefault={canSwitchDefault}
                  onSetDefault={onSetDefaultLink ? (linkId) => onSetDefaultLink(bookmark, linkId) : undefined}
                />
              )}
              {draggable && !bookmark.is_projected && (
                <GripVertical className="w-3.5 h-3.5 text-slate-300 dark:text-slate-700 cursor-grab shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
              )}
            </div>
          </div>
          {bookmark.description && (
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-1">
              {bookmark.description}
            </p>
          )}
        </div>
      </div>

      {/* Bottom Row: Full-width clean metadata at rest; floating hover action bar on desktop */}
      <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 min-w-0">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 min-w-0 flex-1 overflow-hidden">
          {renderRatingInline()}
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 shrink-0">
            ·
          </span>
          <span className="font-mono truncate min-w-0">{host}</span>
          {statusFlags.map((flag, i) => (
            <React.Fragment key={i}>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 shrink-0">
                ·
              </span>
              {flag}
            </React.Fragment>
          ))}
        </div>
        {showManualMove && <div className="shrink-0">{renderActions(true, false)}</div>}
      </div>
      {!showManualMove && (
        <div className="sm:absolute sm:right-2.5 sm:bottom-2 z-20">
          {renderActions(false, true)}
        </div>
      )}
      {renderQuickRatePopover()}
    </div>
  );
});
