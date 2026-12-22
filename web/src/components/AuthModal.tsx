import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, Link2, Mail, RefreshCw, ShieldCheck, UserPlus, X } from 'lucide-react';
import { ApiError, apiRequest, setAuthToken } from '../lib/api';
import {
  OAUTH_BROADCAST_CHANNEL,
  openCenteredOAuthPopup,
  parseOAuthBridgeMessage,
} from '../lib/oauthPopup';
import type { PublicUser, SiteInfo } from '../types/nav';
import { useToast } from './ToastProvider';
import { TurnstileWidget } from './TurnstileWidget';

interface PendingOidcOnboarding {
  token: string;
  allowNewUserRegistration: boolean;
  returnTo?: string;
  profile: {
    provider?: string;
    email: string;
    name: string;
    preferred_username: string;
  };
}

interface AuthModalProps {
  open: boolean;
  site: SiteInfo | null;
  initialPendingToken?: string | null;
  initialResetToken?: string | null;
  returnTo?: string | null;
  onClearPendingToken?: () => void;
  onClearResetToken?: () => void;
  onClose: () => void;
  onAuthenticated: (user: PublicUser, returnTo?: string) => Promise<void>;
}

export function AuthModal({
  open,
  site,
  initialPendingToken,
  initialResetToken,
  returnTo,
  onClearPendingToken,
  onClearResetToken,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const toast = useToast();
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetSeq, setTurnstileResetSeq] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Forgot password / reset flow state
  const [forgotStep, setForgotStep] = useState<'request' | 'reset'>('request');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  const [resetCode, setResetCode] = useState('');
  const [resetTokenLink, setResetTokenLink] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [forgotCooldown, setForgotCooldown] = useState(0);

  // Registration email verification step (6-digit code + resend cooldown)
  const [verifyEmailStep, setVerifyEmailStep] = useState<{ email: string; message?: string } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resending, setResending] = useState(false);

  // First-time OIDC user onboarding state (bind existing local account OR register new account)
  const [pendingOidc, setPendingOidc] = useState<PendingOidcOnboarding | null>(null);
  const [oidcStep, setOidcStep] = useState<'bind' | 'register'>('bind');
  const [loadingPending, setLoadingPending] = useState(false);
  const [bindUsername, setBindUsername] = useState('');
  const [bindPassword, setBindPassword] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);
  const closeGraceTimerRef = useRef<number | null>(null);
  const oauthSessionActiveRef = useRef(false);
  const oauthHandledRef = useRef(false);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (closeGraceTimerRef.current !== null) {
      window.clearTimeout(closeGraceTimerRef.current);
      closeGraceTimerRef.current = null;
    }
  };

  const applyPendingOnboarding = (payload: PendingOidcOnboarding) => {
    setPendingOidc(payload);
    setOidcStep('bind');
    setBindUsername(payload.profile.email || payload.profile.preferred_username || '');
    setBindPassword('');
    setRegUsername(payload.profile.preferred_username || '');
    setRegEmail(payload.profile.email || '');
    setRegDisplayName(payload.profile.name || payload.profile.preferred_username || '');
    setError(null);
  };

  const fetchPendingOnboardingByToken = async (
    token: string,
    fallback?: { allowNewUserRegistration?: boolean; returnTo?: string },
  ): Promise<PendingOidcOnboarding> => {
    const res = await apiRequest<{
      profile?: { provider?: string; email?: string; name?: string; preferred_username?: string };
      provider?: string;
      email?: string;
      name?: string;
      preferred_username?: string;
      allowNewUserRegistration?: boolean;
      allow_registration?: boolean;
      returnTo?: string;
    }>(`/api/auth/oidc/pending/${encodeURIComponent(token)}`);
    const rawProfile = res.profile || res;
    const allowReg =
      typeof res.allowNewUserRegistration === 'boolean'
        ? res.allowNewUserRegistration
        : typeof res.allow_registration === 'boolean'
          ? res.allow_registration
          : fallback?.allowNewUserRegistration !== false;
    return {
      token,
      allowNewUserRegistration: allowReg,
      returnTo: res.returnTo || fallback?.returnTo,
      profile: {
        provider: String(rawProfile.provider || 'wimotek'),
        email: String(rawProfile.email || ''),
        name: String(rawProfile.name || ''),
        preferred_username: String(rawProfile.preferred_username || ''),
      },
    };
  };

  // Reset transient loading/OAuth states whenever modal opens or closes
  useEffect(() => {
    stopPolling();
    popupRef.current = null;
    oauthSessionActiveRef.current = false;
    oauthHandledRef.current = false;
    setSubmitting(false);
    setOauthConnecting(false);
    setError(null);
    setTurnstileToken('');
    if (open && initialResetToken) {
      setMode('forgot');
      setForgotStep('reset');
      setResetTokenLink(initialResetToken);
      setForgotMessage('已识别邮件中的重置链接，请设置新密码（至少 6 位）。');
      setNewPassword('');
      setConfirmNewPassword('');
      setResetCode('');
    } else if (!open) {
      setPendingOidc(null);
      setLoadingPending(false);
      setVerifyEmailStep(null);
      setVerifyCode('');
      setResendCooldown(0);
      setMode('login');
      setForgotStep('request');
      setResetTokenLink(null);
      setForgotMessage(null);
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setForgotCooldown(0);
    }
  }, [open, initialResetToken]);

  // Countdown timer for verification email resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // Countdown timer for forgot-password email cooldown
  useEffect(() => {
    if (forgotCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setForgotCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [forgotCooldown]);

  // Hydrate first-time OIDC pending token when redirected via /?oidc_pending=<token>
  useEffect(() => {
    if (!open || !initialPendingToken) return;
    let active = true;
    setLoadingPending(true);
    setError(null);
    void fetchPendingOnboardingByToken(initialPendingToken)
      .then((payload) => {
        if (!active) return;
        applyPendingOnboarding(payload);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'OIDC 登录引导会话已过期，请重新发起登录');
        onClearPendingToken?.();
      })
      .finally(() => {
        if (active) setLoadingPending(false);
      });
    return () => {
      active = false;
    };
  }, [open, initialPendingToken, onClearPendingToken]);

  // Same-origin postMessage + BroadcastChannel listener for Wimotek OAuth popup
  useEffect(() => {
    if (!open) return;

    const handleBridgePayload = async (raw: unknown) => {
      const parsed = parseOAuthBridgeMessage(raw);
      if (!parsed || oauthHandledRef.current) return;
      oauthHandledRef.current = true;
      oauthSessionActiveRef.current = false;
      stopPolling();
      popupRef.current = null;
      setOauthConnecting(false);

      if (parsed.kind === 'auth_success') {
        try {
          const me = await apiRequest<{ user: PublicUser | null }>('/api/me');
          if (me.user) {
            toast.success(`已通过 wimotek/OAuth 登录：${me.user.display_name}`);
            await onAuthenticated(me.user, parsed.returnTo);
            onClose();
          } else {
            setError('登录已完成但未能读取浏览器登录态 Cookie，请检查站点 HTTPS/Cookie 配置后重试');
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : '恢复登录态失败，请重试');
        }
      } else if (parsed.kind === 'pending_onboarding') {
        if (parsed.profile) {
          applyPendingOnboarding({
            token: parsed.pendingToken,
            allowNewUserRegistration: parsed.allowNewUserRegistration !== false,
            returnTo: parsed.returnTo,
            profile: parsed.profile,
          });
        } else {
          setLoadingPending(true);
          try {
            const payload = await fetchPendingOnboardingByToken(parsed.pendingToken, {
              allowNewUserRegistration: parsed.allowNewUserRegistration,
              returnTo: parsed.returnTo,
            });
            applyPendingOnboarding(payload);
          } catch (err) {
            setError(err instanceof Error ? err.message : '加载 OIDC 登录引导信息失败，请重试');
          } finally {
            setLoadingPending(false);
          }
        }
      } else if (parsed.kind === 'error') {
        setError(parsed.error || 'wimotek/OAuth 认证失败');
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source && event.source !== popupRef.current) return;
      if (!oauthSessionActiveRef.current && !popupRef.current) return;
      void handleBridgePayload(event.data);
    };

    window.addEventListener('message', onMessage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
        channel.onmessage = (event: MessageEvent) => {
          if (!oauthSessionActiveRef.current) return;
          void handleBridgePayload(event.data);
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      window.removeEventListener('message', onMessage);
      if (channel) {
        try {
          channel.close();
        } catch {
          // ignore
        }
      }
      stopPolling();
    };
  }, [open, onAuthenticated, onClose, toast]);

  if (!open) return null;

  const rememberDays = site?.remember_login_days ?? 0;
  const rememberLabel = rememberDays === 0 ? '永久免登录' : `${rememberDays} 天免登录`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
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
        await onAuthenticated(res.user, returnTo || undefined);
        onClose();
      } else {
        const res = await apiRequest<{
          requires_email_verification?: boolean;
          email?: string;
          message?: string;
          token?: string;
          remember_device?: boolean;
          user?: PublicUser;
        }>('/api/auth/register', {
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
        if (res.requires_email_verification) {
          setVerifyEmailStep({
            email: res.email || email.trim().toLowerCase(),
            message: res.message || '验证邮件已发送，请输入 6 位验证码或点击邮件中的验证链接完成激活',
          });
          setVerifyCode('');
          setResendCooldown(60);
          toast.info('验证邮件已发送，请查收邮箱');
          return;
        }
        if (res.token && res.user) {
          setAuthToken(res.token);
          toast.success('账号注册成功并已自动登录');
          await onAuthenticated(res.user, returnTo || undefined);
          onClose();
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.data['code'] === 'email_not_verified') {
        const targetEmail = typeof err.data['email'] === 'string' && err.data['email']
          ? err.data['email']
          : email.trim() || username.trim();
        setVerifyEmailStep({
          email: targetEmail,
          message: err.message,
        });
        setVerifyCode('');
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : '认证失败');
        if (site?.turnstile_enabled) {
          setTurnstileToken('');
          setTurnstileResetSeq((n) => n + 1);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || forgotCooldown > 0) return;
    const cleanEmail = forgotEmail.trim().toLowerCase();
    if (!cleanEmail) {
      setError('请输入注册邮箱地址');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        retry_after_seconds?: number;
        message?: string;
      }>('/api/auth/forgot-password', {
        method: 'POST',
        body: {
          email: cleanEmail,
          turnstile_token: turnstileToken || undefined,
        },
      });
      setForgotCooldown(res.retry_after_seconds ?? 60);
      setForgotMessage(
        res.message || '如果该邮箱已注册，我们已向其发送 6 位重置验证码与重置链接，请在 15 分钟内查收邮箱',
      );
      setForgotStep('reset');
      setResetTokenLink(null);
      setResetCode('');
      if (site?.turnstile_enabled) {
        setTurnstileToken('');
        setTurnstileResetSeq((n) => n + 1);
      }
      toast.info('重置密码请求已提交，请查收邮箱');
    } catch (err) {
      if (err instanceof ApiError && typeof err.data['retry_after_seconds'] === 'number') {
        setForgotCooldown(err.data['retry_after_seconds']);
      }
      setError(err instanceof Error ? err.message : '发送重置邮件失败');
      if (site?.turnstile_enabled) {
        setTurnstileToken('');
        setTurnstileResetSeq((n) => n + 1);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (newPassword.length < 6) {
      setError('新密码长度至少为 6 位');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (!resetTokenLink && resetCode.trim().length !== 6) {
      setError('请输入 6 位重置验证码');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message?: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: resetTokenLink
          ? { token: resetTokenLink, new_password: newPassword }
          : {
              email: forgotEmail.trim().toLowerCase(),
              code: resetCode.trim(),
              new_password: newPassword,
            },
      });
      toast.success(res.message || '密码已重置，请使用新密码登录');
      setPassword('');
      if (forgotEmail.trim()) setUsername(forgotEmail.trim());
      setForgotStep('request');
      setResetTokenLink(null);
      setForgotMessage(null);
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      onClearResetToken?.();
      setMode('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置密码失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyEmailCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyEmailStep || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        token: string;
        remember_device: boolean;
        user: PublicUser;
      }>('/api/auth/verify-email', {
        method: 'POST',
        body: {
          email: verifyEmailStep.email,
          code: verifyCode.trim(),
          remember_device: rememberDevice,
        },
      });
      setAuthToken(res.token);
      toast.success(`邮箱验证成功，欢迎使用 ${res.user.display_name}`);
      await onAuthenticated(res.user, returnTo || undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码校验失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!verifyEmailStep || resending || resendCooldown > 0) return;
    setError(null);
    setResending(true);
    try {
      const res = await apiRequest<{ ok: boolean; message?: string }>('/api/auth/resend-verification', {
        method: 'POST',
        body: { email: verifyEmailStep.email },
      });
      setResendCooldown(60);
      toast.success(res.message || '验证邮件已重新发送');
    } catch (err) {
      if (err instanceof ApiError && typeof err.data['retry_after_seconds'] === 'number') {
        setResendCooldown(err.data['retry_after_seconds']);
      }
      setError(err instanceof Error ? err.message : '重发验证邮件失败');
    } finally {
      setResending(false);
    }
  };

  const handleWimotekOAuth = async (forceReauth = false) => {
    setError(null);
    setOauthConnecting(true);
    oauthHandledRef.current = false;
    oauthSessionActiveRef.current = true;
    try {
      const params = new URLSearchParams();
      if (returnTo) params.set('returnTo', returnTo);
      if (forceReauth) {
        params.set('prompt', 'login');
        params.set('max_age', '0');
      }
      const queryStr = params.toString();
      const { url } = await apiRequest<{ url: string }>(
        `/api/auth/wimotek/url${queryStr ? `?${queryStr}` : ''}`,
      );
      const popup = openCenteredOAuthPopup(url, 'wimotek_oauth_popup', { width: 560, height: 680 });
      if (!popup) {
        oauthSessionActiveRef.current = false;
        setOauthConnecting(false);
        setError('浏览器拦截了登录弹窗，请允许弹窗后重试。');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        if (pollRef.current !== null) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
        // Grace period so postMessage / BroadcastChannel arriving right as the popup closes is never dropped
        closeGraceTimerRef.current = window.setTimeout(async () => {
          closeGraceTimerRef.current = null;
          if (oauthHandledRef.current) return;
          oauthSessionActiveRef.current = false;
          popupRef.current = null;
          setOauthConnecting(false);
          try {
            const me = await apiRequest<{ user: PublicUser | null }>('/api/me');
            if (me.user) {
              oauthHandledRef.current = true;
              toast.success(`已通过 wimotek/OAuth 登录：${me.user.display_name}`);
              await onAuthenticated(me.user, returnTo || undefined);
              onClose();
            }
          } catch {
            // User closed popup manually
          }
        }, 350);
      }, 400);
    } catch (err) {
      oauthSessionActiveRef.current = false;
      setOauthConnecting(false);
      setError(
        err instanceof Error
          ? `${err.message}（回调地址：${site?.wimotek_redirect_uri || `${window.location.origin}/auth/callback`}）`
          : 'wimotek/OAuth 暂未配置凭据',
      );
    }
  };

  const handleOidcBindLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingOidc || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: PublicUser; returnTo?: string }>(
        '/api/auth/oidc/bind',
        {
          method: 'POST',
          body: {
            pending_token: pendingOidc.token,
            username: bindUsername.trim(),
            password: bindPassword,
            remember_device: rememberDevice,
          },
        },
      );
      setAuthToken(res.token);
      toast.success(`已成功绑定本地账号 ${res.user.display_name} 并登录`);
      const nextReturnTo = res.returnTo || pendingOidc.returnTo;
      setPendingOidc(null);
      onClearPendingToken?.();
      await onAuthenticated(res.user, nextReturnTo);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '绑定已有本地账号失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOidcRegisterNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingOidc || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: PublicUser; returnTo?: string }>(
        '/api/auth/oidc/register',
        {
          method: 'POST',
          body: {
            pending_token: pendingOidc.token,
            username: regUsername.trim(),
            email: regEmail.trim(),
            display_name: regDisplayName.trim() || regUsername.trim(),
            remember_device: rememberDevice,
          },
        },
      );
      setAuthToken(res.token);
      toast.success(`已通过 wimotek/OAuth 创建并登录账号：${res.user.display_name}`);
      const nextReturnTo = res.returnTo || pendingOidc.returnTo;
      setPendingOidc(null);
      onClearPendingToken?.();
      await onAuthenticated(res.user, nextReturnTo);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册新账号失败');
    } finally {
      setSubmitting(false);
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
            {verifyEmailStep ? (
              <Mail className="w-4 h-4 text-blue-600" />
            ) : pendingOidc ? (
              <ShieldCheck className="w-4 h-4 text-blue-600" />
            ) : (
              <KeyRound className="w-4 h-4 text-blue-600" />
            )}
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {verifyEmailStep
                ? '验证注册邮箱'
                : pendingOidc
                  ? '首次 wimotek/OAuth 登录引导'
                  : mode === 'forgot'
                    ? forgotStep === 'reset'
                      ? '重置登录密码'
                      : '找回登录密码'
                    : mode === 'login'
                      ? '登录 nav 工作台'
                      : '注册新用户账号'}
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
          {verifyEmailStep ? (
            <form onSubmit={handleVerifyEmailCode} data-testid="email-verification-panel" className="space-y-4">
              <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-3 text-xs space-y-1">
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  验证码已发送至 <span className="font-mono">{verifyEmailStep.email}</span>
                </p>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {verifyEmailStep.message || '请查收邮件，输入 6 位数字验证码或直接点击邮件中的验证链接激活账号。'}
                </p>
              </div>

              <div className="space-y-1">
                <label htmlFor="auth-verify-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  6 位邮箱验证码
                </label>
                <input
                  id="auth-verify-code"
                  data-testid="email-verify-code-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="请输入 6 位数字验证码"
                  className="w-full px-3 py-2.5 text-center text-lg font-mono tracking-[0.35em] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              {error && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting || verifyCode.trim().length !== 6}
                data-testid="email-verify-submit-btn"
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {submitting ? '正在校验…' : '验证邮箱并自动登录'}
              </button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  disabled={resending || resendCooldown > 0}
                  data-testid="email-verify-resend-btn"
                  onClick={() => void handleResendVerification()}
                  className="text-blue-600 dark:text-blue-400 hover:underline disabled:text-slate-400 disabled:no-underline"
                >
                  {resending
                    ? '正在重新发送…'
                    : resendCooldown > 0
                      ? `${resendCooldown} 秒后可重新发送`
                      : '未收到？重新发送验证邮件'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVerifyEmailStep(null);
                    setError(null);
                    setMode('login');
                  }}
                  className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  返回登录
                </button>
              </div>
            </form>
          ) : loadingPending ? (
            <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              正在验证 wimotek/OAuth 身份信息…
            </div>
          ) : pendingOidc ? (
            <div data-testid="oidc-onboarding-panel" className="space-y-4">
              {/* Verified OIDC profile summary */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 px-3.5 py-3 text-xs space-y-1">
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  已通过 wimotek/OAuth 身份验证
                </p>
                <p className="text-slate-600 dark:text-slate-400 font-mono break-all">
                  {pendingOidc.profile.name || pendingOidc.profile.preferred_username}
                  {pendingOidc.profile.email ? ` · ${pendingOidc.profile.email}` : ''}
                </p>
              </div>

              {pendingOidc.allowNewUserRegistration ? (
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-950 p-1">
                  <button
                    type="button"
                    data-testid="oidc-tab-bind"
                    onClick={() => {
                      setError(null);
                      setOidcStep('bind');
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      oidcStep === 'bind'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    绑定已有本地账号
                  </button>
                  <button
                    type="button"
                    data-testid="oidc-tab-register"
                    onClick={() => {
                      setError(null);
                      setOidcStep('register');
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      oidcStep === 'register'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    注册新账号
                  </button>
                </div>
              ) : (
                <p
                  data-testid="oidc-registration-disabled-notice"
                  className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed"
                >
                  管理员已关闭 OIDC 新用户自助注册。请验证并绑定您已有的本地账号；若尚无本地账号，请联系管理员为您创建账号。
                </p>
              )}

              {oidcStep === 'bind' || !pendingOidc.allowNewUserRegistration ? (
                <form onSubmit={handleOidcBindLocal} className="space-y-3.5">
                  <div className="space-y-1">
                    <label htmlFor="oidc-bind-user" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      已有本地账号（用户名或邮箱）
                    </label>
                    <input
                      id="oidc-bind-user"
                      type="text"
                      required
                      value={bindUsername}
                      onChange={(e) => setBindUsername(e.target.value)}
                      placeholder="owner / alice / user@example.com"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="oidc-bind-pass" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      本地账号密码（安全校验）
                    </label>
                    <input
                      id="oidc-bind-pass"
                      type="password"
                      required
                      value={bindPassword}
                      onChange={(e) => setBindPassword(e.target.value)}
                      placeholder="请输入本地账号密码以确认归属"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  {error && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                      {error}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    data-testid="oidc-bind-submit-btn"
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                  >
                    {submitting ? '正在校验并绑定…' : '验证密码并绑定登录'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleOidcRegisterNew} className="space-y-3.5">
                  <div className="space-y-1">
                    <label htmlFor="oidc-reg-user" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      新账号用户名（3-24 位小写字母/数字）
                    </label>
                    <input
                      id="oidc-reg-user"
                      type="text"
                      required
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                      placeholder="zhangsan"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="oidc-reg-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      邮箱地址
                    </label>
                    <input
                      id="oidc-reg-email"
                      type="email"
                      required
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="member@example.com"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="oidc-reg-display" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      显示名称
                    </label>
                    <input
                      id="oidc-reg-display"
                      type="text"
                      value={regDisplayName}
                      onChange={(e) => setRegDisplayName(e.target.value)}
                      placeholder="张三"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  {error && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                      {error}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    data-testid="oidc-register-submit-btn"
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                  >
                    {submitting ? '正在创建账号…' : '创建标准账号并登录'}
                  </button>
                </form>
              )}

              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setPendingOidc(null);
                    setError(null);
                    onClearPendingToken?.();
                  }}
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  返回本地账号登录
                </button>
                <span className="font-mono text-[11px]">OIDC PKCE S256</span>
              </div>
            </div>
          ) : mode === 'forgot' ? (
            <div data-testid="forgot-password-panel" className="space-y-4">
              {forgotStep === 'request' ? (
                <form onSubmit={handleRequestPasswordReset} className="space-y-3.5">
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    输入账号绑定的邮箱地址，我们将向您发送 6 位重置验证码与一次性重置链接（15 分钟内有效）。
                  </p>
                  <div className="space-y-1">
                    <label htmlFor="auth-forgot-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      注册邮箱地址
                    </label>
                    <input
                      id="auth-forgot-email"
                      data-testid="forgot-email-input"
                      type="email"
                      required
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      placeholder="user@example.com"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  {site?.turnstile_enabled && (
                    <TurnstileWidget
                      siteKey={site.turnstile_site_key}
                      action="forgot_password"
                      resetSignal={turnstileResetSeq}
                      onToken={setTurnstileToken}
                    />
                  )}

                  {error && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                      {error}
                    </p>
                  )}

                  <button
                    type="submit"
                    data-testid="forgot-send-submit-btn"
                    disabled={submitting || forgotCooldown > 0}
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                  >
                    {submitting
                      ? '正在发送…'
                      : forgotCooldown > 0
                        ? `${forgotCooldown} 秒后可重新发送`
                        : '发送重置验证码'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleConfirmPasswordReset} className="space-y-3.5">
                  {forgotMessage && (
                    <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                      {forgotMessage}
                    </div>
                  )}

                  {!resetTokenLink && (
                    <>
                      <div className="space-y-1">
                        <label htmlFor="auth-reset-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          邮箱地址
                        </label>
                        <input
                          id="auth-reset-email"
                          type="email"
                          required
                          value={forgotEmail}
                          onChange={(e) => setForgotEmail(e.target.value)}
                          placeholder="user@example.com"
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="auth-reset-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          6 位重置验证码
                        </label>
                        <input
                          id="auth-reset-code"
                          data-testid="reset-code-input"
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          required
                          value={resetCode}
                          onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="请输入 6 位数字验证码"
                          className="w-full px-3 py-2.5 text-center text-lg font-mono tracking-[0.35em] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                        />
                      </div>
                    </>
                  )}

                  <div className="space-y-1">
                    <label htmlFor="auth-reset-newpass" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      新密码（至少 6 位）
                    </label>
                    <input
                      id="auth-reset-newpass"
                      data-testid="reset-new-password-input"
                      type="password"
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="请输入新密码"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="auth-reset-confirmpass" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      确认新密码
                    </label>
                    <input
                      id="auth-reset-confirmpass"
                      data-testid="reset-confirm-password-input"
                      type="password"
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="再次输入新密码"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  {error && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                      {error}
                    </p>
                  )}

                  <button
                    type="submit"
                    data-testid="reset-password-submit-btn"
                    disabled={submitting}
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                  >
                    {submitting ? '正在重置…' : '确认重置密码'}
                  </button>
                </form>
              )}

              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setMode('login');
                    setForgotStep('request');
                    setResetTokenLink(null);
                    setForgotMessage(null);
                    setTurnstileToken('');
                    setTurnstileResetSeq((n) => n + 1);
                    onClearResetToken?.();
                  }}
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  返回密码登录
                </button>
                {forgotStep === 'reset' && !resetTokenLink && (
                  <button
                    type="button"
                    disabled={forgotCooldown > 0}
                    onClick={() => {
                      setError(null);
                      setForgotStep('request');
                    }}
                    className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:text-slate-400"
                  >
                    {forgotCooldown > 0 ? `${forgotCooldown} 秒后可重发` : '重新发送验证码'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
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
                        邮箱地址
                      </label>
                      <input
                        id="auth-email"
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="user@example.com"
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
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      密码
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        data-testid="auth-forgot-password-btn"
                        onClick={() => {
                          setError(null);
                          setForgotEmail(username.includes('@') ? username.trim() : '');
                          setForgotStep('request');
                          setForgotMessage(null);
                          setResetTokenLink(null);
                          setTurnstileToken('');
                          setTurnstileResetSeq((n) => n + 1);
                          setMode('forgot');
                        }}
                        className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        忘记密码？
                      </button>
                    )}
                  </div>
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

                {site?.turnstile_enabled && (
                  <TurnstileWidget
                    siteKey={site.turnstile_site_key}
                    action={mode === 'login' ? 'login' : 'register'}
                    resetSignal={turnstileResetSeq}
                    onToken={setTurnstileToken}
                  />
                )}

                {error && (
                  <p role="alert" className="text-xs text-red-600 dark:text-red-400 leading-relaxed">
                    {error}
                  </p>
                )}

                {mode === 'register' && site?.email_verification_required && (
                  <p
                    data-testid="auth-register-email-verify-hint"
                    className="text-[11px] text-blue-700 dark:text-blue-300 bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900/50 rounded-lg px-3 py-2 leading-relaxed"
                  >
                    已启用注册邮箱验证：提交后系统将向您的邮箱发送 6 位验证码与激活链接，验证完成后即可登录。
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {submitting
                    ? '处理中…'
                    : mode === 'login'
                      ? '立即登录'
                      : site?.email_verification_required
                        ? '创建账号并发送验证邮件'
                        : '创建账号'}
                </button>
              </form>

              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pt-1">
                {site?.registration_enabled ? (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setTurnstileToken('');
                      setTurnstileResetSeq((n) => n + 1);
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

              {/* Unified SSO login entry placed below the local login form */}
              {site?.wimotek_configured && (
                <>
                  <div className="flex items-center gap-3 text-xs text-slate-400 pt-1">
                    <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                    <span>或使用统一单点登录</span>
                    <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                  </div>

                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={oauthConnecting || submitting}
                      onClick={() => handleWimotekOAuth(false)}
                      data-testid="wimotek-oauth-btn"
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-sm font-semibold text-slate-900 dark:text-white transition-colors disabled:opacity-60"
                    >
                      <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      {oauthConnecting ? '正在等待 wimotek/OAuth 授权…' : '使用 wimotek/OAuth 统一单点登录'}
                    </button>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={oauthConnecting || submitting}
                        onClick={() => handleWimotekOAuth(true)}
                        data-testid="wimotek-oauth-reauth-btn"
                        className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                      >
                        <RefreshCw className="w-3 h-3" />
                        切换账号 / 重新验证 (prompt=login)
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
