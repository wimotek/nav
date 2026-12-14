import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Check,
  Cloud,
  Database,
  ExternalLink,
  GitBranch,
  Globe,
  Home,
  Link2,
  Loader2,
  Plus,
  Server,
  Shield,
  Sparkles,
  Star,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  BookmarkEndpointInput,
  EndpointHealthStatus,
  EndpointIconKey,
} from '../types/nav';

export interface EndpointIconOption {
  key: EndpointIconKey;
  label: string;
}

export const ENDPOINT_ICON_OPTIONS: EndpointIconOption[] = [
  { key: 'number', label: '序号 (1·2·3)' },
  { key: 'home', label: '内网 / 总部' },
  { key: 'globe', label: '公网 / 国际' },
  { key: 'cloud', label: '云端 / 镜像' },
  { key: 'server', label: '节点 / 服务器' },
  { key: 'shield', label: 'VPN / 安全' },
  { key: 'terminal', label: 'API / 终端' },
  { key: 'book', label: '文档 / 帮助' },
  { key: 'git', label: '代码 / 仓库' },
  { key: 'database', label: '数据 / 存储' },
  { key: 'link', label: '通用链接' },
];

export interface EndpointGlyphProps {
  icon?: EndpointIconKey | string;
  index: number;
  className?: string;
}

export const EndpointGlyph: React.FC<EndpointGlyphProps> = ({
  icon = 'number',
  index,
  className = 'w-3 h-3',
}) => {
  switch (icon) {
    case 'home':
      return <Home className={className} />;
    case 'globe':
      return <Globe className={className} />;
    case 'cloud':
      return <Cloud className={className} />;
    case 'server':
      return <Server className={className} />;
    case 'shield':
      return <Shield className={className} />;
    case 'terminal':
      return <Terminal className={className} />;
    case 'book':
      return <BookOpen className={className} />;
    case 'git':
      return <GitBranch className={className} />;
    case 'database':
      return <Database className={className} />;
    case 'link':
      return <Link2 className={className} />;
    case 'number':
    default:
      return (
        <span className="font-mono text-[10px] font-bold leading-none tabular-nums">
          {index + 1}
        </span>
      );
  }
};

export interface EndpointStripItem {
  id?: number;
  bookmark_link_id?: number;
  url: string;
  label: string;
  note: string;
  icon: EndpointIconKey;
  is_default: boolean;
  skip_health_check?: boolean;
  health_status?: EndpointHealthStatus;
  health_code?: number | null;
  health_error?: string | null;
  latency_ms?: number | null;
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function getEndpointHref(item: EndpointStripItem, bookmarkId?: number | null): string {
  const linkId = item.bookmark_link_id || item.id;
  if (bookmarkId && bookmarkId > 0 && linkId && linkId > 0) {
    return `/go/${bookmarkId}?link=${linkId}`;
  }
  return item.url;
}

function healthDotColor(status?: EndpointHealthStatus): string | null {
  if (status === 'ok') return 'bg-emerald-500';
  if (status === 'unreachable') return 'bg-red-500';
  return null;
}

function healthLabelText(item: EndpointStripItem): { text: string; tone: string } | null {
  if (item.skip_health_check || item.health_status === 'skipped') {
    return { text: '跳过检测', tone: 'text-slate-400 dark:text-slate-500' };
  }
  if (item.health_status === 'ok') {
    const ms = item.latency_ms != null ? ` · ${item.latency_ms}ms` : '';
    return { text: `可用${ms}`, tone: 'text-emerald-600 dark:text-emerald-400' };
  }
  if (item.health_status === 'unreachable') {
    const detail = item.health_error ? ` · ${item.health_error}` : '';
    return { text: `不可达${detail}`, tone: 'text-red-600 dark:text-red-400' };
  }
  return null;
}

export interface EndpointIconStripProps {
  links?: EndpointStripItem[];
  bookmarkId?: number | null;
  maxVisible?: number;
  tone?: 'card' | 'tile-dark' | 'tile-light';
  align?: 'left' | 'right';
  canSetDefault?: boolean;
  onSetDefault?: (linkId: number) => void;
  className?: string;
}

export const EndpointIconStrip: React.FC<EndpointIconStripProps> = ({
  links = [],
  bookmarkId,
  maxVisible = 3,
  tone = 'card',
  align = 'left',
  canSetDefault = false,
  onSetDefault,
  className = '',
}) => {
  const extraLinks = links.filter((l) => !l.is_default);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!overflowOpen) return;
    const onDocPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocPointerDown);
    return () => document.removeEventListener('mousedown', onDocPointerDown);
  }, [overflowOpen]);

  if (extraLinks.length === 0) return null;

  const visible = extraLinks.slice(0, maxVisible);
  const overflow = extraLinks.slice(maxVisible);

  const openHover = (idx: number) => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setOverflowOpen(false);
    setHoveredIdx(idx);
  };

  const scheduleClose = () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setHoveredIdx(null);
    }, 160);
  };

  const chipClass =
    tone === 'tile-dark'
      ? 'w-[22px] h-[22px] rounded-md bg-white/15 hover:bg-white/30 text-white/95 border border-white/25 backdrop-blur-sm'
      : tone === 'tile-light'
        ? 'w-[22px] h-[22px] rounded-md bg-slate-900/8 hover:bg-slate-900/18 text-slate-800 border border-slate-900/15'
        : 'w-[22px] h-[22px] rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:text-blue-700 dark:hover:text-blue-300 hover:border-blue-300 dark:hover:border-blue-700 text-slate-600 dark:text-slate-300 border border-slate-200/90 dark:border-slate-700';

  const popoverAlign = align === 'right' ? 'right-0' : 'left-0';

  return (
    <div
      ref={rootRef}
      className={`inline-flex items-center gap-1 relative ${className}`}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      data-testid="endpoint-icon-strip"
    >
      {visible.map((ep, idx) => {
        const href = getEndpointHref(ep, bookmarkId);
        const dot = healthDotColor(ep.health_status);
        const healthMeta = healthLabelText(ep);
        const linkId = ep.bookmark_link_id || ep.id;
        const isHovered = hoveredIdx === idx;
        const accessibleTitle = [ep.label || `备用 ${idx + 1}`, ep.note].filter(Boolean).join(' · ');

        return (
          <div
            key={ep.id ?? `${ep.url}-${idx}`}
            className="relative"
            onMouseEnter={() => openHover(idx)}
            onMouseLeave={scheduleClose}
          >
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onFocus={() => openHover(idx)}
              onBlur={scheduleClose}
              onClick={(e) => e.stopPropagation()}
              aria-label={accessibleTitle}
              title={accessibleTitle}
              data-testid={`endpoint-chip-${idx}`}
              className={`relative inline-flex items-center justify-center transition-all duration-150 ${chipClass}`}
            >
              <EndpointGlyph icon={ep.icon} index={idx} className="w-3 h-3" />
              {dot && (
                <span
                  className={`absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ring-1 ring-white dark:ring-slate-900 ${dot}`}
                />
              )}
            </a>

            {isHovered && (
              <div
                role="tooltip"
                onMouseEnter={() => openHover(idx)}
                onMouseLeave={scheduleClose}
                className={`absolute bottom-full mb-2 ${popoverAlign} z-50 w-56 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-left shadow-xl text-slate-800 dark:text-slate-100`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {ep.label || `备用入口 ${idx + 1}`}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono truncate mt-0.5">
                      {safeHostname(ep.url)}
                    </div>
                  </div>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="shrink-0 p-1 rounded-md text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors"
                    title="打开连接"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>

                {ep.note && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1.5 leading-snug break-words">
                    {ep.note}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                  <span className={`text-[10px] font-medium truncate ${healthMeta?.tone || 'text-slate-400'}`}>
                    {healthMeta ? healthMeta.text : '点击图标直达'}
                  </span>

                  {canSetDefault && onSetDefault && linkId && linkId > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setHoveredIdx(null);
                        onSetDefault(linkId);
                      }}
                      data-testid={`endpoint-set-default-${idx}`}
                      className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-[10px] font-semibold transition-colors cursor-pointer"
                    >
                      <Star className="w-2.5 h-2.5" />
                      设为默认
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {overflow.length > 0 && (
        <div className="relative">
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setHoveredIdx(null);
              setOverflowOpen((v) => !v);
            }}
            aria-label={`更多 ${overflow.length} 个连接`}
            title={`还有 ${overflow.length} 个备用连接`}
            data-testid="endpoint-overflow-btn"
            className={`inline-flex items-center justify-center px-1 min-w-[22px] h-[22px] rounded-md text-[10px] font-mono font-bold transition-all cursor-pointer ${
              tone === 'tile-dark'
                ? 'bg-white/15 hover:bg-white/30 text-white border border-white/25'
                : tone === 'tile-light'
                  ? 'bg-slate-900/8 hover:bg-slate-900/18 text-slate-800 border border-slate-900/15'
                  : 'bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:text-blue-700 dark:hover:text-blue-300 text-slate-600 dark:text-slate-300 border border-slate-200/90 dark:border-slate-700'
            }`}
          >
            +{overflow.length}
          </button>

          {overflowOpen && (
            <div
              className={`absolute bottom-full mb-2 ${popoverAlign} z-50 w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 shadow-xl text-slate-800 dark:text-slate-100 space-y-1`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-1.5 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                更多备用连接 ({overflow.length})
              </div>
              {overflow.map((ep, subIdx) => {
                const realIdx = maxVisible + subIdx;
                const href = getEndpointHref(ep, bookmarkId);
                const dot = healthDotColor(ep.health_status);
                const linkId = ep.bookmark_link_id || ep.id;
                return (
                  <div
                    key={ep.id ?? `${ep.url}-${realIdx}`}
                    className="flex items-center gap-2 px-1.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                  >
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 min-w-0 flex-1"
                    >
                      <span className="relative w-6 h-6 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0">
                        <EndpointGlyph icon={ep.icon} index={realIdx} className="w-3 h-3" />
                        {dot && (
                          <span className={`absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ring-1 ring-white dark:ring-slate-900 ${dot}`} />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                          {ep.label || `备用 ${realIdx + 1}`}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {ep.note || safeHostname(ep.url)}
                        </div>
                      </div>
                    </a>
                    {canSetDefault && onSetDefault && linkId && linkId > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setOverflowOpen(false);
                          onSetDefault(linkId);
                        }}
                        className="shrink-0 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-[10px] font-semibold cursor-pointer"
                      >
                        默认
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export interface EndpointEditorItem extends BookmarkEndpointInput {
  health_status?: EndpointHealthStatus;
  health_code?: number | null;
  health_error?: string | null;
  latency_ms?: number | null;
}

export interface EndpointEditorListProps {
  links: EndpointEditorItem[];
  onChange: (next: EndpointEditorItem[]) => void;
  showSkipHealth?: boolean;
  onAutoFetchDefault?: () => void;
  fetchingMeta?: boolean;
  probingLinkId?: number | null;
  onProbeSingleLink?: (linkId: number) => void;
  maxCount?: number;
}

export const EndpointEditorList: React.FC<EndpointEditorListProps> = ({
  links,
  onChange,
  showSkipHealth = true,
  onAutoFetchDefault,
  fetchingMeta = false,
  probingLinkId = null,
  onProbeSingleLink,
  maxCount = 12,
}) => {
  const safeLinks: EndpointEditorItem[] =
    links.length > 0
      ? links
      : [{ url: '', label: '主入口', note: '', icon: 'number', is_default: true, skip_health_check: false }];

  const updateRow = (idx: number, patch: Partial<EndpointEditorItem>) => {
    const next = safeLinks.map((row, i) => (i === idx ? { ...row, ...patch } : row));
    onChange(next);
  };

  const setDefaultRow = (idx: number) => {
    const next = safeLinks.map((row, i) => ({ ...row, is_default: i === idx }));
    onChange(next);
  };

  const addRow = () => {
    if (safeLinks.length >= maxCount) return;
    onChange([
      ...safeLinks,
      {
        url: '',
        label: `备用 ${safeLinks.length}`,
        note: '',
        icon: 'number',
        is_default: false,
        skip_health_check: false,
      },
    ]);
  };

  const removeRow = (idx: number) => {
    if (safeLinks.length <= 1) return;
    const removedWasDefault = safeLinks[idx]?.is_default;
    const next = safeLinks.filter((_, i) => i !== idx);
    if (removedWasDefault && next.length > 0) {
      next[0] = { ...next[0], is_default: true };
    }
    onChange(next);
  };

  return (
    <div className="space-y-2.5" data-testid="endpoint-editor-list">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
          连接地址与备注 *
          <span className="ml-1.5 font-normal text-slate-400">
            （默认地址为主入口，其余以小图标显示）
          </span>
        </label>
        <span className="text-[11px] font-mono text-slate-400 tabular-nums">
          {safeLinks.length}/{maxCount}
        </span>
      </div>

      <div className="space-y-2 max-h-[280px] overflow-y-auto pr-0.5">
        {safeLinks.map((row, idx) => {
          const nonDefaultIdx = safeLinks
            .slice(0, idx)
            .filter((item) => !item.is_default).length;
          const isProbing = Boolean(row.id && probingLinkId === row.id);

          return (
            <div
              key={row.id ?? `row-${idx}`}
              data-testid={`endpoint-editor-row-${idx}`}
              className={`rounded-xl border p-2.5 space-y-2 transition-colors ${
                row.is_default
                  ? 'border-blue-300 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/25'
                  : 'border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-950/60'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDefaultRow(idx)}
                    data-testid={`endpoint-default-toggle-${idx}`}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                      row.is_default
                        ? 'bg-blue-600 text-white'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400'
                    }`}
                  >
                    {row.is_default ? <Check className="w-3 h-3" /> : <Star className="w-3 h-3" />}
                    {row.is_default ? '默认入口' : '设为默认'}
                  </button>

                  {!row.is_default && (
                    <div className="inline-flex items-center gap-1.5">
                      <span className="w-6 h-6 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center shrink-0">
                        <EndpointGlyph icon={row.icon || 'number'} index={nonDefaultIdx} className="w-3.5 h-3.5" />
                      </span>
                      <select
                        value={row.icon || 'number'}
                        onChange={(e) => updateRow(idx, { icon: e.target.value as EndpointIconKey })}
                        aria-label={`线路 ${idx + 1} 图标`}
                        className="px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-500"
                      >
                        {ENDPOINT_ICON_OPTIONS.map((opt) => (
                          <option key={opt.key} value={opt.key}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {row.health_status === 'ok' && (
                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-1.5 py-0.5 rounded">
                      可用{row.latency_ms != null ? ` ${row.latency_ms}ms` : ''}
                    </span>
                  )}
                  {row.health_status === 'unreachable' && (
                    <span className="text-[10px] font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-1.5 py-0.5 rounded">
                      不可达
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  {onProbeSingleLink && row.id && row.id > 0 && (
                    <button
                      type="button"
                      disabled={isProbing}
                      onClick={() => onProbeSingleLink(row.id!)}
                      title="单独检测该连接"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 text-[11px] text-slate-600 dark:text-slate-300 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {isProbing ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Activity className="w-3 h-3" />
                      )}
                      检测
                    </button>
                  )}

                  {safeLinks.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeRow(idx)}
                      title="删除此连接"
                      className="p-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="url"
                  required={row.is_default || idx === 0}
                  value={row.url}
                  onChange={(e) => updateRow(idx, { url: e.target.value })}
                  placeholder={row.is_default ? 'https://example.com' : 'https://mirror.example.com'}
                  data-testid={`endpoint-url-input-${idx}`}
                  className="flex-1 min-w-0 px-3 py-1.5 text-[13px] font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
                {row.is_default && onAutoFetchDefault && (
                  <button
                    type="button"
                    disabled={fetchingMeta || !row.url.trim()}
                    onClick={onAutoFetchDefault}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {fetchingMeta ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    )}
                    自动抓取
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="text"
                  maxLength={32}
                  value={row.label || ''}
                  onChange={(e) => updateRow(idx, { label: e.target.value })}
                  placeholder="名称（如 内网 / 公网 / 备用）"
                  data-testid={`endpoint-label-input-${idx}`}
                  className="sm:col-span-4 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
                <input
                  type="text"
                  maxLength={120}
                  value={row.note || ''}
                  onChange={(e) => updateRow(idx, { note: e.target.value })}
                  placeholder="备注信息（如 需连公司 VPN / 只读镜像）"
                  data-testid={`endpoint-note-input-${idx}`}
                  className="sm:col-span-8 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>

              {showSkipHealth && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(row.skip_health_check)}
                    onChange={(e) => updateRow(idx, { skip_health_check: e.target.checked })}
                    className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-500"
                  />
                  跳过健康检测（内网 / 需 VPN 专用线路，避免误报异常）
                </label>
              )}
            </div>
          );
        })}
      </div>

      {safeLinks.length < maxCount && (
        <button
          type="button"
          onClick={addRow}
          data-testid="add-endpoint-btn"
          className="w-full py-2 px-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-400 dark:hover:border-blue-500 hover:bg-blue-50/40 dark:hover:bg-blue-950/30 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-300 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          添加备用连接地址
        </button>
      )}
    </div>
  );
};
