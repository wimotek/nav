import React, { useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Code2,
  Copy,
  Globe,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';

interface IconSvgEditorProps {
  iconUrl: string;
  iconSvg: string;
  onChangeIconUrl: (nextUrl: string) => void;
  onChangeIconSvg: (nextSvg: string) => void;
  onAutoFetch?: () => void;
  fetching?: boolean;
  /** Context used to show exact MCP tool call snippet for AI SVG icon management */
  mcpContext?: {
    targetType: 'site_bookmark' | 'my_bookmark' | 'desktop_card';
    targetId?: number | null;
    title?: string;
  };
}

const PRESET_SVG_ICONS: Array<{ id: string; label: string; svg: string }> = [
  {
    id: 'terminal',
    label: '终端',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#0f172a"/><path d="M18 22l12 10-12 10" fill="none" stroke="#38bdf8" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><line x1="33" y1="42" x2="46" y2="42" stroke="#94a3b8" stroke-width="5" stroke-linecap="round"/></svg>',
  },
  {
    id: 'cloud',
    label: '云服务',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#2563eb"/><path d="M21 44h23a9 9 0 0 0 1-17.9A13 13 0 0 0 20.5 23 10.5 10.5 0 0 0 21 44z" fill="#ffffff"/></svg>',
  },
  {
    id: 'database',
    label: '数据',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#059669"/><ellipse cx="32" cy="21" rx="15" ry="6" fill="#ecfdf5"/><path d="M17 21v10c0 3.3 6.7 6 15 6s15-2.7 15-6V21" fill="none" stroke="#ecfdf5" stroke-width="4"/><path d="M17 31v11c0 3.3 6.7 6 15 6s15-2.7 15-6V31" fill="none" stroke="#a7f3d0" stroke-width="4"/></svg>',
  },
  {
    id: 'shield',
    label: '安全',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#4f46e5"/><path d="M32 14l16 7v11c0 10.2-6.8 17.5-16 20-9.2-2.5-16-9.8-16-20V21l16-7z" fill="#e0e7ff"/><path d="M25 32l5 5 10-11" fill="none" stroke="#4f46e5" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  },
  {
    id: 'doc',
    label: '文档',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#d97706"/><rect x="18" y="14" width="28" height="36" rx="5" fill="#fffbeb"/><line x1="24" y1="24" x2="40" y2="24" stroke="#d97706" stroke-width="3.5" stroke-linecap="round"/><line x1="24" y1="32" x2="40" y2="32" stroke="#d97706" stroke-width="3.5" stroke-linecap="round"/><line x1="24" y1="40" x2="34" y2="40" stroke="#f59e0b" stroke-width="3.5" stroke-linecap="round"/></svg>',
  },
  {
    id: 'ai',
    label: '智能',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#7c3aed"/><path d="M32 14l4.5 13.5L50 32l-13.5 4.5L32 50l-4.5-13.5L14 32l13.5-4.5z" fill="#f5f3ff"/></svg>',
  },
];

function decodeSvgFromDataUri(uri: string): string {
  if (!/^data:image\/svg\+xml/i.test(uri)) return '';
  const idx = uri.indexOf(',');
  if (idx < 0) return '';
  const header = uri.slice(0, idx).toLowerCase();
  const payload = uri.slice(idx + 1);
  try {
    if (header.includes(';base64')) {
      return atob(payload);
    }
    return decodeURIComponent(payload);
  } catch {
    return '';
  }
}

function makePreviewDataUri(rawSvg: string): { uri: string | null; error: string | null } {
  const clean = rawSvg.trim();
  if (!clean) return { uri: null, error: null };
  if (!/^<svg\b[\s\S]*<\/svg>$/i.test(clean)) {
    return { uri: null, error: '需以 <svg ...> 开头并以 </svg> 结尾' };
  }
  if (/<\s*(script|foreignobject|iframe|object|embed|style)\b/i.test(clean) || /\son[a-z]+\s*=/i.test(clean)) {
    return { uri: null, error: '安全限制：禁止包含 script / style / foreignObject 或 on* 事件' };
  }
  let normalized = clean;
  const openTag = normalized.match(/^<svg\b[^>]*>/i);
  if (openTag && !/\bxmlns\s*=/i.test(openTag[0])) {
    normalized = normalized.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return {
    uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`,
    error: null,
  };
}

export const IconSvgEditor: React.FC<IconSvgEditorProps> = ({
  iconUrl,
  iconSvg,
  onChangeIconUrl,
  onChangeIconSvg,
  onAutoFetch,
  fetching = false,
  mcpContext,
}) => {
  const initialMode: 'url' | 'svg' | 'mcp' = iconSvg.trim() ? 'svg' : 'url';
  const [mode, setMode] = useState<'url' | 'svg' | 'mcp'>(initialMode);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const svgPreview = useMemo(() => makePreviewDataUri(iconSvg), [iconSvg]);
  const previewSrc = svgPreview.uri || iconUrl || '';

  const mcpSnippet = useMemo(() => {
    const toolName =
      mcpContext?.targetType === 'site_bookmark'
        ? 'set_site_bookmark_icon'
        : mcpContext?.targetType === 'desktop_card'
          ? 'set_desktop_card_icon'
          : 'set_my_bookmark_icon';
    const idKey = mcpContext?.targetType === 'desktop_card' ? 'item_id' : 'bookmark_id';
    const idVal = mcpContext?.targetId ?? 1;
    return JSON.stringify(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: {
            [idKey]: idVal,
            icon_svg:
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#2563eb"/><circle cx="32" cy="32" r="14" fill="#fff"/></svg>',
          },
        },
      },
      null,
      2,
    );
  }, [mcpContext?.targetId, mcpContext?.targetType]);

  const handleUploadSvgFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    onChangeIconSvg(text.trim());
    setMode('svg');
  };

  const handleCopyMcp = async () => {
    try {
      await navigator.clipboard.writeText(mcpSnippet);
      setCopiedMcp(true);
      window.setTimeout(() => setCopiedMcp(false), 1800);
    } catch {
      // Clipboard unavailable in some contexts
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center overflow-hidden shrink-0">
            {previewSrc ? (
              <img
                src={previewSrc}
                alt="图标预览"
                data-testid="icon-svg-preview-img"
                referrerPolicy="no-referrer"
                className="w-8 h-8 object-contain rounded-lg"
              />
            ) : (
              <Globe className="w-4 h-4 text-slate-400" />
            )}
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">图标管理（抓取 / SVG / MCP）</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              支持 URL、自定义安全 SVG 或由 AI 通过 MCP 批量提交
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px] font-medium">
          <button
            type="button"
            data-testid="icon-mode-url"
            onClick={() => setMode('url')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors whitespace-nowrap ${
              mode === 'url'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Globe className="w-3 h-3" />
            抓取 / URL
          </button>
          <button
            type="button"
            data-testid="icon-mode-svg"
            onClick={() => {
              if (!iconSvg.trim() && iconUrl.startsWith('data:image/svg+xml')) {
                const decoded = decodeSvgFromDataUri(iconUrl);
                if (decoded) onChangeIconSvg(decoded);
              }
              setMode('svg');
            }}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors whitespace-nowrap ${
              mode === 'svg'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Code2 className="w-3 h-3" />
            自定义 SVG
          </button>
          <button
            type="button"
            data-testid="icon-mode-mcp"
            onClick={() => setMode('mcp')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors whitespace-nowrap ${
              mode === 'mcp'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Bot className="w-3 h-3" />
            AI MCP 接口
          </button>
        </div>
      </div>

      {mode === 'url' && (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input
              type="text"
              data-testid="icon-url-input"
              value={iconUrl}
              onChange={(e) => {
                onChangeIconSvg('');
                onChangeIconUrl(e.target.value);
              }}
              placeholder="https://example.com/favicon.svg（留空自动生成）"
              className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
            />
            {onAutoFetch && (
              <button
                type="button"
                disabled={fetching}
                onClick={onAutoFetch}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
                自动抓取
              </button>
            )}
            {(iconUrl || iconSvg) && (
              <button
                type="button"
                onClick={() => {
                  onChangeIconUrl('');
                  onChangeIconSvg('');
                }}
                title="恢复默认首字母图标"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {mode === 'svg' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {PRESET_SVG_ICONS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onChangeIconSvg(preset.svg)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-blue-500 whitespace-nowrap"
                >
                  <img
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(preset.svg)}`}
                    alt={preset.label}
                    className="w-3.5 h-3.5 rounded-xs"
                  />
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".svg,image/svg+xml"
                onChange={(e) => void handleUploadSvgFile(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
              >
                <Upload className="w-3 h-3" />
                导入 .svg
              </button>
              {iconSvg && (
                <button
                  type="button"
                  onClick={() => onChangeIconSvg('')}
                  className="px-2 py-1 rounded-md text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  清空
                </button>
              )}
            </div>
          </div>

          <textarea
            data-testid="icon-svg-textarea"
            rows={4}
            value={iconSvg}
            onChange={(e) => onChangeIconSvg(e.target.value)}
            placeholder='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">...</svg>'
            className="w-full px-3 py-2 text-[11px] font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 leading-relaxed"
          />

          {svgPreview.error && (
            <p className="text-[11px] text-red-600 dark:text-red-400">{svgPreview.error}</p>
          )}
        </div>
      )}

      {mode === 'mcp' && (
        <div className="space-y-2 text-[11px] text-slate-600 dark:text-slate-300">
          <div className="flex items-center justify-between gap-2">
            <span>
              POST <code className="font-mono text-blue-600 dark:text-blue-400">/api/mcp</code> · 支持{' '}
              <code className="font-mono">list_bookmarks_for_icon_curation</code> /{' '}
              <code className="font-mono">batch_set_bookmark_icons</code>
            </span>
            <button
              type="button"
              onClick={() => void handleCopyMcp()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 whitespace-nowrap shrink-0"
            >
              {copiedMcp ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
              {copiedMcp ? '已复制' : '复制调用示例'}
            </button>
          </div>
          <pre
            data-testid="icon-mcp-snippet"
            className="p-2.5 rounded-lg bg-slate-900 text-slate-100 font-mono text-[10.5px] overflow-x-auto max-h-40 leading-relaxed"
          >
            {mcpSnippet}
          </pre>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            在「控制中心 → API Token & MCP」创建 Bearer Token，AI Agent 即可调用{' '}
            <code className="font-mono">curate_svg_icons</code> 提示词自动巡检并提交安全清洗后的 SVG 图标。
          </p>
        </div>
      )}
    </div>
  );
};
