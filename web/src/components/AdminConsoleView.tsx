import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bot,
  Clock,
  Copy,
  FileText,
  KeyRound,
  Play,
  Plus,
  Send,
  Settings,
  Shield,
  Sliders,
  Trash2,
  UserPlus,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { apiRequest } from '../lib/api';
import type {
  AnalyticsData,
  ApiTokenInfo,
  AuditLogItem,
  CronJobItem,
  HomepageTemplate,
  Locale,
  PublicUser,
  ScopeType,
  SiteSettings,
  UserRole,
  UserTier,
  WebhookItem,
} from '../types/nav';
import { useToast } from './ToastProvider';

type AdminTab = 'preferences' | 'users' | 'settings' | 'analytics' | 'cron' | 'audit' | 'mcp';

interface AdminConsoleViewProps {
  user: PublicUser;
  locale: Locale;
  onUserUpdated: (user: PublicUser) => void;
  onRefreshNav: () => Promise<void>;
}

export function AdminConsoleView({
  user,
  locale,
  onUserUpdated,
  onRefreshNav,
}: AdminConsoleViewProps) {
  const toast = useToast();
  const isAdmin = user.role === 'owner' || user.role === 'admin';
  const [tab, setTab] = useState<AdminTab>(isAdmin ? 'users' : 'preferences');

  // Personal Preferences state (PUT /api/me)
  const [prefName, setPrefName] = useState(user.display_name);
  const [prefScope, setPrefScope] = useState<ScopeType>(user.default_scope);
  const [prefSearchSite, setPrefSearchSite] = useState(user.search_include_site);
  const [prefTemplate, setPrefTemplate] = useState<HomepageTemplate>(user.homepage_template);
  const [prefPassword, setPrefPassword] = useState('');
  const [savingPref, setSavingPref] = useState(false);

  // Admin Users
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<PublicUser | null>(null);
  const [uUsername, setUUsername] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uDisplay, setUDisplay] = useState('');
  const [uRole, setURole] = useState<UserRole>('user');
  const [uTier, setUTier] = useState<UserTier>('free');
  const [uPassword, setUPassword] = useState('');
  const [uFormErr, setUFormErr] = useState<string | null>(null);

  // Site Settings & Plan Quotas
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Analytics, Cron, Audit, Tokens, Webhooks
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [crons, setCrons] = useState<CronJobItem[]>([]);
  const [backups, setBackups] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditQuery, setAuditQuery] = useState('');
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [newTokenName, setNewTokenName] = useState('');
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whEvents, setWhEvents] = useState('bookmark.created,health.failed,user.disabled');
  const [mcpTestOutput, setMcpTestOutput] = useState<string | null>(null);

  const loadTabData = useCallback(async () => {
    try {
      if (tab === 'users' && isAdmin) {
        const res = await apiRequest<{ users: PublicUser[] }>('/api/admin/users');
        setUsers(res.users);
      } else if (tab === 'settings' && isAdmin) {
        const res = await apiRequest<{ settings: SiteSettings }>('/api/admin/settings');
        setSettings(res.settings);
      } else if (tab === 'analytics' && isAdmin) {
        const res = await apiRequest<AnalyticsData>('/api/admin/analytics');
        setAnalytics(res);
      } else if (tab === 'cron' && isAdmin) {
        const res = await apiRequest<{
          jobs: CronJobItem[];
          backups: Array<{ filename: string; sizeBytes: number; createdAt: string }>;
        }>('/api/admin/crons');
        setCrons(res.jobs);
        setBackups(res.backups);
      } else if (tab === 'audit' && isAdmin) {
        const res = await apiRequest<{ logs: AuditLogItem[] }>(
          `/api/admin/audit?q=${encodeURIComponent(auditQuery)}`,
        );
        setAuditLogs(res.logs);
      } else if (tab === 'mcp') {
        const tokRes = await apiRequest<{ tokens: ApiTokenInfo[] }>('/api/tokens');
        setTokens(tokRes.tokens);
        if (isAdmin) {
          const whRes = await apiRequest<{ webhooks: WebhookItem[] }>('/api/admin/webhooks');
          setWebhooks(whRes.webhooks);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载管理数据失败');
    }
  }, [tab, isAdmin, auditQuery, toast]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  // Save personal preferences (PUT /api/me)
  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPref(true);
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/me', {
        method: 'PUT',
        body: {
          display_name: prefName,
          default_scope: prefScope,
          search_include_site: prefSearchSite,
          homepage_template: prefTemplate,
          password: prefPassword.trim() || undefined,
        },
      });
      onUserUpdated(res.user);
      setPrefPassword('');
      toast.success('个人偏好设置已保存');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPref(false);
    }
  };

  // User CRUD
  const openCreateUser = () => {
    setEditingUser(null);
    setUUsername('');
    setUEmail('');
    setUDisplay('');
    setURole('user');
    setUTier('free');
    setUPassword('');
    setUFormErr(null);
    setUserModalOpen(true);
  };

  const openEditUser = (target: PublicUser) => {
    setEditingUser(target);
    setUUsername(target.username);
    setUEmail(target.email);
    setUDisplay(target.display_name);
    setURole(target.role);
    setUTier(target.tier);
    setUPassword('');
    setUFormErr(null);
    setUserModalOpen(true);
  };

  const handleSaveUserModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setUFormErr(null);
    try {
      if (editingUser) {
        await apiRequest(`/api/admin/users/${editingUser.id}`, {
          method: 'PUT',
          body: {
            display_name: uDisplay,
            role: uRole,
            tier: uTier,
            password: uPassword.trim() || undefined,
          },
        });
        toast.success(`已更新成员 ${editingUser.username}`);
      } else {
        await apiRequest('/api/admin/users', {
          method: 'POST',
          body: {
            username: uUsername,
            email: uEmail,
            display_name: uDisplay || uUsername,
            role: uRole,
            tier: uTier,
            password: uPassword,
          },
        });
        toast.success(`已创建成员 ${uUsername}`);
      }
      setUserModalOpen(false);
      await loadTabData();
    } catch (err) {
      setUFormErr(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleToggleUserActive = async (target: PublicUser) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}`, {
        method: 'PUT',
        body: { is_active: !target.is_active },
      });
      toast.success(
        target.is_active
          ? `已禁用 ${target.username} 并即时踢下线（会话与令牌失效）`
          : `已重新启用 ${target.username}`,
      );
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换状态失败');
    }
  };

  const handleDeleteUser = async (target: PublicUser) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}`, { method: 'DELETE' });
      toast.success(`已级联删除 ${target.username}（审计日志已保留）`);
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  };

  // Save Site Settings & Plan Quotas
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingSettings(true);
    try {
      const res = await apiRequest<{ settings: SiteSettings }>('/api/admin/settings', {
        method: 'PUT',
        body: settings,
      });
      setSettings(res.settings);
      toast.success('站点设置与三档套餐配额已保存并即时生效');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingSettings(false);
    }
  };

  // Run Cron Job Now
  const handleRunCron = async (jobId: string) => {
    try {
      const res = await apiRequest<{ summary: string }>(`/api/admin/crons/${jobId}/run`, {
        method: 'POST',
      });
      toast.success(res.summary);
      await loadTabData();
      await onRefreshNav();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '任务执行失败');
    }
  };

  const handleToggleCron = async (job: CronJobItem) => {
    try {
      await apiRequest(`/api/admin/crons/${job.id}`, {
        method: 'PUT',
        body: { enabled: !job.enabled },
      });
      toast.info(`${job.name} 已${job.enabled ? '暂停' : '启用'}`);
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新任务失败');
    }
  };

  // Tokens & Webhooks & MCP test
  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim()) return;
    try {
      const res = await apiRequest<{ raw_token: string; name: string }>('/api/tokens', {
        method: 'POST',
        body: { name: newTokenName.trim() },
      });
      setRevealedToken(res.raw_token);
      setNewTokenName('');
      toast.success(`已签发 API 令牌「${res.name}」，请立即复制保存`);
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建令牌失败');
    }
  };

  const handleRevokeToken = async (id: number) => {
    try {
      await apiRequest(`/api/tokens/${id}`, { method: 'DELETE' });
      toast.success('API 令牌已立即吊销');
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '吊销失败');
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/webhooks', {
        method: 'POST',
        body: { name: whName.trim(), url: whUrl.trim(), events: whEvents.trim() },
      });
      setWhName('');
      setWhUrl('');
      toast.success('Webhook 已添加');
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加 Webhook 失败');
    }
  };

  const handleTestWebhook = async (id: number) => {
    try {
      const res = await apiRequest<{ ok: boolean; status: number; error?: string }>(
        `/api/admin/webhooks/${id}/test`,
        { method: 'POST' },
      );
      if (res.ok) toast.success(`测试发送成功 (HTTP ${res.status})`);
      else toast.warning(`测试发送返回异常 (${res.error || `HTTP ${res.status}`})`);
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试发送失败');
    }
  };

  const handleTestMcp = async () => {
    try {
      const res = await apiRequest<Record<string, unknown>>('/api/mcp', {
        method: 'POST',
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      });
      setMcpTestOutput(JSON.stringify(res, null, 2));
      toast.success('MCP JSON-RPC 2.0 握手与工具列表查询成功');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'MCP 测试失败');
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success(`已复制 ${label}`),
      () => toast.error('复制失败，请手动复制'),
    );
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://nav.example.com';
  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        nav: {
          url: `${origin}/api/mcp`,
          headers: { Authorization: 'Bearer <YOUR_NAV_API_TOKEN>' },
        },
      },
    },
    null,
    2,
  );
  const aiSystemPrompt = `你是企业内部导航系统 nav 的公共导航维护专员。
1. 仅通过 MCP 工具 list_site_bookmarks / create_site_bookmark / probe_link_health 管理企业公共导航（user_id=0），严禁访问或修改管理员的个人私有收藏。
2. 新增公共链接前先调用 probe_link_health 确认可达，确保标题简洁、描述明确、归属合理分组。
3. 发现不可达（unreachable）链接时，先向运维 Webhook 或管理员报告状态码，不擅自删除仍被团队引用的源条目（删除会自动物化下游软链接）。`;

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode; adminOnly?: boolean }> = [
    { id: 'preferences', label: t(locale, 'adminPreferences'), icon: <Sliders className="w-4 h-4" /> },
    { id: 'users', label: t(locale, 'adminUsers'), icon: <Users className="w-4 h-4" />, adminOnly: true },
    { id: 'settings', label: t(locale, 'adminSettings'), icon: <Settings className="w-4 h-4" />, adminOnly: true },
    { id: 'analytics', label: t(locale, 'adminAnalytics'), icon: <BarChart3 className="w-4 h-4" />, adminOnly: true },
    { id: 'cron', label: t(locale, 'adminCron'), icon: <Clock className="w-4 h-4" />, adminOnly: true },
    { id: 'audit', label: t(locale, 'adminAudit'), icon: <FileText className="w-4 h-4" />, adminOnly: true },
    { id: 'mcp', label: t(locale, 'adminMcp'), icon: <Bot className="w-4 h-4" /> },
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
      <div className="grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-6 items-start">
        {/* Console Sidebar */}
        <aside className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1">
          <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 mb-2">
            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">{user.display_name}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              {user.role} · {user.tier}
            </p>
          </div>
          {tabs
            .filter((item) => !item.adminOnly || isAdmin)
            .map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  tab === item.id
                    ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            ))}
        </aside>

        {/* Console Content Area */}
        <main className="min-w-0 space-y-6">
          {/* TAB 1: Personal Preferences (PUT /api/me) */}
          {tab === 'preferences' && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-white">账号偏好与首页设置</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  通过 PUT /api/me 持久化您的默认入口空间、搜索附带公共导航开关与主页模板。
                </p>
              </div>
              <form onSubmit={handleSavePrefs} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="pref-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    显示名称
                  </label>
                  <input
                    id="pref-name"
                    type="text"
                    value={prefName}
                    onChange={(e) => setPrefName(e.target.value)}
                    className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="pref-scope" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    首页默认视图 (default_scope)
                  </label>
                  <select
                    id="pref-scope"
                    value={prefScope}
                    onChange={(e) => setPrefScope(e.target.value as ScopeType)}
                    className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="site">企业公共导航 (site)</option>
                    <option value="mine">我的个人收藏 (mine)</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="pref-tpl" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    默认主页模板
                  </label>
                  <select
                    id="pref-tpl"
                    value={prefTemplate}
                    onChange={(e) => setPrefTemplate(e.target.value as HomepageTemplate)}
                    className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="command">工作台 (Command Desk)</option>
                    <option value="bento">网格卡片 (Bento Grid)</option>
                    <option value="directory">目录树 (Directory)</option>
                    <option value="compact">紧凑列表 (Compact List)</option>
                  </select>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefSearchSite}
                    onChange={(e) => setPrefSearchSite(e.target.checked)}
                  />
                  在「我的收藏」搜索时自动附带匹配企业公共导航 (search_include_site)
                </label>

                <div className="space-y-1.5">
                  <label htmlFor="pref-pass" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    修改密码（留空则保持不变）
                  </label>
                  <input
                    id="pref-pass"
                    type="password"
                    value={prefPassword}
                    onChange={(e) => setPrefPassword(e.target.value)}
                    placeholder="输入新密码（至少 6 位）"
                    className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <button
                    type="submit"
                    disabled={savingPref}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                  >
                    {savingPref ? '保存中…' : '保存个人偏好'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* TAB 2: Users & RBAC */}
          {tab === 'users' && isAdmin && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-white">用户生命周期与权限管理</h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    角色 (owner/admin/user) 管权限，等级 (free/pro/enterprise) 管配额；内置自锁保护与禁用即时踢下线。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openCreateUser}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  新增成员
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-4 font-medium">账号</th>
                      <th className="py-2.5 pr-4 font-medium">角色 / 等级</th>
                      <th className="py-2.5 pr-4 font-medium">个人配额使用</th>
                      <th className="py-2.5 pr-4 font-medium">状态</th>
                      <th className="py-2.5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {users.map((u) => {
                      const isSelf = u.id === user.id;
                      const bmLim = u.limits?.bookmarks === 0 ? '∞' : u.limits?.bookmarks;
                      const grpLim = u.limits?.groups === 0 ? '∞' : u.limits?.groups;
                      const tokLim = u.limits?.api_tokens === 0 ? '∞' : u.limits?.api_tokens;
                      return (
                        <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 pr-4">
                            <p className="font-semibold text-slate-900 dark:text-slate-100">
                              {u.display_name}
                              {isSelf && <span className="ml-1.5 text-xs font-normal text-blue-600">· 当前登录</span>}
                            </p>
                            <p className="text-xs text-slate-500 font-mono">
                              @{u.username} · {u.email}
                            </p>
                          </td>
                          <td className="py-3 pr-4 text-xs font-mono text-slate-700 dark:text-slate-300">
                            {u.role} / {u.tier}
                          </td>
                          <td className="py-3 pr-4 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                            书签 {u.usage?.bookmarks ?? 0}/{bmLim} · 分组 {u.usage?.groups ?? 0}/{grpLim} · 令牌{' '}
                            {u.usage?.api_tokens ?? 0}/{tokLim}
                          </td>
                          <td className="py-3 pr-4 text-xs font-medium">
                            {u.is_active ? (
                              <span className="text-emerald-700 dark:text-emerald-400">正常启用</span>
                            ) : (
                              <span className="text-red-600 dark:text-red-400">已禁用</span>
                            )}
                          </td>
                          <td className="py-3 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => openEditUser(u)}
                              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              编辑/改密
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleUserActive(u)}
                              className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline"
                            >
                              {u.is_active ? '禁用' : '启用'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(u)}
                              className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                            >
                              删除
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 3: Site Settings & Plan Quotas */}
          {tab === 'settings' && isAdmin && settings && (
            <form
              onSubmit={handleSaveSettings}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6"
            >
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-white">站点设置与套餐配额</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  修改三档等级配额（0 = 不限）保存即生效；降级仅拦截新增、绝不删除已有数据。
                </p>
              </div>

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="set-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    站点标题
                  </label>
                  <input
                    id="set-name"
                    type="text"
                    value={settings.site_name}
                    onChange={(e) => setSettings({ ...settings, site_name: e.target.value })}
                    className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="set-free-cap" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    免费用户注册人数上限（默认 99，0 = 不限）
                  </label>
                  <input
                    id="set-free-cap"
                    type="number"
                    min={0}
                    value={settings.free_user_limit}
                    onChange={(e) => setSettings({ ...settings, free_user_limit: Number(e.target.value) })}
                    className="ergo-input block px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="set-ts-key" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Cloudflare Turnstile Site Key（防刷/防机器人）
                  </label>
                  <input
                    id="set-ts-key"
                    type="text"
                    value={settings.turnstile_site_key}
                    onChange={(e) => setSettings({ ...settings, turnstile_site_key: e.target.value })}
                    placeholder="0x4AAAAAAA..."
                    className="ergo-input block px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="flex flex-wrap gap-6 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.registration_enabled}
                      onChange={(e) => setSettings({ ...settings, registration_enabled: e.target.checked })}
                    />
                    允许公开用户注册
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.allow_lan_probe}
                      onChange={(e) => setSettings({ ...settings, allow_lan_probe: e.target.checked })}
                    />
                    允许内网/局域网地址探测 (NAV_ALLOW_LAN_PROBE，169.254.169.254 永远拒绝)
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.turnstile_enabled}
                      onChange={(e) => setSettings({ ...settings, turnstile_enabled: e.target.checked })}
                    />
                    启用 Cloudflare Turnstile 人机防护
                  </label>
                </div>
              </div>

              {/* Three-tier Plan Quota Matrix */}
              <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  套餐配额设置（0 = 不限；owner/admin 不受个人配额限制）
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full max-w-2xl text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                        <th className="py-2 pr-4">等级</th>
                        <th className="py-2 pr-4">收藏上限</th>
                        <th className="py-2 pr-4">分组上限</th>
                        <th className="py-2">API 令牌上限</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(['free', 'pro', 'enterprise'] as const).map((tierKey) => (
                        <tr key={tierKey}>
                          <td className="py-2.5 pr-4 font-mono font-semibold text-xs uppercase text-slate-700 dark:text-slate-200">
                            {tierKey}
                          </td>
                          {(['bookmarks', 'groups', 'api_tokens'] as const).map((field) => (
                            <td key={field} className="py-2 pr-3">
                              <input
                                type="number"
                                min={0}
                                aria-label={`${tierKey} ${field} quota`}
                                value={settings.quotas[tierKey][field]}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    quotas: {
                                      ...settings.quotas,
                                      [tierKey]: {
                                        ...settings.quotas[tierKey],
                                        [field]: Math.max(0, Number(e.target.value)),
                                      },
                                    },
                                  })
                                }
                                className="w-28 px-2.5 py-1.5 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                >
                  {savingSettings ? '保存中…' : '保存站点设置与配额'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: GeoIP Analytics */}
          {tab === 'analytics' && isAdmin && analytics && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: '累计跳转点击', value: analytics.summary.total_clicks },
                  { label: '全站书签总量', value: analytics.summary.total_bookmarks },
                  { label: '活跃账号数', value: analytics.summary.active_users },
                  { label: '当前不可达链接', value: analytics.summary.unreachable_count, danger: analytics.summary.unreachable_count > 0 },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4"
                  >
                    <p className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</p>
                    <p
                      className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                        kpi.danger ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {kpi.value}
                    </p>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">GeoIP 来源地区分布</h2>
                  <div className="space-y-2.5">
                    {analytics.by_region.map((item) => {
                      const pct = Math.max(
                        6,
                        Math.round((item.count / Math.max(1, analytics.summary.total_clicks)) * 100),
                      );
                      return (
                        <div key={`${item.country}-${item.region}`} className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <span className="text-slate-700 dark:text-slate-300">{item.region}</span>
                            <span className="font-mono tabular-nums text-slate-500">{item.count}</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div className="h-full bg-blue-600 dark:bg-blue-500 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">访问来源 Referrer 排行</h2>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {analytics.by_referrer.map((r) => (
                      <div key={r.referrer} className="py-2 flex items-center justify-between gap-2">
                        <span className="text-slate-700 dark:text-slate-300 truncate">{r.referrer}</span>
                        <span className="font-mono tabular-nums text-slate-500 shrink-0">{r.count}</span>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* TAB 5: Scheduled Tasks (Cron) & Rolling Backups */}
          {tab === 'cron' && isAdmin && (
            <div className="space-y-6">
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <h1 className="text-lg font-bold text-slate-900 dark:text-white">计划任务调度器</h1>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {crons.map((job) => (
                    <div key={job.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {job.name}
                          <span className="ml-2 font-mono text-xs font-normal text-slate-400">{job.schedule}</span>
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {job.last_summary || '尚未执行'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleCron(job)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                        >
                          {job.enabled ? '暂停' : '启用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRunCron(job.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                        >
                          <Play className="w-3 h-3" />
                          立即执行
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">数据库滚动备份快照</h2>
                  <button
                    type="button"
                    onClick={() => handleRunCron('db_backup')}
                    className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    立即创建备份
                  </button>
                </div>
                {backups.length === 0 ? (
                  <p className="text-xs text-slate-500">尚未生成备份文件，点击右上角「立即创建备份」。</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs font-mono">
                    {backups.map((b) => (
                      <div key={b.filename} className="py-2 flex items-center justify-between gap-4">
                        <span className="text-slate-700 dark:text-slate-200 truncate">{b.filename}</span>
                        <span className="text-slate-500 tabular-nums shrink-0">
                          {Math.max(1, Math.round(b.sizeBytes / 1024))} KB · {b.createdAt.slice(0, 19).replace('T', ' ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 6: Rolling Audit Logs */}
          {tab === 'audit' && isAdmin && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-white">安全审计日志（滚动存储）</h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    删除用户时自动保留审计轨迹，并按保留天数/最大行数自动滚动归档。
                  </p>
                </div>
                <input
                  type="search"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder="筛选操作者、动作或详情…"
                  aria-label="Filter audit logs"
                  className="ergo-input px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 pr-3">时间</th>
                      <th className="py-2 pr-3">操作者</th>
                      <th className="py-2 pr-3">事件动作</th>
                      <th className="py-2 pr-3">详情</th>
                      <th className="py-2 text-right">来源</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {auditLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {log.created_at.slice(0, 19).replace('T', ' ')}
                        </td>
                        <td className="py-2.5 pr-3 font-mono font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {log.actor_username}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {log.action}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-300">{log.detail}</td>
                        <td className="py-2.5 text-right font-mono text-slate-400 whitespace-nowrap">
                          {log.region}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 7: API Tokens, MCP Endpoint, Webhooks & AI Prompt */}
          {tab === 'mcp' && (
            <div className="space-y-6">
              {/* API Token Manager */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-blue-600" />
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">API / Agent 访问令牌</h2>
                </div>
                <form onSubmit={handleCreateToken} className="flex flex-wrap items-center gap-2.5">
                  <input
                    type="text"
                    required
                    value={newTokenName}
                    onChange={(e) => setNewTokenName(e.target.value)}
                    placeholder="令牌用途名称，例如 Cursor MCP Agent"
                    className="ergo-input px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    签发令牌
                  </button>
                </form>

                {revealedToken && (
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 flex items-center justify-between gap-3">
                    <code className="text-xs font-mono text-emerald-900 dark:text-emerald-200 break-all">
                      {revealedToken}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText(revealedToken, 'API 令牌')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      复制
                    </button>
                  </div>
                )}

                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {tokens.map((tok) => (
                    <div key={tok.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{tok.name}</span>
                        <span className="ml-2 font-mono text-slate-400">{tok.token_prefix}…</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRevokeToken(tok.id)}
                        className="text-red-600 dark:text-red-400 hover:underline"
                      >
                        吊销
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* MCP Config & AI System Prompt */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Bot className="w-4 h-4 text-blue-600" />
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      MCP (Model Context Protocol) 接入与 AI 提示词
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={handleTestMcp}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    在线测试 MCP tools/list
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>MCP 客户端配置 (Claude Desktop / Cursor)</span>
                      <button
                        type="button"
                        onClick={() => copyText(mcpConfigJson, 'MCP 配置')}
                        className="text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        复制 JSON
                      </button>
                    </div>
                    <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto">
                      {mcpConfigJson}
                    </pre>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>AI Agent 系统提示词（隔离公共导航与个人收藏）</span>
                      <button
                        type="button"
                        onClick={() => copyText(aiSystemPrompt, 'AI 提示词')}
                        className="text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        复制提示词
                      </button>
                    </div>
                    <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono whitespace-pre-wrap">
                      {aiSystemPrompt}
                    </pre>
                  </div>
                </div>

                {mcpTestOutput && (
                  <pre className="p-3.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono overflow-x-auto max-h-56">
                    {mcpTestOutput}
                  </pre>
                )}
              </section>

              {/* Webhooks (Admin only) */}
              {isAdmin && (
                <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <Webhook className="w-4 h-4 text-blue-600" />
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">事件 Webhook 通知</h2>
                  </div>
                  <form onSubmit={handleCreateWebhook} className="space-y-3">
                    <input
                      type="text"
                      required
                      value={whName}
                      onChange={(e) => setWhName(e.target.value)}
                      placeholder="Webhook 名称（如 飞书/钉钉/Slack 运维群）"
                      className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="url"
                      required
                      value={whUrl}
                      onChange={(e) => setWhUrl(e.target.value)}
                      placeholder="https://hooks.example.com/nav-events"
                      className="ergo-input block px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="text"
                      value={whEvents}
                      onChange={(e) => setWhEvents(e.target.value)}
                      placeholder="bookmark.created,health.failed,user.disabled"
                      className="ergo-input block px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                    >
                      添加 Webhook
                    </button>
                  </form>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {webhooks.map((wh) => (
                      <div key={wh.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">{wh.name}</p>
                          <p className="font-mono text-slate-500 truncate">{wh.url}</p>
                          <p className="text-slate-400 mt-0.5">事件：{wh.events}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleTestWebhook(wh.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                          >
                            <Send className="w-3 h-3" />
                            测试发送
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/admin/webhooks/${wh.id}`, { method: 'DELETE' });
                              toast.success('Webhook 已删除');
                              await loadTabData();
                            }}
                            aria-label={`Delete webhook ${wh.name}`}
                            className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Centered Dialog: Create / Edit User (100% width inputs inside centered modal) */}
      {userModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editingUser ? 'Edit User' : 'Create User'}
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-blue-600" />
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {editingUser ? `编辑成员：${editingUser.username}` : '新增成员账号'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setUserModalOpen(false)}
                aria-label="Close user modal"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveUserModal} className="p-5 space-y-3.5">
              {!editingUser && (
                <>
                  <div className="space-y-1">
                    <label htmlFor="u-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      用户名
                    </label>
                    <input
                      id="u-name"
                      type="text"
                      required
                      value={uUsername}
                      onChange={(e) => setUUsername(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="u-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      邮箱
                    </label>
                    <input
                      id="u-email"
                      type="email"
                      required
                      value={uEmail}
                      onChange={(e) => setUEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </>
              )}

              <div className="space-y-1">
                <label htmlFor="u-display" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  显示名称
                </label>
                <input
                  id="u-display"
                  type="text"
                  value={uDisplay}
                  onChange={(e) => setUDisplay(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="u-role" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    权限角色 (Role)
                  </label>
                  <select
                    id="u-role"
                    value={uRole}
                    onChange={(e) => setURole(e.target.value as UserRole)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="user">user</option>
                    <option value="admin">admin</option>
                    <option value="owner">owner</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="u-tier" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    配额等级 (Tier)
                  </label>
                  <select
                    id="u-tier"
                    value={uTier}
                    onChange={(e) => setUTier(e.target.value as UserTier)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="free">free</option>
                    <option value="pro">pro</option>
                    <option value="enterprise">enterprise</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="u-pass" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {editingUser ? '重置密码（留空不改）' : '初始密码（至少 6 位）'}
                </label>
                <input
                  id="u-pass"
                  type="password"
                  required={!editingUser}
                  minLength={editingUser ? 0 : 6}
                  value={uPassword}
                  onChange={(e) => setUPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              {uFormErr && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {uFormErr}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setUserModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                >
                  保存
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
