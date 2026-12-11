import { useState } from 'react'
import { api, post } from '../api'
import { useI18n } from '../i18n'
import { Field, Switch, TextInput } from '../components/Field'
import { useToast } from '../components/Toast'

const STEPS = ['setupDb', 'setupCache', 'setupSite', 'setupAdmin']

export function Setup({ onDone }: { onDone: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [step, setStep] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({
    mode: 'sqlite', dsn: '', redisAddr: '', redisPassword: '', redisDB: 0,
    issuer: location.origin, siteName: 'Nav', allowRegister: false, defaultPublic: true,
    turnstileSiteKey: '', turnstileSecret: '', username: '', email: '', password: '', locale: 'zh-CN',
  })
  const set = (k: keyof typeof form, v: any) => setForm(prev => ({ ...prev, [k]: v }))

  const testDB = async () => {
    setBusy(true)
    try {
      const res = await post<{ ok: boolean; error?: string }>('/api/setup/test-db', { mode: form.mode, dsn: form.dsn })
      if (res.ok) toast.success(t('testOK'))
      else toast.error(res.error || t('testFail'))
    } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  const testRedis = async () => {
    setBusy(true)
    try {
      const res = await post<{ ok: boolean; skipped?: boolean; error?: string }>('/api/setup/test-redis', {
        addr: form.redisAddr, password: form.redisPassword, db: form.redisDB,
      })
      if (res.ok) toast.success(res.skipped ? t('next') : t('testOK'))
      else toast.error(res.error || t('testFail'))
    } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  const next = () => {
    const e: Record<string, string> = {}
    if (step === 0 && form.mode === 'mysql' && !form.dsn.trim()) e.dsn = t('required')
    if (step === 2 && !form.issuer.trim()) e.issuer = t('required')
    setErrors(e)
    if (Object.keys(e).length) return
    setStep(s => Math.min(3, s + 1))
  }
  const finish = async () => {
    const e: Record<string, string> = {}
    if (!form.username.trim()) e.username = t('required')
    if (!form.email.trim()) e.email = t('required')
    if (form.password.length < 10) e.password = '至少 10 位 / min 10 characters'
    setErrors(e)
    if (Object.keys(e).length) return
    setBusy(true)
    try {
      const res = await post<{ ok: boolean; restart_required: boolean }>('/api/setup/finish', {
        db_mode: form.mode, mysql_dsn: form.dsn,
        redis_addr: form.redisAddr, redis_password: form.redisPassword, redis_db: form.redisDB,
        issuer: form.issuer, site_name: form.siteName, allow_register: form.allowRegister,
        default_public: form.defaultPublic, turnstile_site_key: form.turnstileSiteKey,
        turnstile_secret: form.turnstileSecret, username: form.username, email: form.email,
        password: form.password, locale: form.locale,
      })
      toast.success(t('installDone'))
      if (res.restart_required) toast.warning('Database/cache mode changed — restart the container to apply.')
      setTimeout(onDone, 900)
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-8 text-center">
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl text-xl font-bold text-white" style={{ background: 'var(--nav-brand)' }}>N</div>
        <h1 className="text-2xl font-bold">{t('setup')}</h1>
        <p className="nav-muted mt-1 text-sm">{t('tagline')}</p>
      </div>
      <ol className="mb-6 flex flex-wrap justify-center gap-2 text-xs">
        {STEPS.map((s, i) => (
          <li key={s} className={`rounded-full px-3 py-1 ${i === step ? 'text-white' : 'nav-panel border nav-line'}`} style={i === step ? { background: 'var(--nav-brand)' } : undefined}>
            {i + 1}. {t(s)}
          </li>
        ))}
      </ol>
      <section className="nav-card p-6">
        {step === 0 && <>
          <h2 className="mb-4 text-lg font-semibold">{t('setupDb')}</h2>
          <Field label={t('setupDb')}>
            <div className="flex flex-wrap gap-4">
              {['sqlite', 'mysql'].map(mode => (
                <label key={mode} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="dbmode" checked={form.mode === mode} onChange={() => set('mode', mode)} />
                  {mode === 'sqlite' ? 'SQLite3（推荐）' : 'MySQL'}
                </label>
              ))}
            </div>
          </Field>
          {form.mode === 'mysql' && <Field label="DSN" error={errors.dsn} hint="user:pass@tcp(host:3306)/nav?charset=utf8mb4&parseTime=true">
            <TextInput value={form.dsn} onChange={e => set('dsn', e.target.value)} placeholder="user:pass@tcp(127.0.0.1:3306)/nav?parseTime=true" />
          </Field>}
          <button className="nav-btn nav-btn-ghost" onClick={testDB} disabled={busy}>{t('test')}</button>
        </>}
        {step === 1 && <>
          <h2 className="mb-4 text-lg font-semibold">{t('setupCache')}</h2>
          <Field label="Redis Address" hint="留空则自动使用 SQL Cache / leave empty for SQL cache">
            <TextInput value={form.redisAddr} onChange={e => set('redisAddr', e.target.value)} placeholder="127.0.0.1:6379" />
          </Field>
          <Field label="Redis Password"><TextInput type="password" value={form.redisPassword} onChange={e => set('redisPassword', e.target.value)} /></Field>
          <Field label="Redis DB"><TextInput type="number" value={form.redisDB} onChange={e => set('redisDB', Number(e.target.value))} /></Field>
          <button className="nav-btn nav-btn-ghost" onClick={testRedis} disabled={busy}>{t('test')}</button>
        </>}
        {step === 2 && <>
          <h2 className="mb-4 text-lg font-semibold">{t('setupSite')}</h2>
          <Field label={t('issuer')} error={errors.issuer}><TextInput value={form.issuer} onChange={e => set('issuer', e.target.value)} /></Field>
          <Field label={t('siteName')}><TextInput value={form.siteName} onChange={e => set('siteName', e.target.value)} /></Field>
          <div className="mb-4 flex flex-wrap gap-6">
            <Switch checked={form.allowRegister} onChange={v => set('allowRegister', v)} label={t('allowRegister')} />
            <Switch checked={form.defaultPublic} onChange={v => set('defaultPublic', v)} label={t('defaultPublic')} />
          </div>
          <Field label="Cloudflare Turnstile site key" hint="可选 / optional"><TextInput value={form.turnstileSiteKey} onChange={e => set('turnstileSiteKey', e.target.value)} /></Field>
          <Field label="Cloudflare Turnstile secret key"><TextInput type="password" value={form.turnstileSecret} onChange={e => set('turnstileSecret', e.target.value)} /></Field>
        </>}
        {step === 3 && <>
          <h2 className="mb-4 text-lg font-semibold">{t('setupAdmin')}</h2>
          <Field label={t('username')} error={errors.username}><TextInput value={form.username} onChange={e => set('username', e.target.value)} autoComplete="username" /></Field>
          <Field label={t('email')} error={errors.email}><TextInput type="email" value={form.email} onChange={e => set('email', e.target.value)} autoComplete="email" /></Field>
          <Field label={t('password')} error={errors.password} hint="至少 10 位"><TextInput type="password" value={form.password} onChange={e => set('password', e.target.value)} autoComplete="new-password" /></Field>
          <Field label={t('language')}>
            <select value={form.locale} onChange={e => set('locale', e.target.value)} className="nav-select">
              <option value="zh-CN">简体中文</option><option value="en-US">English</option><option value="ja-JP">日本語</option>
            </select>
          </Field>
        </>}
        <div className="mt-6 flex justify-end gap-2">
          {step > 0 && <button className="nav-btn nav-btn-ghost" onClick={() => setStep(s => s - 1)}>{t('cancel')}</button>}
          {step < 3
            ? <button className="nav-btn nav-btn-primary" onClick={next}>{t('next')}</button>
            : <button className="nav-btn nav-btn-primary" onClick={finish} disabled={busy}>{t('finish')}</button>}
        </div>
      </section>
    </div>
  )
}

export async function setupStatus() {
  return api<{ installed: boolean }>('/api/setup/status')
}
