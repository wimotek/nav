import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  HardDrive,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Star,
  Trash2,
  Unlock,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDropBytes, formatRemainingTime } from '../lib/dropFormat';
import type {
  DropAdminOverview,
  DropGlobalPolicy,
  DropMountDriver,
  DropMountInfo,
  UserTier,
} from '../types/nav';
import { useToast } from './ToastProvider';

interface AdminDropPanelProps {
  onOpenSharePage?: (code: string) => void;
}

const TIER_LABELS: Record<UserTier, string> = {
  free: '免费版',
  pro: '专业版',
  enterprise: '旗舰版',
};

const DRIVER_LABELS: Record<DropMountDriver, string> = {
  local: '本地目录 (Local)',
  s3: '对象存储 (S3 / R2)',
  webdav: 'WebDAV 远端',
};

export const AdminDropPanel: React.FC<AdminDropPanelProps> = ({ onOpenSharePage }) => {
  const toast = useToast();
  const [overview, setOverview] = useState<DropAdminOverview | null>(null);
  const [policyDraft, setPolicyDraft] = useState<DropGlobalPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [runningCleanup, setRunningCleanup] = useState(false);
  const [purgingGuests, setPurgingGuests] = useState(false);
  const [clearingLockouts, setClearingLockouts] = useState(false);
  const [itemOwnerFilter, setItemOwnerFilter] = useState<'all' | 'users' | 'guests'>('all');
  const [blockedExtText, setBlockedExtText] = useState('');
  const [blockedMimeText, setBlockedMimeText] = useState('');

  // Add Mount Form (clean collapsible)
  const [showAddMount, setShowAddMount] = useState(false);
  const [mountName, setMountName] = useState('');
  const [mountDriver, setMountDriver] = useState<DropMountDriver>('local');
  const [mountPath, setMountPath] = useState('/nas-drop');
  const [mountEndpoint, setMountEndpoint] = useState('');
  const [mountBucket, setMountBucket] = useState('');
  const [mountRegion, setMountRegion] = useState('auto');
  const [mountAccessKey, setMountAccessKey] = useState('');
  const [mountUserDirTmpl, setMountUserDirTmpl] = useState('/{username}');
  const [mountMaxMb, setMountMaxMb] = useState(4096);
  const [mountIsDefault, setMountIsDefault] = useState(false);
  const [mountNote, setMountNote] = useState('');
  const [creatingMount, setCreatingMount] = useState(false);
  const [testingMountId, setTestingMountId] = useState<number | null>(null);

  const syncPolicyDraft = useCallback((policy: DropGlobalPolicy) => {
    setPolicyDraft(policy);
    setBlockedExtText((policy.blocked_extensions || []).join(', '));
    setBlockedMimeText((policy.blocked_mimes || []).join(', '));
  }, []);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<DropAdminOverview>('/api/admin/drop/overview');
      setOverview(data);
      syncPolicyDraft(data.policy);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载投递与挂载配置失败');
    } finally {
      setLoading(false);
    }
  }, [syncPolicyDraft, toast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleCreateMount = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingMount(true);
    try {
      const res = await apiRequest<{ mount: DropMountInfo; overview: DropAdminOverview }>(
        '/api/admin/drop/mounts',
        {
          method: 'POST',
          body: {
            name: mountName.trim(),
            driver: mountDriver,
            mount_path: mountPath.trim(),
            endpoint: mountEndpoint.trim(),
            bucket: mountBucket.trim(),
            region: mountRegion.trim(),
            access_key: mountAccessKey.trim(),
            user_dir_template: mountUserDirTmpl.trim() || '/{username}',
            max_storage_mb: mountMaxMb,
            is_default: mountIsDefault,
            note: mountNote.trim(),
          },
        },
      );
      setOverview(res.overview);
      setPolicyDraft(res.overview.policy);
      setShowAddMount(false);
      setMountName('');
      setMountPath('/extra-drop');
      setMountEndpoint('');
      setMountBucket('');
      setMountAccessKey('');
      setMountNote('');
      setMountIsDefault(false);
      toast.success(`已新增存储挂载点「${res.mount.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新增挂载点失败');
    } finally {
      setCreatingMount(false);
    }
  };

  const handleSetDefaultMount = async (m: DropMountInfo) => {
    try {
      const res = await apiRequest<{ overview: DropAdminOverview }>(`/api/admin/drop/mounts/${m.id}`, {
        method: 'PUT',
        body: { is_default: true, enabled: true },
      });
      setOverview(res.overview);
      toast.success(`已将「${m.name}」设为默认投递挂载点`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '设置默认挂载点失败');
    }
  };

  const handleToggleMountEnabled = async (m: DropMountInfo) => {
    try {
      const res = await apiRequest<{ overview: DropAdminOverview }>(`/api/admin/drop/mounts/${m.id}`, {
        method: 'PUT',
        body: { enabled: !m.enabled },
      });
      setOverview(res.overview);
      toast.success(m.enabled ? `已停用挂载点「${m.name}」` : `已启用挂载点「${m.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换挂载状态失败');
    }
  };

  const handleTestMount = async (m: DropMountInfo) => {
    setTestingMountId(m.id);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(`/api/admin/drop/mounts/${m.id}/test`, {
        method: 'POST',
      });
      toast.success(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '挂载检测失败');
    } finally {
      setTestingMountId(null);
    }
  };

  const handleDeleteMount = async (m: DropMountInfo) => {
    try {
      const res = await apiRequest<{ overview: DropAdminOverview }>(`/api/admin/drop/mounts/${m.id}`, {
        method: 'DELETE',
      });
      setOverview(res.overview);
      toast.success(`已删除挂载点「${m.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除挂载点失败');
    }
  };

  const handleSavePolicy = async () => {
    if (!policyDraft) return;
    setSavingPolicy(true);
    try {
      const parsedExts = blockedExtText
        .split(/[\s,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedMimes = blockedMimeText
        .split(/[\s,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload: DropGlobalPolicy = {
        ...policyDraft,
        blocked_extensions: parsedExts,
        blocked_mimes: parsedMimes,
      };
      const res = await apiRequest<{ overview: DropAdminOverview }>('/api/admin/drop/policy', {
        method: 'PUT',
        body: payload,
      });
      setOverview(res.overview);
      syncPolicyDraft(res.overview.policy);
      toast.success('投递配额、安全风控与定时清理策略已保存');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存策略失败');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleRunCleanup = async () => {
    setRunningCleanup(true);
    try {
      const res = await apiRequest<{ removedCount: number; summary: string; overview: DropAdminOverview }>(
        '/api/admin/drop/cleanup',
        { method: 'POST' },
      );
      setOverview(res.overview);
      toast.success(res.summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '执行清理失败');
    } finally {
      setRunningCleanup(false);
    }
  };

  const handleClearLockouts = async () => {
    setClearingLockouts(true);
    try {
      const res = await apiRequest<{ cleared: number; overview: DropAdminOverview }>(
        '/api/admin/drop/lockouts/clear',
        { method: 'POST' },
      );
      setOverview(res.overview);
      toast.success(`已解除 ${res.cleared} 条密码防爆破锁定记录`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清空锁定失败');
    } finally {
      setClearingLockouts(false);
    }
  };

  const handlePurgeGuests = async () => {
    setPurgingGuests(true);
    try {
      const res = await apiRequest<{ removedCount: number; summary: string; overview: DropAdminOverview }>(
        '/api/admin/drop/purge-guests',
        { method: 'POST' },
      );
      setOverview(res.overview);
      toast.success(res.summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清空匿名投递失败');
    } finally {
      setPurgingGuests(false);
    }
  };

  const handleDeleteDropItem = async (id: number, title: string) => {
    try {
      const res = await apiRequest<{ overview: DropAdminOverview }>(`/api/admin/drop/items/${id}`, {
        method: 'DELETE',
      });
      setOverview(res.overview);
      toast.success(`已删除投递记录「${title}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  };

  if (loading && !overview) {
    return (
      <div className="p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" />
        加载远程投递与挂载配置…
      </div>
    );
  }

  if (!overview || !policyDraft) return null;

  return (
    <div data-testid="admin-drop-panel" className="space-y-8">
      {/* Header + Summary Metrics */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
            远程投递与存储挂载 (Mount)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            管理用户专属目录挂载点、三档等级投递次数与单文件体积上限，以及过期文件定时清理任务。
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </button>
          <button
            type="button"
            data-testid="admin-drop-cleanup-btn"
            disabled={runningCleanup}
            onClick={() => void handleRunCleanup()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-blue-600 text-white hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
          >
            {runningCleanup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            立即执行过期清理
          </button>
        </div>
      </div>

      {/* Clean unboxed KPI strip */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">可用挂载点</p>
          <p className="text-xl font-semibold text-slate-900 dark:text-white font-mono tabular-nums mt-1">
            {overview.stats.active_mounts} / {overview.mounts.length}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">投递条目总数</p>
          <p className="text-xl font-semibold text-slate-900 dark:text-white font-mono tabular-nums mt-1">
            {overview.stats.total_items}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">待清理过期项</p>
          <p
            data-testid="admin-drop-expired-count"
            className={`text-xl font-semibold font-mono tabular-nums mt-1 ${
              overview.stats.expired_items > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-slate-900 dark:text-white'
            }`}
          >
            {overview.stats.expired_items}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">已占存储空间</p>
          <p className="text-xl font-semibold text-slate-900 dark:text-white font-mono tabular-nums mt-1">
            {formatDropBytes(overview.stats.total_bytes)}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">匿名访客池</p>
          <div className="flex items-center gap-2 mt-1">
            <p
              data-testid="admin-drop-guest-count"
              className="text-xl font-semibold text-slate-900 dark:text-white font-mono tabular-nums"
            >
              {overview.stats.guest_items ?? 0}
            </p>
            {(overview.stats.guest_items || 0) > 0 && (
              <button
                type="button"
                data-testid="admin-purge-guests-btn"
                disabled={purgingGuests}
                onClick={() => void handlePurgeGuests()}
                className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline disabled:opacity-50 whitespace-nowrap"
              >
                {purgingGuests ? '清空中…' : '一键清空'}
              </button>
            )}
          </div>
          <p className="text-[11px] font-mono text-slate-400 tabular-nums">
            {formatDropBytes(overview.stats.guest_bytes ?? 0)}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">密码锁定 IP</p>
          <div className="flex items-center gap-2 mt-1">
            <p
              data-testid="admin-drop-lockout-count"
              className={`text-xl font-semibold font-mono tabular-nums ${
                (overview.stats.active_lockouts || 0) > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {overview.stats.active_lockouts ?? 0}
            </p>
            {(overview.stats.active_lockouts || 0) > 0 && (
              <button
                type="button"
                data-testid="admin-clear-lockouts-btn"
                disabled={clearingLockouts}
                onClick={() => void handleClearLockouts()}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50 whitespace-nowrap"
              >
                <Unlock className="w-3 h-3" />
                清空锁定
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Section 1: Storage Mount Points */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              存储挂载点配置 (Mount)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              每位用户上传的文件自动隔离保存在对应挂载点的专属目录（如 <code className="font-mono">/drop/{'{username}'}</code>）。
            </p>
          </div>
          <button
            type="button"
            data-testid="admin-add-mount-toggle"
            onClick={() => setShowAddMount((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            新增挂载点
          </button>
        </div>

        {showAddMount && (
          <form
            data-testid="admin-add-mount-form"
            onSubmit={handleCreateMount}
            className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label htmlFor="mount-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  挂载名称
                </label>
                <input
                  id="mount-name"
                  required
                  value={mountName}
                  onChange={(e) => setMountName(e.target.value)}
                  placeholder="例如：群晖 NAS WebDAV"
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="mount-driver" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  存储驱动
                </label>
                <select
                  id="mount-driver"
                  value={mountDriver}
                  onChange={(e) => setMountDriver(e.target.value as DropMountDriver)}
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  <option value="local">本地目录 (Local)</option>
                  <option value="s3">S3 / Cloudflare R2</option>
                  <option value="webdav">WebDAV 远端挂载</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="mount-path" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  挂载根路径
                </label>
                <input
                  id="mount-path"
                  required
                  value={mountPath}
                  onChange={(e) => setMountPath(e.target.value)}
                  placeholder="/nas-drop"
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            {mountDriver !== 'local' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label htmlFor="mount-endpoint" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Endpoint 地址
                  </label>
                  <input
                    id="mount-endpoint"
                    required
                    value={mountEndpoint}
                    onChange={(e) => setMountEndpoint(e.target.value)}
                    placeholder={mountDriver === 's3' ? 'https://xxx.r2.cloudflarestorage.com' : 'https://nas.internal/dav'}
                    className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                {mountDriver === 's3' && (
                  <div className="space-y-1">
                    <label htmlFor="mount-bucket" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Bucket 名称
                    </label>
                    <input
                      id="mount-bucket"
                      required
                      value={mountBucket}
                      onChange={(e) => setMountBucket(e.target.value)}
                      placeholder="drop-files"
                      className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <label htmlFor="mount-key" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Access Key / 凭证
                  </label>
                  <input
                    id="mount-key"
                    value={mountAccessKey}
                    onChange={(e) => setMountAccessKey(e.target.value)}
                    placeholder="可选（模拟环境免密）"
                    className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div className="space-y-1">
                <label htmlFor="mount-user-tmpl" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  用户专属目录模板
                </label>
                <input
                  id="mount-user-tmpl"
                  value={mountUserDirTmpl}
                  onChange={(e) => setMountUserDirTmpl(e.target.value)}
                  placeholder="/{username}"
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="mount-max-mb" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  容量上限 (MB)
                </label>
                <input
                  id="mount-max-mb"
                  type="number"
                  min={0}
                  value={mountMaxMb}
                  onChange={(e) => setMountMaxMb(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="flex items-center justify-between gap-2 pb-1">
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mountIsDefault}
                    onChange={(e) => setMountIsDefault(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  设为默认挂载
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddMount(false)}
                    className="px-3 py-1.5 text-xs rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    data-testid="admin-add-mount-submit"
                    disabled={creatingMount}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                  >
                    保存挂载点
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-3.5 font-medium">挂载名称</th>
                <th className="py-2.5 px-3 font-medium">驱动与路径</th>
                <th className="py-2.5 px-3 font-medium">用户专属目录</th>
                <th className="py-2.5 px-3 font-medium text-right">条目 / 已用</th>
                <th className="py-2.5 px-3.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {overview.mounts.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                  <td className="py-3 px-3.5">
                    <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <span>{m.name}</span>
                      {m.is_default && (
                        <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                          · 默认
                        </span>
                      )}
                      {!m.enabled && (
                        <span className="text-[11px] font-medium text-slate-400">· 已停用</span>
                      )}
                    </div>
                    {m.note && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{m.note}</p>
                    )}
                  </td>
                  <td className="py-3 px-3">
                    <p className="text-slate-700 dark:text-slate-200">{DRIVER_LABELS[m.driver]}</p>
                    <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {m.mount_path}
                      {m.bucket ? ` · ${m.bucket}` : ''}
                    </p>
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-600 dark:text-slate-300">
                    {`${m.mount_path}${m.user_dir_template}`.replace(/\/+/g, '/')}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {m.item_count ?? 0} 项 · {formatDropBytes(m.used_bytes ?? 0)}
                  </td>
                  <td className="py-3 px-3.5 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      disabled={testingMountId === m.id}
                      onClick={() => void handleTestMount(m)}
                      className="text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                    >
                      {testingMountId === m.id ? '检测中…' : '检测'}
                    </button>
                    {!m.is_default && (
                      <button
                        type="button"
                        onClick={() => void handleSetDefaultMount(m)}
                        className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:underline inline-flex items-center gap-0.5"
                      >
                        <Star className="w-3 h-3" />
                        设为默认
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleMountEnabled(m)}
                      className="text-slate-600 dark:text-slate-300 hover:underline"
                    >
                      {m.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteMount(m)}
                      className="text-red-600 dark:text-red-400 hover:underline"
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Per-Tier Delivery Quotas & Scheduled Cleanup */}
      <section className="space-y-4 pt-6 border-t border-slate-200 dark:border-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              用户等级投递配额与定时清理策略（0 = 不限）
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              针对不同用户等级分别控制每日投递次数、活跃文件数、单文件体积 (MB) 与自动清理保留时长。
            </p>
          </div>
          <button
            type="button"
            data-testid="admin-drop-policy-save"
            disabled={savingPolicy}
            onClick={() => void handleSavePolicy()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 whitespace-nowrap"
          >
            {savingPolicy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            保存配额与清理策略
          </button>
        </div>

        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-3.5 font-medium">用户等级</th>
                <th className="py-2.5 px-3 font-medium">每日次数上限</th>
                <th className="py-2.5 px-3 font-medium">活跃条目上限</th>
                <th className="py-2.5 px-3 font-medium">单文件上限 (MB)</th>
                <th className="py-2.5 px-3 font-medium">总空间上限 (MB)</th>
                <th className="py-2.5 px-3 font-medium">默认保留 (小时)</th>
                <th className="py-2.5 px-3 font-medium">最长保留 (小时)</th>
                <th className="py-2.5 px-3.5 font-medium">公开分享</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(['free', 'pro', 'enterprise'] as const).map((tierKey) => {
                const row = policyDraft.tiers[tierKey];
                const updateField = (field: keyof typeof row, val: number | boolean) => {
                  setPolicyDraft({
                    ...policyDraft,
                    tiers: {
                      ...policyDraft.tiers,
                      [tierKey]: {
                        ...row,
                        [field]: val,
                      },
                    },
                  });
                };
                return (
                  <tr key={tierKey}>
                    <td className="py-2.5 px-3.5 font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                      {TIER_LABELS[tierKey]}
                    </td>
                    {(
                      [
                        'daily_limit',
                        'max_active_items',
                        'max_file_mb',
                        'max_total_mb',
                        'default_retention_hours',
                        'max_retention_hours',
                      ] as const
                    ).map((field) => (
                      <td key={field} className="py-2 px-3">
                        <input
                          type="number"
                          min={field.includes('retention') ? 1 : 0}
                          aria-label={`${TIER_LABELS[tierKey]} ${field}`}
                          value={row[field]}
                          onChange={(e) => updateField(field, Math.max(0, Number(e.target.value) || 0))}
                          className="w-20 px-2 py-1 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                        />
                      </td>
                    ))}
                    <td className="py-2.5 px-3.5">
                      <input
                        type="checkbox"
                        aria-label={`${TIER_LABELS[tierKey]} 允许公开分享`}
                        checked={row.allow_public_share}
                        onChange={(e) => updateField('allow_public_share', e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Anonymous Guest Delivery Policy & Anti-Abuse Pool */}
        {policyDraft.guest && (
          <div
            data-testid="admin-guest-policy-box"
            className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  匿名访客（未登录）投递限额与全站防滥用池
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  零用户表污染（固定写入 <code className="font-mono">_guest/</code> 隔离目录且不写审计日志），通过「单 IP 限额 + 全站匿名总池封顶 + 短周期过期即清」彻底杜绝刷盘。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="admin-guest-enabled-toggle"
                    checked={policyDraft.guest.enabled}
                    onChange={(e) =>
                      setPolicyDraft({
                        ...policyDraft,
                        guest: { ...policyDraft.guest, enabled: e.target.checked },
                      })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  允许未登录投递
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="admin-guest-file-toggle"
                    checked={policyDraft.guest.allow_file_upload}
                    onChange={(e) =>
                      setPolicyDraft({
                        ...policyDraft,
                        guest: { ...policyDraft.guest, allow_file_upload: e.target.checked },
                      })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  允许访客传文件
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
              {(
                [
                  { key: 'daily_limit_per_ip', label: 'IP 每日次数', min: 0 },
                  { key: 'max_active_per_ip', label: 'IP 活跃上限', min: 0 },
                  { key: 'max_file_mb', label: '单文件 (MB)', min: 1 },
                  { key: 'max_total_mb_per_ip', label: 'IP 总空间 (MB)', min: 1 },
                  { key: 'default_retention_hours', label: '默认保留 (h)', min: 1 },
                  { key: 'max_retention_hours', label: '最长保留 (h)', min: 1 },
                  { key: 'global_max_items', label: '全站池条数上限', min: 10 },
                  { key: 'global_max_storage_mb', label: '全站池空间 (MB)', min: 10 },
                ] as const
              ).map((f) => (
                <div key={f.key} className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 truncate">
                    {f.label}
                  </label>
                  <input
                    type="number"
                    min={f.min}
                    aria-label={`匿名访客 ${f.label}`}
                    value={policyDraft.guest[f.key]}
                    onChange={(e) =>
                      setPolicyDraft({
                        ...policyDraft,
                        guest: {
                          ...policyDraft.guest,
                          [f.key]: Math.max(f.min, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="w-full px-2 py-1 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Security Risk Control & Chunked Upload Policy */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 space-y-3">
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            安全风控与大文件分片策略
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="admin-blocked-ext"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                禁止上传后缀（逗号分隔，自动拦截双扩展名伪装）
              </label>
              <input
                id="admin-blocked-ext"
                data-testid="admin-blocked-ext-input"
                type="text"
                value={blockedExtText}
                onChange={(e) => setBlockedExtText(e.target.value)}
                placeholder=".exe, .bat, .cmd, .sh, .msi, .dll"
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="admin-blocked-mime"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                禁止 MIME 类型（逗号分隔）
              </label>
              <input
                id="admin-blocked-mime"
                data-testid="admin-blocked-mime-input"
                type="text"
                value={blockedMimeText}
                onChange={(e) => setBlockedMimeText(e.target.value)}
                placeholder="application/x-msdownload, application/x-sh"
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="admin-lockout-attempts"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                密码防爆破允许错误次数
              </label>
              <input
                id="admin-lockout-attempts"
                data-testid="admin-lockout-attempts-input"
                type="number"
                min={1}
                max={50}
                value={policyDraft.password_max_attempts}
                onChange={(e) =>
                  setPolicyDraft({
                    ...policyDraft,
                    password_max_attempts: Math.max(1, Number(e.target.value) || 5),
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="admin-lockout-minutes"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                触发锁定冷却时长（分钟）
              </label>
              <input
                id="admin-lockout-minutes"
                data-testid="admin-lockout-minutes-input"
                type="number"
                min={1}
                max={1440}
                value={policyDraft.password_lockout_minutes}
                onChange={(e) =>
                  setPolicyDraft({
                    ...policyDraft,
                    password_lockout_minutes: Math.max(1, Number(e.target.value) || 10),
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="admin-chunk-size"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                大文件分片阈值 / 块大小 (KB)
              </label>
              <input
                id="admin-chunk-size"
                data-testid="admin-chunk-size-input"
                type="number"
                min={64}
                max={10240}
                value={policyDraft.chunk_size_kb}
                onChange={(e) =>
                  setPolicyDraft({
                    ...policyDraft,
                    chunk_size_kb: Math.max(64, Number(e.target.value) || 512),
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* Auto-cleanup schedule row */}
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 dark:text-slate-300 pt-1">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={policyDraft.enabled}
              onChange={(e) => setPolicyDraft({ ...policyDraft, enabled: e.target.checked })}
              className="rounded border-slate-300 text-blue-600"
            />
            启用全局远程投递盒子
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={policyDraft.cleanup_enabled}
              onChange={(e) => setPolicyDraft({ ...policyDraft, cleanup_enabled: e.target.checked })}
              className="rounded border-slate-300 text-blue-600"
            />
            启用后台过期自动清理
          </label>
          <div className="inline-flex items-center gap-2">
            <Clock className="w-3.5 h-3.5 text-slate-400" />
            <span>清理计划 (Cron):</span>
            <input
              type="text"
              aria-label="清理计划 Cron 表达式"
              value={policyDraft.cleanup_schedule}
              onChange={(e) => setPolicyDraft({ ...policyDraft, cleanup_schedule: e.target.value })}
              className="w-32 px-2 py-1 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          {overview.cron?.last_summary && (
            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              最近巡检：{overview.cron.last_summary}
            </span>
          )}
        </div>
      </section>

      {/* Section 3: All Users' Drop Directory Overview */}
      <section className="space-y-3 pt-6 border-t border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            全站投递文件与专属目录一览（最近 100 条）
          </h2>
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'users', label: '注册用户' },
                { id: 'guests', label: '匿名访客' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`admin-drop-filter-${tab.id}`}
                onClick={() => setItemOwnerFilter(tab.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  itemOwnerFilter === tab.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-3.5 font-medium">标题 / 文件</th>
                <th className="py-2.5 px-3 font-medium">用户与专属目录</th>
                <th className="py-2.5 px-3 font-medium">访问权限</th>
                <th className="py-2.5 px-3 font-medium text-right">大小</th>
                <th className="py-2.5 px-3 font-medium">到期状态</th>
                <th className="py-2.5 px-3.5 font-medium text-right">管理</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(() => {
                const visibleItems = overview.items.filter((i) => {
                  if (itemOwnerFilter === 'guests') return i.user_id === 0;
                  if (itemOwnerFilter === 'users') return i.user_id !== 0;
                  return true;
                });
                if (visibleItems.length === 0) {
                  return (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        暂无符合条件的投递记录
                      </td>
                    </tr>
                  );
                }
                return visibleItems.map((item) => {
                  const rem = formatRemainingTime(item.expires_at);
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-3.5">
                        <p className="font-medium text-slate-900 dark:text-white truncate max-w-[240px]">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          {item.kind === 'file' ? '文件' : item.text_format === 'rich_html' ? '保留格式文字' : '纯文本'} · /d/{item.share_code}
                          {item.pickup_code ? ` · 码 ${item.pickup_code}` : ''}
                        </p>
                      </td>
                      <td className="py-2.5 px-3">
                        <p className="text-slate-800 dark:text-slate-200 font-medium">
                          {item.user_id === 0 ? '匿名访客' : item.username}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                          {item.virtual_path}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                        <div className="flex items-center gap-1.5">
                          <span>{item.is_public ? (item.has_password ? '公开 · 密码' : '公开') : '私有'}</span>
                          {item.burn_after_read && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                              <Flame className="w-3 h-3" />
                              即焚
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {formatDropBytes(item.size_bytes)}
                      </td>
                      <td
                        className={`py-2.5 px-3 tabular-nums ${
                          rem.expired
                            ? 'text-amber-600 dark:text-amber-400 font-medium'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {rem.label}
                      </td>
                      <td className="py-2.5 px-3.5 text-right whitespace-nowrap space-x-2">
                        {onOpenSharePage && (
                          <button
                            type="button"
                            onClick={() => onOpenSharePage(item.share_code)}
                            aria-label={`查看 ${item.title} 分享页`}
                            className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            <ExternalLink className="w-3 h-3" />
                            访问
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteDropItem(item.id, item.title)}
                          aria-label={`删除 ${item.title}`}
                          className="inline-flex items-center gap-0.5 text-red-600 dark:text-red-400 hover:underline"
                        >
                          <Trash2 className="w-3 h-3" />
                          删除
                        </button>
                      </td>
                    </tr>
                  );
                });
              })()}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
