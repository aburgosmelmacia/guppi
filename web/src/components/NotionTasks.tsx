import { useState, useEffect, useMemo } from 'react'

// ─── Types ────────────────────────────────────────────────
interface NotionRawResult {
  results: Array<{ id: string; properties: Record<string, any> }>
  next_cursor: string | null
}

interface EnrichedTask {
  id: string
  task_id: string
  title: string
  status: string
  planStart: string       // YYYY-MM-DD or ''
  planEnd: string         // YYYY-MM-DD or '' (empty = single day)
  urgency: string         // Alta | Media | Baja | ''
  difficulty: string      // Alta | Media | Baja | ''
  difficultyVal: number   // 3=Alta, 2=Media, 1=Baja, 0=none
  estimatedHours: number  // 0 = not set
  dueDate: string
  responsibleIds: string[]
}

interface DayGroup {
  label: string
  date: string           // YYYY-MM-DD for sorting; '' for no-date bucket
  tasks: EnrichedTask[]
}

// ─── Helpers ──────────────────────────────────────────────
const URGENCY: Record<string, { color: string; bg: string; label: string; order: number }> = {
  Alta:  { color: '#f85149', bg: 'rgba(248,81,73,0.12)', label: 'Alta',  order: 0 },
  Media: { color: '#d29922', bg: 'rgba(210,153,34,0.12)', label: 'Media', order: 1 },
  Baja:  { color: '#8b949e', bg: 'rgba(139,148,158,0.1)', label: 'Baja',  order: 2 },
}

const DIFF_VAL: Record<string, number> = { Alta: 3, Media: 2, Baja: 1 }

function todayStr(): string {
  // Use local date (not UTC) to match Notion's timezone-less dates
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function addDays(dateStr: string, n: number): string {
  // Pure string-based date arithmetic — avoids UTC vs local timezone issues
  const [y, m, d] = dateStr.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  date.setDate(date.getDate() + n)
  const ny = date.getFullYear()
  const nm = String(date.getMonth() + 1).padStart(2, '0')
  const nd = String(date.getDate()).padStart(2, '0')
  return `${ny}-${nm}-${nd}`
}

function daysBetween(a: string, b: string): number {
  // Pure string-based — avoids timezone issues
  const [ay, am, ad] = a.split('-').map(Number)
  const [by, bm, bd] = b.split('-').map(Number)
  const da = new Date(ay, am - 1, ad)
  const db = new Date(by, bm - 1, bd)
  return Math.round((db.getTime() - da.getTime()) / 86400000)
}

function formatHours(hours: number): string {
  if (!hours) return '0'
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function dayLabel(dateStr: string): string {
  const today = todayStr()
  if (dateStr === today) return 'Hoy'
  if (dateStr === addDays(today, 1)) return 'Mañana'
  // Show weekday + date
  const d = new Date(dateStr + 'T00:00:00')
  const days = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
  const months = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic']
  return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}`
}

// ─── Component ────────────────────────────────────────────
export function NotionTasks() {
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState<string | null>(null)
  const [rawTasks, setRawTasks] = useState<EnrichedTask[]>([])
  const [error, setError] = useState<string | null>(null)
  const [openSessions, setOpenSessions] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<EnrichedTask | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [responsibles, setResponsibles] = useState<Array<{ id: string; name: string }>>([])

  const fetchTasks = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/notion/tasks?page_size=100')
      if (!res.ok) throw new Error(res.status === 401 ? 'Not authenticated' : 'API error')
      const data: NotionRawResult = await res.json()
      const mapped: EnrichedTask[] = (data.results || []).map(page => {
        const props = page.properties

        // Title
        let title = ''
        for (const k in props) {
          const p = props[k]
          if (p?.type === 'title' && p.title?.length) { title = p.title[0].plain_text; break }
        }

        // ID
        const uid = props.ID?.unique_id
        const task_id = uid?.prefix && uid?.number ? `${uid.prefix}-${uid.number}` : page.id.slice(0, 8)

        // Status
        const st = props.Estado?.status
        const status = st?.name || ''

        // Planificación (date range)
        const planDate = props.Planificación?.date
        const planStart = planDate?.start || ''
        const planEnd = planDate?.end || ''  // empty = single day

        // Urgencia
        const ur = props.Urgencia?.select
        const urgency = ur?.name || ''

        // Dificultad
        const df = props.Dificultad?.select
        const difficulty = df?.name || ''
        const difficultyVal = DIFF_VAL[difficulty] || 0

        // Estimación
        const estimatedHours = props['Estimación (h)']?.number || 0

        const dueDate = props['Fecha límite']?.date?.start || ''
        const responsibleIds = Array.isArray(props.Responsables?.people) ? props.Responsables.people.map((p: any) => p.id).filter(Boolean) : []

        return { id: page.id, task_id, title, status, planStart, planEnd, urgency, difficulty, difficultyVal, estimatedHours, dueDate, responsibleIds }
      })
      setRawTasks(mapped)
      // Cache task metadata so pane headers/summaries can show Notion context.
      for (const t of mapped) {
        try {
          localStorage.setItem('guppi:notion:' + t.task_id, t.id)
          if (t.title) localStorage.setItem('guppi:notion-title:' + t.task_id, t.title)
        } catch {}
      }
      console.log('[NotionTasks] received', mapped.length, 'tasks, first 3 planStarts:', mapped.slice(0,3).map(t => t.planStart), 'today tasks:', mapped.filter(t => t.planStart === '2026-06-01' || (t.planStart <= '2026-06-01' && t.planEnd >= '2026-06-01')).map(t => t.task_id))
    } catch (e: any) {
      setError(e.message || 'Error loading tasks')
      setRawTasks([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { fetchTasks() }, [])
  useEffect(() => {
    fetch('/api/notion/task-options')
      .then(r => r.ok ? r.json() : null)
      .then(data => setResponsibles(data?.responsibles || []))
      .catch(() => {})
  }, [])

  // Fetch open sessions to show which tasks are active
  const fetchSessions = async () => {
    try {
      const res = await fetch('/api/sessions')
      if (!res.ok) return
      const sessions: Array<{ name: string }> = await res.json()
      setOpenSessions(new Set(sessions.map(s => s.name)))
    } catch {}
  }
  useEffect(() => { fetchSessions(); const iv = setInterval(fetchSessions, 10000); return () => clearInterval(iv) }, [])

  // ─── Build day groups ─────────────────────────────────
  const dayGroups = useMemo<DayGroup[]>(() => {
    const today = todayStr()
    const groups: DayGroup[] = []
    const seen = new Map<string, Set<string>>() // groupLabel -> set of task ids (dedup)

    for (const task of rawTasks) {
      const start = task.planStart
      const end = task.planEnd || start // if no end, treat as single day

      if (!start) {
        // No planning date — put in "Sin fecha" bucket
        const label = 'Sin fecha'
        let group = groups.find(g => g.label === label)
        if (!group) { group = { label, date: '', tasks: [] }; groups.push(group) }
        if (!seen.get(label)) seen.set(label, new Set())
        if (!seen.get(label)!.has(task.id)) {
          seen.get(label)!.add(task.id)
          group.tasks.push(task)
        }
        continue
      }

      // Expand date range: show task once per day it spans
      const spanDays = daysBetween(start, end) + 1 // inclusive
      const perDayDifficulty = spanDays > 1 && task.difficultyVal > 0
        ? Math.ceil(task.difficultyVal / spanDays)
        : task.difficultyVal
      const perDayEstimatedHours = spanDays > 1 && task.estimatedHours > 0
        ? task.estimatedHours / spanDays
        : task.estimatedHours

      for (let d = 0; d < spanDays; d++) {
        const date = addDays(start, d)
        // Don't skip past days — show them with overdue styling
        const overdue = date < today

        const label = dayLabel(date)
        let group = groups.find(g => g.date === date)
        if (!group) { group = { label, date, tasks: [] }; groups.push(group) }
        // Stamp overdue flag on the group if any task fell before today
        if (overdue && !(group as any)._overdue) (group as any)._overdue = true

        if (!seen.get(date)) seen.set(date, new Set())
        if (!seen.get(date)!.has(task.id)) {
          seen.get(date)!.add(task.id)
          // Clone with per-day difficulty and estimated hours for multi-day tasks
          group.tasks.push(spanDays > 1 ? { ...task, difficultyVal: perDayDifficulty, estimatedHours: perDayEstimatedHours } : task)
        }
      }
    }

    // Sort within each group by urgency (Alta > Media > Baja > none)
    for (const g of groups) {
      g.tasks.sort((a, b) => {
        const ua = URGENCY[a.urgency]?.order ?? 3
        const ub = URGENCY[b.urgency]?.order ?? 3
        return ua - ub
      })
    }

    // Sort groups: overdue first, then today, then tomorrow, then future, sin fecha last
    groups.sort((a, b) => {
      const aSin = a.label === 'Sin fecha'
      const bSin = b.label === 'Sin fecha'
      if (aSin && !bSin) return 1
      if (!aSin && bSin) return -1
      if (aSin && bSin) return 0

      const aHoy = a.label === 'Hoy'
      const bHoy = b.label === 'Hoy'
      const aMan = a.label === 'Mañana'
      const bMan = b.label === 'Mañana'
      const aOver = !!(a as any)._overdue
      const bOver = !!(b as any)._overdue

      // Both overdue: sort by date
      if (aOver && bOver) return a.date.localeCompare(b.date)
      // One overdue: it goes first
      if (aOver) return -1
      if (bOver) return 1
      // Hoy vs Mañana: hoy first
      if (aHoy && bMan) return -1
      if (bHoy && aMan) return 1
      // Hoy or Mañana vs future: hoy/mañana first
      if (aHoy || aMan) return -1
      if (bHoy || bMan) return 1
      // Both future: sort by date
      return a.date.localeCompare(b.date)
    })

    return groups
  }, [rawTasks])
  console.log('[NotionTasks] dayGroups:', dayGroups.map(g => `${g.label}: ${g.tasks.length} tasks${(g as any)._overdue ? ' ⚠' : ''}`))

  // ─── Start session ────────────────────────────────────
  const startSession = async (task: EnrichedTask) => {
    setStarting(task.id)
    try {
      const res = await fetch('/api/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: task.task_id, title: task.title }),
      })
      if (res.ok) {
        // Store task metadata so TabbedView/Fullscreen summaries can show context.
        try {
          localStorage.setItem('guppi:notion:' + task.task_id, task.id)
          if (task.title) localStorage.setItem('guppi:notion-title:' + task.task_id, task.title)
        } catch {}
        fetchSessions()
      }
    } catch {}
    setStarting(null)
  }

  const saveTaskEdit = async (task: EnrichedTask) => {
    setSavingEdit(true)
    try {
      const res = await fetch(`/api/notion/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: task.title,
          status: task.status,
          planStart: task.planStart,
          planEnd: task.planEnd,
          dueDate: task.dueDate,
          urgency: task.urgency,
          difficulty: task.difficulty,
          estimatedHours: task.estimatedHours,
          responsibleIds: task.responsibleIds,
        }),
      })
      if (!res.ok) throw new Error(await res.text())
      setEditing(null)
      await fetchTasks()
    } catch (e: any) {
      alert(e.message || 'No se pudo guardar la tarea')
    } finally {
      setSavingEdit(false)
    }
  }

  // ─── Difficulty label with day-split indicator ─────────
  const diffLabel = (task: EnrichedTask): string => {
    if (!task.difficulty) return ''
    if (!task.planStart) return task.difficulty

    const start = task.planStart
    const end = task.planEnd || start
    const span = daysBetween(start, end) + 1
    if (span <= 1) return task.difficulty

    // Per-day value
    const perDay = Math.ceil(task.difficultyVal / span)
    const perDayName = Object.entries(DIFF_VAL).find(([,v]) => v === perDay)?.[0] || `~${perDay}`
    return `${task.difficulty} \u2192 ${perDayName}/d\u00eda`
  }

  // ─── Render ───────────────────────────────────────────
  return (
    <div className="flex-1 p-6 overflow-y-auto" style={{ fontFamily: "'JetBrains Mono','Fira Code',Menlo,Monaco,monospace", fontSize: 12 }}>
      {/* Header */}
      <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:16 }}>
        <h2 style={{ fontSize:18, fontWeight:700, color:'var(--foreground)' }}>Tasks</h2>
        <button onClick={fetchTasks} style={btnStyle}>Refresh</button>
      </div>

      {loading ? (
        <div style={{ color:'var(--muted-foreground)', padding:20 }}>Loading...</div>
      ) : error ? (
        <div style={{ color:'var(--destructive)', padding:20 }}>{error}</div>
      ) : dayGroups.length === 0 ? (
        <div style={{ color:'var(--muted-foreground)', padding:20 }}>No pending tasks</div>
      ) : (
        <div style={{ display:'flex', flexDirection:'column', gap:16 }}>
          {dayGroups.map(group => (
            <div key={group.date || group.label}>
              {/* Day header */}
              <div style={{
                fontSize: 13, fontWeight: 700, color: (group as any)._overdue ? 'var(--destructive)' : 'var(--muted-foreground)',
                padding: '4px 0', marginBottom: 6,
                borderBottom: '1px solid var(--border)',
                background: (group as any)._overdue ? 'color-mix(in oklch, var(--destructive) 4%, transparent)' : 'transparent',
                borderRadius: (group as any)._overdue ? 4 : 0,
                paddingLeft: (group as any)._overdue ? 6 : 0,
                paddingRight: (group as any)._overdue ? 6 : 0,
              }}>
                {group.label}
                {(group as any)._overdue && (
                  <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 600, color: 'var(--destructive)' }}>⚠ vencido</span>
                )}
                <span style={{ marginLeft: 8, fontWeight: 400, fontSize: 11, color: 'var(--muted-foreground)' }}>
                  {group.tasks.length} {group.tasks.length === 1 ? 'tarea' : 'tareas'}
                  {' \u00B7 '}
                  {formatHours(group.tasks.reduce((s, t) => s + t.estimatedHours, 0))}h est.
                </span>
              </div>

              {/* Tasks in this day */}
              <div style={{ display:'flex', flexDirection:'column', gap:3 }}>
                {group.tasks.map(task => {
                  const ug = URGENCY[task.urgency]
                  return (
                    <div key={`${task.id}-${group.date}`} style={cardStyle}>
                      {/* Urgency color strip */}
                      {ug && (
                        <div style={{
                          width: 3, borderRadius: '2px 0 0 2px', flexShrink: 0,
                          background: ug.color, margin: '-10px 0 -10px -14px',
                        }} />
                      )}

                      <div style={{ flex: 1, minWidth: 0 }}>
                        {/* First row: ID + title */}
                        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                          <span style={{ fontSize:11, color:'var(--primary)', fontWeight:600, whiteSpace:'nowrap' }}>
                            {task.task_id}
                          </span>
                          {openSessions.has(task.task_id) && (
                            <span style={{
                              fontSize: 9, fontWeight: 700,
                              color: '#000', background: 'var(--success)',
                              borderRadius: 3, padding: '1px 4px',
                              whiteSpace: 'nowrap',
                            }}>ABIERTA</span>
                          )}
                          <span style={{
                            fontSize:12, color:'var(--foreground)', fontWeight:600,
                            whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis',
                          }}>
                            {task.title}
                          </span>
                        </div>

                        {/* Second row: badges */}
                        <div style={{ display:'flex', gap:8, marginTop:4, alignItems:'center', flexWrap:'wrap' }}>
                          {/* Status */}
                          <span style={badgeStyle}>{task.status}</span>

                          {/* Urgency badge */}
                          {ug && (
                            <span style={{ ...badgeStyle, color: ug.color, background: ug.bg }}>
                              {ug.label}
                            </span>
                          )}

                          {/* Estimated hours */}
                          {task.estimatedHours > 0 && (
                            <span style={{ ...badgeStyle, color:'var(--warning)', background:'color-mix(in oklch, var(--warning) 12%, transparent)' }}>
                              {formatHours(task.estimatedHours)}h
                            </span>
                          )}

                          {/* Difficulty */}
                          {task.difficulty && (
                            <span style={{ ...badgeStyle, color:'var(--muted-foreground)' }}
                              title={diffLabel(task)}>
                              {diffLabel(task)}
                            </span>
                          )}

                          {/* Multi-day span indicator */}
                          {task.planStart && task.planEnd && task.planEnd !== task.planStart && (
                            <span style={{ fontSize:10, color:'var(--muted-foreground)' }}>
                              {daysBetween(task.planStart, task.planEnd) + 1}d
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        onClick={() => setEditing(task)}
                        style={{ ...actionBtn, background: 'var(--secondary)', color: 'var(--foreground)', border: '1px solid var(--border)' }}
                      >
                        Editar
                      </button>

                      {/* Start session button */}
                      <button
                        onClick={() => startSession(task)}
                        disabled={starting === task.id}
                        style={{
                          ...actionBtn,
                          background: starting === task.id ? 'var(--muted)' : 'var(--primary)',
                          color: 'var(--primary-foreground)',
                          opacity: starting === task.id ? 0.6 : 1,
                        }}
                      >
                        {starting === task.id ? '\u2026' : '\u2192'}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.45)', zIndex:10000, display:'flex', alignItems:'center', justifyContent:'center', padding:24 }}>
          <div style={{ width:'min(720px, 96vw)', maxHeight:'90vh', overflow:'auto', background:'var(--card)', color:'var(--foreground)', border:'1px solid var(--border)', borderRadius:10, padding:18, boxShadow:'0 20px 60px rgba(0,0,0,.35)' }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, marginBottom:14 }}>
              <h3 style={{ fontSize:16, fontWeight:700 }}>Editar tarea {editing.task_id}</h3>
              <button onClick={() => setEditing(null)} style={btnStyle}>Cerrar</button>
            </div>
            <div style={{ display:'grid', gap:12 }}>
              <label style={labelStyle}>Título<input style={inputStyle} value={editing.title} onChange={e => setEditing({ ...editing, title:e.target.value })} /></label>
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                <label style={labelStyle}>Estado<input style={inputStyle} value={editing.status} onChange={e => setEditing({ ...editing, status:e.target.value })} /></label>
                <label style={labelStyle}>Fecha límite<input type="date" style={inputStyle} value={editing.dueDate} onChange={e => setEditing({ ...editing, dueDate:e.target.value })} /></label>
                <label style={labelStyle}>Plan inicio<input type="date" style={inputStyle} value={editing.planStart} onChange={e => setEditing({ ...editing, planStart:e.target.value })} /></label>
                <label style={labelStyle}>Plan fin<input type="date" style={inputStyle} value={editing.planEnd} onChange={e => setEditing({ ...editing, planEnd:e.target.value })} /></label>
                <label style={labelStyle}>Urgencia<select style={inputStyle} value={editing.urgency} onChange={e => setEditing({ ...editing, urgency:e.target.value })}><option value="">—</option><option>Alta</option><option>Media</option><option>Baja</option></select></label>
                <label style={labelStyle}>Dificultad<select style={inputStyle} value={editing.difficulty} onChange={e => setEditing({ ...editing, difficulty:e.target.value, difficultyVal: DIFF_VAL[e.target.value] || 0 })}><option value="">—</option><option>Alta</option><option>Media</option><option>Baja</option></select></label>
                <label style={labelStyle}>Estimación (h)<input type="number" min="0" step="0.25" style={inputStyle} value={editing.estimatedHours || ''} onChange={e => setEditing({ ...editing, estimatedHours:Number(e.target.value || 0) })} /></label>
              </div>
              <label style={labelStyle}>Responsables<select multiple style={{ ...inputStyle, minHeight:110 }} value={editing.responsibleIds} onChange={e => setEditing({ ...editing, responsibleIds:Array.from(e.target.selectedOptions).map(o => o.value) })}>
                {responsibles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select></label>
              <div style={{ display:'flex', justifyContent:'flex-end', gap:8, marginTop:4 }}>
                <button onClick={() => setEditing(null)} style={btnStyle}>Cancelar</button>
                <button onClick={() => saveTaskEdit(editing)} disabled={savingEdit} style={{ ...btnStyle, background:'var(--primary)', color:'var(--primary-foreground)' }}>{savingEdit ? 'Guardando…' : 'Guardar'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const cardStyle: React.CSSProperties = {
  display:'flex', alignItems:'center', gap:10, padding:'8px 12px',
  background:'var(--card)', border:'1px solid var(--border)', borderRadius:6,
  overflow:'hidden',
}

const badgeStyle: React.CSSProperties = {
  fontSize:10, fontWeight:600, padding:'1px 6px',
  borderRadius:3, whiteSpace:'nowrap',
  background:'var(--secondary)', color:'var(--muted-foreground)',
}

const btnStyle: React.CSSProperties = {
  padding:'6px 12px', borderRadius:4, cursor:'pointer', fontSize:12,
  border:'1px solid var(--border)', background:'var(--secondary)',
  color:'var(--foreground)',
}

const labelStyle: React.CSSProperties = {
  display:'flex', flexDirection:'column', gap:4, fontSize:11,
  color:'var(--muted-foreground)', fontWeight:600,
}

const inputStyle: React.CSSProperties = {
  width:'100%', padding:'8px 10px', borderRadius:6,
  border:'1px solid var(--border)', background:'var(--input)',
  color:'var(--foreground)', fontSize:12,
}

const actionBtn: React.CSSProperties = {
  padding:'4px 8px', borderRadius:4, cursor:'pointer', fontSize:12,
  border:'none', whiteSpace:'nowrap', fontWeight:600,
}
