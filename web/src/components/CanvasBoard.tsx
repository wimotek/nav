import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Bookmark, LayoutItem } from '../api'
import { useI18n } from '../i18n'

const COLS = 12
const ROW = 78
const GAP = 10

function overlaps(a: LayoutItem, b: LayoutItem) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function place(list: LayoutItem[], id: number): LayoutItem {
  const w = 3, h = 2
  const item: LayoutItem = { id, x: 0, y: 0, w, h }
  for (let y = 0; y < 60; y++) {
    for (let x = 0; x <= COLS - w; x++) {
      item.x = x
      item.y = y
      if (!list.some(other => overlaps(item, other))) return { ...item }
    }
  }
  return { id, x: 0, y: list.length * h, w, h }
}

function merge(bookmarks: Bookmark[], layout: LayoutItem[]): LayoutItem[] {
  const known = new Set(bookmarks.map(b => b.id))
  const out: LayoutItem[] = []
  for (const raw of layout) {
    if (!known.has(raw.id) || out.some(x => x.id === raw.id)) continue
    const w = Math.max(1, Math.min(COLS, raw.w || 3))
    const h = Math.max(1, Math.min(8, raw.h || 2))
    const x = Math.max(0, Math.min(COLS - w, raw.x || 0))
    out.push({ ...raw, w, h, x, y: Math.max(0, Math.min(500, raw.y || 0)) })
  }
  for (const b of bookmarks) {
    if (!out.some(x => x.id === b.id)) out.push(place(out, b.id))
  }
  return out
}

export function CanvasBoard({ bookmarks, layout, editable, renderCard, onSave }: {
  bookmarks: Bookmark[]
  layout: LayoutItem[]
  editable: boolean
  renderCard: (b: Bookmark) => ReactNode
  onSave: (items: LayoutItem[]) => Promise<void>
}) {
  const { t } = useI18n()
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; mode: 'move' | 'resize'; sx: number; sy: number; orig: LayoutItem } | null>(null)
  const [items, setItems] = useState<LayoutItem[]>(() => merge(bookmarks, layout))
  const bookmarkKey = bookmarks.map(b => b.id).join(',')
  const layoutKey = layout.map(i => `${i.id}:${i.x},${i.y},${i.w},${i.h}`).join('|')

  useEffect(() => {
    setItems(merge(bookmarks, layout))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookmarkKey, layoutKey])

  const cards = useMemo(() => new Map(bookmarks.map(b => [b.id, b])), [bookmarks])
  const height = Math.max(ROW * 3, ...items.map(i => (i.y + i.h) * ROW + GAP))

  const down = (e: React.PointerEvent, item: LayoutItem, mode: 'move' | 'resize') => {
    if (!editable) return
    e.preventDefault()
    e.stopPropagation()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { id: item.id, mode, sx: e.clientX, sy: e.clientY, orig: { ...item } }
  }

  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !board.current) return
    e.preventDefault()
    const colW = board.current.clientWidth / COLS
    const dx = Math.round((e.clientX - d.sx) / colW)
    const dy = Math.round((e.clientY - d.sy) / ROW)
    setItems(prev => prev.map(it => {
      if (it.id !== d.id) return it
      if (d.mode === 'move') {
        return { ...it, x: Math.max(0, Math.min(COLS - it.w, d.orig.x + dx)), y: Math.max(0, d.orig.y + dy) }
      }
      return { ...it, w: Math.max(1, Math.min(COLS - it.x, d.orig.w + dx)), h: Math.max(1, Math.min(8, d.orig.h + dy)) }
    }))
  }

  const up = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
    drag.current = null
    const next = items.map(x => ({ ...x }))
    const moved = next.find(x => x.id === d.id)
    if (moved) {
      for (let guard = 0; guard < 60; guard++) {
        const hit = next.find(x => x.id !== moved.id && overlaps(moved, x))
        if (!hit) break
        moved.y = hit.y + hit.h
      }
    }
    setItems(next)
    void onSave(next)
  }

  return (
    <div className={`canvas-board ${editable ? 'canvas-editing' : ''}`} ref={board} style={{ height }}>
      {items.map(item => {
        const b = cards.get(item.id)
        if (!b) return null
        return (
          <div key={item.id} className="canvas-item" style={{
            left: `calc(${(item.x / COLS) * 100}% + ${GAP / 2}px)`,
            width: `calc(${(item.w / COLS) * 100}% - ${GAP}px)`,
            top: item.y * ROW + GAP / 2,
            height: item.h * ROW - GAP,
          }}>
            {editable && <span className="canvas-handle" title={t('dragHint')}
              onPointerDown={e => down(e, item, 'move')} onPointerMove={move} onPointerUp={up}>⠿</span>}
            <div className="canvas-card-body">{renderCard(b)}</div>
            {editable && <span className="canvas-resize" title={t('resizeHint')}
              onPointerDown={e => down(e, item, 'resize')} onPointerMove={move} onPointerUp={up}>◢</span>}
          </div>
        )
      })}
      {editable && <p className="canvas-tip nav-muted">{t('dragHint')} · {t('resizeHint')}</p>}
    </div>
  )
}
