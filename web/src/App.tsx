import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { Sidebar } from './components/Sidebar'
import { Terminal } from './components/Terminal'
import { Overview } from './components/Overview'
import { FullscreenView, type TabInfo } from './components/FullscreenView'
import { TabbedView } from './components/TabbedView'
import { NotionTasks } from './components/NotionTasks'
import { TriajeView } from './components/TriajeView'
import { QuickSwitcher } from './components/QuickSwitcher'
import { NewSessionModal } from './components/NewSessionModal'
import { NewTaskModal } from './components/NewTaskModal'
import { TopBar } from './components/TopBar'
import { StatusBar } from './components/StatusBar'
import { Settings } from './components/Settings'
import { HelpModal } from './components/HelpModal'
import { HermesCopilotPanel } from './components/HermesCopilotPanel'
import { Login } from './components/Login'
import { Setup } from './components/Setup'
import { TrustCertificate } from './components/TrustCertificate'
import { useSessions, Session, sessionKey, parseSessionKey } from './hooks/useSessions'
import { useHosts } from './hooks/useHosts'
import { useToolEvents } from './hooks/useToolEvents'
import { useActivity } from './hooks/useActivity'
import { useNotifications } from './hooks/useNotifications'
import { useWebSocket } from './hooks/useWebSocket'
import { usePushNotifications } from './hooks/usePushNotifications'
import { usePreferencesProvider, usePreferences, PreferencesContext } from './hooks/usePreferences'
import { useAuth } from './hooks/useAuth'
import { applyTheme } from './theme'

type View = 'overview' | 'session' | 'settings' | 'setup' | 'split' | 'tasks' | 'triaje' | 'fullscreen' | 'maintenance'

const MAINTENANCE_PREFIX = 'melmacia-dev-mantenimiento'
function isMaintenanceSessionName(name: string): boolean { return name === MAINTENANCE_PREFIX || name.startsWith(MAINTENANCE_PREFIX + '-') }

function getViewFromPath(): { view: View; sessionKey: string | null } {
  if (window.location.pathname === '/settings') {
    return { view: 'settings', sessionKey: null }
  }
  if (window.location.pathname === '/setup') {
    return { view: 'setup', sessionKey: null }
  }
  if (window.location.pathname === '/split') {
    return { view: 'split', sessionKey: null }
  }
  if (window.location.pathname === '/tasks') {
    return { view: 'tasks', sessionKey: null }
  }
  if (window.location.pathname === '/triaje-view') {
    return { view: 'triaje', sessionKey: null }
  }
  if (window.location.pathname === '/maintenance') {
    return { view: 'maintenance', sessionKey: null }
  }
  // /session/<host>/<name> or /session/<name> (backward compat)
  const hostMatch = window.location.pathname.match(/^\/session\/([^/]+)\/(.+)$/)
  if (hostMatch) {
    const host = decodeURIComponent(hostMatch[1])
    const name = decodeURIComponent(hostMatch[2])
    return { view: 'session', sessionKey: `${host}/${name}` }
  }
  const match = window.location.pathname.match(/^\/session\/(.+)$/)
  if (match) {
    return { view: 'session', sessionKey: decodeURIComponent(match[1]) }
  }
  return { view: 'overview', sessionKey: null }
}

function AppInner({ onLogout }: { onLogout?: () => void }) {
  const { sessions, refresh } = useSessions()
  const { events: allToolEvents, handleEvent: handleToolEvent, getSessionEvents, sessionNeedsAttention, dismissEvent, dismissAll: dismissAllEvents } = useToolEvents()
  const { getSessionActivity, handleActivityEvent } = useActivity()
  const { pushState, subscribe: pushSubscribe, unsubscribe: pushUnsubscribe } = usePushNotifications()
  const { processToolEvent } = useNotifications(pushState === 'subscribed')
  const { hosts, refresh: refreshHosts } = useHosts()
  const [currentView, setCurrentView] = useState<View>(() => getViewFromPath().view)
  const [fullscreenTabIdx, setFullscreenTabIdx] = useState(0)
  const [selectedSession, setSelectedSession] = useState<string | null>(() => getViewFromPath().sessionKey)
  const hasMultipleHosts = hosts.length > 1
  const [serverVersion, setServerVersion] = useState<string | null>(null)
  const loadedVersionRef = useRef<string | null>(null)
  const updateAvailable = loadedVersionRef.current !== null && serverVersion !== null && serverVersion !== loadedVersionRef.current
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false)
  const [newSessionModalOpen, setNewSessionModalOpen] = useState(false)
  const [newTaskMode, setNewTaskMode] = useState<'task' | 'task-session' | null>(null)
  const terminalContainerRef = useRef<HTMLDivElement>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('guppi:sidebar-collapsed') === 'true' } catch { return false }
  })
  const [terminalFullscreen, setTerminalFullscreen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [hermesOpen, setHermesOpen] = useState(false)
  const [maintenanceTabIdx, setMaintenanceTabIdx] = useState(0)
  const [focusSessionName, setFocusSessionName] = useState('')
  const pendingSessionRef = useRef<string | null>(null)
  const { prefs, updatePrefs } = usePreferences()
  const visibleSessions = useMemo(() => sessions.filter(s => !isMaintenanceSessionName(s.name)), [sessions])
  const maintenanceSessions = useMemo(() => sessions.filter(s => isMaintenanceSessionName(s.name)), [sessions])
  const visibleToolEvents = useMemo(() => allToolEvents.filter(e => !isMaintenanceSessionName(e.session)), [allToolEvents])

  // Auto-lock: idle detection + optional background accelerator
  const lastActivityRef = useRef<number>(Date.now())
  useEffect(() => {
    if (!onLogout || !prefs.lock_timeout_minutes) return

    const idleMs = prefs.lock_timeout_minutes * 60 * 1000
    const bgMs = prefs.lock_background_faster && prefs.lock_background_minutes
      ? prefs.lock_background_minutes * 60 * 1000
      : idleMs

    // Track user activity
    const onActivity = () => { lastActivityRef.current = Date.now() }
    const events = ['keydown', 'click', 'scroll', 'touchstart', 'mousemove'] as const
    const opts: AddEventListenerOptions = { passive: true, capture: true }
    events.forEach(e => document.addEventListener(e, onActivity, opts))

    // Check idle on an interval
    const checkInterval = setInterval(() => {
      const elapsed = Date.now() - lastActivityRef.current
      const timeout = document.hidden ? bgMs : idleMs
      if (elapsed >= timeout) {
        onLogout()
      }
    }, 30_000)

    // Also check immediately when returning from background
    const onVisibilityChange = () => {
      if (!document.hidden) {
        const elapsed = Date.now() - lastActivityRef.current
        if (elapsed >= bgMs) {
          onLogout()
        }
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      events.forEach(e => document.removeEventListener(e, onActivity, opts as EventListenerOptions))
      clearInterval(checkInterval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [onLogout, prefs.lock_timeout_minutes, prefs.lock_background_faster, prefs.lock_background_minutes])

  // Persist sidebar state
  useEffect(() => {
    localStorage.setItem('guppi:sidebar-collapsed', String(sidebarCollapsed))
  }, [sidebarCollapsed])

  // Sync URL -> state on popstate (back/forward)
  useEffect(() => {
    const onPopState = () => {
      const { view, sessionKey } = getViewFromPath()
      setCurrentView(view)
      setSelectedSession(sessionKey)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // Navigate to a session or view (push history)
  // sessKey is either "name" (local) or "host/name" (remote)
  const navigateTo = useCallback((sessKey: string | null, view?: View) => {
    let path: string
    if (view === 'settings') {
      path = '/settings'
    } else if (view === 'setup') {
      path = '/setup'
    } else if (view === 'split') {
      path = '/split'
    } else if (view === 'tasks') {
      path = '/tasks'
    } else if (view === 'triaje') {
      path = '/triaje-view'
    } else if (view === 'maintenance') {
      path = '/maintenance'
    } else if (sessKey) {
      const { host, name } = parseSessionKey(sessKey)
      if (host) {
        path = `/session/${encodeURIComponent(host)}/${encodeURIComponent(name)}`
      } else {
        path = `/session/${encodeURIComponent(name)}`
      }
    } else {
      path = '/'
    }
    if (window.location.pathname !== path) {
      window.history.pushState(null, '', path)
    }
    setSelectedSession(sessKey)
    setCurrentView(view || (sessKey ? 'session' : 'overview'))
  }, [])

  // Global keyboard shortcuts
  useEffect(() => {
    const shortcut = prefs.quick_switcher_shortcut || 'ctrl+k'
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey

      // Quick switcher (Focus has its own session-only switcher)
      if (currentView === 'fullscreen' || currentView === 'maintenance') return

      if (mod) {
        let match = false
        if (shortcut === 'ctrl+k' && e.key === 'k') match = true
        if (shortcut === 'ctrl+p' && e.key === 'p') match = true
        if (shortcut === 'ctrl+space' && e.key === ' ') match = true
        if (match) {
          e.preventDefault()
          setQuickSwitcherOpen(prev => !prev)
          return
        }
      }

      // Help: Cmd/Ctrl + ? or Cmd/Ctrl + / (Linux Ctrl+Shift+/ often doesn't produce '?')
      if (mod && (e.key === '?' || e.key === '/' || (e.shiftKey && e.code === 'Slash'))) {
        e.preventDefault()
        setHelpOpen(prev => !prev)
        return
      }

      // Overview: Cmd/Ctrl + H
      if (mod && e.key === 'h' && !e.shiftKey) {
        e.preventDefault()
        navigateTo(null)
        return
      }

      // Toggle sidebar: Cmd/Ctrl + \
      if (mod && e.key === '\\') {
        e.preventDefault()
        setSidebarCollapsed(c => !c)
        return
      }

      // Settings: Cmd/Ctrl + ,
      if (mod && e.key === ',') {
        e.preventDefault()
        navigateTo(null, 'settings')
        return
      }

      // Lock / Sign out: Cmd/Ctrl + L
      if (mod && e.key === 'l' && !e.shiftKey && onLogout) {
        e.preventDefault()
        onLogout()
        return
      }

      // Jump to next alert: Cmd/Ctrl + J
      if (mod && e.key === 'j' && !e.shiftKey) {
        e.preventDefault()
        const pending = visibleToolEvents.filter(ev => ev.status === 'waiting' || ev.status === 'error')
        if (pending.length === 0) return
        const currentIdx = selectedSession
          ? pending.findIndex(ev => (ev.host ? `${ev.host}/${ev.session}` : ev.session) === selectedSession)
          : -1
        const next = pending[(currentIdx + 1) % pending.length]
        const sessKey = next.host ? `${next.host}/${next.session}` : next.session
        navigateTo(sessKey, 'session')
        if (next.window !== undefined) {
          const { host, name } = parseSessionKey(sessKey)
          fetch('/api/session/select-window', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ host: host || undefined, session: name, window: next.window, pane: next.pane || undefined }),
          }).catch(() => {})
        }
        return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [prefs.quick_switcher_shortcut, navigateTo, onLogout, visibleToolEvents, selectedSession, currentView])

  // Listen for state events via WebSocket
  const onEvent = useCallback((evt: any) => {
    if (evt.type === 'welcome') {
      const v = evt.version || null
      if (!loadedVersionRef.current) {
        loadedVersionRef.current = v
      }
      setServerVersion(v)
      return
    }
    if (evt.type === 'tool-event') {
      handleToolEvent(evt)
      processToolEvent(evt)
      return
    }
    if (evt.type === 'activity') {
      handleActivityEvent(evt.snapshots || [])
      return
    }
    if (['session-added', 'session-removed', 'sessions-changed'].includes(evt.type)) {
      refresh()
    }
    if (['peer-connected', 'peer-disconnected'].includes(evt.type)) {
      refresh()
      refreshHosts()
    }
  }, [refresh, refreshHosts, handleToolEvent, processToolEvent, handleActivityEvent])

  const { connected } = useWebSocket('/ws/events', onEvent)

  // If selected session was removed, go back to overview
  // (don't bounce if we're waiting for a newly created session to appear)
  useEffect(() => {
    if (selectedSession && selectedSession === pendingSessionRef.current) return
    if (selectedSession && sessions.length > 0 && !sessions.find(s => sessionKey(s) === selectedSession)) {
      navigateTo(null)
    }
  }, [sessions, selectedSession, navigateTo])

  const handleSessionSelect = (session: Session) => {
    const idx = visibleSessions.findIndex(s => sessionKey(s) === sessionKey(session))
    setFullscreenTabIdx(Math.max(0, idx))
    navigateTo(null, 'fullscreen')
  }

  const refocusTerminal = useCallback(() => {
    requestAnimationFrame(() => {
      const textarea = terminalContainerRef.current?.querySelector('textarea.xterm-helper-textarea') as HTMLTextAreaElement | null
      textarea?.focus()
    })
  }, [])

  const jumpToSession = useCallback(async (sessKey: string, windowIndex?: number, pane?: string) => {
    navigateTo(sessKey, 'session')
    if (windowIndex !== undefined) {
      const { host, name } = parseSessionKey(sessKey)
      try {
        await fetch('/api/session/select-window', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ host: host || undefined, session: name, window: windowIndex, pane: pane || undefined }),
        })
      } catch (err) {
        console.error('Failed to select window:', err)
      }
    }
    setTimeout(() => refocusTerminal(), 200)
  }, [navigateTo, refocusTerminal])

  const navigateToSettings = useCallback(() => {
    navigateTo(null, 'settings')
  }, [navigateTo])

  const closeQuickSwitcher = useCallback(() => {
    setQuickSwitcherOpen(false)
    if (selectedSession) refocusTerminal()
  }, [selectedSession, refocusTerminal])

  const handleQuickSwitch = useCallback(async (sessKey: string, windowIndex?: number) => {
    setQuickSwitcherOpen(false)
    navigateTo(sessKey)
    if (windowIndex !== undefined) {
      const { host, name } = parseSessionKey(sessKey)
      try {
        await fetch('/api/session/select-window', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ host: host || undefined, session: name, window: windowIndex }),
        })
      } catch (err) {
        console.error('Failed to select window:', err)
      }
    }
    // Refocus after navigation and window switch settle
    setTimeout(() => refocusTerminal(), 200)
  }, [navigateTo, refocusTerminal])

  const openNewSessionModal = useCallback(() => {
    setQuickSwitcherOpen(false)
    setNewSessionModalOpen(true)
  }, [])

  const handleCreateTask = useCallback(async (title: string, startSession: boolean, fields: any = {}) => {
    const res = await fetch('/api/notion/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, ...fields }),
    })
    if (!res.ok) throw new Error(await res.text())
    const task = await res.json()
    try {
      if (task.id) localStorage.setItem('guppi:notion:' + task.task_id, task.id)
      if (task.title) localStorage.setItem('guppi:notion-title:' + task.task_id, task.title)
    } catch {}

    if (startSession) {
      const start = await fetch('/api/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task_id: task.task_id,
          title: task.title || title,
          body: fields.body || '',
          attachments: fields.attachments || [],
        }),
      })
      if (!start.ok) throw new Error(await start.text())
      await refresh()
      navigateTo(null, 'fullscreen')
    } else {
      await refresh()
      navigateTo(null, 'tasks')
    }
  }, [navigateTo, refresh])

  const openTaskSessionInFocus = useCallback(async (task: { task_id: string; title: string }) => {
    const existingIdx = sessions.findIndex(s => s.name === task.task_id)
    if (existingIdx >= 0) {
      setFullscreenTabIdx(existingIdx)
      navigateTo(null, 'fullscreen')
      return
    }

    const res = await fetch('/api/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: task.task_id, title: task.title }),
    })
    if (!res.ok) throw new Error(await res.text())
    try {
      if (task.title) localStorage.setItem('guppi:notion-title:' + task.task_id, task.title)
    } catch {}
    await refresh()
    try {
      const sessionsRes = await fetch('/api/sessions')
      if (sessionsRes.ok) {
        const latest: Session[] = await sessionsRes.json()
        const idx = latest.findIndex(s => s.name === task.task_id)
        setFullscreenTabIdx(Math.max(0, idx))
      }
    } catch {}
    navigateTo(null, 'fullscreen')
  }, [navigateTo, refresh, sessions])

  const openMaintenanceFocus = useCallback(() => {
    setMaintenanceTabIdx(0)
    navigateTo(null, 'maintenance')
  }, [navigateTo])

  const createMaintenanceSession = useCallback(async () => {
    const objective = window.prompt('¿Qué quieres revisar o mejorar en melmacia-dev? Da toda la información posible; Pi empezará preguntando antes de actuar.')?.trim()
    if (!objective) return
    const suffix = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
    const sessionName = `${MAINTENANCE_PREFIX}-${suffix}`
    const prompt = `Estás en una sesión de MANTENIMIENTO Y DESARROLLO DE MELMACIA-DEV.

Contexto principal — no lo trates como una tarea genérica de Melmacia:
- melmacia-dev es este sistema interno de control del entorno de desarrollo.
- Es el panel que usamos para gestionar sesiones tmux, Focus, Mantenimiento, tareas Notion, Triaje, terminales, Copilot y flujos de desarrollo visibles.
- El repositorio principal está en /home/alberto/repos/guppi, aunque de cara al usuario se llama melmacia-dev.
- Triaje es una sección interna de melmacia-dev, no un producto separado para el usuario.
- Mantenimiento es una zona tipo Focus, pero solo para sesiones Pi de mantenimiento; Focus normal no debe mostrar estas sesiones.
- El acceso debe seguir siendo solo por Tailscale; Triaje y la base de datos quedan locales.

La persona usuaria quiere revisar/mejorar esto dentro de melmacia-dev:
${objective}

Comportamiento obligatorio al iniciar:
- NO ejecutes cambios ni comandos de modificación de entrada.
- NO empieces a implementar nada todavía.
- NO respondas como si esto fuera una tarea operativa genérica de clientes/corredores/Notion.
- Primero responde como asistente de mantenimiento de melmacia-dev: resume lo que entiendes del problema/mejora en el contexto del panel y pregunta qué información falta.
- Si necesitas inspeccionar código, servicios, logs o UI, propón exactamente qué mirarías y espera confirmación antes de actuar.
- Cuando el usuario autorice actuar, trabaja normalmente en /home/alberto/repos/guppi salvo que indique otra ruta.
- Si hay cambios web/UI, más adelante exige validación visual real además de build/tests cuando aplique.

Primera respuesta esperada: una breve confirmación de que estás en contexto de melmacia-dev, un resumen de lo entendido y 2-4 preguntas concretas para orientar el diagnóstico o la mejora. No hagas nada todavía.`
    const res = await fetch('/api/session/start-pi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: sessionName, prompt, cwd: '/home/alberto/repos/guppi' }),
    })
    if (!res.ok) throw new Error(await res.text())
    await refresh()
    try {
      const sessionsRes = await fetch('/api/sessions')
      if (sessionsRes.ok) {
        const latest: Session[] = await sessionsRes.json()
        const idx = latest.filter(s => isMaintenanceSessionName(s.name)).findIndex(s => s.name === sessionName)
        setMaintenanceTabIdx(Math.max(0, idx))
      }
    } catch {}
    navigateTo(null, 'maintenance')
  }, [navigateTo, refresh])

  const handleCreateSession = useCallback(async (name: string, hostId?: string) => {
    setNewSessionModalOpen(false)
    try {
      const res = await fetch('/api/session/new', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, host: hostId || undefined }),
      })
      if (res.ok) {
        const sessKey = hostId ? `${hostId}/${name}` : name
        pendingSessionRef.current = sessKey
        navigateTo(sessKey)
        await refresh()
        pendingSessionRef.current = null
        setTimeout(() => refocusTerminal(), 300)
      }
    } catch (err) {
      console.error('Failed to create session:', err)
      pendingSessionRef.current = null
    }
  }, [navigateTo, refresh, refocusTerminal])

  const toggleFullscreen = useCallback(() => {
    setTerminalFullscreen(f => !f)
  }, [])

  // Dynamic document title
  useEffect(() => {
    if (currentView === 'session' && selectedSession) {
      const session = visibleSessions.find(s => sessionKey(s) === selectedSession)
      const displayName = session ? session.name : parseSessionKey(selectedSession).name
      const activeWindow = session?.windows?.find(w => w.active)
      if (activeWindow) {
        document.title = `${displayName}:${activeWindow.index}:${activeWindow.name} — Melmacia Dev`
      } else {
        document.title = `${displayName} — Melmacia Dev`
      }
    } else if (currentView === 'maintenance') {
      document.title = 'Mantenimiento — Melmacia Dev'
    } else if (currentView === 'settings') {
      document.title = 'settings — Melmacia Dev'
    } else {
      document.title = 'Melmacia Development'
    }
  }, [currentView, selectedSession, visibleSessions])

  // Exit fullscreen when navigating away from terminal
  useEffect(() => {
    if (currentView !== 'session') {
      setTerminalFullscreen(false)
    }
  }, [currentView])

  const showingTerminal = currentView === 'session' && !!selectedSession
  const hermesSessionName = currentView === 'fullscreen'
    ? focusSessionName
    : selectedSession ? parseSessionKey(selectedSession).name : ''

  const buildFocusTabs = useCallback((itemsSource: Session[], activeIdx: number): TabInfo[] => {
    return itemsSource.map((s, idx) => {
      const sn = s.name
      let taskTitle = ''
      try { taskTitle = localStorage.getItem('guppi:notion-title:' + sn) || '' } catch {}
      const label = taskTitle ? `${sn} — ${taskTitle}` : sn
      const hostLabel = s.host_name ? ` · ${s.host_name}` : ''
      const events = getSessionEvents(sn)
      return {
        id: sessionKey(s),
        name: `${label}${hostLabel}`,
        sessionName: sn,
        taskTitle,
        windowIdx: null,
        needsAttention: events.some((e: any) => e.status === 'waiting'),
        hasError: events.some((e: any) => e.status === 'error'),
        active: events.some((e: any) => e.status === 'active') || idx === activeIdx,
      }
    })
  }, [getSessionEvents])

  const fullscreenData = useMemo((): { tabs: TabInfo[]; initialIndex: number } => {
    const items = buildFocusTabs(visibleSessions, fullscreenTabIdx)
    return { tabs: items, initialIndex: Math.max(0, Math.min(fullscreenTabIdx, Math.max(0, items.length - 1))) }
  }, [visibleSessions, fullscreenTabIdx, buildFocusTabs])

  const maintenanceData = useMemo((): { tabs: TabInfo[]; initialIndex: number } => {
    const items = buildFocusTabs(maintenanceSessions, maintenanceTabIdx)
    return { tabs: items, initialIndex: Math.max(0, Math.min(maintenanceTabIdx, Math.max(0, items.length - 1))) }
  }, [maintenanceSessions, maintenanceTabIdx, buildFocusTabs])

  const renameSessionEverywhere = useCallback(async (oldName: string, newName: string) => {
    const res = await fetch('/api/session/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_name: oldName, new_name: newName }),
    })
    if (!res.ok) throw new Error(await res.text())

    // Rewrite saved tab/split references so Focus/Tabs keep pointing to the renamed session.
    try {
      const raw = localStorage.getItem('guppi:tabs')
      if (raw) {
        const stored = JSON.parse(raw)
        if (Array.isArray(stored)) {
          const renamed = stored.map((t: any) => ({
            ...t,
            panes: Array.isArray(t.panes)
              ? t.panes.map((p: any) => p?.sessionName === oldName ? { ...p, sessionName: newName } : p)
              : t.panes,
          }))
          localStorage.setItem('guppi:tabs', JSON.stringify(renamed))
        }
      }
    } catch {}
    try {
      const raw = localStorage.getItem('guppi:split-layout')
      if (raw) {
        const saved = JSON.parse(raw)
        if (Array.isArray(saved)) {
          localStorage.setItem('guppi:split-layout', JSON.stringify(saved.map((p: any) => p?.sessionName === oldName ? { ...p, sessionName: newName } : p)))
        } else if (Array.isArray(saved?.panels)) {
          localStorage.setItem('guppi:split-layout', JSON.stringify({
            ...saved,
            panels: saved.panels.map((p: any) => p?.sessionName === oldName ? { ...p, sessionName: newName } : p),
          }))
        }
      }
    } catch {}
    try {
      const title = localStorage.getItem('guppi:notion-title:' + oldName)
      const page = localStorage.getItem('guppi:notion:' + oldName)
      if (title) localStorage.setItem('guppi:notion-title:' + newName, title)
      if (page) localStorage.setItem('guppi:notion:' + newName, page)
    } catch {}

    if (selectedSession && parseSessionKey(selectedSession).name === oldName) navigateTo(newName)
    await refresh()
  }, [navigateTo, refresh, selectedSession])

  const killSessionEverywhere = useCallback(async (name: string) => {
    const res = await fetch('/api/session/kill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: name }),
    })
    if (!res.ok) throw new Error(await res.text())

    // Remove killed session from all saved tab/split panes so it disappears everywhere.
    try {
      const raw = localStorage.getItem('guppi:tabs')
      if (raw) {
        const stored = JSON.parse(raw)
        if (Array.isArray(stored)) {
          const cleaned = stored.map((t: any) => ({
            ...t,
            panes: Array.isArray(t.panes)
              ? t.panes.map((p: any) => p?.sessionName === name ? { ...p, sessionName: '', windowIdx: null } : p)
              : t.panes,
          }))
          localStorage.setItem('guppi:tabs', JSON.stringify(cleaned))
        }
      }
    } catch {}
    try {
      const raw = localStorage.getItem('guppi:split-layout')
      if (raw) {
        const saved = JSON.parse(raw)
        if (Array.isArray(saved)) {
          localStorage.setItem('guppi:split-layout', JSON.stringify(saved.map((p: any) => p?.sessionName === name ? { ...p, sessionName: null, windowIdx: null } : p)))
        } else if (Array.isArray(saved?.panels)) {
          localStorage.setItem('guppi:split-layout', JSON.stringify({
            ...saved,
            panels: saved.panels.map((p: any) => p?.sessionName === name ? { ...p, sessionName: null, windowIdx: null } : p),
          }))
        }
      }
    } catch {}

    if (selectedSession && parseSessionKey(selectedSession).name === name) navigateTo(null)
    await refresh()
  }, [navigateTo, refresh, selectedSession])

  return (
    <div className="flex flex-col h-dvh w-screen bg-background text-foreground relative">
      {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}
      {quickSwitcherOpen && (
        <QuickSwitcher
          sessions={visibleSessions}
          waitingEvents={visibleToolEvents.filter(e => e.status === 'waiting')}
          onSelect={handleQuickSwitch}
          onOverview={() => { closeQuickSwitcher(); navigateTo(null) }}
          onCreateSession={openNewSessionModal}
          onClose={closeQuickSwitcher}
        />
      )}
      {newSessionModalOpen && (
        <NewSessionModal
          hosts={hosts}
          onCreateSession={handleCreateSession}
          onClose={() => setNewSessionModalOpen(false)}
        />
      )}
      {newTaskMode && (
        <NewTaskModal
          mode={newTaskMode}
          onCreate={handleCreateTask}
          onClose={() => setNewTaskMode(null)}
        />
      )}
      {/* TopBar - full width */}
      {(!terminalFullscreen || !prefs.fullscreen_hide_alerts) && (
        <TopBar
          currentView={currentView}
          currentTheme={prefs.theme}
          sidebarCollapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed(c => !c)}
          onOverview={() => navigateTo(null)}
          onSettings={navigateToSettings}
          onNewSession={openNewSessionModal}
          onNewTask={() => setNewTaskMode('task')}
          onNewTaskSession={() => setNewTaskMode('task-session')}
          onNewMaintenanceSession={createMaintenanceSession}
          onSplit={() => navigateTo(null, 'split')}
          onFocus={() => { setFullscreenTabIdx(0); navigateTo(null, 'fullscreen') }}
          onTasks={() => navigateTo(null, 'tasks')}
          onTriaje={() => navigateTo(null, 'triaje')}
          onMaintenance={openMaintenanceFocus}
          onThemeToggle={() => {
            const next = prefs.theme === 'light' ? 'dark' : 'light'
            applyTheme(next, prefs.custom_theme)
            updatePrefs({ theme: next })
          }}
          events={visibleToolEvents}
          connected={connected}
          onJumpToSession={jumpToSession}
          onDismiss={dismissEvent}
          onDismissAll={dismissAllEvents}
        />
      )}
      {/* Middle: Sidebar + Content */}
      <div className="flex-1 flex overflow-hidden">
        {false && !terminalFullscreen && (
          <Sidebar
            sessions={visibleSessions}
            selectedSession={selectedSession}
            collapsed={sidebarCollapsed}
            collapseMode={(prefs.sidebar.collapse_mode || 'small') as 'small' | 'hidden'}
            hasMultipleHosts={hasMultipleHosts}
            onSessionSelect={handleSessionSelect}
            onSessionRenamed={(oldKey, newKey) => {
              if (selectedSession === oldKey) navigateTo(newKey)
            }}
            getSessionEvents={getSessionEvents}
            sessionNeedsAttention={sessionNeedsAttention}
            getSessionActivity={getSessionActivity}
          />
        )}
        <div className="flex-1 flex flex-col overflow-hidden relative">
          {!hermesOpen && currentView !== 'settings' && currentView !== 'setup' && currentView !== 'maintenance' && (
            <button
              onClick={() => setHermesOpen(true)}
              title="Abrir Copilot"
              className="absolute right-3 bottom-16 md:bottom-auto md:top-1/2 md:-translate-y-1/2 z-50 w-14 h-14 md:w-12 md:h-12 rounded-full border border-primary/40 bg-card/95 shadow-xl flex items-center justify-center hover:scale-105 hover:border-primary hover:bg-accent transition-all"
            >
              <img src={prefs.theme === 'light' ? '/icon-light.png' : '/icon-192.png'} alt="Copilot" className="w-8 h-8 rounded-full" />
            </button>
          )}
          {currentView === 'triaje' ? (
            <TriajeView />
          ) : currentView === 'tasks' ? (
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <NotionTasks onOpenTaskSession={openTaskSessionInFocus} />
            </div>
          ) : currentView === 'split' ? (
            <TabbedView
              sessions={visibleSessions}
              onNavigateSplit={() => navigateTo(null)}
              onFullscreen={(idx: number) => { setFullscreenTabIdx(idx); navigateTo(null, 'fullscreen') }}
              getSessionEvents={getSessionEvents}
              getSessionActivity={getSessionActivity}
              sessionNeedsAttention={sessionNeedsAttention}
            />
          ) : currentView === 'fullscreen' ? (
            <FullscreenView
              tabs={fullscreenData.tabs}
              initialIndex={fullscreenData.initialIndex}
              sessions={visibleSessions}
              onExit={() => navigateTo(null)}
              onKillSession={killSessionEverywhere}
              onRenameSession={renameSessionEverywhere}
              onActiveSessionChange={setFocusSessionName}
              getSessionEvents={getSessionEvents}
              getSessionActivity={getSessionActivity}
            />
          ) : currentView === 'maintenance' ? (
            maintenanceSessions.length === 0 ? (
              <div className="flex-1 flex items-center justify-center bg-background text-foreground p-8">
                <div className="max-w-md text-center border border-border bg-card rounded-xl p-6 shadow-xl">
                  <h2 className="text-lg font-bold mb-2">Mantenimiento</h2>
                  <p className="text-sm text-muted-foreground mb-4">No hay sesiones de mantenimiento. Crea una sesión Pi específica para trabajar sobre melmacia-dev.</p>
                  <button onClick={createMaintenanceSession} className="px-4 py-2 rounded bg-primary text-primary-foreground text-sm font-semibold">Crear sesión mantenimiento</button>
                </div>
              </div>
            ) : (
              <FullscreenView
                tabs={maintenanceData.tabs}
                initialIndex={maintenanceData.initialIndex}
                sessions={maintenanceSessions}
                onExit={() => navigateTo(null)}
                onEmpty={() => navigateTo(null, 'maintenance')}
                onKillSession={killSessionEverywhere}
                onRenameSession={renameSessionEverywhere}
                onActiveSessionChange={setFocusSessionName}
                getSessionEvents={getSessionEvents}
                getSessionActivity={getSessionActivity}
              />
            )
          ) : currentView === 'setup' ? (
            <Setup onComplete={() => navigateTo(null)} />
          ) : currentView === 'settings' ? (
            <Settings pushState={pushState} onPushSubscribe={pushSubscribe} onPushUnsubscribe={pushUnsubscribe} onLogout={onLogout} />
          ) : selectedSession ? (
            <div ref={terminalContainerRef} className="flex-1 flex flex-col overflow-hidden">
              <Terminal
                sessionName={parseSessionKey(selectedSession).name}
                hostId={parseSessionKey(selectedSession).host || undefined}
                fullscreen={terminalFullscreen}
                onToggleFullscreen={toggleFullscreen}
              />
            </div>
          ) : (
            <Overview
              sessions={visibleSessions}
              hosts={hosts}
              onSessionSelect={handleSessionSelect}
              getSessionEvents={getSessionEvents}
              getSessionActivity={getSessionActivity}
              pendingAlerts={visibleToolEvents.filter(e => e.status === 'waiting' || e.status === 'error')}
              onJumpToSession={jumpToSession}
              onDismissAlert={dismissEvent}
            />
          )}
        </div>
        <HermesCopilotPanel
          open={hermesOpen}
          currentSessionName={hermesSessionName}
          sessions={visibleSessions}
          onClose={() => setHermesOpen(false)}
        />
      </div>
      {/* StatusBar - full width */}
      <StatusBar
        sessionCount={visibleSessions.length}
        connected={connected}
        activeSession={selectedSession ? visibleSessions.find(s => sessionKey(s) === selectedSession) ?? null : null}
        waitingCount={visibleToolEvents.filter(e => e.status === 'waiting').length}
        pushState={pushState}
        version={serverVersion}
        updateAvailable={updateAvailable}
        hosts={hosts}
        agentCount={visibleToolEvents.filter(e => e.auto_detected || e.status === 'waiting' || e.status === 'error').length}
        onHelp={() => setHelpOpen(true)}
      />
    </div>
  )
}

export default function App() {
  const prefsProvider = usePreferencesProvider()
  const { loading, authRequired, needsSetup, authenticated, error: authError, setup, login, logout } = useAuth()
  const [showTrust, setShowTrust] = useState(() => window.location.pathname === '/trust')
  const [showOnboarding, setShowOnboarding] = useState(false)

  // Re-fetch preferences after login (initial fetch may have gotten 401)
  useEffect(() => {
    if (authenticated) {
      prefsProvider.refetch()
    }
  }, [authenticated]) // eslint-disable-line react-hooks/exhaustive-deps

  // Apply last-used theme immediately (before auth) so login page is themed
  useEffect(() => {
    try {
      const cached = localStorage.getItem('guppi:theme')
      const cachedCustom = localStorage.getItem('guppi:custom-theme')
      if (cached) {
        applyTheme(cached, cachedCustom ? JSON.parse(cachedCustom) : undefined)
      }
    } catch {}
  }, [])

  // Apply theme when preferences load or theme/customizations change, and cache for login page
  useEffect(() => {
    if (prefsProvider.loaded) {
      applyTheme(prefsProvider.prefs.theme, prefsProvider.prefs.custom_theme)
      try {
        localStorage.setItem('guppi:theme', prefsProvider.prefs.theme)
        localStorage.setItem('guppi:custom-theme', JSON.stringify(prefsProvider.prefs.custom_theme || {}))
      } catch {}
    }
  }, [prefsProvider.loaded, prefsProvider.prefs.theme, prefsProvider.prefs.custom_theme])

  if (loading) {
    return <div className="flex items-center justify-center h-dvh w-screen bg-background" />
  }

  if (showTrust || window.location.pathname === '/trust') {
    return <TrustCertificate onBack={() => { setShowTrust(false); window.history.pushState(null, '', '/') }} />
  }

  if (authRequired && needsSetup) {
    const handleSetup = async (password: string) => {
      const ok = await setup(password)
      if (ok) setShowOnboarding(true)
      return ok
    }
    return <Login mode="setup" error={authError} onSubmit={handleSetup} onTrustCert={() => { setShowTrust(true); window.history.pushState(null, '', '/trust') }} />
  }

  if (authRequired && !authenticated) {
    return <Login mode="login" error={authError} onSubmit={login} onTrustCert={() => { setShowTrust(true); window.history.pushState(null, '', '/trust') }} />
  }

  if (authenticated && showOnboarding) {
    return (
      <PreferencesContext.Provider value={prefsProvider}>
        <Setup fullPage onComplete={() => {
          setShowOnboarding(false)
          try { localStorage.setItem('guppi:setup-seen', 'true') } catch {}
        }} />
      </PreferencesContext.Provider>
    )
  }

  return (
    <PreferencesContext.Provider value={prefsProvider}>
      <AppInner onLogout={authRequired ? logout : undefined} />
    </PreferencesContext.Provider>
  )
}
