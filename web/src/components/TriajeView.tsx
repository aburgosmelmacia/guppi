import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { cn } from '../lib/utils'

type Participant = { name?: string | null; email?: string | null }
type NotionAction = {
  id?: string
  action_type?: string
  type?: string
  summary?: string
  status?: string
  error_message?: string | null
  missing_fields_json?: string[]
  missing_fields?: string[]
  target_url?: string | null
  properties_json?: Record<string, unknown>
  properties?: Record<string, unknown>
}
type TriageRun = {
  id: string
  status: string
  requires_action?: boolean | null
  priority?: string | null
  category?: string | null
  summary?: string | null
  evidence_json?: string[]
  assumptions_json?: string[]
  needs_human_input_json?: string[]
  confidence?: number | null
  error_message?: string | null
  completed_at?: string | null
  plan_json?: { title?: string; steps?: Array<{ order: number; action: string; owner?: string | null; due_at?: string | null }> } | null
  notion_actions_json?: NotionAction[]
}
type TriageItem = {
  id: string
  source_type: string
  provider: string
  subject: string | null
  sender_json?: Participant | null
  recipients_json?: Participant[]
  received_at: string
  body_text: string
  body_html?: string | null
  metadata_json?: Record<string, unknown>
  ingest_route: string
  status: string
  latest_run?: TriageRun | null
}

type SelectedResponse = { item: TriageItem; latestRun: TriageRun | null }

type Notice = { kind: 'info' | 'error' | 'success'; text: string }

const statuses = ['pending_review', 'pending', 'awaiting_review', 'accepted', 'cancelled', 'no_action', 'error']
const responsibleOptions = [
  { id: '8acc5918-3e63-400c-8925-70f8f2753aa4', name: 'Alberto Burgos' },
  { id: '8d33881f-cff1-4eb5-b9fb-0e465df64720', name: 'Andrés Novella' },
  { id: '97e51e26-420b-4d61-bf01-90b6f5ba9619', name: 'Carlos Ramírez' },
  { id: 'f97bbc8e-c71d-4d6e-acf5-a66a2fa7b58b', name: 'Román Mestre' },
]
const statusLabels: Record<string, string> = {
  all: 'Todos',
  pending_review: 'Revisión pendiente',
  pending: 'Pendiente',
  awaiting_review: 'Esperando revisión',
  accepted: 'Aceptado',
  cancelled: 'Cancelado',
  no_action: 'Sin acción',
  error: 'Error',
}

function api<T>(url: string, opts?: RequestInit): Promise<T> {
  return fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts?.headers || {}) } })
    .then(async r => {
      if (!r.ok) throw new Error(await r.text())
      return r.json() as Promise<T>
    })
}

function formatDate(value?: string | null) {
  if (!value) return '—'
  try { return new Intl.DateTimeFormat('es-ES', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Madrid' }).format(new Date(value)) } catch { return value }
}

function person(p?: Participant | null) {
  return p?.name || p?.email || 'desconocido'
}

function statusLabel(status?: string | null) {
  if (!status) return '—'
  return statusLabels[status] || status.replace(/_/g, ' ')
}

function priorityClass(priority?: string | null) {
  if (priority === 'urgent') return 'border-destructive/40 text-destructive bg-destructive/10'
  if (priority === 'high') return 'border-warning/50 text-warning bg-warning/10'
  if (priority === 'low') return 'border-border text-muted-foreground bg-muted/40'
  return 'border-primary/30 text-primary bg-primary/10'
}

function statusClass(status?: string | null) {
  if (status === 'awaiting_review' || status === 'pending' || status === 'pending_review') return 'border-warning/40 text-warning bg-warning/10'
  if (status === 'accepted' || status === 'no_action') return 'border-success/40 text-success bg-success/10'
  if (status === 'cancelled') return 'border-border text-muted-foreground bg-muted/40'
  if (status === 'error') return 'border-destructive/40 text-destructive bg-destructive/10'
  return 'border-border text-muted-foreground bg-muted/40'
}

function attachments(item?: TriageItem | null) {
  const data = item?.metadata_json?.attachments_data
  return Array.isArray(data) ? data as Array<{ filename?: string | null; mime_type?: string | null }> : []
}

function inlineImages(item?: TriageItem | null) {
  const data = item?.metadata_json?.inline_images
  return Array.isArray(data) ? data as Array<{ filename?: string | null; mime_type?: string | null; data_url?: string | null }> : []
}

function cidList(html?: string | null) {
  return [...new Set(html?.match(/cid:[^"'\s>]+/gi) || [])]
}

function htmlDoc(html: string): string {
  const styles = typeof window !== 'undefined' ? getComputedStyle(document.documentElement) : null
  const bg = styles?.getPropertyValue('--card').trim() || '#ffffff'
  const fg = styles?.getPropertyValue('--foreground').trim() || '#1f2937'
  const border = styles?.getPropertyValue('--border').trim() || '#d1d5db'
  const primary = styles?.getPropertyValue('--primary').trim() || '#2563eb'
  const muted = styles?.getPropertyValue('--muted-foreground').trim() || '#6b7280'
  return `<!doctype html><html><head><base target="_blank"><style>
    :root{color-scheme:light dark}html,body{margin:0;padding:0;background:${bg}!important;color:${fg}!important;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:14px;line-height:1.5}
    body{padding:16px}body *{max-width:100%;color:inherit!important;border-color:${border}!important}a{color:${primary}!important}img{max-width:100%!important;height:auto!important;border-radius:8px}blockquote{border-left:3px solid ${border}!important;margin-left:0;padding-left:12px;color:${muted}!important}table{max-width:100%!important;border-collapse:collapse}td,th{padding:4px;border-color:${border}!important}hr{border:0;border-top:1px solid ${border}}
  </style></head><body>${html}</body></html>`
}

function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium', className)}>{children}</span>
}

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
      <div className="border-b border-border px-4 py-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {right}
      </div>
      <div className="p-4">{children}</div>
    </section>
  )
}

function textValue(value: unknown) {
  return value === null || value === undefined ? '' : String(value)
}

function planToText(value: unknown) {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') {
    const plan = value as { title?: string; steps?: Array<{ order?: number; action?: string; owner?: string | null; due_at?: string | null }> }
    const lines: string[] = []
    if (plan.title) lines.push(plan.title)
    for (const step of plan.steps || []) {
      const prefix = step.order ? `${step.order}. ` : '- '
      const meta = [step.owner ? `Responsable: ${step.owner}` : '', step.due_at ? `Vence: ${step.due_at}` : ''].filter(Boolean)
      lines.push(`${prefix}${step.action || ''}${meta.length ? ` (${meta.join(' · ')})` : ''}`.trim())
    }
    return lines.join('\n')
  }
  return String(value)
}

function initialResponsibleIds(props: Record<string, unknown>) {
  const raw = props.responsable_ids || props.responsables
  if (Array.isArray(raw)) return raw.map(String)
  if (raw) return [String(raw)]
  return ['8acc5918-3e63-400c-8925-70f8f2753aa4']
}

function EditableNotionAction({ action, onSaved }: { action: NotionAction; onSaved: () => Promise<void> }) {
  const props = action.properties_json || action.properties || {}
  const missing = action.missing_fields_json || action.missing_fields || []
  const actionType = action.action_type || action.type || 'notion'
  const isTaskAction = actionType === 'create_task' || actionType === 'update_task'
  const executed = action.status === 'executed'
  const [summary, setSummary] = useState(action.summary || '')
  const [form, setForm] = useState(() => ({
    nombre: textValue(props.nombre),
    descripcion: textValue(props.descripcion || props.description),
    contenido_extraido: textValue(props.contenido_extraido || props.extracted_content),
    plan: planToText(props.plan),
    urgencia: textValue(props.urgencia || 'Media'),
    dificultad: textValue(props.dificultad || 'Media'),
    estimacion_horas: textValue(props.estimacion_horas || props.estimacion || ''),
    fecha_limite: textValue(props.fecha_limite || ''),
    responsable_ids: initialResponsibleIds(props),
    planificacion_mode: props.planificacion && typeof props.planificacion === 'object' ? 'range' : 'single',
    planificacion_fecha: typeof props.planificacion === 'string' ? props.planificacion.slice(0, 10) : '',
    planificacion_inicio: props.planificacion && typeof props.planificacion === 'object' ? textValue((props.planificacion as any).start).slice(0, 10) : '',
    planificacion_fin: props.planificacion && typeof props.planificacion === 'object' ? textValue((props.planificacion as any).end).slice(0, 10) : '',
  }))
  const [propertiesText, setPropertiesText] = useState(JSON.stringify(props, null, 2))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const actionPropertiesKey = JSON.stringify(action.properties_json || action.properties || {})

  useEffect(() => {
    const nextProps = action.properties_json || action.properties || {}
    setSummary(action.summary || '')
    setForm({
      nombre: textValue(nextProps.nombre),
      descripcion: textValue(nextProps.descripcion || nextProps.description),
      contenido_extraido: textValue(nextProps.contenido_extraido || nextProps.extracted_content),
      plan: planToText(nextProps.plan),
      urgencia: textValue(nextProps.urgencia || 'Media'),
      dificultad: textValue(nextProps.dificultad || 'Media'),
      estimacion_horas: textValue(nextProps.estimacion_horas || nextProps.estimacion || ''),
      fecha_limite: textValue(nextProps.fecha_limite || ''),
      responsable_ids: initialResponsibleIds(nextProps),
      planificacion_mode: nextProps.planificacion && typeof nextProps.planificacion === 'object' ? 'range' : 'single',
      planificacion_fecha: typeof nextProps.planificacion === 'string' ? nextProps.planificacion.slice(0, 10) : '',
      planificacion_inicio: nextProps.planificacion && typeof nextProps.planificacion === 'object' ? textValue((nextProps.planificacion as any).start).slice(0, 10) : '',
      planificacion_fin: nextProps.planificacion && typeof nextProps.planificacion === 'object' ? textValue((nextProps.planificacion as any).end).slice(0, 10) : '',
    })
    setPropertiesText(JSON.stringify(nextProps, null, 2))
    setError(null)
  }, [action.id, action.summary, action.status, actionPropertiesKey])

  async function save() {
    if (!action.id || executed) return
    setSaving(true)
    setError(null)
    try {
      let properties: Record<string, unknown>
      if (isTaskAction) {
        const planificacion = form.planificacion_mode === 'range'
          ? { start: form.planificacion_inicio || undefined, end: form.planificacion_fin || undefined }
          : form.planificacion_fecha || undefined
        properties = {
          ...props,
          nombre: form.nombre,
          descripcion: form.descripcion,
          contenido_extraido: form.contenido_extraido,
          plan: form.plan,
          urgencia: form.urgencia,
          dificultad: form.dificultad,
          estimacion_horas: form.estimacion_horas ? Number(form.estimacion_horas) : undefined,
          fecha_limite: form.fecha_limite || undefined,
          responsable_ids: form.responsable_ids,
          responsables: form.responsable_ids,
          planificacion,
        }
      } else {
        properties = propertiesText.trim() ? JSON.parse(propertiesText) : {}
      }
      await api(`/api/triaje/api/notion-actions/${action.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ summary, properties, missingFields: [] }),
      })
      await onSaved()
    } catch (e: any) {
      setError(e instanceof SyntaxError ? 'El JSON no es válido.' : (e.message || 'No se pudo guardar la acción'))
    } finally {
      setSaving(false)
    }
  }

  const inputClass = 'mt-1 w-full rounded-md border border-border bg-input p-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring disabled:opacity-60'

  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Pill className={statusClass(action.status || (missing.length ? 'error' : 'pending'))}>{action.status || (missing.length ? 'blocked' : 'proposed')}</Pill>
        <span className="text-[11px] text-muted-foreground">{actionType.replace(/_/g, ' ')}</span>
      </div>
      {isTaskAction ? (
        <div className="space-y-3">
          <label className="block text-xs font-medium text-muted-foreground">Nombre de la tarea<input value={form.nombre} disabled={executed} onChange={e => setForm({ ...form, nombre: e.target.value })} className={inputClass} /></label>
          <label className="block text-xs font-medium text-muted-foreground">Resumen de la acción<textarea value={summary} disabled={executed} onChange={e => setSummary(e.target.value)} className={`${inputClass} min-h-16`} /></label>
          <label className="block text-xs font-medium text-muted-foreground">Descripción<textarea value={form.descripcion} disabled={executed} onChange={e => setForm({ ...form, descripcion: e.target.value })} className={`${inputClass} min-h-24`} /></label>
          <label className="block text-xs font-medium text-muted-foreground">Contenido extraído<textarea value={form.contenido_extraido} disabled={executed} onChange={e => setForm({ ...form, contenido_extraido: e.target.value })} className={`${inputClass} min-h-24`} /></label>
          <label className="block text-xs font-medium text-muted-foreground">
            Plan específico de esta tarea
            <textarea
              value={form.plan}
              disabled={executed}
              onChange={e => setForm({ ...form, plan: e.target.value })}
              placeholder="Pasos concretos para ejecutar esta tarea. No incluyas aquí el plan global del triaje ni otras tareas."
              className={`${inputClass} min-h-32`}
            />
            <span className="mt-1 block text-[11px] text-muted-foreground">Este plan pertenece solo a esta tarea Notion; el plan global del triaje se muestra aparte.</span>
          </label>
          <label className="block text-xs font-medium text-muted-foreground">Responsable<select multiple value={form.responsable_ids} disabled={executed} onChange={e => setForm({ ...form, responsable_ids: Array.from(e.target.selectedOptions).map(o => o.value) })} className={`${inputClass} min-h-28`}>
            {responsibleOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select><span className="mt-1 block text-[11px] text-muted-foreground">Puedes seleccionar uno o varios responsables.</span></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs font-medium text-muted-foreground">Urgencia<select value={form.urgencia} disabled={executed} onChange={e => setForm({ ...form, urgencia: e.target.value })} className={inputClass}><option>Alta</option><option>Media</option><option>Baja</option></select></label>
            <label className="block text-xs font-medium text-muted-foreground">Dificultad<select value={form.dificultad} disabled={executed} onChange={e => setForm({ ...form, dificultad: e.target.value })} className={inputClass}><option>Alta</option><option>Media</option><option>Baja</option></select></label>
            <label className="block text-xs font-medium text-muted-foreground">Estimación horas<input type="number" min="0" step="0.25" value={form.estimacion_horas} disabled={executed} onChange={e => setForm({ ...form, estimacion_horas: e.target.value })} className={inputClass} /></label>
            <label className="block text-xs font-medium text-muted-foreground">Fecha límite<input type="date" value={form.fecha_limite} disabled={executed} onChange={e => setForm({ ...form, fecha_limite: e.target.value })} className={inputClass} /></label>
          </div>
          <div className="rounded-lg border border-border bg-background/50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Planificación</span>
              <div className="flex rounded-md border border-border overflow-hidden text-[11px]">
                <button type="button" disabled={executed} onClick={() => setForm({ ...form, planificacion_mode: 'single' })} className={cn('px-2 py-1', form.planificacion_mode === 'single' ? 'bg-primary text-primary-foreground' : 'hover:bg-accent')}>Fecha única</button>
                <button type="button" disabled={executed} onClick={() => setForm({ ...form, planificacion_mode: 'range' })} className={cn('px-2 py-1 border-l border-border', form.planificacion_mode === 'range' ? 'bg-primary text-primary-foreground' : 'hover:bg-accent')}>Inicio/fin</button>
              </div>
            </div>
            {form.planificacion_mode === 'range' ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs text-muted-foreground">Inicio<input type="date" value={form.planificacion_inicio} disabled={executed} onChange={e => setForm({ ...form, planificacion_inicio: e.target.value })} className={inputClass} /></label>
                <label className="block text-xs text-muted-foreground">Fin<input type="date" value={form.planificacion_fin} disabled={executed} onChange={e => setForm({ ...form, planificacion_fin: e.target.value })} className={inputClass} /></label>
              </div>
            ) : (
              <label className="block text-xs text-muted-foreground">Fecha<input type="date" value={form.planificacion_fecha} disabled={executed} onChange={e => setForm({ ...form, planificacion_fecha: e.target.value })} className={inputClass} /></label>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="block text-xs font-medium text-muted-foreground">Resumen<textarea value={summary} disabled={executed} onChange={e => setSummary(e.target.value)} className={`${inputClass} min-h-16`} /></label>
          <label className="block text-xs font-medium text-muted-foreground">Propiedades avanzadas<textarea value={propertiesText} disabled={executed} onChange={e => setPropertiesText(e.target.value)} className={`${inputClass} min-h-48 font-mono text-xs`} /></label>
        </div>
      )}
      {action.target_url ? <a className="inline-block text-xs text-primary hover:underline" href={action.target_url} target="_blank" rel="noreferrer">Abrir en Notion</a> : null}
      {missing.length ? <p className="text-xs text-warning">Faltan: {missing.join(', ')}</p> : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <button onClick={save} disabled={!action.id || executed || saving} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50">
        {executed ? 'Ya ejecutada' : saving ? 'Guardando…' : 'Guardar cambios'}
      </button>
    </div>
  )
}

export function TriajeView() {
  const [items, setItems] = useState<TriageItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selected, setSelected] = useState<SelectedResponse | null>(null)
  const [selectedStatuses, setSelectedStatuses] = useState<Set<string>>(() => new Set(['pending_review', 'awaiting_review']))
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [feedback, setFeedback] = useState('')

  async function loadItems(keepSelection = true) {
    setLoading(true)
    try {
      const statusParam = selectedStatuses.size ? [...selectedStatuses].join(',') : 'all'
      const res = await api<{ items: TriageItem[] }>(`/api/triaje/api/items?status=${encodeURIComponent(statusParam)}`)
      setItems(res.items)
      if (!keepSelection || !selectedId || !res.items.some(i => i.id === selectedId)) {
        setSelectedId(res.items[0]?.id || null)
      }
    } catch (e: any) {
      setNotice({ kind: 'error', text: e.message || 'No se pudo cargar Triaje' })
    } finally {
      setLoading(false)
    }
  }

  async function loadSelected(id: string | null) {
    if (!id) { setSelected(null); return }
    setDetailLoading(true)
    try {
      setSelected(await api<SelectedResponse>(`/api/triaje/api/items/${id}`))
    } catch (e: any) {
      setNotice({ kind: 'error', text: e.message || 'No se pudo cargar el elemento' })
    } finally {
      setDetailLoading(false)
    }
  }

  useEffect(() => { loadItems(false) }, [selectedStatuses])
  useEffect(() => { loadSelected(selectedId) }, [selectedId])
  useEffect(() => {
    const timer = window.setInterval(() => loadItems(true), 15000)
    return () => window.clearInterval(timer)
  }, [selectedStatuses, selectedId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(i => `${i.subject || ''} ${person(i.sender_json)} ${i.body_text || ''}`.toLowerCase().includes(q))
  }, [items, query])

  const counts = useMemo(() => items.reduce<Record<string, number>>((acc, i) => {
    acc[i.status] = (acc[i.status] || 0) + 1
    return acc
  }, {}), [items])

  const item = selected?.item || null
  const run = selected?.latestRun || item?.latest_run || null
  const itemAttachments = attachments(item)
  const itemImages = inlineImages(item)

  async function refreshAll(message?: string) {
    await loadItems(true)
    await loadSelected(selectedId)
    if (message) setNotice({ kind: 'success', text: message })
  }

  async function retriage() {
    if (!item) return
    setBusy('retriage')
    try {
      await api(`/api/triaje/api/items/${item.id}/triage`, { method: 'POST', body: JSON.stringify({ feedback: feedback.trim() || undefined }) })
      setFeedback('')
      await refreshAll('Re-triaje solicitado.')
    } catch (e: any) {
      setNotice({ kind: 'error', text: e.message || 'No se pudo re-triar' })
    } finally { setBusy(null) }
  }

  async function review(decision: 'accepted' | 'cancelled' | 'modified') {
    if (!run) return
    setBusy(decision)
    try {
      await api(`/api/triaje/api/runs/${run.id}/reviews`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason: decision === 'cancelled' ? feedback : undefined, newPlanText: decision === 'modified' ? feedback : undefined }),
      })
      setFeedback('')
      if (decision === 'modified') {
        setSelectedStatuses(prev => new Set([...prev, 'pending_review']))
      }
      await refreshAll(decision === 'accepted' ? 'Plan aceptado.' : decision === 'cancelled' ? 'Plan cancelado.' : 'Modificación solicitada.')
    } catch (e: any) {
      setNotice({ kind: 'error', text: e.message || 'No se pudo guardar la revisión' })
    } finally { setBusy(null) }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-background text-foreground">
      {notice && (
        <div className={cn('mx-4 mt-3 rounded-lg border px-3 py-2 text-sm flex items-center justify-between gap-3',
          notice.kind === 'error' ? 'border-destructive/40 bg-destructive/10 text-destructive' : notice.kind === 'success' ? 'border-success/40 bg-success/10 text-success' : 'border-border bg-muted/40 text-foreground')}>
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="text-xs opacity-70 hover:opacity-100">Cerrar</button>
        </div>
      )}

      <div className="flex-1 min-h-0 grid grid-cols-[360px_minmax(0,1fr)] overflow-hidden">
        <aside className="min-h-0 border-r border-border bg-card/60 flex flex-col">
          <div className="p-3 border-b border-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-foreground">Triaje</div>
                <div className="text-[11px] text-muted-foreground">{items.length} items{counts.awaiting_review ? ` · ${counts.awaiting_review} por revisar` : ''}</div>
              </div>
              <button onClick={() => loadItems(true)} disabled={loading} className="rounded-md border border-border bg-card px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50">
                {loading ? '…' : 'Actualizar'}
              </button>
            </div>
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Buscar asunto, remitente o texto…"
              className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => setSelectedStatuses(new Set())}
                className={cn('rounded-full border px-2 py-1 text-[11px] transition-colors', selectedStatuses.size === 0 ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground')}
              >
                Todos
              </button>
              {statuses.map(s => {
                const active = selectedStatuses.has(s)
                return (
                  <button
                    key={s}
                    onClick={() => setSelectedStatuses(prev => {
                      const next = new Set(prev)
                      next.has(s) ? next.delete(s) : next.add(s)
                      return next
                    })}
                    className={cn('rounded-full border px-2 py-1 text-[11px] transition-colors', active ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground')}
                  >
                    {statusLabels[s]}{counts[s] ? ` · ${counts[s]}` : ''}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-auto p-2 space-y-1.5">
            {loading && filtered.length === 0 ? <div className="p-4 text-sm text-muted-foreground">Cargando…</div> : null}
            {!loading && filtered.length === 0 ? <div className="p-4 text-sm text-muted-foreground">No hay comunicaciones con esos filtros.</div> : null}
            {filtered.map(i => (
              <button
                key={i.id}
                onClick={() => setSelectedId(i.id)}
                className={cn('w-full text-left rounded-xl border p-3 transition-colors', selectedId === i.id ? 'border-primary bg-primary/10' : 'border-transparent hover:border-border hover:bg-accent/60')}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 font-medium text-sm text-foreground line-clamp-2">{i.subject || '(sin asunto)'}</div>
                  <span className="text-muted-foreground shrink-0">›</span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate">{person(i.sender_json)}</span>
                  <span className="shrink-0">{formatDate(i.received_at)}</span>
                </div>
                <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                  <Pill className={statusClass(i.status)}>{statusLabel(i.status)}</Pill>
                  {i.latest_run?.priority ? <Pill className={priorityClass(i.latest_run.priority)}>{i.latest_run.priority}</Pill> : null}
                  {i.ingest_route ? <Pill className="border-border bg-muted/40 text-muted-foreground">{i.ingest_route}</Pill> : null}
                </div>
              </button>
            ))}
          </div>
        </aside>

        <main className="min-h-0 overflow-auto p-4">
          {!item ? (
            <div className="h-full rounded-xl border border-dashed border-border bg-card/50 flex items-center justify-center text-muted-foreground">Selecciona una comunicación</div>
          ) : detailLoading ? (
            <div className="text-sm text-muted-foreground">Cargando detalle…</div>
          ) : (
            <div className="max-w-6xl mx-auto space-y-4">
              <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <Pill className={statusClass(item.status)}>{statusLabel(item.status)}</Pill>
                      {run?.priority ? <Pill className={priorityClass(run.priority)}>{run.priority}</Pill> : null}
                      {run?.confidence != null ? <Pill className="border-border bg-muted/40 text-muted-foreground">confianza {Math.round(run.confidence * 100)}%</Pill> : null}
                    </div>
                    <h2 className="text-xl font-semibold tracking-tight text-foreground">{item.subject || '(sin asunto)'}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">De {person(item.sender_json)} · {formatDate(item.received_at)}</p>
                  </div>
                  <button onClick={retriage} disabled={!!busy} className="rounded-md border border-border px-3 py-2 text-xs hover:bg-accent disabled:opacity-50">
                    {busy === 'retriage' ? 'Re-triando…' : 'Re-triar'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_420px] gap-4">
                <div className="space-y-4">
                  <Section title="Mensaje">
                    {cidList(item.body_html).length > 0 && itemImages.length === 0 ? (
                      <div className="mb-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
                        Este correo referencia imágenes inline, pero no se guardó su contenido. Reenvíalo de nuevo si necesitas verlas.
                      </div>
                    ) : null}
                    {item.body_html ? (
                      <iframe
                        title="Correo HTML"
                        sandbox="allow-popups allow-popups-to-escape-sandbox"
                        srcDoc={htmlDoc(item.body_html)}
                        className="w-full min-h-[520px] rounded-lg border border-border bg-card"
                      />
                    ) : (
                      <pre className="whitespace-pre-wrap break-words text-sm leading-6 font-sans text-foreground max-h-[520px] overflow-auto rounded-lg bg-muted/30 border border-border p-4">{item.body_text || 'Sin texto'}</pre>
                    )}
                    {(itemAttachments.length > 0 || itemImages.length > 0) && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {itemImages.map((img, idx) => img.data_url ? (
                          <a key={`img-${idx}`} href={img.data_url} target="_blank" rel="noreferrer" className="block rounded-lg border border-border bg-muted/20 p-1 hover:bg-accent">
                            <img src={img.data_url} alt={img.filename || `Imagen ${idx + 1}`} className="h-24 w-32 object-contain rounded" />
                          </a>
                        ) : (
                          <a key={`img-${idx}`} className="rounded border border-border px-2 py-1 text-xs text-primary hover:bg-accent" href={`/api/triaje/api/items/${item.id}/images/${idx}/${encodeURIComponent(img.filename || `image-${idx}`)}`} target="_blank" rel="noreferrer">Imagen {idx + 1}</a>
                        ))}
                        {itemAttachments.map((att, idx) => (
                          <a key={`att-${idx}`} className="rounded border border-border px-2 py-1 text-xs text-primary hover:bg-accent" href={`/api/triaje/api/items/${item.id}/attachments/${idx}/${encodeURIComponent(att.filename || `attachment-${idx}`)}`} target="_blank" rel="noreferrer">{att.filename || `Adjunto ${idx + 1}`}</a>
                        ))}
                      </div>
                    )}
                  </Section>

                  {run?.plan_json ? (
                    <Section title={run.plan_json.title || 'Plan propuesto'} right={run.completed_at ? <span className="text-xs text-muted-foreground">{formatDate(run.completed_at)}</span> : null}>
                      {run.summary ? <p className="mb-4 text-sm leading-6 text-foreground">{run.summary}</p> : null}
                      <div className="space-y-2">
                        {(run.plan_json.steps || []).map(step => (
                          <div key={step.order} className="rounded-lg border border-border bg-muted/20 p-3 flex gap-3">
                            <div className="w-7 h-7 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-semibold shrink-0">{step.order}</div>
                            <div className="text-sm text-foreground leading-5">{step.action}</div>
                          </div>
                        ))}
                        {!(run.plan_json.steps || []).length ? <p className="text-sm text-muted-foreground">No hay pasos propuestos.</p> : null}
                      </div>
                    </Section>
                  ) : run?.error_message ? (
                    <Section title="Error de triaje"><p className="text-sm text-destructive">{run.error_message}</p></Section>
                  ) : null}
                </div>

                <div className="space-y-4">
                  <Section title="Revisión">
                    <textarea
                      value={feedback}
                      onChange={e => setFeedback(e.target.value)}
                      placeholder="Feedback para modificar el plan o motivo de cancelación…"
                      className="w-full min-h-24 rounded-lg border border-border bg-input p-3 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <button onClick={() => review('accepted')} disabled={!run || !!busy} className="rounded-md bg-success text-white px-3 py-2 text-xs font-medium disabled:opacity-50">{busy === 'accepted' ? '…' : 'Aceptar'}</button>
                      <button onClick={() => review('modified')} disabled={!run || !!busy} className="rounded-md border border-border px-3 py-2 text-xs hover:bg-accent disabled:opacity-50">Modificar</button>
                      <button onClick={() => review('cancelled')} disabled={!run || !!busy} className="rounded-md bg-destructive text-destructive-foreground px-3 py-2 text-xs font-medium disabled:opacity-50">Cancelar</button>
                    </div>
                  </Section>

                  <Section title="Evidencia">
                    <div className="space-y-3 text-sm">
                      <div>
                        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Evidencias</h4>
                        {(run?.evidence_json || []).length ? <ul className="list-disc pl-5 space-y-1 text-foreground">{run!.evidence_json!.map((e, i) => <li key={i}>{e}</li>)}</ul> : <p className="text-muted-foreground">Sin evidencia registrada.</p>}
                      </div>
                      <div>
                        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Supuestos</h4>
                        {(run?.assumptions_json || []).length ? <ul className="list-disc pl-5 space-y-1 text-foreground">{run!.assumptions_json!.map((e, i) => <li key={i}>{e}</li>)}</ul> : <p className="text-muted-foreground">Sin supuestos.</p>}
                      </div>
                      {(run?.needs_human_input_json || []).length ? (
                        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-warning">
                          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide">Necesita input humano</h4>
                          <ul className="list-disc pl-5 space-y-1">{run!.needs_human_input_json!.map((e, i) => <li key={i}>{e}</li>)}</ul>
                        </div>
                      ) : null}
                    </div>
                  </Section>

                  {(run?.notion_actions_json || []).length ? (
                    <Section title="Acciones Notion">
                      <div className="space-y-3">
                        {run!.notion_actions_json!.map((action, idx) => (
                          <EditableNotionAction
                            key={action.id || idx}
                            action={action}
                            onSaved={() => refreshAll('Acción Notion guardada.')}
                          />
                        ))}
                      </div>
                    </Section>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
