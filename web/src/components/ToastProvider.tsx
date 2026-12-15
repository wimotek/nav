import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
  duration: number;
  createdAt: number;
  remaining: number;
  paused: boolean;
}

interface ToastContextValue {
  notify: (type: ToastType, message: string) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  warning: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const MAX_TOASTS = 4;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());
  const startedAtRef = useRef<Map<string, number>>(new Map());

  const removeToast = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      timersRef.current.delete(id);
    }
    startedAtRef.current.delete(id);
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const scheduleRemoval = useCallback(
    (id: string, delay: number) => {
      const existing = timersRef.current.get(id);
      if (existing !== undefined) window.clearTimeout(existing);
      startedAtRef.current.set(id, Date.now());
      const tid = window.setTimeout(() => removeToast(id), Math.max(200, delay));
      timersRef.current.set(id, tid);
    },
    [removeToast],
  );

  const notify = useCallback(
    (type: ToastType, message: string) => {
      const duration = type === 'error' ? 5000 : 3500;
      const now = Date.now();

      setToasts((prev) => {
        // Deduplicate identical message within a short window by refreshing its timer
        const dup = prev.find((t) => t.type === type && t.message === message);
        if (dup) {
          scheduleRemoval(dup.id, duration);
          return prev.map((t) =>
            t.id === dup.id ? { ...t, createdAt: now, remaining: duration, paused: false } : t,
          );
        }

        const id = `toast_${now}_${Math.random().toString(36).slice(2, 7)}`;
        scheduleRemoval(id, duration);
        const next = [
          { id, type, message, duration, createdAt: now, remaining: duration, paused: false },
          ...prev,
        ];
        if (next.length > MAX_TOASTS) {
          const evicted = next.slice(MAX_TOASTS);
          for (const e of evicted) {
            const tid = timersRef.current.get(e.id);
            if (tid !== undefined) window.clearTimeout(tid);
            timersRef.current.delete(e.id);
          }
          return next.slice(0, MAX_TOASTS);
        }
        return next;
      });
    },
    [scheduleRemoval],
  );

  const pauseToast = useCallback((id: string) => {
    const tid = timersRef.current.get(id);
    if (tid !== undefined) {
      window.clearTimeout(tid);
      timersRef.current.delete(id);
    }
    const started = startedAtRef.current.get(id);
    setToasts((prev) =>
      prev.map((item) => {
        if (item.id !== id || item.paused) return item;
        const elapsed = started ? Date.now() - started : 0;
        return { ...item, paused: true, remaining: Math.max(400, item.remaining - elapsed) };
      }),
    );
  }, []);

  const resumeToast = useCallback(
    (id: string) => {
      setToasts((prev) =>
        prev.map((item) => {
          if (item.id !== id || !item.paused) return item;
          scheduleRemoval(id, item.remaining);
          return { ...item, paused: false };
        }),
      );
    },
    [scheduleRemoval],
  );

  useEffect(() => {
    const map = timersRef.current;
    return () => {
      for (const tid of map.values()) window.clearTimeout(tid);
      map.clear();
    };
  }, []);

  const success = useCallback((m: string) => notify('success', m), [notify]);
  const error = useCallback((m: string) => notify('error', m), [notify]);
  const warning = useCallback((m: string) => notify('warning', m), [notify]);
  const info = useCallback((m: string) => notify('info', m), [notify]);

  const value = useMemo<ToastContextValue>(
    () => ({
      notify,
      success,
      error,
      warning,
      info,
    }),
    [notify, success, error, warning, info],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* Fixed overlay container: zero layout shift, top-right on desktop, top-center on mobile */}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="fixed top-16 right-4 max-sm:top-16 max-sm:left-1/2 max-sm:-translate-x-1/2 max-sm:right-auto max-sm:w-[calc(100vw-2rem)] z-50 flex flex-col gap-2.5 w-88 pointer-events-none"
      >
        {toasts.map((toast) => {
          const styleMap: Record<ToastType, { box: string; icon: React.ReactNode }> = {
            success: {
              box: 'bg-white dark:bg-slate-900 border-emerald-200 dark:border-emerald-800/80 text-slate-900 dark:text-slate-100',
              icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />,
            },
            error: {
              box: 'bg-white dark:bg-slate-900 border-red-200 dark:border-red-800/80 text-slate-900 dark:text-slate-100',
              icon: <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />,
            },
            warning: {
              box: 'bg-white dark:bg-slate-900 border-amber-200 dark:border-amber-800/80 text-slate-900 dark:text-slate-100',
              icon: <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />,
            },
            info: {
              box: 'bg-white dark:bg-slate-900 border-blue-200 dark:border-blue-800/80 text-slate-900 dark:text-slate-100',
              icon: <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />,
            },
          };
          const cfg = styleMap[toast.type];

          return (
            <div
              key={toast.id}
              role="status"
              onMouseEnter={() => pauseToast(toast.id)}
              onMouseLeave={() => resumeToast(toast.id)}
              className={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-3 rounded-xl border shadow-lg transition-all duration-200 ${cfg.box}`}
            >
              {cfg.icon}
              <p className="text-sm leading-snug flex-1 break-words">{toast.message}</p>
              <button
                type="button"
                onClick={() => removeToast(toast.id)}
                aria-label="Close notification"
                className="p-0.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
