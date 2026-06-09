import { useState, useEffect, useRef } from 'react'
import { ToolEvent } from '../hooks/useToolEvents'
import { usePreferences } from '../hooks/usePreferences'
import { toolColors, statusConfig } from '../theme'
import { cn } from '../lib/utils'

interface TopBarProps {
  currentView: string
  currentTheme?: string
  sidebarCollapsed: boolean
  onToggleCollapse: () => void
  onOverview: () => void
  onSettings: () => void
  onNewSession?: () => void
  onNewTask?: () => void
  onNewTaskSession?: () => void
  onNewMaintenanceSession?: () => void
  onSplit?: () => void
  onFocus?: () => void
  onTasks?: () => void
  onTriaje?: () => void
  onMaintenance?: () => void
  onThemeToggle?: () => void
  events: ToolEvent[]
  connected: boolean | null
  onJumpToSession: (session: string, windowIndex?: number, pane?: string) => void
  onDismiss: (evt: ToolEvent) => void
  onDismissAll: () => void
}

function formatPane(pane?: string): string {
  if (!pane) return ''
  return pane.startsWith('%') ? pane.slice(1) : pane
}

export function TopBar({
  currentView,
  currentTheme,
  sidebarCollapsed,
  onToggleCollapse,
  onOverview,
  onSettings,
  onNewSession,
  onNewTask,
  onNewTaskSession,
  onNewMaintenanceSession,
  onSplit,
  onFocus,
  onTasks,
  onTriaje,
  onMaintenance,
  onThemeToggle,
  events,
  connected,
  onJumpToSession,
  onDismiss,
  onDismissAll,
}: TopBarProps) {
  const actionable = events.filter(e => e.status === 'waiting' || e.status === 'error')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [createMenuPos, setCreateMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const { prefs } = usePreferences()
  const dismissTimers = useRef<Map<string, number>>(new Map())
  const createButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!createOpen) return
    const close = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest?.('[data-create-menu]')) return
      setCreateOpen(false)
    }
    window.addEventListener('mousedown', close, true)
    return () => window.removeEventListener('mousedown', close, true)
  }, [createOpen])

  const toggleCreateMenu = () => {
    const rect = createButtonRef.current?.getBoundingClientRect()
    if (rect) setCreateMenuPos({ left: rect.left, top: rect.bottom + 6 })
    setCreateOpen(o => !o)
  }

  // Auto-dismiss completed events after configured seconds
  useEffect(() => {
    const seconds = prefs.agent_banner.auto_dismiss_seconds
    if (seconds <= 0) return

    events.forEach((evt, i) => {
      if (evt.status !== 'waiting' && evt.status !== 'error') return
      const key = `${evt.tool}-${evt.session}-${evt.pane}-${i}`
      if (dismissTimers.current.has(key)) return
      const timer = window.setTimeout(() => {
        onDismiss(evt)
        dismissTimers.current.delete(key)
      }, seconds * 1000)
      dismissTimers.current.set(key, timer)
    })

    return () => {
      dismissTimers.current.forEach(t => clearTimeout(t))
      dismissTimers.current.clear()
    }
  }, [events, prefs.agent_banner.auto_dismiss_seconds, onDismiss])

  return (
    <header className="flex items-center justify-between px-4 h-12 border-b border-border bg-card shrink-0 font-mono text-sm font-bold">
      {/* Left: Logo + alerts */}
      <div className="flex items-center gap-4 flex-1 overflow-hidden">
        <div className="flex items-center gap-2 cursor-pointer shrink-0" onClick={onOverview}>
          <img src={currentTheme === 'light' ? "/icon-light.png" : "/icon-192.png"} alt="MelmacIA" width="22" height="22" className="rounded-sm" />
          <span className="font-mono text-sm font-bold text-[#7dd3fc]">Melmacia Dev</span>
        </div>

        {/* New session + collapse sidebar */}
        <div className="flex items-center gap-1 shrink-0">
          <div className="relative" data-create-menu>
            <button
              ref={createButtonRef}
              onClick={toggleCreateMenu}
              title="Crear"
              className="p-1.5 rounded hover:bg-accent text-foreground transition-colors"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            {createOpen && (
              <div data-create-menu
                className="fixed z-[10000] min-w-[230px] bg-card border border-border rounded-lg shadow-xl py-1 text-xs font-normal"
                style={{ left: createMenuPos.left, top: createMenuPos.top }}>
                <button className="w-full text-left px-3 py-2 hover:bg-accent text-foreground" onClick={() => { setCreateOpen(false); onNewSession?.() }}>
                  Crear sesión directa
                </button>
                <button className="w-full text-left px-3 py-2 hover:bg-accent text-foreground" onClick={() => { setCreateOpen(false); onNewTask?.() }}>
                  Crear tarea
                </button>
                <button className="w-full text-left px-3 py-2 hover:bg-accent text-foreground" onClick={() => { setCreateOpen(false); onNewTaskSession?.() }}>
                  Crear tarea y ejecutar sesión
                </button>
                <button className="w-full text-left px-3 py-2 hover:bg-accent text-foreground" onClick={() => { setCreateOpen(false); onNewMaintenanceSession?.() }}>
                  Crear sesión mantenimiento
                </button>
              </div>
            )}
          </div>
          {onSplit && (
            <button
              onClick={() => onSplit()}
              title="Vista de pestañas"
              className="p-1.5 rounded hover:bg-accent text-foreground transition-colors flex items-center gap-1"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2h8l2 2H6l2-2z" /><rect x="2" y="4" width="20" height="16" rx="2" /><line x1="6" y1="4" x2="6" y2="20" /><line x1="18" y1="4" x2="18" y2="20" />
              </svg>
              <span className="hidden sm:inline text-xs">Tabs</span>
            </button>
          )}
          {onFocus && (
            <button
              onClick={() => onFocus()}
              title="Focus"
              className={cn(
                'p-1.5 rounded transition-colors flex items-center gap-1',
                currentView === 'fullscreen'
                  ? 'bg-accent text-primary'
                  : 'hover:bg-accent text-foreground',
              )}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M16 3h3a2 2 0 0 1 2 2v3" />
                <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span className="hidden sm:inline text-xs">Focus</span>
            </button>
          )}
          {onTasks && (
            <button
              onClick={() => onTasks()}
              title="Tasks"
              className={cn(
                'p-1.5 rounded transition-colors flex items-center gap-1',
                currentView === 'tasks'
                  ? 'bg-accent text-primary'
                  : 'hover:bg-accent text-foreground',
              )}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
              <span className="hidden sm:inline text-xs">Tareas</span>
            </button>
          )}
          {onTriaje && (
            <button
              onClick={() => onTriaje()}
              title="Triaje"
              className={cn(
                'p-1.5 rounded transition-colors flex items-center gap-1',
                currentView === 'triaje'
                  ? 'bg-accent text-primary'
                  : 'hover:bg-accent text-foreground',
              )}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a4 4 0 0 1-4 4H7l-4 4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
                <path d="M8 9h8" /><path d="M8 13h5" />
              </svg>
              <span className="hidden sm:inline text-xs">Triaje</span>
            </button>
          )}
          {onMaintenance && (
            <button
              onClick={() => onMaintenance()}
              title="Mantenimiento de melmacia-dev"
              className={cn(
                'p-1.5 rounded transition-colors flex items-center gap-1',
                currentView === 'maintenance'
                  ? 'bg-accent text-primary'
                  : 'hover:bg-accent text-foreground',
              )}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span className="hidden sm:inline text-xs">Mantenimiento</span>
            </button>
          )}
          <button
            onClick={onToggleCollapse}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded hover:bg-accent text-foreground transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {sidebarCollapsed ? (
                <polyline points="9 18 15 12 9 6" />
              ) : (
                <polyline points="15 18 9 12 15 6" />
              )}
            </svg>
          </button>
        </div>

        {/* Separator */}
        <div className="w-px h-6 bg-border shrink-0" />

        {/* Alert pills */}
        <div className="flex items-center gap-1.5 overflow-hidden">
          {actionable.length === 0 ? (
            <span className="text-xs text-muted-foreground">NO ALERTS</span>
          ) : (
            actionable.map((evt, i) => {
              const config = statusConfig[evt.status]
              if (!config) return null
              const toolColor = toolColors[evt.tool] || 'var(--muted-foreground)'
              const key = `${evt.tool}-${evt.session}-${evt.pane}-${i}`
              const isExpanded = expanded === key

              return (
                <div
                  key={key}
                  onMouseEnter={() => setExpanded(key)}
                  onMouseLeave={() => setExpanded(null)}
                  className="flex items-center gap-1.5 py-1 px-2.5 rounded cursor-pointer shrink-0 animate-[alertSlideIn_0.3s_ease-out] transition-all duration-200 overflow-hidden"
                  style={{
                    background: config.bg || `color-mix(in oklch, ${config.color} 10%, transparent)`,
                    border: `1px solid color-mix(in oklch, ${config.color} 25%, transparent)`,
                    maxWidth: isExpanded ? '500px' : '220px',
                  }}
                  onClick={() => onJumpToSession(evt.host ? `${evt.host}/${evt.session}` : evt.session, evt.window, evt.pane)}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0 animate-[pulse_1.5s_ease-in-out_infinite]"
                    style={{ background: config.color }}
                  />
                  <span className="text-xs font-semibold shrink-0" style={{ color: toolColor }}>
                    {evt.tool}
                  </span>
                  <span className="text-xs shrink-0" style={{ color: config.color }}>
                    {config.label}
                  </span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {evt.host_name ? `${evt.host_name}:` : ''}{evt.session}
                  </span>
                  {(evt.window !== undefined || evt.pane) && (
                    <span className="text-[10px] text-muted-foreground/60 shrink-0">
                      {evt.window !== undefined ? `w${evt.window}` : ''}{evt.pane ? `:p${formatPane(evt.pane)}` : ''}
                    </span>
                  )}
                  {isExpanded && evt.message && (
                    <span className="text-[11px] text-muted-foreground/60 overflow-hidden text-ellipsis whitespace-nowrap">
                      — {evt.message}
                    </span>
                  )}
                  <span
                    onClick={(e) => { e.stopPropagation(); onDismiss(evt) }}
                    className="text-muted-foreground text-sm leading-none shrink-0 px-0.5 hover:text-foreground"
                  >
                    ×
                  </span>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Right: Clear, connection, settings, new, collapse */}
      <div className="flex items-center gap-2 shrink-0">
        {actionable.length > 1 && (
          <span
            onClick={onDismissAll}
            className="text-xs text-muted-foreground cursor-pointer hover:text-foreground transition-colors mr-1"
          >
            Clear
          </span>
        )}
        <div className="flex items-center gap-1 mr-1">
          <div className={`w-2 h-2 rounded-full ${
            connected === true ? 'bg-primary' : connected === false ? 'bg-destructive' : 'bg-muted-foreground'
          } animate-[pulse_1.5s_ease-in-out_infinite]`} />
          <span className={`text-xs ${connected === true ? 'text-muted-foreground' : connected === false ? 'text-destructive' : 'text-muted-foreground'}`}>
            {connected === true ? 'CONNECTED' : connected === false ? 'RECONNECTING' : 'CONNECTING'}
          </span>
        </div>
        <button
          onClick={onThemeToggle}
          title="Toggle light/dark mode"
          className="p-1.5 rounded hover:bg-accent text-foreground transition-colors"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {currentTheme === 'light' ? (
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            ) : (
              <><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /><line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" /><line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" /><line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" /></>
            )}
          </svg>
        </button>
        <button
          onClick={onSettings}
          title="Settings"
          className={cn(
            'p-1.5 rounded transition-colors',
            currentView === 'settings'
              ? 'bg-accent text-primary'
              : 'hover:bg-accent text-foreground',
          )}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>
  )
}
