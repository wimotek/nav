import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type ToastType = 'success' | 'error' | 'warning' | 'info'
interface ToastItem {
  id: number
  type: ToastType
  message: string
  duration: number
  remaining: number
  startedAt: number
  paused: boolean
}

type ToastApi = {
  success: (message: string) => void
  error: (message: string) => void
  warning: (message: string) => void
  info: (message: string) => void
  dismiss: (id: number) => void
}

const ToastContext = createContext<ToastApi>({
  success: () => {}, error: () => {}, warning: () => {}, info: () => {}, dismiss: () => {},
})
export const useToast = () => useContext(ToastContext)

const ICONS: Record<ToastType, ReactNode> = {
  success: <path d="M20 6 9 17l-5-5" />,
  error: <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>,
  warning: <><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></>,
}
const STYLES: Record<ToastType, string> = {
  success: 'border-emerald-500/30 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-100',
  error: 'border-rose-500/30 bg-rose-50 text-rose-900 dark:bg-rose-950/80 dark:text-rose-100',
  warning: 'border-amber-500/30 bg-amber-50 text-amber-900 dark:bg-amber-950/80 dark:text-amber-100',
  info: 'border-sky-500/30 bg-sky-50 text-sky-900 dark:bg-sky-950/80 dark:text-sky-100',
}
const ICON_COLOR: Record<ToastType, string> = {
  success: 'text-emerald-600 dark:text-emerald-300',
  error: 'text-rose-600 dark:text-rose-300',
  warning: 'text-amber-600 dark:text-amber-300',
  info: 'text-sky-600 dark:text-sky-300',
}
const durationOf = (type: ToastType) => (type === 'error' ? 5000 : 3500)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  const seq = useRef(0)

  const clear = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer) clearTimeout(timer)
    timers.current.delete(id)
  }, [])

  const arm = useCallback((item: ToastItem) => {
    clear(item.id)
    const timer = setTimeout(() => {
      timers.current.delete(item.id)
      setItems(prev => prev.filter(x => x.id !== item.id))
    }, item.remaining)
    timers.current.set(item.id, timer)
  }, [clear])

  const dismiss = useCallback((id: number) => {
    clear(id)
    setItems(prev => prev.filter(x => x.id !== id))
  }, [clear])

  const push = useCallback((type: ToastType, message: string) => {
    const duration = durationOf(type)
    setItems(prev => {
      const existing = prev.find(x => x.message === message && x.type === type)
      if (existing) {
        clear(existing.id)
        const refreshed = { ...existing, remaining: duration, startedAt: Date.now(), paused: false }
        arm(refreshed)
        return [...prev.filter(x => x.id !== existing.id), refreshed]
      }
      const id = ++seq.current
      const item: ToastItem = { id, type, message, duration, remaining: duration, startedAt: Date.now(), paused: false }
      arm(item)
      const next = [...prev, item]
      while (next.length > 4) {
        const oldest = next.shift()
        if (oldest) clear(oldest.id)
      }
      return next
    })
  }, [arm, clear])

  const api = useMemo<ToastApi>(() => ({
    success: (m: string) => push('success', m),
    error: (m: string) => push('error', m),
    warning: (m: string) => push('warning', m),
    info: (m: string) => push('info', m),
    dismiss,
  }), [push, dismiss])

  const pause = (id: number) => {
    setItems(prev => prev.map(x => {
      if (x.id !== id || x.paused) return x
      clear(id)
      return { ...x, paused: true, remaining: Math.max(300, x.remaining - (Date.now() - x.startedAt)) }
    }))
  }
  const resume = (id: number) => {
    setItems(prev => prev.map(x => {
      if (x.id !== id || !x.paused) return x
      const next = { ...x, paused: false, startedAt: Date.now() }
      arm(next)
      return next
    }))
  }

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-3 top-3 z-[9999] flex w-[min(92vw,24rem)] flex-col gap-2 max-sm:left-1/2 max-sm:right-auto max-sm:w-[92vw] max-sm:-translate-x-1/2"
        >
          {items.map(item => (
            <div
              key={item.id}
              role="status"
              onMouseEnter={() => pause(item.id)}
              onMouseLeave={() => resume(item.id)}
              className={`nav-toast pointer-events-auto flex items-start gap-3 rounded-xl border px-3.5 py-3 shadow-lg backdrop-blur ${STYLES[item.type]}`}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`mt-0.5 h-5 w-5 shrink-0 ${ICON_COLOR[item.type]}`}>
                {ICONS[item.type]}
              </svg>
              <span className="min-w-0 flex-1 break-words text-sm font-medium">{item.message}</span>
              <button type="button" aria-label="close" onClick={() => dismiss(item.id)} className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}
