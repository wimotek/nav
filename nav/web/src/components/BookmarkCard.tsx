import React from 'react';
import {
  Activity,
  AlertTriangle,
  BookmarkPlus,
  ExternalLink,
  GripVertical,
  Link2,
  Lock,
  Pencil,
  Trash2,
} from 'lucide-react';
import { t } from '../i18n/translations';
import type { HomepageTemplate, Locale, ResolvedBookmark } from '../types/nav';

interface BookmarkCardProps {
  bookmark: ResolvedBookmark;
  template: HomepageTemplate;
  locale: Locale;
  canEdit: boolean;
  canSaveToMine: boolean;
  probingId: number | null;
  onSaveSoftLink?: (bm: ResolvedBookmark) => void;
  onProbe?: (bm: ResolvedBookmark) => void;
  onEdit?: (bm: ResolvedBookmark) => void;
  onDelete?: (bm: ResolvedBookmark) => void;
  draggable?: boolean;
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

export function BookmarkCard({
  bookmark,
  template,
  locale,
  canEdit,
  canSaveToMine,
  probingId,
  onSaveSoftLink,
  onProbe,
  onEdit,
  onDelete,
  draggable,
  onDragStart,
  onDragOver,
  onDrop,
}: BookmarkCardProps) {
  const isUnreachable = bookmark.health_status === 'unreachable';
  const isProbing = probingId === bookmark.id;
  const host = getHostname(bookmark.url);
  const goHref = `/go/${bookmark.id}`;

  const metadataParts: React.ReactNode[] = [
    <span key="host" className="truncate">
      {host}
    </span>,
  ];

  if (bookmark.is_soft_link) {
    metadataParts.push(
      <span key="soft" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-medium">
        <Link2 className="w-3 h-3" />
        {t(locale, 'softLinkLabel')}
      </span>,
    );
  }
  if (bookmark.is_projected) {
    metadataParts.push(
      <span key="proj" className="text-indigo-600 dark:text-indigo-400 font-medium">
        {t(locale, 'projectedLabel')}
      </span>,
    );
  }
  if (!bookmark.is_public) {
    metadataParts.push(
      <span key="priv" className="inline-flex items-center gap-0.5 text-slate-500 dark:text-slate-400">
        <Lock className="w-3 h-3" />
        {t(locale, 'privateLabel')}
      </span>,
    );
  }
  if (isUnreachable) {
    metadataParts.push(
      <span
        key="err"
        title={bookmark.health_error || 'Unreachable'}
        className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium"
      >
        <AlertTriangle className="w-3 h-3" />
        {t(locale, 'unreachableLabel')}
        {bookmark.health_code ? ` (${bookmark.health_code})` : ''}
      </span>,
    );
  }

  const renderActions = () => (
    <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity shrink-0">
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
          onClick={() => onDelete(bookmark)}
          aria-label={`${t(locale, 'delete')} ${bookmark.title}`}
          title={t(locale, 'delete')}
          className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  // Compact single-row layout for power users / engineering directories
  if (template === 'compact') {
    return (
      <div
        draggable={draggable && !bookmark.is_projected}
        onDragStart={() => onDragStart?.(bookmark.id)}
        onDragOver={(e) => onDragOver?.(e, bookmark.id)}
        onDrop={() => onDrop?.(bookmark.id)}
        className={`group flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-200/80 dark:border-slate-800/80 hover:bg-slate-100/70 dark:hover:bg-slate-900/70 transition-colors ${
          isUnreachable ? 'bg-red-50/40 dark:bg-red-950/15' : ''
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {draggable && !bookmark.is_projected && (
            <GripVertical className="w-3.5 h-3.5 text-slate-300 dark:text-slate-700 cursor-grab shrink-0" />
          )}
          <img
            src={bookmark.icon_url}
            alt={bookmark.title}
            referrerPolicy="no-referrer"
            className="w-5 h-5 rounded object-cover shrink-0 bg-slate-100 dark:bg-slate-800"
          />
          <a
            href={goHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-medium text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 truncate"
          >
            {bookmark.title}
          </a>
          <span className="hidden md:inline text-xs text-slate-400 dark:text-slate-500 truncate max-w-xs">
            {bookmark.description}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 shrink-0">
          {metadataParts.map((part, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 && <span aria-hidden="true">·</span>}
              {part}
            </React.Fragment>
          ))}
          <span aria-hidden="true" className="hidden sm:inline">·</span>
          <span className="hidden sm:inline font-mono tabular-nums text-slate-400 dark:text-slate-500">
            {bookmark.click_count}
          </span>
          {renderActions()}
        </div>
      </div>
    );
  }

  // Bento Grid card (spacious editorial rhythm) vs Command / Directory dense enterprise card
  const isBento = template === 'bento';

  return (
    <div
      draggable={draggable && !bookmark.is_projected}
      onDragStart={() => onDragStart?.(bookmark.id)}
      onDragOver={(e) => onDragOver?.(e, bookmark.id)}
      onDrop={() => onDrop?.(bookmark.id)}
      className={`group relative flex flex-col justify-between rounded-xl border transition-all duration-150 ${
        isBento ? 'p-5 gap-4' : 'p-3.5 gap-2.5'
      } ${
        isUnreachable
          ? 'bg-red-50/40 dark:bg-red-950/15 border-red-200 dark:border-red-900/70'
          : 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
      }`}
    >
      <div className="flex items-start gap-3 min-w-0">
        <a
          href={goHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${bookmark.title}`}
          className="shrink-0 mt-0.5"
        >
          <img
            src={bookmark.icon_url}
            alt={bookmark.title}
            referrerPolicy="no-referrer"
            className={`${isBento ? 'w-10 h-10 rounded-lg' : 'w-8 h-8 rounded-lg'} object-cover bg-slate-100 dark:bg-slate-800`}
          />
        </a>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <a
              href={goHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 truncate inline-flex items-center gap-1"
            >
              <span className="truncate">{bookmark.title}</span>
              <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-60 transition-opacity shrink-0" />
            </a>
            {draggable && !bookmark.is_projected && (
              <GripVertical className="w-3.5 h-3.5 text-slate-300 dark:text-slate-700 cursor-grab shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
            )}
          </div>
          {bookmark.description && (
            <p className={`text-xs text-slate-500 dark:text-slate-400 mt-1 ${isBento ? 'line-clamp-2' : 'line-clamp-1'}`}>
              {bookmark.description}
            </p>
          )}
        </div>
      </div>

      {/* Clean unboxed metadata footer (Zero-Pill Discipline) */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
        <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
          {metadataParts.map((part, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 && <span aria-hidden="true">·</span>}
              {part}
            </React.Fragment>
          ))}
        </div>
        {renderActions()}
      </div>
    </div>
  );
}
