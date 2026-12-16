import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, ShieldCheck, X } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { PublicUser, SiteInfo } from '../types/nav';
import { useToast } from './ToastProvider';

interface AuthModalProps {
  open: boolean;
  site: SiteInfo | null;
  onClose: () => void;
  onAuthenticated: (user: PublicUser) => Promise<void>;
}

export function AuthModal({ open, site, onClose, onAuthenticated }: AuthModalProps) {
  const toast = useToast();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  // Reset transient loading/OAuth states whenever modal opens or closes
  useEffect(() => {
    stopPolling();
    popupRef.current = null;
    setSubmitting(false);
    setOauthConnecting(false);
    setError(null);
  }, [open]);

  // Strict same-origin postMessage listener for Wimotek OAuth popup
  useEffect(() => {
    if (!open) return;
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        try {
          const me = await apiRequest<{ user: PublicUser | null }>('/api/me');
          if (me.user) {
            toast.success(`已通过 Wimotek OAuth 登录：${me.user.display_name}`);
            await onAuthenticated(me.user);
            onClose();
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : '恢复登录态失败，请重试');
        }
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        setError(String(event.data.error || 'Wimotek OAuth 认证失败'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPolling();
    };
  }, [open, onAuthenticated, onClose, toast]);

  if (!open) return null;

  const rememberDays = site?.remember_login_days ?? 0;
  const rememberLabel = rememberDays === 0 ? '永久免登录' : `${rememberDays} 天免登录`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    // Cancel any in-flight OAuth wait when submitting local credentials
    stopPolling();
    popupRef.current = null;
    setOauthConnecting(false);
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await apiRequest<{
          token: string;
          remember_device: boolean;
          remember_login_days?: number;
          user: PublicUser;
        }>('/api/auth/login', {
          method: 'POST',
          body: {
            username: username.trim(),
            password,
            remember_device: rememberDevice,
            turnstile_token: turnstileToken || undefined,
          },
        });
        setAuthToken(res.token);
        const effDays = res.remember_login_days ?? rememberDays;
        const effLabel = effDays === 0 ? '永久免登录' : `${effDays} 天免登录`;
        toast.success(
          res.remember_device
            ? `欢迎回来，${res.user.display_name}（已记住此设备 · ${effLabel}，下次直达个人桌面）`
            : `欢迎回来，${res.user.display_name}`,
        );
        await onAuthenticated(res.user);
        onClose();
      } else {
        const res = await apiRequest<{ token: string; remember_device: boolean; user: PublicUser }>('/api/auth/register', {
          method: 'POST',
          body: {
            username: username.trim(),
            email: email.trim(),
            display_name: displayName.trim() || username.trim(),
            password,
            remember_device: rememberDevice,
            turnstile_token: turnstileToken || undefined,
          },
        });
        setAuthToken(res.token);
        toast.success('账号注册成功并已自动登录');
        await onAuthenticated(res.user);
        onClose();
      }
    } catch (err) {
      // Login/modal submission errors stay inline inside the modal per Toast specification
      setError(err instanceof Error ? err.message : '认证失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleWimotekOAuth = async () => {
    setError(null);
    setOauthConnecting(true);
    try {
      const { url } = await apiRequest<{ url: string }>('/api/auth/wimotek/url');
      const popup = window.open(url, 'wimotek_oauth_popup', 'width=560,height=680');
      if (!popup) {
        setOauthConnecting(false);
        setError('浏览器拦截了登录弹窗，请允许弹窗后重试。');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        try {
          const me = await apiRequest<{ user: PublicUser | null }>('/api/me');
          if (me.user) {
            toast.success(`已通过 Wimotek OAuth 登录：${me.user.display_name}`);
            await onAuthenticated(me.user);
            onClose();
          }
        } catch {
          // User closed manually
        }
      }, 500);
    } catch (err) {
      setOauthConnecting(false);
      setError(
        err instanceof Error
          ? `${err.message}（回调地址：${window.location.origin}/auth/callback）`
          : 'Wimotek OAuth 暂未配置凭据',
      );
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sign in or Register"
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-blue-600" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {mode === 'login' ? '登录 nav 工作台' : '注册企业成员账号'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close login modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Wimotek OAuth / OIDC SSO login option (only shown when enabled and server credentials are configured) */}
          {site?.wimotek_configured && (
            <>
              <button
                type="button"
                disabled={oauthConnecting || submitting}
                onClick={handleWimotekOAuth}
                data-testid="wimotek-oauth-btn"
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-sm font-semibold text-slate-900 dark:text-white transition-colors disabled:opacity-60"
              >
                <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                {oauthConnecting ? '正在等待 Wimotek 授权…' : '使用 Wimotek OAuth / OIDC 登录'}
              </button>

              <div className="flex items-center gap-3 text-xs text-slate-400">
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                <span>或使用本地账号</span>
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              </div>
            </>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="space-y-1">
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {mode === 'login' ? '用户名或邮箱' : '用户名（3-24 位小写字母/数字）'}
              </label>
              <input
                id="auth-username"
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={mode === 'login' ? 'owner / alice / bob' : 'zhangsan'}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            {mode === 'register' && (
              <>
                <div className="space-y-1">
                  <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    企业邮箱
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="member@company.com"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="auth-display" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    显示名称
                  </label>
                  <input
                    id="auth-display"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="张三"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </>
            )}

            <div className="space-y-1">
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                密码
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入密码"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <label
              htmlFor="auth-remember-device"
              className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none pt-0.5"
            >
              <input
                id="auth-remember-device"
                type="checkbox"
                checked={rememberDevice}
                onChange={(e) => setRememberDevice(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 dark:border-slate-700 accent-blue-600"
              />
              <span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  记住此设备（{rememberLabel}）
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  同设备再次打开自动恢复登录态，直接进入默认个人桌面，可随时在控制台中吊销设备。
                </span>
              </span>
            </label>

            {/* Cloudflare Turnstile anti-bot protection block when enabled */}
            {site?.turnstile_enabled && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 bg-slate-50 dark:bg-slate-950 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                  <span>Cloudflare Turnstile 人机验证</span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {site.turnstile_site_key ? 'Site Key Active' : 'Configured'}
                  </span>
                </div>
                <input
                  type="text"
                  value={turnstileToken}
                  onChange={(e) => setTurnstileToken(e.target.value)}
                  placeholder="Turnstile 响应令牌（生产环境由 CF Widget 自动填充）"
                  className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            )}

            {error && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
            >
              {submitting ? '处理中…' : mode === 'login' ? '立即登录' : '创建账号'}
            </button>
          </form>

          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pt-1">
            {site?.registration_enabled ? (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode(mode === 'login' ? 'register' : 'login');
                }}
                className="text-blue-600 dark:text-blue-400 hover:underline"
              >
                {mode === 'login' ? '没有账号？注册新成员' : '已有账号？返回登录'}
              </button>
            ) : (
              <span>管理员已关闭公开注册</span>
            )}
            <span className="font-mono text-[11px]">HttpOnly Secure Session</span>
          </div>
        </div>
      </div>
    </div>
  );
}
