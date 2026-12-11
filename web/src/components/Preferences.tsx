import { useEffect, useState } from 'react'
import { put, type User } from '../api'
import { useI18n } from '../i18n'
import { Dialog } from './Dialog'
import { Field, Select, Switch } from './Field'
import { useToast } from './Toast'

const TEMPLATES: { id: string; key: string }[] = [
  { id: 'grid', key: 'tplGrid' },
  { id: 'cards', key: 'tplCards' },
  { id: 'compact', key: 'tplCompact' },
  { id: 'magazine', key: 'tplMagazine' },
  { id: 'terminal', key: 'tplTerminal' },
  { id: 'focus', key: 'tplFocus' },
  { id: 'canvas', key: 'tplCanvas' },
]

/**
 * Per-account home preferences. Rendered as a centred Dialog, so its controls
 * may use the full modal width (the golden-ratio width rule applies to card
 * forms only). Saving goes through the global Toast, never an inline banner.
 */
export function PreferencesDialog({ open, user, onClose, onSaved }: {
  open: boolean
  user: User
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useI18n()
  const toast = useToast()
  const [form, setForm] = useState({
    default_scope: user.default_scope === 'site' ? 'site' : 'mine',
    search_include_site: user.search_include_site !== false,
    template: user.template || 'grid',
  })

  // Re-seed the form whenever the dialog opens or the server-side user changed.
  useEffect(() => {
    if (!open) return
    setForm({
      default_scope: user.default_scope === 'site' ? 'site' : 'mine',
      search_include_site: user.search_include_site !== false,
      template: user.template || 'grid',
    })
  }, [open, user.id, user.default_scope, user.search_include_site, user.template])

  const save = async () => {
    try {
      await put('/api/me', form)
      toast.success(t('saveOK'))
      onSaved()
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={t('preferences')}
      footer={<>
        <button className="nav-btn nav-btn-ghost" onClick={onClose}>{t('cancel')}</button>
        <button className="nav-btn nav-btn-primary" onClick={save}>{t('save')}</button>
      </>}>
      <p className="nav-muted mb-5 text-xs">{t('preferencesHint')}</p>
      <Field label={t('defaultScope')}>
        <Select value={form.default_scope} onChange={e => setForm({ ...form, default_scope: e.target.value })} className="!w-full">
          <option value="mine">{t('myNav')}</option>
          <option value="site">{t('publicNav')}</option>
        </Select>
      </Field>
      <div className="mb-5">
        <Switch checked={form.search_include_site}
          onChange={v => setForm({ ...form, search_include_site: v })}
          label={t('searchIncludeSite')} />
      </div>
      <Field label={t('template')}>
        <div className="flex flex-wrap gap-1.5">
          {TEMPLATES.map(x => (
            <button key={x.id} type="button" onClick={() => setForm({ ...form, template: x.id })}
              data-active={form.template === x.id} className="nav-pref-chip">
              {t(x.key)}
            </button>
          ))}
        </div>
      </Field>
    </Dialog>
  )
}
