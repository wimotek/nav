import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  Laptop,
  Link2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Shield,
  ShieldCheck,
  Sliders,
  Star,
  Trash2,
  Unlink,
  UserPlus,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import { t } from '../i18n/translations';
import { ApiError, apiRequest } from '../lib/api';
import type {
  AdminSessionDeviceInfo,
  AnalyticsData,
  ApiTokenInfo,
  AuditLogItem,
  CronJobItem,
  CustomDomainInfo,
  HomepageTemplate,
  Locale,
  OAuthConfigCheckItem,
  PublicUser,
  ScopeType,
  SessionDeviceInfo,
  SiteInfo,
  SiteSettings,
  UserRole,
  UserTier,
  WebhookItem,
} from '../types/nav';
import { QualityConsolePanel } from './QualityConsolePanel';
import { useToast } from './ToastProvider';

type AdminTab =
  | 'preferences'
  | 'domains'
  | 'quality'
  | 'users'
  | 'settings'
  | 'analytics'
  | 'cron'
  | 'audit'
  | 'mcp';

interface AdminConsoleViewProps {
  user: PublicUser;
  site?: SiteInfo | null;
  locale: Locale;
  onUserUpdated: (user: PublicUser) => void;
  onSiteUpdated?: (settings: SiteSettings) => void;
  onThemeChange?: (theme: 'light' | 'dark' | 'system') => void;
  onVisitCustomDomain?: (domain: string) => void;
  onRefreshNav: () => Promise<void>;
}

const PUBLIC_MCP_TOOLS: Array<{ name: string; scope: string; desc: string }> = [
  { name: 'list_site_groups', scope: 'site:read', desc: '获取全站公共导航分组目录' },
  { name: 'create_site_group', scope: 'site:write (Admin)', desc: '创建企业公共导航新分组' },
  { name: 'list_site_bookmarks', scope: 'site:read', desc: '按分组/评分/未评分筛选公共书签' },
  { name: 'create_site_bookmark', scope: 'site:write (Admin)', desc: '新增全站公共书签并关联分组' },
  { name: 'update_site_bookmark', scope: 'site:write (Admin)', desc: '更新公共书签标题、地址、说明或分组' },
  { name: 'delete_site_bookmark', scope: 'site:write (Admin)', desc: '删除公共书签条目' },
  { name: 'get_quality_summary', scope: 'site:read', desc: '获取评分分布、待评估队列与人工锁定统计' },
  { name: 'rate_site_bookmark', scope: 'site:write (Admin)', desc: '写入 AI 1-5★ 评分与简评（绝不覆盖人工锁定）' },
  { name: 'batch_rate_site_bookmarks', scope: 'site:write (Admin)', desc: '批量提交多条公共书签质量评分' },
  { name: 'set_site_bookmark_pin', scope: 'site:write (Admin)', desc: '设置或取消公共条目置顶（支持锁定检查）' },
  { name: 'probe_link_health', scope: 'mcp', desc: '服务端安全探测目标链接可达性（内置 SSRF 防护）' },
];

const PERSONAL_MCP_TOOLS: Array<{ name: string; scope: string; desc: string }> = [
  { name: 'list_my_groups', scope: 'personal:read', desc: '获取当前 Token 所属用户的个人分组' },
  { name: 'create_my_group', scope: 'personal:write', desc: '在个人收藏夹中新建分组' },
  { name: 'list_my_bookmarks', scope: 'personal:read', desc: '查询本人公开与私有书签（支持关键词/分组过滤）' },
  { name: 'create_my_bookmark', scope: 'personal:write', desc: '新增个人书签（可指定 is_public 控制公开页可见性）' },
  { name: 'update_my_bookmark', scope: 'personal:write', desc: '修改个人书签信息、公开状态或所属分组' },
  { name: 'delete_my_bookmark', scope: 'personal:write', desc: '删除个人书签条目' },
  { name: 'search_bookmarks', scope: 'personal:read', desc: '跨个人收藏与公共导航检索匹配条目' },
  { name: 'list_my_desktops', scope: 'personal:read', desc: '列出全部自定义个人桌面与卡片数量' },
  { name: 'create_my_desktop', scope: 'personal:write', desc: '创建新个人桌面并自定义名称' },
  { name: 'add_desktop_card', scope: 'personal:write', desc: '向指定个人桌面直接添加快捷方式卡片' },
];

export function AdminConsoleView({
  user,
  site,
  locale,
  onUserUpdated,
  onSiteUpdated,
  onThemeChange,
  onVisitCustomDomain,
  onRefreshNav,
}: AdminConsoleViewProps) {
  const toast = useToast();
  const isAdmin = user.role === 'owner' || user.role === 'admin';
  const [tab, setTab] = useState<AdminTab>(isAdmin ? 'users' : 'preferences');

  // Personal Preferences state (PUT /api/me)
  const [prefName, setPrefName] = useState(user.display_name);
  const [prefScope, setPrefScope] = useState<ScopeType>(user.default_scope);
  const [prefSearchSite, setPrefSearchSite] = useState(user.search_include_site);
  const [prefTemplate, setPrefTemplate] = useState<HomepageTemplate | 'focus'>(
    user.default_focus_mode ? 'focus' : user.homepage_template,
  );
  const [prefTheme, setPrefTheme] = useState<'light' | 'dark' | 'system'>(user.theme || 'system');
  const [prefPassword, setPrefPassword] = useState('');
  const [savingPref, setSavingPref] = useState(false);

  // Wimotek OAuth account link state (Preferences)
  const [oauthLinking, setOauthLinking] = useState(false);
  const [oauthUnlinking, setOauthUnlinking] = useState(false);
  const oauthPopupRef = useRef<Window | null>(null);
  const oauthPollRef = useRef<number | null>(null);

  // Remembered devices / sessions & inline custom device remark editing
  const [sessions, setSessions] = useState<SessionDeviceInfo[]>([]);
  const [adminSessions, setAdminSessions] = useState<AdminSessionDeviceInfo[]>([]);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingSessionNote, setEditingSessionNote] = useState('');
  const [savingSessionNote, setSavingSessionNote] = useState(false);

  // Custom Domain state
  const [customDomainInfo, setCustomDomainInfo] = useState<CustomDomainInfo | null>(null);
  const [targetCname, setTargetCname] = useState('nav.example.com');
  const [domainInput, setDomainInput] = useState('');
  const [domainBusy, setDomainBusy] = useState(false);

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
  const [oauthClientSecretInput, setOauthClientSecretInput] = useState('');
  const [clearOauthSecret, setClearOauthSecret] = useState(false);
  const [oauthLinkBusy, setOauthLinkBusy] = useState(false);
  const [oauthChecks, setOauthChecks] = useState<OAuthConfigCheckItem[] | null>(null);
  const [oauthCheckError, setOauthCheckError] = useState<string | null>(null);
  const [lastFiniteRememberDays, setLastFiniteRememberDays] = useState<number>(30);
  const [savingSettings, setSavingSettings] = useState(false);

  // Analytics, Cron, Audit, Tokens, Webhooks
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [crons, setCrons] = useState<CronJobItem[]>([]);
  const [backups, setBackups] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditQuery, setAuditQuery] = useState('');
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [newTokenName, setNewTokenName] = useState('');
  const [newTokenScopes, setNewTokenScopes] = useState(
    isAdmin
      ? 'site:read,site:write,personal:read,personal:write,mcp'
      : 'personal:read,personal:write,mcp',
  );
  const [creatingToken, setCreatingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whEvents, setWhEvents] = useState('bookmark.created,health.failed,user.disabled');
  const [mcpGuideMode, setMcpGuideMode] = useState<'public' | 'personal'>(isAdmin ? 'public' : 'personal');
  const [mcpTestOutput, setMcpTestOutput] = useState<string | null>(null);

  useEffect(() => {
    setPrefName(user.display_name);
    setPrefScope(user.default_scope);
    setPrefSearchSite(user.search_include_site);
    setPrefTemplate(user.default_focus_mode ? 'focus' : user.homepage_template);
    setPrefTheme(user.theme || 'system');
  }, [user]);

  const stopOAuthLinkPolling = useCallback(() => {
    if (oauthPollRef.current !== null) {
      window.clearInterval(oauthPollRef.current);
      oauthPollRef.current = null;
    }
  }, []);

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!oauthPopupRef.current || event.source !== oauthPopupRef.current) return;
      if (event.data?.type === 'OAUTH_LINK_SUCCESS' || event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopOAuthLinkPolling();
        oauthPopupRef.current = null;
        setOauthLinking(false);
        try {
          const me = await apiRequest<{ user: PublicUser | null }>('/api/me');
          if (me.user) {
            onUserUpdated(me.user);
            toast.success('Wimotek OAuth 账号绑定成功');
          }
        } catch (err) {
          toast.error(err instanceof Error ? err.message : '刷新绑定状态失败');
        }
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopOAuthLinkPolling();
        oauthPopupRef.current = null;
        setOauthLinking(false);
        toast.error(String(event.data.error || 'Wimotek OAuth 绑定失败'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopOAuthLinkPolling();
    };
  }, [onUserUpdated, stopOAuthLinkPolling, toast]);

  const loadTabData = useCallback(async () => {
    try {
      if (tab === 'preferences') {
        const res = await apiRequest<{ sessions: SessionDeviceInfo[] }>('/api/sessions');
        setSessions(res.sessions);
      } else if (tab === 'domains') {
        const res = await apiRequest<{ domain: CustomDomainInfo | null; target_cname: string }>('/api/domains/me');
        setCustomDomainInfo(res.domain);
        setTargetCname(res.target_cname);
        if (res.domain) setDomainInput(res.domain.domain);
      } else if (tab === 'users' && isAdmin) {
        const [usersRes, sessRes] = await Promise.all([
          apiRequest<{ users: PublicUser[] }>('/api/admin/users'),
          apiRequest<{ sessions: AdminSessionDeviceInfo[] }>('/api/admin/sessions'),
        ]);
        setUsers(usersRes.users);
        setAdminSessions(sessRes.sessions);
      } else if (tab === 'settings' && isAdmin) {
        const res = await apiRequest<{ settings: SiteSettings }>('/api/admin/settings');
        setSettings(res.settings);
        setOauthClientSecretInput('');
        setClearOauthSecret(false);
        if (res.settings.remember_login_days > 0) {
          setLastFiniteRememberDays(res.settings.remember_login_days);
        }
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
      toast.error(err instanceof Error ? err.message : '加载控制台数据失败');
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
          homepage_template: prefTemplate === 'focus' ? 'focus' : prefTemplate,
          default_focus_mode: prefTemplate === 'focus',
          theme: prefTheme,
          password: prefPassword.trim() || undefined,
        },
      });
      onUserUpdated(res.user);
      onThemeChange?.(prefTheme);
      setPrefPassword('');
      toast.success('个人偏好设置已保存');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPref(false);
    }
  };

  const handleLinkWimotekOAuth = async () => {
    setOauthLinking(true);
    try {
      const { url } = await apiRequest<{ url: string }>('/api/auth/wimotek/url?mode=link');
      const popup = window.open(url, 'wimotek_oauth_link_popup', 'width=560,height=680');
      if (!popup) {
        setOauthLinking(false);
        toast.error('浏览器拦截了授权弹窗，请允许弹窗后重试');
        return;
      }
      oauthPopupRef.current = popup;
      stopOAuthLinkPolling();
      oauthPollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopOAuthLinkPolling();
        oauthPopupRef.current = null;
        setOauthLinking(false);
        try {
          const me = await apiRequest<{ user: PublicUser | null }>('/api/me');
          if (me.user && me.user.oauth_provider === 'wimotek') {
            onUserUpdated(me.user);
            toast.success('Wimotek OAuth 账号绑定成功');
          }
        } catch {
          // User closed popup without completing
        }
      }, 500);
    } catch (err) {
      setOauthLinking(false);
      toast.error(err instanceof Error ? err.message : '发起 Wimotek OAuth 绑定失败');
    }
  };

  const handleUnlinkWimotekOAuth = async () => {
    setOauthUnlinking(true);
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/me/oauth/wimotek', {
        method: 'DELETE',
      });
      onUserUpdated(res.user);
      toast.info('已解除 Wimotek OAuth 账号绑定');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解除绑定失败');
    } finally {
      setOauthUnlinking(false);
    }
  };

  // Remembered devices management & custom device remarks
  const startEditSessionNote = (session: SessionDeviceInfo) => {
    setEditingSessionId(session.id);
    setEditingSessionNote(session.device_note || '');
  };

  const handleSaveSessionNote = async (sessionId: string, adminScope = false) => {
    setSavingSessionNote(true);
    try {
      const endpoint = adminScope
        ? `/api/admin/sessions/${encodeURIComponent(sessionId)}`
        : `/api/sessions/${encodeURIComponent(sessionId)}`;
      const res = await apiRequest<{ ok: boolean; id: string; device_note: string }>(endpoint, {
        method: 'PUT',
        body: { device_note: editingSessionNote.trim() },
      });
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, device_note: res.device_note } : s)),
      );
      setAdminSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, device_note: res.device_note } : s)),
      );
      setEditingSessionId(null);
      setEditingSessionNote('');
      toast.success(res.device_note ? `设备备注已更新为「${res.device_note}」` : '已清空设备备注');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设备备注失败');
    } finally {
      setSavingSessionNote(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    try {
      await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      toast.success('已吊销该设备的登录会话');
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '吊销设备失败');
    }
  };

  const handleAdminRevokeSession = async (sessionId: string) => {
    try {
      await apiRequest(`/api/admin/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      toast.success('已移除该设备会话');
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '移除设备失败');
    }
  };

  const handleRevokeOtherSessions = async () => {
    try {
      const res = await apiRequest<{ revoked: number }>('/api/sessions/others', { method: 'DELETE' });
      toast.success(`已退出其他 ${res.revoked} 台已登录设备`);
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    }
  };

  // Custom Domain handlers
  const handleBindDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!domainInput.trim()) return;
    setDomainBusy(true);
    try {
      const res = await apiRequest<{ domain: CustomDomainInfo }>('/api/domains/me', {
        method: 'POST',
        body: { domain: domainInput.trim() },
      });
      setCustomDomainInfo(res.domain);
      setDomainInput(res.domain.domain);
      toast.success(`已绑定域名 ${res.domain.domain}，请添加 DNS 记录后点击验证`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '绑定域名失败');
    } finally {
      setDomainBusy(false);
    }
  };

  const handleVerifyDomain = async () => {
    setDomainBusy(true);
    try {
      const res = await apiRequest<{ verified: boolean; method: string | null; domain: CustomDomainInfo }>(
        '/api/domains/me/verify',
        { method: 'POST' },
      );
      setCustomDomainInfo(res.domain);
      if (res.verified) {
        toast.success(`DNS 解析验证通过 (${res.method?.toUpperCase()})，域名已立即生效`);
      } else {
        toast.warning('尚未检测到指向目标域名的 CNAME 记录，请等待 DNS 传播后重试');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '验证失败');
    } finally {
      setDomainBusy(false);
    }
  };

  const handleUnbindDomain = async () => {
    setDomainBusy(true);
    try {
      await apiRequest('/api/domains/me', { method: 'DELETE' });
      setCustomDomainInfo(null);
      setDomainInput('');
      toast.info('已解除自定义域名绑定');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解绑失败');
    } finally {
      setDomainBusy(false);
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

  const handleAdminUnlinkOAuth = async (target: PublicUser, identityId: number, label: string) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}/oauth/${identityId}`, { method: 'DELETE' });
      toast.success(`已解除 ${target.username} 的 OIDC 绑定（${label}）`);
      await loadTabData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解除 OIDC 绑定失败');
    }
  };

  // Save Site Settings & Plan Quotas
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingSettings(true);
    try {
      const payload: Record<string, unknown> = {
        ...settings,
        oauth_issuer: settings.oauth_issuer || settings.wimotek_issuer || 'https://auth.wimotek.com',
        oauth_client_id: settings.oauth_client_id || '',
        oauth_redirect_uri: settings.oauth_redirect_uri || '',
        oauth_allow_registration: settings.oauth_allow_registration !== false,
      };
      if (clearOauthSecret) {
        payload.clear_oauth_client_secret = true;
      } else if (oauthClientSecretInput.trim()) {
        payload.oauth_client_secret = oauthClientSecretInput.trim();
      }
      const res = await apiRequest<{ settings: SiteSettings }>('/api/admin/settings', {
        method: 'PUT',
        body: payload,
      });
      setSettings(res.settings);
      setOauthClientSecretInput('');
      setClearOauthSecret(false);
      if (res.settings.remember_login_days > 0) {
        setLastFiniteRememberDays(res.settings.remember_login_days);
      }
      onSiteUpdated?.(res.settings);
      toast.success(
        res.settings.oauth_linked
          ? '站点设置与套餐配额已保存并即时生效'
          : '配置已保存（wimotek/OAuth 尚未 Link 启用，点击「Link」校验通过后生效）',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingSettings(false);
    }
  };

  // Validate wimotek/OAuth configuration live and enable Link switch
  const handleLinkOAuth = async () => {
    if (!settings || oauthLinkBusy) return;
    setOauthLinkBusy(true);
    setOauthCheckError(null);
    try {
      const payload: Record<string, unknown> = {
        oauth_issuer: settings.oauth_issuer || settings.wimotek_issuer || 'https://auth.wimotek.com',
        oauth_client_id: settings.oauth_client_id || '',
        oauth_redirect_uri: settings.oauth_redirect_uri || '',
        oauth_allow_registration: settings.oauth_allow_registration !== false,
      };
      if (clearOauthSecret) {
        payload.clear_oauth_client_secret = true;
      } else if (oauthClientSecretInput.trim()) {
        payload.oauth_client_secret = oauthClientSecretInput.trim();
      }
      const res = await apiRequest<{
        ok: boolean;
        checks: OAuthConfigCheckItem[];
        settings: SiteSettings;
      }>('/api/admin/oauth/link', {
        method: 'POST',
        body: payload,
      });
      setOauthChecks(res.checks || []);
      setOauthCheckError(null);
      setSettings(res.settings);
      setOauthClientSecretInput('');
      setClearOauthSecret(false);
      onSiteUpdated?.(res.settings);
      toast.success('配置校验通过，wimotek/OAuth 已 Link 连接并启用');
    } catch (err) {
      if (err instanceof ApiError) {
        const checks = Array.isArray(err.data['checks'])
          ? (err.data['checks'] as OAuthConfigCheckItem[])
          : null;
        if (checks) setOauthChecks(checks);
        const nextSettings = err.data['settings'] as SiteSettings | undefined;
        if (nextSettings) {
          setSettings((prev) =>
            prev
              ? {
                  ...prev,
                  oauth_linked: nextSettings.oauth_linked,
                  wimotek_oauth_enabled: nextSettings.wimotek_oauth_enabled,
                  wimotek_env_ready: nextSettings.wimotek_env_ready,
                  oauth_credentials_ready: nextSettings.oauth_credentials_ready,
                }
              : nextSettings,
          );
          onSiteUpdated?.(nextSettings);
        }
        setOauthCheckError(err.message);
        toast.error(err.message);
      } else {
        const msg = err instanceof Error ? err.message : 'OAuth 配置校验失败';
        setOauthCheckError(msg);
        toast.error(msg);
      }
    } finally {
      setOauthLinkBusy(false);
    }
  };

  // Disable wimotek/OAuth Link switch without deleting saved config
  const handleUnlinkOAuth = async () => {
    if (!settings || oauthLinkBusy) return;
    setOauthLinkBusy(true);
    setOauthCheckError(null);
    try {
      const res = await apiRequest<{ ok: boolean; settings: SiteSettings }>('/api/admin/oauth/unlink', {
        method: 'POST',
      });
      setSettings(res.settings);
      onSiteUpdated?.(res.settings);
      toast.info('已断开 wimotek/OAuth Link（登录页统一登录入口已停用，已填参数已保留）');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '断开 Link 失败');
    } finally {
      setOauthLinkBusy(false);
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
    if (creatingToken) return;
    setTokenError(null);
    setCreatingToken(true);
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fallbackName = `API 令牌 ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const resolvedName = newTokenName.trim() || fallbackName;
    try {
      const res = await apiRequest<{
        id: number;
        name: string;
        token_prefix: string;
        raw_token: string;
        scopes: string;
        created_at: string;
      }>('/api/tokens', {
        method: 'POST',
        body: { name: resolvedName, scopes: newTokenScopes },
      });
      setRevealedToken(res.raw_token);
      setNewTokenName('');
      setTokens((prev) => [
        {
          id: res.id,
          name: res.name,
          token_prefix: res.token_prefix,
          scopes: res.scopes,
          last_used_at: null,
          expires_at: null,
          created_at: res.created_at,
        },
        ...prev.filter((item) => item.id !== res.id),
      ]);
      toast.success(`已生成 API 令牌「${res.name}」，请立即复制保存`);
      try {
        await loadTabData();
      } catch {
        // Non-fatal: new token is already appended optimistically and revealed above
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成 API 令牌失败';
      setTokenError(msg);
      toast.error(msg);
    } finally {
      setCreatingToken(false);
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

  const runMcpRpc = async (payload: Record<string, unknown>, successLabel: string) => {
    try {
      const res = await apiRequest<Record<string, unknown>>('/api/mcp', {
        method: 'POST',
        body: { jsonrpc: '2.0', id: Date.now(), ...payload },
      });
      setMcpTestOutput(JSON.stringify(res, null, 2));
      toast.success(successLabel);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'MCP 调用失败');
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success(`已复制 ${label}`),
      () => toast.error('复制失败，请手动复制'),
    );
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://nav.example.com';

  const publicMcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'nav-public-curator': {
          url: `${origin}/api/mcp`,
          headers: { Authorization: 'Bearer <ADMIN_SITE_TOKEN>' },
        },
      },
    },
    null,
    2,
  );

  const personalMcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'nav-personal': {
          url: `${origin}/api/mcp`,
          headers: { Authorization: 'Bearer <YOUR_PERSONAL_TOKEN>' },
        },
      },
    },
    null,
    2,
  );

  const publicAgentPrompt = `你是企业导航系统 nav 的公共收藏夹运营 Agent（连接 MCP 服务 ${origin}/api/mcp）。
【职责与权限边界】
1. 仅使用 *_site_* 工具管理企业公共收藏夹（user_id=0），严禁触碰任何用户的个人私有收藏。
2. 人工精修铁律：严禁覆盖 rating_source="manual" 或 pin_source="manual" 的条目；批量评分前先调用 get_quality_summary 与 list_site_bookmarks(unrated_only=true)。
【标准作业流 SOP】
- 新增公共资源：先调用 list_site_groups 确认分类，再调用 probe_link_health(url) 验证可达性，最后调用 create_site_bookmark 写入简洁中文描述。
- 质量巡检与评分：拉取待评估队列，综合权威性、稳定性与团队实用度，通过 batch_rate_site_bookmarks 写入 1-5★ 评分与 20 字内评语；不可达链接优先评 1★ 并向管理员汇报，不擅自删除被引用条目。
- 提示词同步：可随时调用 prompts/get(name="manage_public_navigation") 获取最新运营规范。`;

  const personalAgentPrompt = `你是用户的个人收藏夹与多桌面管理助手（通过用户自有 Token 连接 MCP 服务 ${origin}/api/mcp）。
【身份与数据隔离】
1. 所有操作均通过用户自有 Token 严格限定在本人账号空间内（*_my_*、list_my_desktops、create_my_desktop、add_desktop_card）。
2. 隐私默认原则：涉及内部后台、个人笔记、薪资/财务等敏感链接时，调用 create_my_bookmark 务必设置 is_public=false，确保不会出现在用户自定义域名的公开页中；适合分享的公开工具/文档设置 is_public=true。
【常用操作流程】
- 整理收藏：先调用 list_my_groups 与 list_my_bookmarks 了解现状，按主题新建分组 (create_my_group) 并用 update_my_bookmark 归类。
- 多桌面编排：调用 list_my_desktops 查看现有桌面（如“主桌面”“研发运维”），可按场景调用 create_my_desktop 建立专属桌面，再用 add_desktop_card(desktop_id, title, url) 放置高频快捷卡片。
- 提示词同步：可调用 prompts/get(name="manage_personal_bookmarks") 获取完整个人整理指令。`;

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode; adminOnly?: boolean }> = [
    { id: 'preferences', label: t(locale, 'adminPreferences'), icon: <Sliders className="w-4 h-4" /> },
    { id: 'domains', label: t(locale, 'adminDomains'), icon: <Globe className="w-4 h-4" /> },
    { id: 'quality', label: t(locale, 'adminQuality'), icon: <Star className="w-4 h-4" />, adminOnly: true },
    { id: 'users', label: t(locale, 'adminUsers'), icon: <Users className="w-4 h-4" />, adminOnly: true },
    { id: 'settings', label: t(locale, 'adminSettings'), icon: <Settings className="w-4 h-4" />, adminOnly: true },
    { id: 'analytics', label: t(locale, 'adminAnalytics'), icon: <BarChart3 className="w-4 h-4" />, adminOnly: true },
    { id: 'cron', label: t(locale, 'adminCron'), icon: <Clock className="w-4 h-4" />, adminOnly: true },
    { id: 'audit', label: t(locale, 'adminAudit'), icon: <FileText className="w-4 h-4" />, adminOnly: true },
    { id: 'mcp', label: t(locale, 'adminMcp'), icon: <Bot className="w-4 h-4" /> },
  ];

  const activeToolsList = mcpGuideMode === 'public' ? PUBLIC_MCP_TOOLS : PERSONAL_MCP_TOOLS;
  const activeConfigJson = mcpGuideMode === 'public' ? publicMcpConfigJson : personalMcpConfigJson;
  const activePrompt = mcpGuideMode === 'public' ? publicAgentPrompt : personalAgentPrompt;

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
          {/* TAB 1: Personal Preferences & Remembered Devices */}
          {tab === 'preferences' && (
            <div className="space-y-6">
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-white">账号偏好与首页设置</h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    自定义默认首页模板、外观主题、入口空间与搜索选项；已记住的设备再次打开将直达您的默认个人桌面。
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
                    <label htmlFor="pref-tpl" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      默认主页模式
                    </label>
                    <select
                      id="pref-tpl"
                      value={prefTemplate}
                      onChange={(e) => setPrefTemplate(e.target.value as HomepageTemplate | 'focus')}
                      className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="desktop">个人桌面（多桌面切换 + 主题一致搜索）</option>
                      <option value="focus">专注模式（单分组沉浸工作台 · Alt+Q 循环切换）</option>
                      <option value="command">工作台 (Command Desk)</option>
                      <option value="bento">网格卡片 (Bento Grid)</option>
                      <option value="directory">目录树 (Directory)</option>
                      <option value="compact">紧凑列表 (Compact List)</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="pref-theme" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      系统主题（默认跟随系统外观）
                    </label>
                    <select
                      id="pref-theme"
                      value={prefTheme}
                      onChange={(e) => setPrefTheme(e.target.value as 'light' | 'dark' | 'system')}
                      className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="system">跟随系统外观（默认）</option>
                      <option value="light">亮色主题</option>
                      <option value="dark">暗色主题</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="pref-scope" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      导航列表默认视图
                    </label>
                    <select
                      id="pref-scope"
                      value={prefScope}
                      onChange={(e) => setPrefScope(e.target.value as ScopeType)}
                      className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="mine">我的个人收藏 (mine)</option>
                      <option value="site">企业公共导航 (site)</option>
                    </select>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prefSearchSite}
                      onChange={(e) => setPrefSearchSite(e.target.checked)}
                    />
                    在「我的收藏」搜索时自动附带匹配企业公共导航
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

              {/* Wimotek OAuth / OIDC Account Linking (only shown when configured or already linked) */}
              {(site?.wimotek_configured ||
                user.oauth_provider === 'wimotek' ||
                (user.oauth_identities && user.oauth_identities.length > 0)) && (
                <section
                  data-testid="wimotek-oauth-link-section"
                  className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
                      <div>
                        <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                          wimotek/OAuth 统一账号绑定
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          已配置 wimotek/OAuth 统一单点登录；您可在此关联或解除 Wimotek 身份绑定。
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0">
                      {user.oauth_provider === 'wimotek' || (user.oauth_identities?.length ?? 0) > 0 ? (
                        <button
                          type="button"
                          disabled={oauthUnlinking}
                          onClick={handleUnlinkWimotekOAuth}
                          data-testid="unlink-wimotek-btn"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap disabled:opacity-60"
                        >
                          <Unlink className="w-3.5 h-3.5" />
                          {oauthUnlinking ? '解绑中…' : '解除 Wimotek 绑定'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={oauthLinking || !site?.wimotek_configured}
                          onClick={handleLinkWimotekOAuth}
                          data-testid="link-wimotek-btn"
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap disabled:opacity-50"
                        >
                          <Link2 className="w-3.5 h-3.5" />
                          {oauthLinking ? '等待 Wimotek 授权…' : '绑定 Wimotek 账号'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                    <span>
                      绑定状态：
                      {user.oauth_provider === 'wimotek' || (user.oauth_identities?.length ?? 0) > 0 ? (
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          已绑定
                          {user.oauth_identities?.[0]?.email ? ` · ${user.oauth_identities[0].email}` : ''}
                        </strong>
                      ) : (
                        <strong className="text-slate-700 dark:text-slate-300">未绑定</strong>
                      )}
                    </span>
                    <span>
                      服务状态：
                      {site?.wimotek_configured ? (
                        <strong className="text-emerald-600 dark:text-emerald-400">已就绪</strong>
                      ) : (
                        <strong className="text-amber-600 dark:text-amber-400">待管理员在站点设置中配置</strong>
                      )}
                    </span>
                  </div>
                  {user.has_local_password === false && (user.oauth_identities?.length ?? 0) <= 1 && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      当前账号仅配置了 OIDC 登录方式，为防止账号锁定，解绑前请先在上方设置本地登录密码。
                    </p>
                  )}
                </section>
              )}

              {/* Remembered Devices / Active Sessions */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Laptop className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-white">已记住的登录设备</h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        勾选「记住此设备」的终端将通过 HttpOnly 安全会话保持{' '}
                        {(site?.remember_login_days ?? 0) === 0
                          ? '永久免登录'
                          : `${site?.remember_login_days ?? 0} 天免登录`}
                        ，再次访问直达个人桌面，可自定义设备备注方便识别。
                      </p>
                    </div>
                  </div>
                  {sessions.length > 1 && (
                    <button
                      type="button"
                      onClick={handleRevokeOtherSessions}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      退出其他所有设备
                    </button>
                  )}
                </div>

                {sessions.length === 0 ? (
                  <p className="text-xs text-slate-500">当前无活跃设备记录。</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {sessions.map((s) => {
                      const isPerm = Boolean(s.is_permanent || !s.expires_at);
                      const isEditing = editingSessionId === s.id;
                      return (
                        <div key={s.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                          <div className="space-y-1 min-w-0 flex-1">
                            <p className="font-semibold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span>{s.device_name}</span>
                              {s.device_note && !isEditing && (
                                <span
                                  data-testid={`device-note-${s.id}`}
                                  className="px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-medium text-[11px]"
                                >
                                  备注：{s.device_note}
                                </span>
                              )}
                              {s.is_current && (
                                <span className="font-normal text-emerald-600 dark:text-emerald-400">· 当前设备</span>
                              )}
                              <span className="font-normal text-slate-500 dark:text-slate-400">
                                · {isPerm ? '永久免登录' : s.remember_device ? '免登录设备' : '仅本次会话'}
                              </span>
                            </p>
                            {isEditing && (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleSaveSessionNote(s.id, false);
                                }}
                                className="flex flex-wrap items-center gap-2 pt-1"
                              >
                                <input
                                  type="text"
                                  maxLength={60}
                                  value={editingSessionNote}
                                  onChange={(e) => setEditingSessionNote(e.target.value)}
                                  placeholder="输入设备备注（如：公司 MacBook / 家里电脑）"
                                  data-testid="device-note-input"
                                  className="w-full sm:w-64 px-2.5 py-1 text-xs rounded-lg border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                                />
                                <button
                                  type="submit"
                                  disabled={savingSessionNote}
                                  data-testid="save-device-note-btn"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                                >
                                  <Check className="w-3 h-3" />
                                  保存
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSessionId(null);
                                    setEditingSessionNote('');
                                  }}
                                  className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                >
                                  取消
                                </button>
                              </form>
                            )}
                            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              IP {s.ip} · 最近活跃 {s.last_seen_at.slice(0, 19).replace('T', ' ')} ·{' '}
                              {isPerm ? '有效期：永久' : `有效期至 ${s.expires_at!.slice(0, 10)}`}
                            </p>
                          </div>
                          <div className="flex items-center gap-3 shrink-0 self-start sm:self-center">
                            {!isEditing && (
                              <button
                                type="button"
                                onClick={() => startEditSessionNote(s)}
                                data-testid={`edit-device-note-${s.id}`}
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                <Pencil className="w-3 h-3" />
                                {s.device_note ? '改备注' : '设备注'}
                              </button>
                            )}
                            {!s.is_current && (
                              <button
                                type="button"
                                onClick={() => handleRevokeSession(s.id)}
                                className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                              >
                                移除设备
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 1B: Custom Domain Binding & DNS Verification (All Users) */}
          {tab === 'domains' && (
            <div className="space-y-6">
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-white">自定义域名绑定与解析验证</h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    绑定自有域名并完成 DNS 验证后：未登录访客打开该域名将展示您的<strong>个人公开页</strong>；本人登录状态下打开同一域名则直接展示<strong>全部个人收藏（含私有书签）</strong>。
                  </p>
                </div>

                <form onSubmit={handleBindDomain} className="flex flex-wrap items-end gap-3">
                  <div className="space-y-1.5 flex-1 min-w-[240px] max-w-md">
                    <label htmlFor="custom-domain-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      个人专属域名 (FQDN)
                    </label>
                    <input
                      id="custom-domain-input"
                      type="text"
                      required
                      value={domainInput}
                      onChange={(e) => setDomainInput(e.target.value)}
                      placeholder="例如 nav.yourdomain.com"
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={domainBusy}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap disabled:opacity-60"
                  >
                    {customDomainInfo ? '更换并重新绑定' : '绑定域名'}
                  </button>
                </form>

                {customDomainInfo && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                          <span className="text-base font-mono font-semibold text-slate-900 dark:text-white">
                            {customDomainInfo.domain}
                          </span>
                        </div>
                        <p className="text-xs">
                          {customDomainInfo.status === 'verified' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              DNS 验证通过 · 已启用访问
                              {customDomainInfo.verified_at
                                ? `（验证于 ${customDomainInfo.verified_at.slice(0, 19).replace('T', ' ')}）`
                                : ''}
                            </span>
                          ) : (
                            <span className="text-amber-600 dark:text-amber-400 font-medium">
                              待 DNS 解析验证 · 只需在域名服务商添加下方 CNAME 记录即可完成校验与访问接入
                            </span>
                          )}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {customDomainInfo.status === 'verified' && onVisitCustomDomain && (
                          <button
                            type="button"
                            onClick={() => onVisitCustomDomain(customDomainInfo.domain)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            访问域名页面
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={domainBusy}
                          onClick={handleVerifyDomain}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${domainBusy ? 'animate-spin' : ''}`} />
                          验证 CNAME 解析
                        </button>
                        <button
                          type="button"
                          disabled={domainBusy}
                          onClick={handleUnbindDomain}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                        >
                          解除绑定
                        </button>
                      </div>
                    </div>

                    {customDomainInfo.last_error && customDomainInfo.status !== 'verified' && (
                      <p role="alert" className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                        {customDomainInfo.last_error}
                      </p>
                    )}

                    {/* Primary Required DNS Record: CNAME Only */}
                    <div className="overflow-x-auto pt-2" data-testid="domain-cname-table">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                            <th className="py-2 pr-3 font-medium">记录类型</th>
                            <th className="py-2 pr-3 font-medium">主机记录 (Host)</th>
                            <th className="py-2 pr-3 font-medium">指向目标 (Target)</th>
                            <th className="py-2 text-right font-medium">复制</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70 font-mono">
                          <tr>
                            <td className="py-2.5 pr-3 font-semibold text-indigo-700 dark:text-indigo-400">CNAME</td>
                            <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-200 break-all">
                              {customDomainInfo.domain}
                            </td>
                            <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-200 break-all">
                              {customDomainInfo.cname_target || targetCname}
                            </td>
                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => copyText(customDomainInfo.cname_target || targetCname, 'CNAME 目标')}
                                className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-sans"
                              >
                                <Copy className="w-3 h-3" />
                                复制
                              </button>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      CNAME 同时承担「域名归属校验」与「流量指向本站」两项作用；若未配置 CNAME（或 A 记录）将流量指向本站，浏览器访问该域名无法生效。
                    </p>

                    {/* Optional Collapsed TXT Fallback for CDN Proxy Flattening */}
                    <details
                      data-testid="domain-txt-fallback-details"
                      className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs"
                    >
                      <summary className="cursor-pointer font-medium text-slate-600 dark:text-slate-300 select-none">
                        CDN 代理 / CNAME 拉平场景备用 TXT 校验（可选，一般无需配置）
                      </summary>
                      <div className="mt-2.5 space-y-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <p>
                          仅当您开启 Cloudflare 橙云代理等 CDN 导致外部无法直接查到原始 CNAME 记录时，才需添加下方 TXT 记录辅助验证归属（仍需保持反向代理/回源指向本站才能访问）。
                        </p>
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono text-slate-700 dark:text-slate-200">
                          <span className="break-all">
                            TXT {customDomainInfo.txt_host} → {customDomainInfo.verification_token}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyText(customDomainInfo.verification_token, 'TXT 验证值')}
                            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-sans shrink-0"
                          >
                            <Copy className="w-3 h-3" />
                            复制 TXT 值
                          </button>
                        </div>
                      </div>
                    </details>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 1C: Content Quality Rating & Pin Console */}
          {tab === 'quality' && isAdmin && <QualityConsolePanel onRefreshNav={onRefreshNav} />}

          {/* TAB 2: Users, RBAC & All Logged-In Devices */}
          {tab === 'users' && isAdmin && (
            <div className="space-y-6">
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
                      <th className="py-2.5 pr-4 font-medium">OIDC 身份绑定</th>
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
                      const identities = u.oauth_identities ?? [];
                      const isSoleLoginMethod = u.has_local_password === false && identities.length <= 1;
                      return (
                        <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 pr-4">
                            <p className="font-semibold text-slate-900 dark:text-slate-100">
                              {u.display_name}
                              {isSelf && <span className="ml-1.5 text-xs font-normal text-blue-600">· 当前登录</span>}
                            </p>
                            <p className="text-xs text-slate-500 font-mono">
                              @{u.username} · {u.email}
                              {u.custom_domain ? ` · ${u.custom_domain}` : ''}
                            </p>
                          </td>
                          <td className="py-3 pr-4 text-xs font-mono text-slate-700 dark:text-slate-300">
                            {u.role} / {u.tier}
                          </td>
                          <td className="py-3 pr-4 text-xs">
                            {identities.length === 0 ? (
                              <span className="text-slate-400">未绑定</span>
                            ) : (
                              <div className="space-y-1">
                                {identities.map((ident) => (
                                  <div
                                    key={ident.id}
                                    data-testid={`user-oidc-identity-${u.id}-${ident.id}`}
                                    className="flex items-center gap-2 text-slate-700 dark:text-slate-300"
                                  >
                                    <span className="font-mono text-[11px] truncate max-w-[180px]">
                                      {ident.provider} · {ident.email || ident.provider_sub}
                                    </span>
                                    <button
                                      type="button"
                                      data-testid={`admin-unlink-oidc-${u.id}-${ident.id}`}
                                      onClick={() =>
                                        handleAdminUnlinkOAuth(
                                          u,
                                          ident.id,
                                          ident.email || ident.provider_sub,
                                        )
                                      }
                                      title={
                                        isSoleLoginMethod
                                          ? '该用户未设置本地密码，解绑前请先为其设置本地密码'
                                          : '解除该用户的 OIDC 绑定'
                                      }
                                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-red-600 dark:text-red-400 hover:underline whitespace-nowrap shrink-0"
                                    >
                                      <Unlink className="w-3 h-3" />
                                      解绑
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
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

            {/* Admin-wide Logged-in Devices & Custom Remarks */}
            <section
              data-testid="admin-sessions-section"
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
            >
              <div className="flex items-center gap-2">
                <Laptop className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    已登录设备与自定义备注（全站管理）
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    查看所有活跃及免登录终端，可为每台设备定义备注名称（如「财务主机」「CEO MacBook」）或强制下线。
                  </p>
                </div>
              </div>

              {adminSessions.length === 0 ? (
                <p className="text-xs text-slate-500">当前无活跃登录设备。</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {adminSessions.map((s) => {
                    const isPerm = Boolean(s.is_permanent || !s.expires_at);
                    const isEditing = editingSessionId === s.id;
                    return (
                      <div key={s.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="space-y-1 min-w-0 flex-1">
                          <p className="font-semibold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>{s.display_name}</span>
                            <span className="font-mono font-normal text-slate-400">@{s.username}</span>
                            <span className="text-slate-600 dark:text-slate-300">· {s.device_name}</span>
                            {s.device_note && !isEditing && (
                              <span
                                data-testid={`admin-device-note-${s.id}`}
                                className="px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-medium text-[11px]"
                              >
                                备注：{s.device_note}
                              </span>
                            )}
                            {s.is_current && (
                              <span className="font-normal text-emerald-600 dark:text-emerald-400">· 当前设备</span>
                            )}
                          </p>
                          {isEditing && (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSaveSessionNote(s.id, true);
                              }}
                              className="flex flex-wrap items-center gap-2 pt-1"
                            >
                              <input
                                type="text"
                                maxLength={60}
                                value={editingSessionNote}
                                onChange={(e) => setEditingSessionNote(e.target.value)}
                                placeholder="为该设备定义备注（如：公司前台电脑）"
                                data-testid="admin-device-note-input"
                                className="w-full sm:w-64 px-2.5 py-1 text-xs rounded-lg border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                              />
                              <button
                                type="submit"
                                disabled={savingSessionNote}
                                data-testid="admin-save-device-note-btn"
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                              >
                                <Check className="w-3 h-3" />
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingSessionId(null);
                                  setEditingSessionNote('');
                                }}
                                className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                              >
                                取消
                              </button>
                            </form>
                          )}
                          <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            IP {s.ip} · {isPerm ? '永久免登录' : s.remember_device ? `免登录至 ${s.expires_at!.slice(0, 10)}` : '仅本次会话'} · 最近活跃 {s.last_seen_at.slice(0, 19).replace('T', ' ')}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 self-start sm:self-center">
                          {!isEditing && (
                            <button
                              type="button"
                              onClick={() => startEditSessionNote(s)}
                              data-testid={`admin-edit-device-note-${s.id}`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              <Pencil className="w-3 h-3" />
                              {s.device_note ? '改备注' : '设备注'}
                            </button>
                          )}
                          {!s.is_current && (
                            <button
                              type="button"
                              onClick={() => handleAdminRevokeSession(s.id)}
                              className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                            >
                              强制下线
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
            </div>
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

                {/* Configurable Remember-Login Duration (Default 30 Days / Custom Days / Permanent) */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3 max-w-2xl">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="set-remember-days"
                        className="block text-xs font-semibold text-slate-800 dark:text-slate-200"
                      >
                        记住设备免登录时长（默认 30 天，支持自定义天数或永久）
                      </label>
                      <span
                        data-testid="remember-login-policy-status"
                        className={`text-xs font-semibold px-2.5 py-0.5 rounded-md whitespace-nowrap ${
                          settings.remember_login_days === 0
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70'
                            : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70'
                        }`}
                      >
                        当前：{settings.remember_login_days === 0 ? '永久免登录' : `${settings.remember_login_days} 天免登录`}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      设为永久时，用户勾选「记住此设备」后会话将永不过期（主动退出、移除设备或禁用账号时仍立即失效）。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="免登录快捷时长">
                    {[
                      { days: 0, label: '永久（默认）' },
                      { days: 7, label: '7 天' },
                      { days: 30, label: '30 天' },
                      { days: 90, label: '90 天' },
                      { days: 365, label: '365 天' },
                    ].map((preset) => {
                      const active = settings.remember_login_days === preset.days;
                      return (
                        <button
                          key={preset.days}
                          type="button"
                          onClick={() => {
                            if (preset.days > 0) setLastFiniteRememberDays(preset.days);
                            setSettings({ ...settings, remember_login_days: preset.days });
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-1">
                    <div className="flex items-center gap-2">
                      <input
                        id="set-remember-days"
                        data-testid="remember-login-days-input"
                        type="number"
                        min={1}
                        max={3650}
                        disabled={settings.remember_login_days === 0}
                        value={settings.remember_login_days === 0 ? lastFiniteRememberDays : settings.remember_login_days}
                        onChange={(e) => {
                          const v = Math.max(1, Math.min(3650, Math.floor(Number(e.target.value) || 1)));
                          setLastFiniteRememberDays(v);
                          setSettings({ ...settings, remember_login_days: v });
                        }}
                        className="w-28 px-3 py-1.5 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 disabled:opacity-50"
                      />
                      <span className="text-xs text-slate-600 dark:text-slate-400">天（1 ~ 3650）</span>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                      <input
                        id="set-remember-permanent"
                        data-testid="remember-login-permanent-checkbox"
                        type="checkbox"
                        checked={settings.remember_login_days === 0}
                        onChange={(e) => {
                          if (e.target.checked) {
                            if (settings.remember_login_days > 0) {
                              setLastFiniteRememberDays(settings.remember_login_days);
                            }
                            setSettings({ ...settings, remember_login_days: 0 });
                          } else {
                            setSettings({
                              ...settings,
                              remember_login_days: lastFiniteRememberDays > 0 ? lastFiniteRememberDays : 30,
                            });
                          }
                        }}
                        className="rounded border-slate-300 dark:border-slate-700 accent-blue-600"
                      />
                      设为永久免登录
                    </label>
                  </div>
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

              {/* wimotek/OAuth (OIDC 1.0 + PKCE S256) — Strictly 4 Configurable Parameters + Registration Switch */}
              <div
                data-testid="admin-wimotek-oauth-section"
                className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 max-w-3xl">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      wimotek/OAuth 统一单点登录配置（OIDC 自动发现）
                    </h2>
                  </div>

                  {/* Explicit Link Switch: SSO stays OFF until live configuration check passes */}
                  <div className="flex items-center gap-3">
                    <span
                      data-testid="admin-oauth-ready-status"
                      className={`text-xs font-medium ${
                        settings.oauth_linked && settings.wimotek_env_ready
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {settings.oauth_linked && settings.wimotek_env_ready
                        ? '已 Link 启用 · 登录页已展示统一登录入口'
                        : settings.oauth_credentials_ready
                          ? '参数已保存 · 未启用（点击 Link 校验后启用）'
                          : '未启用 · 填写 4 项参数后点击 Link 校验启用'}
                    </span>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(settings.oauth_linked)}
                      aria-label="wimotek/OAuth Link 开关"
                      data-testid="admin-oauth-link-switch"
                      disabled={oauthLinkBusy}
                      onClick={() => {
                        if (settings.oauth_linked) {
                          void handleUnlinkOAuth();
                        } else {
                          void handleLinkOAuth();
                        }
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-50 ${
                        settings.oauth_linked
                          ? 'bg-emerald-600 dark:bg-emerald-500'
                          : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                          settings.oauth_linked ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-3xl">
                  配置以下 4 项参数后默认处于未启用状态；只有点击 <strong>Link</strong> 开关并通过实时 OIDC Discovery（
                  <code className="font-mono">{'{OAUTH_ISSUER}'}/.well-known/openid-configuration</code>
                  ）与 JWKS 公钥校验后，登录页才会正式启用 wimotek/OAuth 统一单点登录。
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
                  {/* 1. OAUTH_ISSUER */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="set-oauth-issuer"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      OIDC 签发地址 (<code className="font-mono">OAUTH_ISSUER</code>)
                    </label>
                    <input
                      id="set-oauth-issuer"
                      data-testid="admin-oauth-issuer-input"
                      type="url"
                      value={settings.oauth_issuer || settings.wimotek_issuer || 'https://auth.wimotek.com'}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          oauth_issuer: e.target.value,
                          wimotek_issuer: e.target.value,
                        })
                      }
                      placeholder="https://auth.wimotek.com"
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  {/* 2. OAUTH_CLIENT_ID */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="set-oauth-client-id"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      客户端 ID (<code className="font-mono">OAUTH_CLIENT_ID</code>)
                    </label>
                    <input
                      id="set-oauth-client-id"
                      data-testid="admin-oauth-client-id-input"
                      type="text"
                      value={settings.oauth_client_id || ''}
                      onChange={(e) => setSettings({ ...settings, oauth_client_id: e.target.value })}
                      placeholder="wimotek_1577b4b7f516"
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  {/* 3. OAUTH_CLIENT_SECRET (Write-only, AES-256-GCM encrypted at rest) */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="set-oauth-client-secret"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        客户端密钥 (<code className="font-mono">OAUTH_CLIENT_SECRET</code>)
                      </label>
                      <span
                        data-testid="admin-oauth-secret-status"
                        className={`text-[11px] font-medium ${
                          settings.oauth_client_secret_configured && !clearOauthSecret
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {clearOauthSecret
                          ? '保存后清除库内密钥'
                          : settings.oauth_client_secret_configured
                            ? settings.oauth_client_secret_source === 'db'
                              ? '已加密保存（仅写入）'
                              : '已通过环境变量配置'
                            : '未配置'}
                      </span>
                    </div>
                    <input
                      id="set-oauth-client-secret"
                      data-testid="admin-oauth-client-secret-input"
                      type="password"
                      autoComplete="new-password"
                      value={oauthClientSecretInput}
                      onChange={(e) => {
                        setOauthClientSecretInput(e.target.value);
                        if (clearOauthSecret) setClearOauthSecret(false);
                      }}
                      placeholder={
                        settings.oauth_client_secret_configured
                          ? '已配置密钥（留空保持不变，输入新值可轮换）'
                          : '请输入客户端密钥（服务端加密存储，永不回显）'
                      }
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                    {settings.oauth_client_secret_source === 'db' && !clearOauthSecret && (
                      <button
                        type="button"
                        onClick={() => {
                          setOauthClientSecretInput('');
                          setClearOauthSecret(true);
                        }}
                        className="text-[11px] text-red-600 dark:text-red-400 hover:underline"
                      >
                        清除已加密保存的密钥
                      </button>
                    )}
                  </div>

                  {/* 4. OAUTH_REDIRECT_URI */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="set-oauth-redirect-uri"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        回调地址 (<code className="font-mono">OAUTH_REDIRECT_URI</code>)
                      </label>
                      <div className="flex items-center gap-2.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            setSettings({ ...settings, oauth_redirect_uri: `${origin}/auth/callback` })
                          }
                          className="text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                        >
                          填入当前站点回调
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              settings.oauth_redirect_uri || `${origin}/auth/callback`,
                              'OAUTH_REDIRECT_URI',
                            )
                          }
                          className="inline-flex items-center gap-0.5 text-slate-600 dark:text-slate-300 hover:underline whitespace-nowrap"
                        >
                          <Copy className="w-3 h-3" />
                          复制
                        </button>
                      </div>
                    </div>
                    <input
                      id="set-oauth-redirect-uri"
                      data-testid="admin-oauth-redirect-uri-input"
                      type="url"
                      value={settings.oauth_redirect_uri || ''}
                      onChange={(e) => setSettings({ ...settings, oauth_redirect_uri: e.target.value })}
                      placeholder={`${origin}/auth/callback`}
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                {/* First-time OIDC user registration switch (Default ON) */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 max-w-3xl space-y-1.5">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="admin-oauth-allow-reg-checkbox"
                      checked={settings.oauth_allow_registration !== false}
                      onChange={(e) =>
                        setSettings({ ...settings, oauth_allow_registration: e.target.checked })
                      }
                      className="rounded border-slate-300 dark:border-slate-700 accent-blue-600"
                    />
                    允许首次 OIDC 登录用户注册新账号（默认开启）
                  </label>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed pl-5">
                    开启时，首次通过 wimotek/OAuth 登录的用户可选择「绑定已有本地账号」或「注册新标准账号」；关闭时，仅允许绑定已有本地账号，后端注册接口将严格返回 403 拒绝创建新账号。
                  </p>
                </div>

                {/* Live Validation & Link / Unlink Action Bar */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 max-w-3xl space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {settings.oauth_linked
                          ? '当前状态：已 Link 连接并对外启用'
                          : '当前状态：未 Link（登录页隐藏 wimotek/OAuth 入口）'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        点击 Link 时系统将实时校验 Issuer、Client ID、Client Secret、回调地址及 OIDC Discovery / JWKS 端点，全部通过后才会启用。
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {settings.oauth_linked ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleLinkOAuth()}
                            disabled={oauthLinkBusy}
                            data-testid="admin-oauth-reverify-btn"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${oauthLinkBusy ? 'animate-spin' : ''}`} />
                            重新校验
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleUnlinkOAuth()}
                            disabled={oauthLinkBusy}
                            data-testid="admin-oauth-unlink-btn"
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                            断开 Link 停用
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleLinkOAuth()}
                          disabled={oauthLinkBusy}
                          data-testid="admin-oauth-link-btn"
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                        >
                          <Link2 className="w-3.5 h-3.5" />
                          {oauthLinkBusy ? '正在校验 OIDC 配置…' : '校验配置并 Link 启用'}
                        </button>
                      )}
                    </div>
                  </div>

                  {oauthCheckError && (
                    <div
                      role="alert"
                      data-testid="admin-oauth-check-error"
                      className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                    >
                      {oauthCheckError}
                    </div>
                  )}

                  {oauthChecks && oauthChecks.length > 0 && (
                    <div
                      data-testid="admin-oauth-checks"
                      className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3"
                    >
                      {oauthChecks.map((item) => (
                        <div key={item.id} className="py-2 flex items-start justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-medium text-slate-800 dark:text-slate-200">{item.label}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 break-all mt-0.5">
                              {item.detail}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 font-mono text-[11px] font-semibold ${
                              item.ok
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {item.ok ? 'PASS' : 'FAIL'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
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
                  {
                    label: '当前不可达链接',
                    value: analytics.summary.unreachable_count,
                    danger: analytics.summary.unreachable_count > 0,
                  },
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

          {/* TAB 7: API Tokens, Dual-Mode MCP Endpoint, Prompts & Webhooks */}
          {tab === 'mcp' && (
            <div className="space-y-6">
              {/* API Token Manager */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div>
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      自有 API / MCP 访问令牌
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {isAdmin
                      ? '管理员可按需签发「公共收藏夹管理」「个人收藏夹管理」或「全权限」令牌；非管理员令牌自动锁定为本人空间。'
                      : '签发个人专属 Token 后，可通过 MCP 协议让 AI Agent 直接整理您的个人分组、收藏书签与多桌面卡片。'}
                  </p>
                </div>

                <form onSubmit={handleCreateToken} className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2.5 items-center">
                  <input
                    type="text"
                    value={newTokenName}
                    onChange={(e) => {
                      setNewTokenName(e.target.value);
                      if (tokenError) setTokenError(null);
                    }}
                    placeholder="令牌名称（留空自动命名，例如 Cursor Agent）"
                    data-testid="api-token-name-input"
                    className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                  <select
                    aria-label="Token scopes"
                    value={newTokenScopes}
                    onChange={(e) => setNewTokenScopes(e.target.value)}
                    className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {isAdmin ? (
                      <>
                        <option value="site:read,site:write,personal:read,personal:write,mcp">
                          公共 + 个人全权限 (site + personal + mcp)
                        </option>
                        <option value="site:read,site:write,mcp">
                          仅公共收藏夹管理 (site:read,site:write,mcp)
                        </option>
                        <option value="personal:read,personal:write,mcp">
                          仅个人收藏夹与桌面 (personal:read,personal:write,mcp)
                        </option>
                      </>
                    ) : (
                      <>
                        <option value="personal:read,personal:write,mcp">
                          个人收藏夹与桌面读写 (personal:read,personal:write,mcp)
                        </option>
                        <option value="personal:read,mcp">
                          个人收藏夹只读 (personal:read,mcp)
                        </option>
                      </>
                    )}
                  </select>
                  <button
                    type="submit"
                    disabled={creatingToken}
                    data-testid="create-api-token-btn"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap disabled:opacity-60"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {creatingToken ? '生成中…' : '生成 API 令牌'}
                  </button>
                </form>

                {tokenError && (
                  <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                    {tokenError}
                  </p>
                )}

                {revealedToken && (
                  <div
                    data-testid="revealed-api-token"
                    className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300 mb-0.5">
                        已生成新令牌（仅展示一次，请立即复制到 MCP / API 客户端配置中）：
                      </p>
                      <code className="text-xs font-mono text-emerald-950 dark:text-emerald-100 break-all">
                        {revealedToken}
                      </code>
                    </div>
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
                    <div key={tok.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{tok.name}</span>
                        <span className="ml-2 font-mono text-slate-400">{tok.token_prefix}…</span>
                        <span className="ml-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          · {tok.scopes}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRevokeToken(tok.id)}
                        className="text-red-600 dark:text-red-400 hover:underline self-start sm:self-center shrink-0"
                      >
                        吊销
                      </button>
                    </div>
                  ))}
                  {tokens.length === 0 && (
                    <p className="py-2 text-slate-500">尚未签发令牌，上方可一键生成用于 MCP Agent 的访问令牌。</p>
                  )}
                </div>
              </section>

              {/* MCP Protocol, Tool Reference, Prompts & Interactive Test */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Bot className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      MCP (Model Context Protocol) 接口规范与提示词
                    </h2>
                  </div>

                  {/* Segmented Mode Toggle: Public vs Personal MCP */}
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 p-0.5 bg-slate-50 dark:bg-slate-950 self-start">
                    <button
                      type="button"
                      onClick={() => setMcpGuideMode('public')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        mcpGuideMode === 'public'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      公共收藏夹 MCP（管理员）
                    </button>
                    <button
                      type="button"
                      onClick={() => setMcpGuideMode('personal')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        mcpGuideMode === 'personal'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      个人收藏夹 MCP（自有 Token）
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>MCP 客户端配置 (Claude Desktop / Cursor / Windsurf)</span>
                      <button
                        type="button"
                        onClick={() => copyText(activeConfigJson, 'MCP 客户端配置')}
                        className="text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        复制 JSON
                      </button>
                    </div>
                    <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto">
                      {activeConfigJson}
                    </pre>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>
                        {mcpGuideMode === 'public'
                          ? '公共收藏夹运营 Agent 推荐提示词 (prompts/get)'
                          : '个人收藏夹与多桌面 Agent 推荐提示词 (prompts/get)'}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(activePrompt, 'Agent 提示词')}
                        className="text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        复制提示词
                      </button>
                    </div>
                    <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono whitespace-pre-wrap leading-relaxed">
                      {activePrompt}
                    </pre>
                  </div>
                </div>

                {/* Structured Tool Reference Table */}
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {mcpGuideMode === 'public' ? '公共收藏夹 MCP 工具清单' : '个人收藏夹与多桌面 MCP 工具清单'}
                  </h3>
                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                          <th className="py-2 px-3 font-medium">Tool Name</th>
                          <th className="py-2 px-3 font-medium">所需权限</th>
                          <th className="py-2 px-3 font-medium">功能说明</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {activeToolsList.map((item) => (
                          <tr key={item.name}>
                            <td className="py-2 px-3 font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                              {item.name}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {item.scope}
                            </td>
                            <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{item.desc}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Live Interactive MCP Test Buttons */}
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => runMcpRpc({ method: 'tools/list', params: {} }, 'MCP tools/list 查询成功')}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      在线测试 tools/list
                    </button>
                    <button
                      type="button"
                      onClick={() => runMcpRpc({ method: 'prompts/list', params: {} }, 'MCP prompts/list 查询成功')}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      测试 prompts/list
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        runMcpRpc(
                          {
                            method: 'prompts/get',
                            params: {
                              name: mcpGuideMode === 'public' ? 'manage_public_navigation' : 'manage_personal_bookmarks',
                              arguments: {},
                            },
                          },
                          'MCP prompts/get 获取成功',
                        )
                      }
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      测试 prompts/get
                    </button>
                    {mcpGuideMode === 'public' ? (
                      <button
                        type="button"
                        onClick={() =>
                          runMcpRpc(
                            {
                              method: 'tools/call',
                              params: { name: 'get_quality_summary', arguments: {} },
                            },
                            'MCP get_quality_summary 调用成功',
                          )
                        }
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        测试 get_quality_summary
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          runMcpRpc(
                            {
                              method: 'tools/call',
                              params: { name: 'list_my_desktops', arguments: {} },
                            },
                            'MCP list_my_desktops 调用成功',
                          )
                        }
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        测试 list_my_desktops
                      </button>
                    )}
                  </div>

                  {mcpTestOutput && (
                    <pre className="p-3.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono overflow-x-auto max-h-64">
                      {mcpTestOutput}
                    </pre>
                  )}
                </div>
              </section>

              {/* Webhooks (Admin only) */}
              {isAdmin && (
                <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <Webhook className="w-4 h-4 text-blue-600 dark:text-blue-400" />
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
