import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, ShieldAlert } from 'lucide-react';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          size?: 'normal' | 'compact' | 'flexible';
          action?: string;
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: (code?: string) => void;
          'timeout-callback'?: () => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let turnstileScriptPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('No window environment'));
  }
  if (window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve();
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }
  turnstileScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]`,
    );
    if (existing) {
      if (window.turnstile && typeof window.turnstile.render === 'function') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          turnstileScriptPromise = null;
          reject(new Error('Cloudflare Turnstile script failed to load'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile && typeof window.turnstile.render === 'function') {
        resolve();
      } else {
        turnstileScriptPromise = null;
        reject(new Error('Cloudflare Turnstile API unavailable'));
      }
    };
    script.onerror = () => {
      turnstileScriptPromise = null;
      reject(new Error('Cloudflare Turnstile script failed to load'));
    };
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
}

interface TurnstileWidgetProps {
  siteKey: string;
  action?: string;
  resetSignal?: number;
  onToken: (token: string) => void;
}

export function TurnstileWidget({ siteKey, action, resetSignal = 0, onToken }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const trimmedKey = siteKey.trim();

  useEffect(() => {
    if (!trimmedKey) {
      setStatus('error');
      setErrorMsg('管理员尚未配置 Turnstile Site Key');
      onTokenRef.current('');
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setErrorMsg(null);
    onTokenRef.current('');

    loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        if (widgetIdRef.current) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
            // ignore
          }
          widgetIdRef.current = null;
        }
        containerRef.current.innerHTML = '';
        const isDark = document.documentElement.classList.contains('dark');
        const id = window.turnstile.render(containerRef.current, {
          sitekey: trimmedKey,
          theme: isDark ? 'dark' : 'light',
          size: 'flexible',
          action,
          callback: (token: string) => {
            if (!cancelled) onTokenRef.current(token);
          },
          'expired-callback': () => {
            if (!cancelled) onTokenRef.current('');
          },
          'timeout-callback': () => {
            if (!cancelled) onTokenRef.current('');
          },
          'error-callback': (code?: string) => {
            if (cancelled) return;
            onTokenRef.current('');
            setStatus('error');
            setErrorMsg(
              code
                ? `人机验证加载异常（错误码 ${code}），请检查 Site Key 与当前域名白名单`
                : '人机验证加载异常，请检查网络或 Site Key 配置',
            );
          },
        });
        widgetIdRef.current = id;
        setStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setStatus('error');
        setErrorMsg('无法加载 Cloudflare Turnstile 验证组件，请检查网络或拦截插件后重试');
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
    };
  }, [trimmedKey, action, retryCount]);

  useEffect(() => {
    if (resetSignal === 0) return;
    onTokenRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore
      }
    }
  }, [resetSignal]);

  return (
    <div
      data-testid="turnstile-widget-container"
      className="w-full min-h-[66px] rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-950/60 px-2 py-1.5 flex flex-col items-center justify-center"
    >
      <div ref={containerRef} className="w-full flex items-center justify-center" />
      {status === 'loading' && (
        <div className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 py-3">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载 Cloudflare Turnstile 人机验证…</span>
        </div>
      )}
      {status === 'error' && (
        <div className="w-full flex items-center justify-between gap-2 px-2 py-2 text-xs text-amber-700 dark:text-amber-300">
          <div className="flex items-start gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{errorMsg}</span>
          </div>
          {trimmedKey && (
            <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-300/70 dark:border-amber-700/70 hover:bg-amber-100/60 dark:hover:bg-amber-900/30 shrink-0 font-medium"
            >
              <RefreshCw className="w-3 h-3" />
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}
