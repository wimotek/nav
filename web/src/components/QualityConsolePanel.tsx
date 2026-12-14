import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  Code2,
  Copy,
  Loader2,
  Pin,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
  Unlock,
  UserCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { getRatingSourceFullLabel } from '../lib/qualitySort';
import type { QualityOverviewResponse, ResolvedBookmark } from '../types/nav';
import { useToast } from './ToastProvider';

interface QualityConsolePanelProps {
  onRefreshNav: () => Promise<void>;
}

type QualitySubTab = 'workspace' | 'docs';
type GovernanceFilter = 'all' | 'manual' | 'ai' | 'auto' | 'unrated' | 'pinned';

const AI_OPS_PROMPT = `你是企业导航系统 nav 的内容质量运营专员，负责通过 MCP 接口评估与整理公共导航（user_id=0）。
一、核心铁律（不可违背）：
1. 人工精修优先于机器评分，机器/AI 评分永不覆盖 rating_source="manual" 的条目，也不覆盖 pin_source="manual" 的置顶决定。
2. 先调用 get_quality_summary 了解整体覆盖率，再调用 list_site_bookmarks(unrated_only=true) 获取待评分队列。
3. 使用 batch_rate_site_bookmarks 或 rate_site_bookmark 写入 1-5★ 评分与简短中文评价依据（<= 60 字）。若返回 skipped_manual_count > 0 属于正常保护，不得尝试绕过。

二、统一星级评价标尺：
- 5★：核心基础设施、高频刚需工具、信息完整且 HTTPS 健康可达。
- 4★：团队常用优质资源，描述清晰、维护活跃。
- 3★：标准可用工具或参考文档，特定场景使用。
- 2★：描述缺失、长期低频或存在明显替代品，建议管理员复核。
- 1★：健康探测不可达（unreachable）、已过期或无效链接。`;

function getHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function QualityConsolePanel({ onRefreshNav }: QualityConsolePanelProps) {
  const toast = useToast();
  const [subTab, setSubTab] = useState<QualitySubTab>('workspace');
  const [data, setData] = useState<QualityOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<GovernanceFilter>('all');
  const [search, setSearch] = useState('');
  const [runningAuto, setRunningAuto] = useState(false);
  const [runningAi, setRunningAi] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<QualityOverviewResponse>('/api/admin/quality/overview');
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载内容质量总览失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const groupNameMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const g of data?.groups ?? []) {
      map.set(g.id, g.effective_name);
    }
    return map;
  }, [data]);

  const filteredBookmarks = useMemo(() => {
    const list = data?.bookmarks ?? [];
    const q = search.trim().toLowerCase();
    return list.filter((bm) => {
      if (filter === 'manual' && bm.rating_source !== 'manual') return false;
      if (filter === 'ai' && bm.rating_source !== 'ai') return false;
      if (filter === 'auto' && bm.rating_source !== 'auto') return false;
      if (filter === 'unrated' && bm.rating > 0 && bm.rating_source !== 'none') return false;
      if (filter === 'pinned' && !bm.is_pinned) return false;
      if (q) {
        return (
          bm.title.toLowerCase().includes(q) ||
          bm.url.toLowerCase().includes(q) ||
          (bm.rating_note || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, filter, search]);

  const handleManualRate = async (bm: ResolvedBookmark, rating: number, note?: string) => {
    setBusyId(bm.id);
    try {
      await apiRequest(`/api/bookmarks/${bm.id}/rating`, {
        method: 'PUT',
        body: {
          rating,
          note: note !== undefined ? note : bm.rating_note,
          channel: 'manual',
        },
      });
      toast.success(`已人工精修「${bm.title}」为 ${rating}★（已锁定，机器评分永不覆盖）`);
      setEditingNoteId(null);
      await Promise.all([loadOverview(), onRefreshNav()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存评分失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleUnlockManual = async (bm: ResolvedBookmark) => {
    setBusyId(bm.id);
    try {
      await apiRequest(`/api/bookmarks/${bm.id}/rating/lock`, { method: 'DELETE' });
      toast.success(`已解除「${bm.title}」的人工评分锁定，后续允许规则或 AI 重新评分`);
      await Promise.all([loadOverview(), onRefreshNav()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解除锁定失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (bm: ResolvedBookmark) => {
    setBusyId(bm.id);
    try {
      const next = !bm.is_pinned;
      await apiRequest(`/api/bookmarks/${bm.id}/pin`, {
        method: 'PUT',
        body: { is_pinned: next, channel: 'manual' },
      });
      toast.success(next ? `已人工置顶「${bm.title}」` : `已取消置顶「${bm.title}」（已记录人工决策）`);
      await Promise.all([loadOverview(), onRefreshNav()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换置顶失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunAutoScore = async () => {
    setRunningAuto(true);
    try {
      const res = await apiRequest<{
        evaluated: number;
        updated: number;
        skippedManual: number;
      }>('/api/admin/quality/auto-score', { method: 'POST' });
      toast.success(
        `规则自动评分完成：更新 ${res.updated} 条，严格保护跳过 ${res.skippedManual} 条人工精修条目`,
      );
      await Promise.all([loadOverview(), onRefreshNav()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '自动评分失败');
    } finally {
      setRunningAuto(false);
    }
  };

  const handleRunAiScore = async () => {
    setRunningAi(true);
    try {
      const res = await apiRequest<{
        evaluated: number;
        updated: number;
        skippedManual: number;
        model?: string;
      }>('/api/admin/quality/ai-score', { method: 'POST' });
      toast.success(
        `AI 智能评估完成 (${res.model || 'Gemini'})：更新 ${res.updated} 条，保护跳过 ${res.skippedManual} 条人工精修条目`,
      );
      await Promise.all([loadOverview(), onRefreshNav()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 评估失败');
    } finally {
      setRunningAi(false);
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success(`已复制 ${label}`),
      () => toast.error('复制失败，请手动复制'),
    );
  };

  const summary = data?.summary;
  const coveragePct = summary && summary.total > 0 ? Math.round((summary.rated_count / summary.total) * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Header & Sub-tab Bar */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-slate-900 dark:text-white">
              内容质量评价系统（Rating & Pin）
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl leading-relaxed">
              评分（rating）与置顶（pin）是 nav 的内容质量层：让导航“越用越有序”——新装即有合理的默认排序，人工精修优先于机器评分，机器评分永不动人工的值。
            </p>
          </div>
          <div
            role="tablist"
            aria-label="内容质量子视图"
            className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 shrink-0 self-start"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'workspace'}
              onClick={() => setSubTab('workspace')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                subTab === 'workspace'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              质量治理工作台
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'docs'}
              onClick={() => setSubTab('docs')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                subTab === 'docs'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              规则与开发者契约
            </button>
          </div>
        </div>
      </section>

      {/* SUB-TAB 1: QUALITY GOVERNANCE WORKSPACE */}
      {subTab === 'workspace' && (
        <>
          {/* 4-column KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">全站均分 / 评分覆盖</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1 flex items-baseline gap-1.5">
                <span>{summary ? summary.avg_rating.toFixed(2) : '—'}</span>
                <span className="text-xs font-normal text-amber-500">★</span>
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {summary ? `${summary.rated_count}/${summary.total} 已评 (${coveragePct}%)` : '加载中…'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">人工精修锁定</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-blue-600 dark:text-blue-400 mt-1">
                {summary ? summary.manual_count : '—'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                机器与 AI 评分永不覆盖
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">机器评分 / 待评估</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                {summary ? summary.ai_count + summary.auto_count : '—'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {summary
                  ? `AI ${summary.ai_count} · 规则 ${summary.auto_count} · 未评 ${summary.unrated_count}`
                  : '—'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">置顶推荐条目</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-1">
                {summary ? summary.pinned_count : '—'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {summary ? `其中人工置顶锁定 ${summary.manual_pinned_count} 条` : '—'}
              </p>
            </div>
          </div>

          {/* Rating Distribution + Batch Triggers */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              {/* Distribution mini bars */}
              <div className="flex-1 grid grid-cols-3 sm:grid-cols-6 gap-3">
                {([5, 4, 3, 2, 1, 0] as const).map((star) => {
                  const count = summary?.distribution[star] ?? 0;
                  const pct = summary && summary.total > 0 ? Math.round((count / summary.total) * 100) : 0;
                  return (
                    <div key={star} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          {star > 0 ? `${star}★` : '未评'}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500">{count}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            star >= 4
                              ? 'bg-amber-400'
                              : star >= 2
                                ? 'bg-blue-500'
                                : star === 1
                                  ? 'bg-red-500'
                                  : 'bg-slate-400'
                          }`}
                          style={{ width: `${Math.max(count > 0 ? 12 : 0, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Batch Scoring Controls */}
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={runningAuto || loading}
                  onClick={handleRunAutoScore}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors"
                >
                  {runningAuto ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  运行规则自动评分（保护人工）
                </button>
                <button
                  type="button"
                  disabled={runningAi || loading}
                  onClick={handleRunAiScore}
                  title={
                    data?.ai_configured
                      ? '调用 Gemini 模型评估所有非人工锁定条目'
                      : '需服务端配置 GEMINI_API_KEY 后可执行 AI 智能评估'
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 transition-colors"
                >
                  {runningAi ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  AI 智能评估（保护人工）
                </button>
              </div>
            </div>
          </section>

          {/* Governance Table */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div role="group" aria-label="来源筛选" className="flex items-center flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: '全部条目' },
                    { id: 'manual', label: '人工精修' },
                    { id: 'ai', label: 'AI 评估' },
                    { id: 'auto', label: '规则自动' },
                    { id: 'unrated', label: '未评分' },
                    { id: 'pinned', label: '已置顶' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      filter === item.id
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选标题、域名或评价依据…"
                aria-label="筛选质量治理条目"
                className="ergo-input px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            {loading ? (
              <div className="py-10 text-center text-xs text-slate-500">正在加载公共导航评价列表…</div>
            ) : filteredBookmarks.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">当前筛选条件下暂无条目。</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-4 font-medium">公共导航条目</th>
                      <th className="py-2.5 pr-4 font-medium">健康 / 点击</th>
                      <th className="py-2.5 pr-4 font-medium">星级评分（点击即人工精修）</th>
                      <th className="py-2.5 pr-4 font-medium">评分来源</th>
                      <th className="py-2.5 pr-4 font-medium">置顶</th>
                      <th className="py-2.5 text-right font-medium">治理操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredBookmarks.map((bm) => {
                      const isBusy = busyId === bm.id;
                      const groupLabels = bm.group_ids
                        .map((id) => groupNameMap.get(id))
                        .filter(Boolean)
                        .join(' / ');
                      return (
                        <tr key={bm.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                          <td className="py-3 pr-4 max-w-[260px]">
                            <div className="flex items-start gap-2.5">
                              <img
                                src={bm.icon_url}
                                alt={bm.title}
                                referrerPolicy="no-referrer"
                                className="w-6 h-6 rounded mt-0.5 shrink-0 bg-slate-100 dark:bg-slate-800"
                              />
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {bm.title}
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  {getHost(bm.url)}
                                  {groupLabels ? ` · ${groupLabels}` : ''}
                                </p>
                                {editingNoteId === bm.id ? (
                                  <div className="mt-1.5 flex items-center gap-1">
                                    <input
                                      type="text"
                                      value={noteDraft}
                                      onChange={(e) => setNoteDraft(e.target.value)}
                                      placeholder="输入人工评价依据…"
                                      aria-label={`编辑 ${bm.title} 评价依据`}
                                      className="w-44 px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                                    />
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleManualRate(bm, bm.rating > 0 ? bm.rating : 3, noteDraft)}
                                      aria-label={`保存 ${bm.title} 评价依据`}
                                      className="p-1 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingNoteId(null)}
                                      aria-label="取消编辑依据"
                                      className="p-1 text-slate-400 hover:text-slate-600 rounded"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ) : (
                                  bm.rating_note && (
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">
                                      依据：{bm.rating_note}
                                    </p>
                                  )
                                )}
                              </div>
                            </div>
                          </td>

                          <td className="py-3 pr-4 whitespace-nowrap font-mono tabular-nums">
                            {bm.health_status === 'unreachable' ? (
                              <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                                <AlertTriangle className="w-3 h-3" />
                                不可达
                              </span>
                            ) : bm.health_status === 'degraded' ? (
                              <span
                                title={bm.health_error || '部分线路不可达'}
                                className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium"
                              >
                                <AlertTriangle className="w-3 h-3" />
                                部分异常
                              </span>
                            ) : (
                              <span className="text-emerald-700 dark:text-emerald-400">正常</span>
                            )}
                            {(bm.links?.length ?? 0) > 1 && (
                              <span className="ml-1.5 text-[10px] text-slate-400">({bm.links?.length}线)</span>
                            )}
                            <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-slate-500">{bm.click_count}</span>
                          </td>

                          <td className="py-3 pr-4 whitespace-nowrap">
                            <div className="inline-flex items-center gap-0.5">
                              {[1, 2, 3, 4, 5].map((star) => (
                                <button
                                  key={star}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleManualRate(bm, star)}
                                  aria-label={`为 ${bm.title} 评 ${star} 星`}
                                  title={`人工精修评为 ${star}★`}
                                  className="p-0.5 rounded hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors"
                                >
                                  <Star
                                    className={`w-3.5 h-3.5 ${
                                      star <= bm.rating
                                        ? 'fill-amber-400 text-amber-500'
                                        : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
                                    }`}
                                  />
                                </button>
                              ))}
                              <span className="ml-1.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                {bm.rating > 0 ? `${bm.rating}★` : '—'}
                              </span>
                            </div>
                          </td>

                          <td className="py-3 pr-4 whitespace-nowrap">
                            {bm.rating_source === 'manual' ? (
                              <span className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400">
                                <ShieldCheck className="w-3.5 h-3.5" />
                                人工精修锁定
                              </span>
                            ) : bm.rating_source === 'ai' ? (
                              <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                                <Sparkles className="w-3 h-3" />
                                AI 评估
                              </span>
                            ) : bm.rating_source === 'auto' ? (
                              <span className="text-slate-600 dark:text-slate-400">规则自动</span>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500">
                                {getRatingSourceFullLabel(bm.rating_source)}
                              </span>
                            )}
                            {bm.rated_by && (
                              <p className="text-[11px] font-mono text-slate-400 mt-0.5">by {bm.rated_by}</p>
                            )}
                          </td>

                          <td className="py-3 pr-4 whitespace-nowrap">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTogglePin(bm)}
                              aria-label={`${bm.is_pinned ? '取消置顶' : '置顶'} ${bm.title}`}
                              className={`inline-flex items-center gap-1 font-medium transition-colors ${
                                bm.is_pinned
                                  ? 'text-amber-600 dark:text-amber-400 hover:underline'
                                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                              }`}
                            >
                              <Pin className="w-3.5 h-3.5" />
                              {bm.is_pinned
                                ? bm.pin_source === 'manual'
                                  ? '人工置顶'
                                  : '已置顶'
                                : '未置顶'}
                            </button>
                          </td>

                          <td className="py-3 text-right whitespace-nowrap space-x-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(bm.id);
                                setNoteDraft(bm.rating_note || '');
                              }}
                              className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                            >
                              写依据
                            </button>
                            {bm.rating_source === 'manual' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleUnlockManual(bm)}
                                aria-label={`解除 ${bm.title} 的人工评分锁定`}
                                className="inline-flex items-center gap-1 text-slate-500 hover:text-amber-700 dark:text-slate-400 dark:hover:text-amber-400 hover:underline font-medium"
                              >
                                <Unlock className="w-3 h-3" />
                                解除锁定
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {/* SUB-TAB 2: THREE-AUDIENCE RULES & DEVELOPER CONTRACT */}
      {subTab === 'docs' && (
        <div className="space-y-6">
          {/* Audience 1: Site Admin */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                一、站点管理员指南：默认排序与人工精修保护
              </h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900 dark:text-slate-100">默认质量排序（新装即有序）</h3>
                <ol className="list-decimal pl-4 space-y-1">
                  <li>
                    <strong className="text-slate-800 dark:text-slate-100">置顶优先</strong>：
                    <code className="font-mono">is_pinned DESC</code>，同置顶时人工置顶优于机器置顶。
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-100">评分优先</strong>：
                    <code className="font-mono">rating DESC</code>（5★ → 1★ → 0 未评）。
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-100">人工优先于机器</strong>：同星级时{' '}
                    <code className="font-mono">manual &gt; ai &gt; auto &gt; none</code>。
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-100">稳定兜底</strong>：依次按手动拖拽序{' '}
                    <code className="font-mono">sort_order ASC</code> → 访问热度{' '}
                    <code className="font-mono">click_count DESC</code> → <code className="font-mono">id ASC</code>。
                  </li>
                </ol>
              </div>
              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900 dark:text-slate-100">人工锁定与显式解锁</h3>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    管理员在卡片、编辑弹窗或质量工作台点击星级后，该条目自动标记为{' '}
                    <code className="font-mono">rating_source = &quot;manual&quot;</code>。
                  </li>
                  <li>
                    定时任务 <code className="font-mono">quality_auto_rate</code>、批量规则评分、Gemini AI 评估以及外部 MCP Agent 均会严格跳过人工锁定条目，永不覆盖人工值。
                  </li>
                  <li>
                    若某条目不再需要人工维护，可点击「解除锁定」（<code className="font-mono">DELETE /api/bookmarks/:id/rating/lock</code>）将其重新交回自动/AI 通道。
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* Audience 2: AI Content Ops */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Bot className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  二、接入 AI 做内容运营：MCP 评价工具与标尺
                </h2>
              </div>
              <button
                type="button"
                onClick={() => copyText(AI_OPS_PROMPT, 'AI 内容运营 System Prompt')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Copy className="w-3.5 h-3.5" />
                复制 AI 运营提示词
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-4 font-medium">MCP Tool 名称</th>
                    <th className="py-2 pr-4 font-medium">通道来源</th>
                    <th className="py-2 font-medium">用途与人工保护契约</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-slate-600 dark:text-slate-300">
                  <tr>
                    <td className="py-2 pr-4 font-mono text-blue-700 dark:text-blue-400">get_quality_summary</td>
                    <td className="py-2 pr-4 font-mono">read</td>
                    <td className="py-2">返回全站评分分布、均分、人工锁定数与待评队列数量。</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4 font-mono text-blue-700 dark:text-blue-400">list_site_bookmarks</td>
                    <td className="py-2 pr-4 font-mono">read</td>
                    <td className="py-2">支持按 min_rating、rating_source、unrated_only 筛选公共导航。</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4 font-mono text-blue-700 dark:text-blue-400">rate_site_bookmark</td>
                    <td className="py-2 pr-4 font-mono">ai</td>
                    <td className="py-2">写入 1–5★ 与评价依据；遇到 manual 锁定返回 skipped=true 且不覆盖。</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4 font-mono text-blue-700 dark:text-blue-400">batch_rate_site_bookmarks</td>
                    <td className="py-2 pr-4 font-mono">ai</td>
                    <td className="py-2">批量评分，自动统计 updated_count 与 skipped_manual_count。</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4 font-mono text-blue-700 dark:text-blue-400">pin_site_bookmark</td>
                    <td className="py-2 pr-4 font-mono">ai</td>
                    <td className="py-2">AI 建议置顶/取消置顶；遇到 pin_source=&quot;manual&quot; 严格跳过。</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono whitespace-pre-wrap leading-relaxed">
              {AI_OPS_PROMPT}
            </pre>
          </section>

          {/* Audience 3: Maintainers / Developers */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                三、维护本项目的开发者：数据契约、REST 接口与不变量
              </h2>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs text-slate-600 dark:text-slate-300">
              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-slate-400" />
                  核心数据字段（bookmarks 表）
                </h3>
                <ul className="space-y-1 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800">
                  <li>rating INTEGER DEFAULT 0              -- 0 未评, 1..5 星</li>
                  <li>rating_source TEXT DEFAULT &apos;none&apos;     -- none | auto | ai | manual</li>
                  <li>rating_note TEXT DEFAULT &apos;&apos;           -- 评分依据说明</li>
                  <li>rated_at TEXT / rated_by TEXT         -- 评分时间与操作来源</li>
                  <li>is_pinned INTEGER DEFAULT 0           -- 0 否, 1 是</li>
                  <li>pin_source TEXT DEFAULT &apos;none&apos;        -- none | auto | ai | manual</li>
                </ul>
                <p className="leading-relaxed">
                  软链接（<code className="font-mono">source_id IS NOT NULL</code>）在本地{' '}
                  <code className="font-mono">rating_source = &apos;none&apos;</code> 时实时继承源书签评分；仅修改评分或置顶不触发 Copy-on-Write 解绑，源条目删除时自动物化继承的评分。
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900 dark:text-slate-100">REST API 与防覆盖错误码</h3>
                <ul className="space-y-1 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800">
                  <li>PUT    /api/bookmarks/:id/rating       -- 409 manual_rating_protected</li>
                  <li>DELETE /api/bookmarks/:id/rating/lock  -- 显式解除人工锁定</li>
                  <li>PUT    /api/bookmarks/:id/pin          -- 409 manual_pin_protected</li>
                  <li>GET    /api/admin/quality/overview     -- 指标与治理队列</li>
                  <li>POST   /api/admin/quality/auto-score   -- 规则自动评分（跳过 manual）</li>
                  <li>POST   /api/admin/quality/ai-score     -- Gemini AI 评分（跳过 manual）</li>
                </ul>
                <p className="leading-relaxed">
                  所有不变量与排序比较集中在纯函数模块 <code className="font-mono">server/ratingRules.ts</code>，并由{' '}
                  <code className="font-mono">server/rating.test.ts</code> 单元测试守护。
                </p>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
