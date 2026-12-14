import React, { useState } from 'react';
import { Download, FileUp, Upload } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { PublicUser, ResolvedGroup, ScopeType } from '../types/nav';
import { useToast } from './ToastProvider';

interface ImportExportViewProps {
  user: PublicUser | null;
  siteGroups: ResolvedGroup[];
  mineGroups: ResolvedGroup[];
  onRefresh: () => Promise<void>;
  onRequireAuth: () => void;
}

const SAMPLE_NETSCAPE_HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
  <DT><H3>研发参考</H3>
  <DL><p>
    <DT><A HREF="https://go.dev/doc/">Go Official Documentation</A>
    <DT><A HREF="https://react.dev/">React Documentation</A>
  </DL><p>
</DL><p>`;

const SAMPLE_MULTI_LINK_JSON = JSON.stringify(
  [
    {
      title: '容器镜像仓库 Harbor',
      description: '支持公网主入口与内网高速同步镜像',
      groups: ['研发参考'],
      links: [
        { url: 'https://registry.example.com', label: '公网', note: '外网与 CI 默认入口', icon: 'globe', is_default: true },
        { url: 'https://harbor.internal.example.com', label: '内网', note: '办公室直连，不走流量', icon: 'home', skip_health_check: true },
        { url: 'https://registry-dr.example.com', label: '灾备', note: '只读灾备节点', icon: 'number' },
      ],
    },
  ],
  null,
  2,
);

export function ImportExportView({
  user,
  siteGroups,
  mineGroups,
  onRefresh,
  onRequireAuth,
}: ImportExportViewProps) {
  const toast = useToast();
  const isAdmin = user?.role === 'owner' || user?.role === 'admin';

  // Import state
  const [importScope, setImportScope] = useState<ScopeType>('mine');
  const [importFormat, setImportFormat] = useState<'html' | 'json'>('html');
  const [importPublic, setImportPublic] = useState(true);
  const [importContent, setImportContent] = useState('');
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);

  // Filtered export state
  const [exportScope, setExportScope] = useState<ScopeType>('mine');
  const [exportGroupId, setExportGroupId] = useState('');
  const [exportVisibility, setExportVisibility] = useState<'all' | 'public' | 'private'>('all');
  const [exportHealth, setExportHealth] = useState<'all' | 'ok' | 'degraded' | 'unreachable'>('all');
  const [exportFormat, setExportFormat] = useState<'html' | 'json' | 'csv'>('html');

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.json')) {
      setImportFormat('json');
    } else {
      setImportFormat('html');
    }
    const reader = new FileReader();
    reader.onload = () => {
      setImportContent(String(reader.result || ''));
      toast.info(`已载入文件：${file.name}`);
    };
    reader.readAsText(file);
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    setImportErr(null);
    if (!importContent.trim()) {
      setImportErr('请先上传浏览器书签文件，或粘贴 HTML / JSON 内容。');
      return;
    }
    setImporting(true);
    try {
      const res = await apiRequest<{ imported: number; skipped: number }>('/api/import', {
        method: 'POST',
        body: {
          scope: importScope,
          format: importFormat,
          is_public: importPublic,
          content: importContent,
        },
      });
      toast.success(`导入完成：成功 ${res.imported} 条，跳过 ${res.skipped} 条`);
      setImportContent('');
      await onRefresh();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadExport = () => {
    if (!user) {
      onRequireAuth();
      return;
    }
    const params = new URLSearchParams({
      scope: exportScope,
      visibility: exportVisibility,
      health: exportHealth,
      format: exportFormat,
    });
    if (exportGroupId) params.set('group_id', exportGroupId);
    const url = `/api/export?${params.toString()}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `nav-export-${exportScope}.${exportFormat}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast.success(`已按筛选条件触发 ${exportFormat.toUpperCase()} 导出`);
  };

  const exportGroups = exportScope === 'site' ? siteGroups : mineGroups;

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">书签导入与筛选导出</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          兼容 Chrome / Edge / Firefox / Safari 导出的 Netscape HTML（完整保留多线路 <code className="font-mono text-xs">DATA-NAV-LINKS</code> 元数据）及结构化 JSON，支持多维度条件过滤导出。
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Import Card */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">从浏览器导入</h2>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setImportFormat('html');
                  setImportContent(SAMPLE_NETSCAPE_HTML);
                  toast.info('已填入标准 Chrome/Firefox Netscape HTML 示例');
                }}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                HTML 示例
              </button>
              <button
                type="button"
                data-testid="fill-multilink-json-btn"
                onClick={() => {
                  setImportFormat('json');
                  setImportContent(SAMPLE_MULTI_LINK_JSON);
                  toast.info('已填入多线路结构化 JSON 示例');
                }}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                多线路 JSON 示例
              </button>
            </div>
          </div>

          <form onSubmit={handleImport} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="imp-scope" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                导入目标空间
              </label>
              <select
                id="imp-scope"
                value={importScope}
                onChange={(e) => setImportScope(e.target.value as ScopeType)}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="mine">我的个人收藏</option>
                {isAdmin && <option value="site">企业公共导航 (user_id=0)</option>}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="imp-format" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                文件格式
              </label>
              <select
                id="imp-format"
                value={importFormat}
                onChange={(e) => setImportFormat(e.target.value as 'html' | 'json')}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="html">浏览器标准书签 HTML (NETSCAPE-Bookmark-file-1)</option>
                <option value="json">nav JSON 数组</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="imp-file" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                选择本地文件
              </label>
              <label className="ergo-input flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 cursor-pointer hover:border-blue-500">
                <FileUp className="w-4 h-4 text-slate-400 shrink-0" />
                <span>选择 .html 或 .json 书签导出文件</span>
                <input id="imp-file" type="file" accept=".html,.htm,.json" onChange={handleFileChange} className="sr-only" />
              </label>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="imp-content" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                或直接粘贴书签源码
              </label>
              <textarea
                id="imp-content"
                rows={5}
                value={importContent}
                onChange={(e) => setImportContent(e.target.value)}
                placeholder="粘贴浏览器导出的 bookmarks.html 或 JSON…"
                className="ergo-input block px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={importPublic}
                onChange={(e) => setImportPublic(e.target.checked)}
              />
              导入的条目默认设为公开（允许 /:username 公开访问）
            </label>

            {importErr && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {importErr}
              </p>
            )}

            <div>
              <button
                type="submit"
                disabled={importing}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
              >
                <Upload className="w-3.5 h-3.5" />
                {importing ? '正在解析并导入…' : '执行导入'}
              </button>
            </div>
          </form>
        </section>

        {/* Filtered Export Card */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-blue-600" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">筛选并导出记录</h2>
          </div>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="exp-scope" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                数据空间
              </label>
              <select
                id="exp-scope"
                value={exportScope}
                onChange={(e) => {
                  setExportScope(e.target.value as ScopeType);
                  setExportGroupId('');
                }}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="mine">我的个人收藏</option>
                <option value="site">企业公共导航</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="exp-group" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                按分组筛选
              </label>
              <select
                id="exp-group"
                value={exportGroupId}
                onChange={(e) => setExportGroupId(e.target.value)}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="">全部分组</option>
                {exportGroups
                  .filter((g) => !g.is_virtual)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.effective_name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="exp-vis" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                可见性筛选
              </label>
              <select
                id="exp-vis"
                value={exportVisibility}
                onChange={(e) => setExportVisibility(e.target.value as 'all' | 'public' | 'private')}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="all">全部（公开 + 私有）</option>
                <option value="public">仅公开条目</option>
                <option value="private">仅私有条目</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="exp-health" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                连通性健康状态筛选
              </label>
              <select
                id="exp-health"
                value={exportHealth}
                onChange={(e) => setExportHealth(e.target.value as 'all' | 'ok' | 'degraded' | 'unreachable')}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="all">全部状态</option>
                <option value="ok">仅正常可达链接</option>
                <option value="degraded">仅部分异常链接（多线路部分不可达）</option>
                <option value="unreachable">仅全部不可达失效链接（便于排查清理）</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="exp-fmt" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                导出格式
              </label>
              <select
                id="exp-fmt"
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as 'html' | 'json' | 'csv')}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="html">浏览器通用书签 HTML</option>
                <option value="json">结构化 JSON</option>
                <option value="csv">表格 CSV（含点击与健康状态）</option>
              </select>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={handleDownloadExport}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90"
              >
                <Download className="w-3.5 h-3.5" />
                下载筛选导出文件
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
