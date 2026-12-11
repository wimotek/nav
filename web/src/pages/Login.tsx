import { useEffect, useState } from 'react'
import { api, post, type User } from '../api'
import { useI18n } from '../i18n'
import { Dialog } from '../components/Dialog'
import { Field, TextInput } from '../components/Field'
import { useToast } from '../components/Toast'

type Pending = { name: string; email: string; allowSignup: boolean }

export function Login({ onDone }: { onDone: (u: User) => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [providers, setProviders] = useState<{ name: string; url: string; label?: string }[]>([])
  const [siteKey, setSiteKey] = useState('')
  const [busy, setBusy] = useState(false)
  const params = new URLSearchParams(location.search)
  const next = params.get('next') || '/'
  const pendingToken = params.get('oauth_pending') || ''
  const [pending, setPending] = useState<Pending | null>(null)
  const [mode, setMode] = useState<'bind' | 'register'>('bind')
  const [bindUser, setBindUser] = useState('')
  const [bindPass, setBindPass] = useState('')
  const [regUser, setRegUser] = useState('')
  const [regEmail, setRegEmail] = useState('')

  useEffect(() => {
    api<{ settings: any; providers: typeof providers; oauth?: any }>('/api/bootstrap').then(d => {
      setProviders(d.providers || [])
      setSiteKey(d.settings?.turnstile_site_key || '')
      if (pendingToken) {
        const name = (d.providers || []).find(p => p.name === 'wimotek')
        setPending({ name: name?.label || 'Unified SSO', email: '', allowSignup: !!d.oauth?.allow_signup })
      }
    }).catch(() => {})
  }, [pendingToken])

  useEffect(() => {
    if (!pendingToken) return
    api<{ active: boolean; name?: string; email?: string }>(`/api/oauth/wimotek/status?token=${encodeURIComponent(pendingToken)}`)
      .then(d => {
        if (!d.active) { toast.error(t('ssoExpired')); return }
        setPending(p => p ? { ...p, name: d.name || p.name, email: d.email || '' } : { name: d.name || 'Unified SSO', email: d.email || '', allowSignup: false })
        setRegEmail(d.email || '')
        setMode(d.email ? 'register' : 'bind')
      }).catch(e => toast.error(e.message))
  }, [pendingToken])

  useEffect(() => {
    if (!siteKey || document.getElementById('cf-turnstile-script')) return
    const script = document.createElement('script')
    script.id = 'cf-turnstile-script'
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js'
    script.async = true
    script.defer = true
    document.head.appendChild(script)
  }, [siteKey])

  const turnstileToken = () => {
    const el = document.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]')
    return el?.value || ''
  }
  const done = (u: User) => {
    toast.success(`${t('login')} · @${u.username}`)
    if (next.startsWith('/') && !next.startsWith('//')) location.href = next
    else onDone(u)
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const err: Record<string, string> = {}
    if (!username.trim()) err.username = t('required')
    if (!password) err.password = t('required')
    setErrors(err)
    if (Object.keys(err).length) return
    setBusy(true)
    try {
      const data = await post<{ user: User }>('/api/auth/login', { username, password, turnstile_token: turnstileToken() })
      done(data.user)
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }

  const submitPending = async () => {
    const err: Record<string, string> = {}
    if (mode === 'bind') {
      if (!bindUser.trim()) err.username = t('required')
      if (!bindPass) err.password = t('required')
    } else {
      if (!regUser.trim()) err.username = t('required')
      if (!regEmail.trim()) err.email = t('required')
    }
    setErrors(err)
    if (Object.keys(err).length) return
    setBusy(true)
    try {
      const path = mode === 'bind' ? '/api/oauth/wimotek/bind' : '/api/oauth/wimotek/register'
      const body = mode === 'bind'
        ? { token: pendingToken, username: bindUser, password: bindPass }
        : { token: pendingToken, username: regUser, email: regEmail }
      const data = await post<{ user: User }>(path, body)
      setPending(null)
      done(data.user)
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center px-4">
      <h1 className="mb-1 text-center text-2xl font-bold">{t('login')}</h1>
      <p className="nav-muted mb-6 text-center text-sm">{t('tagline')}</p>
      <form onSubmit={submit} className="nav-card p-6">
        <Field label={t('username')} error={errors.username}>
          <TextInput value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" autoFocus />
        </Field>
        <Field label={t('password')} error={errors.password}>
          <TextInput type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" />
        </Field>
        {siteKey && (
          <div className="mb-4">
            <div className="cf-turnstile" data-sitekey={siteKey} data-theme="auto" />
          </div>
        )}
        <button className="nav-btn nav-btn-primary w-full" disabled={busy}>{t('login')}</button>
      </form>
      {providers.length > 0 && (
        <div className="mt-6">
          <div className="nav-muted mb-3 flex items-center gap-3 text-xs"><span className="h-px flex-1 bg-current opacity-20" />{t('or')}<span className="h-px flex-1 bg-current opacity-20" /></div>
          <div className="flex flex-wrap justify-center gap-2">
            {providers.map(p => <a key={p.name}
              href={`/auth/social/${p.name}?redirect=${encodeURIComponent(next)}`}
              className="nav-btn nav-btn-ghost">{t('useSSO')} · {p.label || p.name}</a>)}
          </div>
          {providers.some(p => p.name === 'wimotek') && <div className="mt-3 text-center">
            <a className="nav-muted text-xs underline"
              href={`/auth/social/wimotek?redirect=${encodeURIComponent(next)}&prompt=login`}>{t('switchAccount')}</a>
          </div>}
        </div>
      )}

      <Dialog open={!!pending} onClose={() => setPending(null)} title={t('bindSSO')}
        footer={<><button className="nav-btn nav-btn-ghost" onClick={() => setPending(null)}>{t('cancel')}</button>
          <button className="nav-btn nav-btn-primary" disabled={busy} onClick={submitPending}>{t('save')}</button></>}>
        {pending && <>
          <p className="nav-muted mb-4 text-sm">{t('ssoWelcome')} · {pending.name}{pending.email ? ` · ${pending.email}` : ''}</p>
          <div className="mb-4 flex gap-2">
            <button className={`nav-btn !py-1 !text-xs ${mode === 'bind' ? 'nav-btn-primary' : 'nav-btn-ghost'}`} onClick={() => setMode('bind')}>{t('bindExisting')}</button>
            {pending.allowSignup && <button className={`nav-btn !py-1 !text-xs ${mode === 'register' ? 'nav-btn-primary' : 'nav-btn-ghost'}`} onClick={() => setMode('register')}>{t('register')}</button>}
          </div>
          {mode === 'bind' ? <>
            <Field label={t('username')} error={errors.username}><TextInput value={bindUser} onChange={e => setBindUser(e.target.value)} /></Field>
            <Field label={t('password')} error={errors.password}><TextInput type="password" value={bindPass} onChange={e => setBindPass(e.target.value)} /></Field>
          </> : <>
            <Field label={t('username')} error={errors.username}><TextInput value={regUser} onChange={e => setRegUser(e.target.value)} /></Field>
            <Field label={t('email')} error={errors.email}><TextInput value={regEmail} onChange={e => setRegEmail(e.target.value)} /></Field>
          </>}
        </>}
      </Dialog>
    </div>
  )
}
