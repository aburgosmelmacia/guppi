import { useState, useEffect } from 'react'

interface NotionTask {
  id: string
  task_id: string
  title: string
  status: string
  deadline: string
}

interface NotionResult {
  results: Array<{
    id: string
    properties: Record<string, any>
  }>
}

export function NotionTasks() {
  const [tasks, setTasks] = useState<NotionTask[]>([])
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState<string | null>(null)

  useEffect(() => {
    fetchTasks()
  }, [])

  const fetchTasks = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/notion/tasks?page_size=50')
      if (!res.ok) throw new Error('Not authorized')
      const data: NotionResult = await res.json()
      const mapped: NotionTask[] = (data.results || []).map(page => {
        const props = page.properties
        const findTitle = () => {
          for (const k in props) {
            const p = props[k]
            if (p.type === 'title') return p.title?.[0]?.plain_text || ''
          }
          return ''
        }
        const findProp = (type: string) => {
          for (const k in props) {
            const p = props[k]
            if (p.type === type) return p[type]
          }
          return null
        }
        const findID = () => {
          const uid = props.ID?.unique_id
          return uid?.prefix && uid?.number ? `${uid.prefix}-${uid.number}` : page.id.slice(0, 8)
        }
        const statusProp = findProp('status') || findProp('select')
        return {
          id: page.id,
          task_id: findID(),
          title: findTitle(),
          status: statusProp?.name || '',
          deadline: props['Fecha límite']?.date?.start || '',
        }
      })
      setTasks(mapped)
    } catch {
      setTasks([])
    } finally {
      setLoading(false)
    }
  }

  const startSession = async (task: NotionTask) => {
    setStarting(task.id)
    try {
      const res = await fetch('/api/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: task.task_id, title: task.title }),
      })
      if (res.ok) {
        const data = await res.json()
        // Navigate to the new session in split view
        window.location.href = `/split`
      }
    } catch {}
    setStarting(null)
  }

  return (
    <div className="flex-1 p-6 overflow-y-auto font-mono text-sm font-bold">
      <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:20 }}>
        <h2 style={{ fontSize:18, fontWeight:700, color:'var(--foreground)' }}>Tasks</h2>
        <button onClick={fetchTasks} style={btnStyle}>Refresh</button>
      </div>

      {loading ? (
        <div style={{ color:'var(--muted-foreground)', padding:20 }}>Loading...</div>
      ) : tasks.length === 0 ? (
        <div style={{ color:'var(--muted-foreground)', padding:20 }}>No pending tasks</div>
      ) : (
        <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
          {tasks.map(task => (
            <div key={task.id} style={cardStyle}>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                  <span style={{ fontSize:11, color:'#58a6ff', fontWeight:600, whiteSpace:'nowrap' }}>{task.task_id}</span>
                  <span style={{ fontSize:12, color:'var(--foreground)', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{task.title}</span>
                </div>
                <div style={{ display:'flex', gap:12, marginTop:4, fontSize:11, color:'var(--muted-foreground)' }}>
                  <span>{task.status}</span>
                  {task.deadline && <span>Due: {task.deadline}</span>}
                </div>
              </div>
              <button
                onClick={() => startSession(task)}
                disabled={starting === task.id}
                style={{
                  ...btnStyle,
                  background: starting === task.id ? 'var(--muted)' : '#1f6feb',
                  color: '#fff',
                  whiteSpace:'nowrap',
                }}
              >
                {starting === task.id ? 'Starting...' : '\u2192 Session'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const cardStyle: React.CSSProperties = {
  display:'flex', alignItems:'center', gap:12, padding:'10px 14px',
  background:'var(--card)', border:'1px solid var(--border)', borderRadius:6,
}

const btnStyle: React.CSSProperties = {
  padding:'6px 12px', borderRadius:4, cursor:'pointer', fontSize:12,
  border:'1px solid var(--border)', background:'var(--card)',
  color:'var(--foreground)',
}
