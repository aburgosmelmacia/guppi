import { useState, useEffect, useMemo, type CSSProperties } from 'react'

interface NotionRawResult {
  results: Array<{ id: string; properties: Record<string, any> }>
  next_cursor: string | null
}

type ViewMode = 'list' | 'kanban' | 'calendar'
type CalendarMode = 'day' | 'week' | 'month'

interface EnrichedTask {
  id: string
  task_id: string
  title: string
  status: string
  planStart: string
  planEnd: string
  urgency: string
  difficulty: string
  difficultyVal: number
  estimatedHours: number
  dueDate: string
  responsibleIds: string[]
  _originalHours?: number
}

interface DayGroup { label: string; date: string; tasks: EnrichedTask[] }

const URGENCY: Record<string, { color: string; bg: string; label: string; order: number }> = {
  Alta: { color: '#f85149', bg: 'rgba(248,81,73,0.12)', label: 'Alta', order: 0 },
  Media: { color: '#d29922', bg: 'rgba(210,153,34,0.12)', label: 'Media', order: 1 },
  Baja: { color: '#8b949e', bg: 'rgba(139,148,158,0.1)', label: 'Baja', order: 2 },
}
const DIFF_VAL: Record<string, number> = { Alta: 3, Media: 2, Baja: 1 }
const STATUS_COLUMNS = ['No iniciada', 'En progreso', 'En espera', 'Finalizada', 'Cancelada']
const CAPACITY_HOURS = 5

function todayStr(): string { const d = new Date(); return dateOnly(d) }
function dateOnly(d: Date): string { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }
function fromStr(s: string): Date { const [y,m,d]=s.split('-').map(Number); return new Date(y, (m||1)-1, d||1) }
function addDays(dateStr: string, n: number): string { const d=fromStr(dateStr); d.setDate(d.getDate()+n); return dateOnly(d) }
function isWeekend(dateStr: string): boolean { const d=fromStr(dateStr).getDay(); return d===0 || d===6 }
function nextBusinessDay(dateStr: string): string { let d=dateStr; while(isWeekend(d)) d=addDays(d,1); return d }
function businessDays(start: string, end: string): string[] { if(!start) return []; const out:string[]=[]; let cur=start; const final=end||start; while(cur<=final){ if(!isWeekend(cur)) out.push(cur); cur=addDays(cur,1) } return out.length?out:[nextBusinessDay(start)] }
function addBusinessDays(start: string, countAfterStart: number): string { let cur=nextBusinessDay(start); let left=countAfterStart; while(left>0){ cur=addDays(cur,1); if(!isWeekend(cur)) left-- } return cur }
function formatHours(hours: number): string { if(!hours) return '0'; return Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0+$/,'').replace(/\.$/,'') }
function dayLabel(dateStr: string): string { const today=todayStr(); if(dateStr===today) return 'Hoy'; if(dateStr===addDays(today,1)) return 'Mañana'; const d=fromStr(dateStr); const days=['dom','lun','mar','mié','jue','vie','sáb']; const months=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic']; return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}` }
function monthLabel(dateStr: string): string { return new Intl.DateTimeFormat('es-ES',{month:'long', year:'numeric'}).format(fromStr(dateStr)) }
function weekStart(dateStr: string): string { const d=fromStr(dateStr); const day=d.getDay()||7; d.setDate(d.getDate()-day+1); return dateOnly(d) }
function rangeLabel(t: EnrichedTask): string { return t.planStart && t.planEnd && t.planEnd!==t.planStart ? `${dayLabel(t.planStart)} → ${dayLabel(t.planEnd)}` : '' }
function taskBusinessSpan(t: EnrichedTask): number { return Math.max(1, businessDays(t.planStart, t.planEnd || t.planStart).length) }
function isTaskOverdue(t: EnrichedTask): boolean { return !!t.planStart && (t.planEnd || t.planStart) < todayStr() }

export function NotionTasks({ onOpenTaskSession }: { onOpenTaskSession?: (task: { task_id: string; title: string }) => Promise<void> | void }) {
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState<string | null>(null)
  const [rawTasks, setRawTasks] = useState<EnrichedTask[]>([])
  const [error, setError] = useState<string | null>(null)
  const [openSessions, setOpenSessions] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<EnrichedTask | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [responsibles, setResponsibles] = useState<Array<{ id: string; name: string }>>([])
  const [view, setView] = useState<ViewMode>('list')
  const [calMode, setCalMode] = useState<CalendarMode>('week')
  const [calDate, setCalDate] = useState(todayStr())

  const fetchTasks = async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch('/api/notion/tasks?page_size=100')
      if (!res.ok) throw new Error(res.status === 401 ? 'Not authenticated' : 'API error')
      const data: NotionRawResult = await res.json()
      const mapped: EnrichedTask[] = (data.results || []).map(page => {
        const props = page.properties
        let title = ''
        for (const k in props) { const p = props[k]; if (p?.type === 'title' && p.title?.length) { title = p.title[0].plain_text; break } }
        const uid = props.ID?.unique_id
        const task_id = uid?.prefix && uid?.number ? `${uid.prefix}-${uid.number}` : page.id.slice(0, 8)
        const planDate = props.Planificación?.date
        const difficulty = props.Dificultad?.select?.name || ''
        const estimatedHours = props['Estimación (h)']?.number || 0
        const t = {
          id: page.id,
          task_id,
          title,
          status: props.Estado?.status?.name || '',
          planStart: planDate?.start || '',
          planEnd: planDate?.end || '',
          urgency: props.Urgencia?.select?.name || '',
          difficulty,
          difficultyVal: DIFF_VAL[difficulty] || 0,
          estimatedHours,
          dueDate: props['Fecha límite']?.date?.start || '',
          responsibleIds: Array.isArray(props.Responsables?.people) ? props.Responsables.people.map((p:any)=>p.id).filter(Boolean) : [],
        }
        try { localStorage.setItem('guppi:notion:' + task_id, page.id); if (title) localStorage.setItem('guppi:notion-title:' + task_id, title) } catch {}
        return t
      })
      setRawTasks(mapped)
    } catch(e:any) { setError(e.message || 'Error loading tasks'); setRawTasks([]) }
    finally { setLoading(false) }
  }
  useEffect(() => { fetchTasks() }, [])
  useEffect(() => { fetch('/api/notion/task-options').then(r=>r.ok?r.json():null).then(d=>setResponsibles(d?.responsibles||[])).catch(()=>{}) }, [])

  const fetchSessions = async () => { try { const res=await fetch('/api/sessions'); if(!res.ok)return; const s:Array<{name:string}>=await res.json(); setOpenSessions(new Set(s.map(x=>x.name))) } catch{} }
  useEffect(() => { fetchSessions(); const iv=setInterval(fetchSessions,10000); return()=>clearInterval(iv) }, [])

  const patchTask = async (task: EnrichedTask, patch: Partial<EnrichedTask>) => {
    const next = { ...task, ...patch }
    setRawTasks(list => list.map(t => t.id === task.id ? next : t))
    const res = await fetch(`/api/notion/tasks/${task.id}`, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify({
      title: next.title, status: next.status, planStart: next.planStart, planEnd: next.planEnd, dueDate: next.dueDate,
      urgency: next.urgency, difficulty: next.difficulty, estimatedHours: next.estimatedHours, responsibleIds: next.responsibleIds,
    }) })
    if(!res.ok){ await fetchTasks(); throw new Error(await res.text()) }
  }

  const moveTaskToDate = async (task: EnrichedTask, targetDate: string) => {
    const start = nextBusinessDay(targetDate)
    const span = taskBusinessSpan(task)
    const end = span > 1 ? addBusinessDays(start, span - 1) : ''
    await patchTask(task, { planStart: start, planEnd: end })
  }

  const changeTaskStatus = async (task: EnrichedTask, status: string) => {
    await patchTask(task, { status })
    if (status === 'En progreso') await startSession(task)
  }

  const dayGroups = useMemo<DayGroup[]>(() => {
    const groups: DayGroup[] = []; const seen = new Map<string, Set<string>>(); const today=todayStr()
    for (const task of rawTasks) {
      if (!task.planStart) { const label='Sin fecha'; let g=groups.find(x=>x.label===label); if(!g){g={label,date:'',tasks:[]};groups.push(g)}; if(!seen.get(label))seen.set(label,new Set()); if(!seen.get(label)!.has(task.id)){seen.get(label)!.add(task.id); g.tasks.push(task)}; continue }
      const dates = businessDays(task.planStart, task.planEnd || task.planStart)
      const perDayHours = dates.length > 1 && task.estimatedHours > 0 ? task.estimatedHours / dates.length : task.estimatedHours
      const perDayDiff = dates.length > 1 && task.difficultyVal > 0 ? Math.ceil(task.difficultyVal / dates.length) : task.difficultyVal
      const taskEnd = task.planEnd || task.planStart
      const taskIsOverdue = taskEnd < today
      for (const date of dates) {
        let g=groups.find(x=>x.date===date); if(!g){g={label:dayLabel(date),date,tasks:[]};groups.push(g)}; if(taskIsOverdue)(g as any)._overdue=true
        if(!seen.get(date))seen.set(date,new Set()); if(!seen.get(date)!.has(task.id)){seen.get(date)!.add(task.id); g.tasks.push(dates.length>1?{...task, estimatedHours:perDayHours, difficultyVal:perDayDiff, _originalHours:task.estimatedHours}:task)}
      }
    }
    for(const g of groups) g.tasks.sort((a,b)=>(URGENCY[a.urgency]?.order??3)-(URGENCY[b.urgency]?.order??3))
    groups.sort((a,b)=>{ const as=a.label==='Sin fecha', bs=b.label==='Sin fecha'; if(as&&!bs)return 1; if(!as&&bs)return -1; return a.date.localeCompare(b.date) })
    return groups
  }, [rawTasks])

  const tasksById = useMemo(() => new Map(rawTasks.map(t => [t.id, t])), [rawTasks])
  const dayHours = (date: string) => dayGroups.find(g=>g.date===date)?.tasks.reduce((s,t)=>s+t.estimatedHours,0) || 0
  const tasksForDate = (date: string) => dayGroups.find(g=>g.date===date)?.tasks || []

  const dragTask = (e: React.DragEvent, task: EnrichedTask) => e.dataTransfer.setData('text/plain', task.id)
  const droppedTask = (e: React.DragEvent) => { e.preventDefault(); return tasksById.get(e.dataTransfer.getData('text/plain')) }

  const startSession = async (task: EnrichedTask) => {
    setStarting(task.id)
    try {
      try{localStorage.setItem('guppi:notion:'+task.task_id,task.id); if(task.title)localStorage.setItem('guppi:notion-title:'+task.task_id,task.title)}catch{}
      if (onOpenTaskSession) {
        await onOpenTaskSession({ task_id: task.task_id, title: task.title })
      } else {
        const res = await fetch('/api/session/start', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ task_id: task.task_id, title: task.title }) })
        if(res.ok) fetchSessions()
      }
    } catch (e: any) {
      alert(e.message || 'No se pudo abrir la sesión')
    } finally {
      setStarting(null)
    }
  }

  const saveTaskEdit = async (task: EnrichedTask) => { setSavingEdit(true); try { await patchTask(task, {}); setEditing(null); await fetchTasks() } catch(e:any){ alert(e.message || 'No se pudo guardar la tarea') } finally { setSavingEdit(false) } }

  const TaskCard = ({ task, compact=false }: { task: EnrichedTask; compact?: boolean }) => {
    const ug = URGENCY[task.urgency]
    const overdue = isTaskOverdue(task)
    return <div draggable onDragStart={e=>dragTask(e, task)} style={{ ...cardStyle, ...(overdue ? overdueCardStyle : {}) }} title={`${task.task_id} — ${task.title}`}>
      {ug && <div style={{ width:3, borderRadius:'2px 0 0 2px', flexShrink:0, background:ug.color, margin:'-10px 0 -10px -14px' }} />}
      <div style={{ flex:1, minWidth:0 }}>
        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
          <span style={{ fontSize:11, color:'var(--primary)', fontWeight:600, whiteSpace:'nowrap' }}>{task.task_id}</span>
          {openSessions.has(task.task_id) && <span style={{ fontSize:9, fontWeight:700, color:'#000', background:'var(--success)', borderRadius:3, padding:'1px 4px', whiteSpace:'nowrap' }}>ABIERTA</span>}
          <span title={task.title} style={{ fontSize:12, color:'var(--foreground)', fontWeight:600, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{task.title}</span>
        </div>
        {!compact && <div style={{ display:'flex', gap:8, marginTop:4, alignItems:'center', flexWrap:'wrap' }}>
          <span style={badgeStyle}>{task.status}</span>{ug && <span style={{...badgeStyle,color:ug.color,background:ug.bg}}>{ug.label}</span>}
          {task.estimatedHours>0 && <span style={{...badgeStyle,color:'var(--warning)',background:'color-mix(in oklch, var(--warning) 12%, transparent)'}}>{formatHours(task.estimatedHours)}h</span>}
          {task.difficulty && <span style={{...badgeStyle,color:'var(--muted-foreground)'}}>{task.difficulty}</span>}
          {rangeLabel(task) && <span style={{fontSize:10,color:'var(--muted-foreground)'}}>{rangeLabel(task)}</span>}
        </div>}
      </div>
      <button onClick={()=>setEditing(task)} style={{...actionBtn,background:'var(--secondary)',color:'var(--foreground)',border:'1px solid var(--border)'}}>Editar</button>
      <button onClick={()=>startSession(task)} disabled={starting===task.id} style={{...actionBtn,background:starting===task.id?'var(--muted)':'var(--primary)',color:'var(--primary-foreground)',opacity:starting===task.id?0.6:1}}>{starting===task.id?'…':'→'}</button>
    </div>
  }

  const renderList = () => <div style={{ display:'flex', flexDirection:'column', gap:16 }}>{dayGroups.map(group => { const hours=group.tasks.reduce((s,t)=>s+t.estimatedHours,0); return <div key={group.date||group.label} onDragOver={e=>e.preventDefault()} onDrop={e=>{const t=droppedTask(e); if(t&&group.date)moveTaskToDate(t, group.date).catch(err=>alert(err.message))}}>
    <div style={{ ...dayHeaderStyle, color:(group as any)._overdue?'var(--destructive)':'var(--muted-foreground)', background: hours>CAPACITY_HOURS ? 'color-mix(in oklch, var(--destructive) 7%, transparent)' : (group as any)._overdue ? 'color-mix(in oklch, var(--destructive) 4%, transparent)' : 'transparent' }}>
      {group.label}{(group as any)._overdue && <span style={{marginLeft:6,color:'var(--destructive)'}}>vencido</span>}
      <span style={{ marginLeft:8, fontWeight:400, fontSize:11, color: hours>CAPACITY_HOURS?'var(--destructive)':'var(--muted-foreground)' }}>{group.tasks.length} tareas · {formatHours(hours)}h est.{hours>CAPACITY_HOURS?' · supera 5h':''}</span>
    </div>
    <div style={{ display:'flex', flexDirection:'column', gap:3 }}>{group.tasks.map(t=><TaskCard key={`${t.id}-${group.date}`} task={t}/>)}</div>
  </div> })}</div>

  const renderKanban = () => <div style={{ display:'grid', gridTemplateColumns:'repeat(5, minmax(220px, 1fr))', gap:12, minWidth:1100 }}>
    {STATUS_COLUMNS.map(col => <div key={col} onDragOver={e=>e.preventDefault()} onDrop={e=>{const t=droppedTask(e); if(t)changeTaskStatus(t,col).catch(err=>alert(err.message))}} style={{ border:'1px solid var(--border)', borderRadius:8, background:'var(--card)', minHeight:400, padding:10 }}>
      <div style={{ fontWeight:700, marginBottom:10, color:'var(--foreground)' }}>{col} <span style={{ color:'var(--muted-foreground)', fontWeight:400 }}>{rawTasks.filter(t=>t.status===col).length}</span></div>
      <div style={{ display:'flex', flexDirection:'column', gap:8 }}>{rawTasks.filter(t=>t.status===col).map(t=><TaskCard key={t.id} task={t}/>)}</div>
    </div>)}
  </div>

  const calendarDates = useMemo(() => {
    if(calMode==='day') return [calDate]
    if(calMode==='week'){ const ws=weekStart(calDate); return Array.from({length:5},(_,i)=>addDays(ws,i)) }
    const first=new Date(fromStr(calDate).getFullYear(), fromStr(calDate).getMonth(), 1); const start=weekStart(dateOnly(first)); return Array.from({length:42},(_,i)=>addDays(start,i))
  }, [calMode, calDate])
  const shiftCalendar = (delta: number) => { const d=fromStr(calDate); if(calMode==='month') d.setMonth(d.getMonth()+delta); else d.setDate(d.getDate()+delta*(calMode==='week'?7:1)); setCalDate(dateOnly(d)) }
  const renderCalendar = () => <div>
    <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:12 }}><button style={btnStyle} onClick={()=>shiftCalendar(-1)}>←</button><strong style={{ color:'var(--foreground)' }}>{calMode==='month'?monthLabel(calDate):`${dayLabel(calendarDates[0])}${calendarDates.length>1?' – '+dayLabel(calendarDates[calendarDates.length-1]):''}`}</strong><button style={btnStyle} onClick={()=>shiftCalendar(1)}>→</button></div>
    <div style={{ display:'grid', gridTemplateColumns: calMode==='day'?'1fr':'repeat(7, minmax(140px, 1fr))', gap:8 }}>
      {calendarDates.map(date => { const weekend=isWeekend(date); const hours=dayHours(date); return <div key={date} onDragOver={e=>e.preventDefault()} onDrop={e=>{const t=droppedTask(e); if(t)moveTaskToDate(t,date).catch(err=>alert(err.message))}} style={{ border:'1px solid var(--border)', borderRadius:8, background:weekend?'var(--muted)':'var(--card)', minHeight: calMode==='month'?130:420, padding:8, opacity:weekend?0.55:1 }}>
        <div style={{ display:'flex', justifyContent:'space-between', gap:6, color:hours>CAPACITY_HOURS?'var(--destructive)':'var(--foreground)', fontWeight:700, fontSize:12 }}><span>{dayLabel(date)}</span><span>{formatHours(hours)}h</span></div>
        {hours>CAPACITY_HOURS && <div style={{ fontSize:10, color:'var(--destructive)', marginTop:2 }}>supera 5h</div>}
        <div style={{ display:'flex', flexDirection:'column', gap:4, marginTop:8 }}>{tasksForDate(date).map(t=><TaskCard key={`${t.id}-${date}`} task={t} compact={calMode==='month'} />)}</div>
      </div> })}
    </div>
  </div>

  return <div className="flex-1 p-6 overflow-y-auto" style={{ fontFamily:"'JetBrains Mono','Fira Code',Menlo,Monaco,monospace", fontSize:12 }}>
    <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:16, flexWrap:'wrap' }}>
      <h2 style={{ fontSize:18, fontWeight:700, color:'var(--foreground)' }}>Tareas</h2>
      <button onClick={fetchTasks} style={btnStyle}>Refresh</button>
      <div style={{ display:'flex', border:'1px solid var(--border)', borderRadius:6, overflow:'hidden' }}>{(['list','kanban','calendar'] as ViewMode[]).map(v=><button key={v} onClick={()=>setView(v)} style={{...segBtn, ...(view===v?segActive:{})}}>{v==='list'?'Listado':v==='kanban'?'Kanban':'Calendario'}</button>)}</div>
      {view==='calendar' && <div style={{ display:'flex', border:'1px solid var(--border)', borderRadius:6, overflow:'hidden' }}>{(['day','week','month'] as CalendarMode[]).map(v=><button key={v} onClick={()=>setCalMode(v)} style={{...segBtn, ...(calMode===v?segActive:{})}}>{v==='day'?'Día':v==='week'?'Semana':'Mes'}</button>)}</div>}
    </div>
    {loading ? <div style={{ color:'var(--muted-foreground)', padding:20 }}>Loading...</div> : error ? <div style={{ color:'var(--destructive)', padding:20 }}>{error}</div> : rawTasks.length===0 ? <div style={{ color:'var(--muted-foreground)', padding:20 }}>No pending tasks</div> : view==='list' ? renderList() : view==='kanban' ? <div style={{ overflowX:'auto' }}>{renderKanban()}</div> : renderCalendar()}
    {editing && <EditModal task={editing} setTask={setEditing} onSave={saveTaskEdit} saving={savingEdit} responsibles={responsibles} />}
  </div>
}

function EditModal({ task, setTask, onSave, saving, responsibles }: { task: EnrichedTask; setTask: (t: EnrichedTask | null)=>void; onSave:(t:EnrichedTask)=>void; saving:boolean; responsibles:Array<{id:string;name:string}> }) {
  return <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.45)', zIndex:10000, display:'flex', alignItems:'center', justifyContent:'center', padding:24 }}>
    <div style={{ width:'min(720px, 96vw)', maxHeight:'90vh', overflow:'auto', background:'var(--card)', color:'var(--foreground)', border:'1px solid var(--border)', borderRadius:10, padding:18, boxShadow:'0 20px 60px rgba(0,0,0,.35)' }}>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, marginBottom:14 }}><h3 style={{ fontSize:16, fontWeight:700 }}>Editar tarea {task.task_id}</h3><button onClick={()=>setTask(null)} style={btnStyle}>Cerrar</button></div>
      <div style={{ display:'grid', gap:12 }}>
        <label style={labelStyle}>Título<input style={inputStyle} value={task.title} onChange={e=>setTask({...task,title:e.target.value})}/></label>
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
          <label style={labelStyle}>Estado<input style={inputStyle} value={task.status} onChange={e=>setTask({...task,status:e.target.value})}/></label>
          <label style={labelStyle}>Fecha límite<input type="date" style={inputStyle} value={task.dueDate} onChange={e=>setTask({...task,dueDate:e.target.value})}/></label>
          <label style={labelStyle}>Plan inicio<input type="date" style={inputStyle} value={task.planStart} onChange={e=>setTask({...task,planStart:e.target.value})}/></label>
          <label style={labelStyle}>Plan fin<input type="date" style={inputStyle} value={task.planEnd} onChange={e=>setTask({...task,planEnd:e.target.value})}/></label>
          <label style={labelStyle}>Urgencia<select style={inputStyle} value={task.urgency} onChange={e=>setTask({...task,urgency:e.target.value})}><option value="">—</option><option>Alta</option><option>Media</option><option>Baja</option></select></label>
          <label style={labelStyle}>Dificultad<select style={inputStyle} value={task.difficulty} onChange={e=>setTask({...task,difficulty:e.target.value,difficultyVal:DIFF_VAL[e.target.value]||0})}><option value="">—</option><option>Alta</option><option>Media</option><option>Baja</option></select></label>
          <label style={labelStyle}>Estimación (h)<input type="number" min="0" step="0.25" style={inputStyle} value={task.estimatedHours||''} onChange={e=>setTask({...task,estimatedHours:Number(e.target.value||0)})}/></label>
        </div>
        <label style={labelStyle}>Responsables<select multiple style={{...inputStyle,minHeight:110}} value={task.responsibleIds} onChange={e=>setTask({...task,responsibleIds:Array.from(e.target.selectedOptions).map(o=>o.value)})}>{responsibles.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <div style={{ display:'flex', justifyContent:'flex-end', gap:8, marginTop:4 }}><button onClick={()=>setTask(null)} style={btnStyle}>Cancelar</button><button onClick={()=>onSave(task)} disabled={saving} style={{...btnStyle,background:'var(--primary)',color:'var(--primary-foreground)'}}>{saving?'Guardando…':'Guardar'}</button></div>
      </div>
    </div>
  </div>
}

const dayHeaderStyle: CSSProperties = { fontSize:13, fontWeight:700, padding:'4px 6px', marginBottom:6, borderBottom:'1px solid var(--border)', borderRadius:4 }
const cardStyle: CSSProperties = { display:'flex', alignItems:'center', gap:10, padding:'8px 12px', background:'var(--card)', border:'1px solid var(--border)', borderRadius:6, overflow:'hidden' }
const overdueCardStyle: CSSProperties = {
  background:'color-mix(in oklch, var(--destructive) 14%, var(--card))',
  borderColor:'color-mix(in oklch, var(--destructive) 35%, var(--border))',
  boxShadow:'0 8px 24px color-mix(in oklch, var(--destructive) 18%, transparent), inset 3px 0 0 color-mix(in oklch, var(--destructive) 72%, transparent)',
}
const badgeStyle: CSSProperties = { fontSize:10, fontWeight:600, padding:'1px 6px', borderRadius:3, whiteSpace:'nowrap', background:'var(--secondary)', color:'var(--muted-foreground)' }
const btnStyle: CSSProperties = { padding:'6px 12px', borderRadius:4, cursor:'pointer', fontSize:12, border:'1px solid var(--border)', background:'var(--secondary)', color:'var(--foreground)' }
const labelStyle: CSSProperties = { display:'flex', flexDirection:'column', gap:4, fontSize:11, color:'var(--muted-foreground)', fontWeight:600 }
const inputStyle: CSSProperties = { width:'100%', padding:'8px 10px', borderRadius:6, border:'1px solid var(--border)', background:'var(--input)', color:'var(--foreground)', fontSize:12 }
const actionBtn: CSSProperties = { padding:'4px 8px', borderRadius:4, cursor:'pointer', fontSize:12, border:'none', whiteSpace:'nowrap', fontWeight:600 }
const segBtn: CSSProperties = { ...btnStyle, border:'none', borderRadius:0, background:'var(--card)' }
const segActive: CSSProperties = { background:'var(--primary)', color:'var(--primary-foreground)' }
