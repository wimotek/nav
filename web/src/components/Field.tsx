import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react'

export function Field({ label, error, hint, children }: { label?: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="mb-4 block">
      {label && <span className="mb-1.5 block text-sm font-medium">{label}</span>}
      {children}
      {hint && !error && <span className="nav-muted mt-1 block text-xs">{hint}</span>}
      {/* Form/field validation stays inline by design; page-level feedback uses Toast. */}
      {error && <span className="mt-1 block text-xs text-rose-600 dark:text-rose-400">{error}</span>}
    </label>
  )
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`nav-input ${props.className || ''}`} />
}
export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`nav-input nav-textarea ${props.className || ''}`} />
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`nav-select ${props.className || ''}`} />
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      onClick={() => onChange(!checked)} className="inline-flex items-center gap-2.5 text-sm">
      <span className={`nav-switch-track ${checked ? 'on' : ''}`}>
        <span className="nav-switch-thumb" />
      </span>
      {label}
    </button>
  )
}
