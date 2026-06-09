import { type CSSProperties, useEffect, useRef, useState } from 'react'

interface NewTaskAttachment { name: string; path: string }

interface NewTaskFields {
  planStart?: string
  planEnd?: string
  dueDate?: string
  urgency?: string
  difficulty?: string
  estimatedHours?: number
  responsibleIds?: string[]
  clientId?: string
  projectId?: string
  body?: string
  attachments?: NewTaskAttachment[]
}

interface Option { id: string; name: string }

const LEVEL_STYLES: Record<string, { color: string; bg: string; border: string }> = {
  Alta: { color: '#f85149', bg: 'rgba(248,81,73,0.12)', border: 'rgba(248,81,73,0.45)' },
  Media: { color: '#d29922', bg: 'rgba(210,153,34,0.12)', border: 'rgba(210,153,34,0.45)' },
  Baja: { color: '#3fb950', bg: 'rgba(63,185,80,0.12)', border: 'rgba(63,185,80,0.45)' },
}

function levelStyle(level: string): CSSProperties {
  const s = LEVEL_STYLES[level] || LEVEL_STYLES.Media
  return { color: s.color, background: s.bg, borderColor: s.border }
}

interface NewTaskModalProps {
  mode: 'task' | 'task-session'
  onCreate: (title: string, startSession: boolean, fields: NewTaskFields) => Promise<void>
  onClose: () => void
}

export function NewTaskModal({ mode, onCreate, onClose }: NewTaskModalProps) {
  const [title, setTitle] = useState('')
  const [planStart, setPlanStart] = useState(() => new Date().toISOString().slice(0, 10))
  const [planEnd, setPlanEnd] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [urgency, setUrgency] = useState('Media')
  const [difficulty, setDifficulty] = useState('Media')
  const [estimatedHours, setEstimatedHours] = useState('')
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [responsibleIds, setResponsibleIds] = useState<string[]>(['8acc5918-3e63-400c-8925-70f8f2753aa4'])
  const [clientId, setClientId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [responsibles, setResponsibles] = useState<Option[]>([])
  const [clients, setClients] = useState<Option[]>([])
  const [projects, setProjects] = useState<Option[]>([])
  const [creating, setCreating] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const startSession = mode === 'task-session'
  const invalidDateRange = !!planStart && !!planEnd && planStart > planEnd
  const invalidResponsibles = responsibleIds.length === 0

  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    fetch('/api/notion/task-options')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        setResponsibles(data.responsibles || [])
        setClients(data.clients || [])
        setProjects(data.projects || [])
        const alberto = (data.responsibles || []).find((u: Option) => u.id === '8acc5918-3e63-400c-8925-70f8f2753aa4' || /alberto/i.test(u.name))
        if (alberto) setResponsibleIds([alberto.id])
      })
      .catch(() => {})
  }, [])
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose() }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onClose])

  const handleSubmit = async () => {
    const trimmed = title.trim()
    if (!trimmed || creating || invalidDateRange || invalidResponsibles) return
    setCreating(true)
    try {
      const attachments: NewTaskAttachment[] = []
      for (const file of files) {
        const form = new FormData()
        form.append('file', file)
        const res = await fetch('/api/upload', { method: 'POST', body: form })
        if (!res.ok) throw new Error('No se pudo subir ' + file.name)
        const uploaded = await res.json()
        attachments.push({ name: uploaded.name || file.name, path: uploaded.path })
      }
      await onCreate(trimmed, startSession, {
        planStart,
        planEnd,
        dueDate,
        urgency,
        difficulty,
        estimatedHours: estimatedHours.trim() ? Number(estimatedHours) : undefined,
        responsibleIds,
        clientId,
        projectId,
        body,
        attachments,
      })
      onClose()
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-start justify-center pt-[20vh] bg-black/50" onClick={onClose}>
      <div className="w-[460px] bg-card border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="p-4 border-b border-border">
          <div className="text-sm text-foreground font-semibold mb-1">
            {startSession ? 'Nueva tarea + sesión' : 'Nueva tarea'}
          </div>
          <div className="text-xs text-muted-foreground mb-3">
            {startSession
              ? 'Crea la tarea en Notion y arranca una sesión con el prompt de trabajo.'
              : 'Crea una tarea en Notion sin arrancar sesión.'}
          </div>
          <input
            ref={inputRef}
            value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleSubmit() } }}
            placeholder="Título de la tarea..."
            className="w-full text-[15px] text-foreground bg-input border border-border rounded px-3 py-1.5 outline-none font-mono placeholder:text-muted-foreground focus:border-primary"
          />

          <div className="grid grid-cols-2 gap-3 mt-3">
            <label className="text-xs text-muted-foreground">
              Plan inicio
              <input type="date" value={planStart} max={planEnd || undefined}
                onChange={e => {
                  const value = e.target.value
                  setPlanStart(value)
                  if (planEnd && value && value > planEnd) setPlanEnd(value)
                }}
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary" />
            </label>
            <label className="text-xs text-muted-foreground">
              Plan fin
              <input type="date" value={planEnd} min={planStart || undefined}
                onChange={e => {
                  const value = e.target.value
                  if (planStart && value && value < planStart) return
                  setPlanEnd(value)
                }}
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary" />
            </label>
            <label className="text-xs text-muted-foreground">
              Fecha límite
              <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary" />
            </label>
            <label className="text-xs text-muted-foreground">
              Responsables
              <div className="mt-1 flex flex-col gap-1 bg-input border border-border rounded px-2 py-1.5">
                {(responsibles.length ? responsibles : [{ id: '8acc5918-3e63-400c-8925-70f8f2753aa4', name: 'Alberto Burgos' }]).map(o => (
                  <label key={o.id} className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                    <input type="checkbox" checked={responsibleIds.includes(o.id)}
                      onChange={e => {
                        setResponsibleIds(prev => e.target.checked
                          ? Array.from(new Set([...prev, o.id]))
                          : prev.filter(id => id !== o.id))
                      }} />
                    {o.name}
                  </label>
                ))}
              </div>
            </label>
            <label className="text-xs text-muted-foreground">
              Urgencia
              <div className="mt-1 grid grid-cols-3 gap-1">
                {['Alta','Media','Baja'].map(level => (
                  <button key={level} type="button" onClick={() => setUrgency(level)}
                    className="text-xs rounded px-2 py-1 border transition-colors"
                    style={urgency === level ? levelStyle(level) : { borderColor: 'var(--border)', color: 'var(--muted-foreground)', background: 'transparent' }}>
                    {level === 'Alta' ? '🔴' : level === 'Media' ? '🟠' : '🟢'} {level}
                  </button>
                ))}
              </div>
            </label>
            <label className="text-xs text-muted-foreground">
              Dificultad
              <div className="mt-1 grid grid-cols-3 gap-1">
                {['Alta','Media','Baja'].map(level => (
                  <button key={level} type="button" onClick={() => setDifficulty(level)}
                    className="text-xs rounded px-2 py-1 border transition-colors"
                    style={difficulty === level ? levelStyle(level) : { borderColor: 'var(--border)', color: 'var(--muted-foreground)', background: 'transparent' }}>
                    {level === 'Alta' ? '▲' : level === 'Media' ? '◆' : '●'} {level}
                  </button>
                ))}
              </div>
            </label>
            <label className="text-xs text-muted-foreground">
              Cliente
              <select value={clientId} onChange={e => setClientId(e.target.value)}
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary">
                <option value="">Sin cliente</option>
                {clients.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted-foreground">
              Proyecto
              <select value={projectId} onChange={e => setProjectId(e.target.value)}
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary">
                <option value="">Sin proyecto</option>
                {projects.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted-foreground col-span-2">
              Estimación (h)
              <input type="number" min="0" step="0.5" value={estimatedHours} onChange={e => setEstimatedHours(e.target.value)}
                placeholder="Ej. 2.5"
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary" />
            </label>
            <label className="text-xs text-muted-foreground col-span-2">
              Descripción / instrucciones
              <textarea value={body} onChange={e => setBody(e.target.value)} rows={5}
                placeholder="Describe qué hay que hacer, contexto, criterios de éxito, enlaces, dudas…"
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary resize-y" />
            </label>
            <label className="text-xs text-muted-foreground col-span-2">
              Adjuntos
              <input type="file" multiple onChange={e => setFiles(Array.from(e.target.files || []))}
                className="mt-1 w-full text-sm text-foreground bg-input border border-border rounded px-2 py-1 outline-none focus:border-primary" />
              {files.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {files.map(f => <span key={f.name + f.size} className="text-[11px] px-2 py-0.5 rounded border border-border text-muted-foreground">{f.name}</span>)}
                </div>
              )}
            </label>
            {invalidDateRange && (
              <div className="col-span-2 text-xs text-destructive">
                La fecha de inicio no puede ser posterior a la fecha de fin.
              </div>
            )}
            {invalidResponsibles && (
              <div className="col-span-2 text-xs text-destructive">
                Selecciona al menos un responsable.
              </div>
            )}
          </div>
        </div>
        <div className="py-2 px-4 border-t border-border flex justify-between items-center">
          <span className="text-[11px] text-muted-foreground">↵ crear &nbsp; esc cancelar</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground px-3 py-1 rounded transition-colors">Cancel</button>
            <button
              onClick={handleSubmit}
              disabled={!title.trim() || creating || invalidDateRange || invalidResponsibles}
              className="text-xs text-foreground bg-primary/20 hover:bg-primary/30 border border-primary/40 px-3 py-1 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {creating ? 'Creando…' : startSession ? 'Crear y ejecutar' : 'Crear tarea'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
