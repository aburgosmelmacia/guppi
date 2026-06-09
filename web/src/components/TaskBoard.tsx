import { useState, useEffect, useCallback, useRef } from 'react'
import { Session, sessionKey, parseSessionKey } from '../hooks/useSessions'
import { ToolEvent } from '../hooks/useToolEvents'
import { toolColors, statusConfig } from '../theme'
import { cn } from '../lib/utils'

interface TaskSessionStatus {
  name: string
  host?: string
  host_name?: string
  agent_tool?: string
  agent_status?: string
  agent_message?: string
  last_activity: string
  window_count: number
  attached: boolean
  created: string
  task_title?: string
}

interface TaskBoardProps {
  sessions: Session[]
  getSessionEvents: (sessionKey: string) => ToolEvent[]
  onJumpToSession: (sessionKey: string, windowIndex?: number, pane?: string) => void
  onStartCopilot?: (sessionKey: string) => void
}

function timeAgo(timestamp: string): string {
  if (!timestamp) return 'never'
  const diff = Date.now() - new Date(timestamp).getTime()
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function relativeUptime(created: string): string {
  const diff = Date.now() - new Date(created).getTime()
  const hours = Math.floor(diff / 3600000)
  if (hours < 1) return `${Math.floor(diff / 60000)}m`
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

// Map agent status to a display-friendly config
function getStatusDisplay(status?: string): { color: string; label: string; pulse: boolean } {
  switch (status) {
    case 'active':
      return { color: 'var(--success)', label: 'Active', pulse: false }
    case 'waiting':
      return { color: 'var(--warning)', label: 'Needs Input', pulse: true }
    case 'error':
      return { color: 'var(--destructive)', label: 'Error', pulse: false }
    case 'completed':
      return { color: 'var(--accent)', label: 'Done', pulse: false }
    default:
      return { color: 'var(--muted-foreground)', label: 'Idle', pulse: false }
  }
}

function StatusDot({ status }: { status?: string }) {
  const display = getStatusDisplay(status)
  return (
    <span
      className={cn(
        'inline-block w-2 h-2 rounded-full shrink-0',
        display.pulse && 'animate-[pulse_1.5s_ease-in-out_infinite]'
      )}
      style={{ background: display.color }}
    />
  )
}

function TaskCard({
  task,
  events,
  onSelect,
  onStartCopilot,
}: {
  task: TaskSessionStatus
  events: ToolEvent[]
  onSelect: () => void
  onStartCopilot?: () => void
}) {
  const statusDisplay = getStatusDisplay(task.agent_status)
  const toolColor = task.agent_tool ? (toolColors[task.agent_tool] || 'var(--muted-foreground)') : 'var(--muted-foreground)'
  const hasWaiting = task.agent_status === 'waiting'
  const hasError = task.agent_status === 'error'

  // Check if there are any active agents in this session from tool events
  const agentTools = new Set(events.map(e => e.tool).filter(Boolean))
  const multiAgent = agentTools.size > 1

  // Try to get task title from localStorage
  const taskTitle = task.task_title || (() => {
    try {
      const titles = JSON.parse(localStorage.getItem('guppi:task-titles') || '{}')
      const key = task.host ? `${task.host}/${task.name}` : task.name
      return titles[key] || ''
    } catch { return '' }
  })()

  return (
    <div
      onClick={onSelect}
      className={cn(
        'bg-card rounded-lg p-4 cursor-pointer transition-all',
        'hover:border-primary/40 hover:shadow-lg hover:shadow-primary/5',
        'active:scale-[0.99]'
      )}
      style={{
        border: `1px solid ${hasWaiting ? 'var(--warning)' : hasError ? 'var(--destructive)' : 'var(--color-border)'}`,
        ...(hasWaiting ? { borderLeft: '3px solid var(--warning)' } : {}),
        ...(hasError ? { borderLeft: '3px solid var(--destructive)' } : {}),
      }}
    >
      {/* Header: Session name + status */}
      <div className="flex items-center gap-2 mb-2">
        <StatusDot status={task.agent_status} />
        <span className="text-sm font-semibold text-foreground truncate flex-1" title={task.name}>
          {task.name}
        </span>
        {task.attached && (
          <span className="text-[10px] text-success px-1.5 py-[1px] rounded-lg bg-success/10 border border-success/20 shrink-0">
            attached
          </span>
        )}
      </div>

      {/* Task title (if available) */}
      {taskTitle && (
        <div className="text-xs text-muted-foreground mb-2 truncate" title={taskTitle}>
          {taskTitle}
        </div>
      )}

      {/* Agent info row */}
      <div className="flex items-center gap-2 mb-3">
        {task.agent_tool ? (
          <>
            <span
              className="inline-flex items-center gap-1 px-2 py-[2px] rounded-md text-[11px] font-medium"
              style={{
                background: `${toolColor}15`,
                border: `1px solid ${toolColor}30`,
                color: toolColor,
              }}
            >
              {task.agent_tool}
            </span>
            <span className="text-[11px]" style={{ color: statusDisplay.color }}>
              {statusDisplay.label}
            </span>
            {multiAgent && (
              <span className="text-[10px] text-muted-foreground/60">+{agentTools.size - 1}</span>
            )}
          </>
        ) : (
          <span className="text-[11px] text-muted-foreground/60">no agent detected</span>
        )}
      </div>

      {/* Stats row */}
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground/60">
        <span>{task.window_count} window{task.window_count !== 1 ? 's' : ''}</span>
        <span>up {relativeUptime(task.created)}</span>
        <span className="ml-auto">{timeAgo(task.last_activity)}</span>
      </div>

      {/* Message (if present) */}
      {task.agent_message && task.agent_message !== 'auto-detected' && (
        <div className="mt-2 text-[11px] text-muted-foreground/50 truncate" title={task.agent_message}>
          {task.agent_message}
        </div>
      )}

      {/* Action buttons */}
      <div className="flex gap-2 mt-3 pt-2 border-t border-border/50">
        <button
          onClick={(e) => { e.stopPropagation(); onSelect() }}
          className="flex-1 text-[11px] md:text-[11px] text-[13px] py-2 md:py-1.5 px-3 rounded-md bg-primary/10 text-primary min-h-[44px] 
                     hover:bg-primary/20 transition-colors font-medium"
        >
          Open Terminal
        </button>
        {onStartCopilot && (
          <button
            onClick={(e) => { e.stopPropagation(); onStartCopilot() }}
            className={cn(
              'text-[11px] md:text-[11px] text-[13px] py-2 md:py-1.5 px-3 rounded-md transition-colors font-medium min-h-[44px]',
              hasWaiting || hasError
                ? 'bg-warning/15 text-warning hover:bg-warning/25'
                : 'bg-accent/10 text-accent hover:bg-accent/20'
            )}
          >
            {hasWaiting ? 'Respond' : 'Instruct'}
          </button>
        )}
      </div>
    </div>
  )
}

export function TaskBoard({
  sessions,
  getSessionEvents,
  onJumpToSession,
  onStartCopilot,
}: TaskBoardProps) {
  const [taskStatuses, setTaskStatuses] = useState<TaskSessionStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval>>(undefined)

  const fetchStatuses = useCallback(async () => {
    try {
      const res = await fetch('/api/sessions/status')
      if (res.ok) {
        const data = await res.json()
        setTaskStatuses(data || [])
        setError(null)
      } else {
        setError(`HTTP ${res.status}`)
      }
    } catch (err) {
      setError('Failed to fetch task status')
      console.error('Failed to fetch task statuses:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchStatuses()
    intervalRef.current = setInterval(fetchStatuses, 5000)
    return () => clearInterval(intervalRef.current)
  }, [fetchStatuses])

  // Also derive statuses from live sessions for sessions that may not have
  // a backend response yet (e.g. just created)
  const allTasks = [...taskStatuses]

  // Merge in any TAR-* sessions that exist in the session list but aren't in
  // the backend response (edge case: backend just started, sessions just created)
  const backendNames = new Set(taskStatuses.map(t => t.host ? `${t.host}/${t.name}` : t.name))
  for (const s of sessions) {
    if (!s.name.startsWith('TAR-')) continue
    const sk = sessionKey(s)
    if (backendNames.has(sk)) continue

    const events = getSessionEvents(sk)
    const bestEvent = events.find(e => e.status === 'waiting' || e.status === 'error')
      || events.find(e => e.status === 'active')
      || events[0]

    allTasks.push({
      name: s.name,
      host: s.host,
      host_name: s.host_name,
      agent_tool: bestEvent?.tool,
      agent_status: bestEvent?.status,
      agent_message: bestEvent?.message,
      last_activity: s.last_activity,
      window_count: s.windows?.length || 0,
      attached: s.attached,
      created: s.created,
    })
  }

  // Sort: waiting first, then error, then active, then idle, then completed
  const statusOrder: Record<string, number> = { waiting: 0, error: 1, active: 2, '': 3, completed: 4, idle: 5 }
  allTasks.sort((a, b) => {
    const aPri = statusOrder[a.agent_status || ''] ?? 3
    const bPri = statusOrder[b.agent_status || ''] ?? 3
    if (aPri !== bPri) return aPri - bPri
    // Secondary: most recently active first
    return new Date(b.last_activity).getTime() - new Date(a.last_activity).getTime()
  })

  // Group tasks by status category
  const waitingTasks = allTasks.filter(t => t.agent_status === 'waiting')
  const errorTasks = allTasks.filter(t => t.agent_status === 'error')
  const activeTasks = allTasks.filter(t => t.agent_status === 'active')
  const idleTasks = allTasks.filter(t => !t.agent_status || t.agent_status === 'completed')
  const needsAttention = [...waitingTasks, ...errorTasks]

  if (loading && allTasks.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
          Loading tasks...
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto p-3 md:p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-bold text-foreground">Task Board</h2>
          <span className="text-xs text-muted-foreground/60 bg-muted px-2 py-[2px] rounded-md">
            {allTasks.length} task{allTasks.length !== 1 ? 's' : ''}
          </span>
        </div>
        {error && (
          <span className="text-[11px] text-destructive flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-destructive" />
            {error}
          </span>
        )}
      </div>

      {allTasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground/60">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
          </div>
          <p className="text-sm text-muted-foreground mb-1">No active tasks</p>
          <p className="text-xs text-muted-foreground/60">
            Task sessions (TAR-*) will appear here when agents are running
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Needs attention section */}
          {needsAttention.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-warning animate-[pulse_1.5s_ease-in-out_infinite]" />
                <h3 className="text-sm font-semibold text-foreground sticky top-0 bg-background/95 backdrop-blur-sm py-2 z-10">
                  Needs Attention ({needsAttention.length})
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {needsAttention.map(task => {
                  const sk = task.host ? `${task.host}/${task.name}` : task.name
                  const events = getSessionEvents(sk)
                  return (
                    <TaskCard
                      key={sk}
                      task={task}
                      events={events}
                      onSelect={() => onJumpToSession(sk)}
                      onStartCopilot={onStartCopilot ? () => onStartCopilot(sk) : undefined}
                    />
                  )
                })}
              </div>
            </div>
          )}

          {/* Active tasks */}
          {activeTasks.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-success" />
                <h3 className="text-sm font-semibold text-foreground sticky top-0 bg-background/95 backdrop-blur-sm py-2 z-10">
                  Active ({activeTasks.length})
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {activeTasks.map(task => {
                  const sk = task.host ? `${task.host}/${task.name}` : task.name
                  const events = getSessionEvents(sk)
                  return (
                    <TaskCard
                      key={sk}
                      task={task}
                      events={events}
                      onSelect={() => onJumpToSession(sk)}
                      onStartCopilot={onStartCopilot ? () => onStartCopilot(sk) : undefined}
                    />
                  )
                })}
              </div>
            </div>
          )}

          {/* Idle/completed tasks */}
          {idleTasks.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-muted-foreground/40" />
                <h3 className="text-sm font-semibold text-muted-foreground">
                  Other ({idleTasks.length})
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {idleTasks.map(task => {
                  const sk = task.host ? `${task.host}/${task.name}` : task.name
                  const events = getSessionEvents(sk)
                  return (
                    <TaskCard
                      key={sk}
                      task={task}
                      events={events}
                      onSelect={() => onJumpToSession(sk)}
                      onStartCopilot={onStartCopilot ? () => onStartCopilot(sk) : undefined}
                    />
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
