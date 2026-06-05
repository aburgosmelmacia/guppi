import { useEffect, useMemo, useState } from 'react'
import { type Session } from '../hooks/useSessions'

type HermesMode = 'manual' | 'assisted' | 'automatic'
type RunnerStatus = 'idle' | 'planning' | 'running' | 'waiting' | 'paused' | 'blocked' | 'completed' | 'failed'

interface HermesSessionState {
  mode: HermesMode
  runnerStatus: RunnerStatus
  currentPlan: string[]
  lastAction: string
  hermesSession?: string
  updatedAt: string
}

interface HermesCopilotPanelProps {
  open: boolean
  currentSessionName: string
  sessions: Session[]
  onClose: () => void
}

const STORAGE_KEY = 'guppi:hermes-copilot-state'

function loadState(): Record<string, HermesSessionState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch { return {} }
}

function saveState(state: Record<string, HermesSessionState>) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)) } catch {}
}

function defaultState(): HermesSessionState {
  return {
    mode: 'manual',
    runnerStatus: 'idle',
    currentPlan: [],
    lastAction: '',
    updatedAt: new Date().toISOString(),
  }
}

function statusLabel(status: RunnerStatus): string {
  switch (status) {
    case 'idle': return 'Idle'
    case 'planning': return 'Planning'
    case 'running': return 'Running'
    case 'waiting': return 'Waiting approval'
    case 'paused': return 'Paused'
    case 'blocked': return 'Blocked'
    case 'completed': return 'Completed'
    case 'failed': return 'Failed'
  }
}

function modeDescription(mode: HermesMode): string {
  switch (mode) {
    case 'manual': return 'Hermes solo analiza y propone. No ejecuta.'
    case 'assisted': return 'Hermes puede ejecutar pasos seguros con confirmación.'
    case 'automatic': return 'Hermes intentará avanzar autónomamente con límites conservadores.'
  }
}

export function HermesCopilotPanel({ open, currentSessionName, sessions, onClose }: HermesCopilotPanelProps) {
  const [allState, setAllState] = useState<Record<string, HermesSessionState>>(() => loadState())
  const [starting, setStarting] = useState(false)
  const [chatText, setChatText] = useState('')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const session = sessions.find(s => s.name === currentSessionName)
  const state = currentSessionName ? (allState[currentSessionName] || defaultState()) : defaultState()

  useEffect(() => { saveState(allState) }, [allState])

  useEffect(() => {
    if (!open || !state.hermesSession) return
    let cancelled = false
    const refresh = async () => {
      try {
        const res = await fetch(`/api/session/capture?name=${encodeURIComponent(state.hermesSession || '')}&lines=200`)
        if (!res.ok) return
        const data = await res.json()
        if (!cancelled) setChatText(data.content || '')
      } catch {}
    }
    refresh()
    const id = window.setInterval(refresh, 2000)
    return () => { cancelled = true; window.clearInterval(id) }
  }, [open, state.hermesSession])

  const title = useMemo(() => {
    if (!currentSessionName) return 'Sin sesión activa'
    try {
      const taskTitle = localStorage.getItem('guppi:notion-title:' + currentSessionName) || ''
      return taskTitle ? `${currentSessionName} — ${taskTitle}` : currentSessionName
    } catch { return currentSessionName }
  }, [currentSessionName])

  if (!open) return null

  const updateSessionState = (patch: Partial<HermesSessionState>) => {
    if (!currentSessionName) return
    setAllState(prev => ({
      ...prev,
      [currentSessionName]: {
        ...(prev[currentSessionName] || defaultState()),
        ...patch,
        updatedAt: new Date().toISOString(),
      },
    }))
  }

  const startHermesPlanning = async () => {
    if (!currentSessionName || starting) return
    setStarting(true)
    updateSessionState({ runnerStatus: 'planning', lastAction: 'Arrancando Hermes en sesión oculta para generar plan…' })
    try {
      const res = await fetch('/api/hermes/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: currentSessionName, mode: state.mode }),
      })
      if (!res.ok) throw new Error(await res.text())
      const data = await res.json()
      updateSessionState({
        runnerStatus: 'running',
        hermesSession: data.session,
        lastAction: data.already_running
          ? `Hermes ya estaba corriendo en ${data.session}`
          : `Hermes arrancado en sesión oculta ${data.session}`,
      })
    } catch (e: any) {
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error arrancando Hermes' })
    } finally {
      setStarting(false)
    }
  }

  const sendMessage = async () => {
    if (!state.hermesSession || !message.trim() || sending) return
    const text = message.trim()
    setMessage('')
    setSending(true)
    updateSessionState({ runnerStatus: 'running', lastAction: 'Mensaje enviado a Hermes…' })
    try {
      const res = await fetch('/api/hermes/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: state.hermesSession, message: text }),
      })
      if (!res.ok) throw new Error(await res.text())
    } catch (e: any) {
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error enviando mensaje' })
    } finally {
      setSending(false)
    }
  }

  return (
    <aside className="w-[360px] max-w-[42vw] border-l border-border bg-card flex flex-col shrink-0 font-mono text-sm">
      <div className="h-12 px-3 border-b border-border flex items-center gap-2 shrink-0">
        <div className="flex-1 min-w-0">
          <div className="text-foreground font-semibold truncate">Hermes Copilot</div>
          <div className="text-[10px] text-muted-foreground truncate">Melmacia Dev profile</div>
        </div>
        <button onClick={onClose} title="Cerrar Hermes" className="px-2 py-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground">×</button>
      </div>

      <div className="p-3 border-b border-border">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">Contexto</div>
        <div className="text-foreground font-semibold leading-snug break-words">{title}</div>
        {session && (
          <div className="mt-2 flex gap-2 text-[11px] text-muted-foreground flex-wrap">
            <span>{session.windows?.length || 0} ventanas</span>
            <span>•</span>
            <span>{session.attached ? 'attached' : 'detached'}</span>
          </div>
        )}
        {!currentSessionName && (
          <div className="mt-2 text-xs text-muted-foreground">Abre una sesión en Focus para que Hermes pueda tomar contexto.</div>
        )}
      </div>

      <div className="p-3 border-b border-border">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-2">Modo</div>
        <div className="grid grid-cols-3 gap-1">
          {(['manual', 'assisted', 'automatic'] as HermesMode[]).map(mode => (
            <button key={mode}
              disabled={!currentSessionName}
              onClick={() => updateSessionState({ mode })}
              className={`text-[11px] rounded border px-2 py-1 transition-colors disabled:opacity-40 ${state.mode === mode ? 'bg-primary/15 border-primary text-primary' : 'border-border text-muted-foreground hover:bg-accent'}`}>
              {mode === 'manual' ? 'Manual' : mode === 'assisted' ? 'Asistido' : 'Auto'}
            </button>
          ))}
        </div>
        <div className="mt-2 text-[11px] text-muted-foreground leading-relaxed">{modeDescription(state.mode)}</div>
      </div>

      <div className="p-3 border-b border-border">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-2">Estado</div>
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-muted-foreground" />
          <span className="text-foreground">{statusLabel(state.runnerStatus)}</span>
        </div>
        <div className="mt-2 text-[11px] text-muted-foreground">
          {state.lastAction || 'Hermes todavía no se ha iniciado para esta sesión.'}
        </div>
      </div>

      <div className="p-3 border-b border-border">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-2">Controles</div>
        <div className="grid grid-cols-2 gap-2">
          <button disabled={!currentSessionName || starting} onClick={startHermesPlanning}
            className="text-xs rounded border border-border px-2 py-1 text-foreground hover:bg-accent disabled:text-muted-foreground disabled:opacity-50">
            {starting ? 'Arrancando…' : 'Pedir plan'}
          </button>
          <button disabled className="text-xs rounded border border-border px-2 py-1 text-muted-foreground opacity-50">Tomar relevo</button>
          <button disabled className="text-xs rounded border border-border px-2 py-1 text-muted-foreground opacity-50">Pausar</button>
          <button disabled className="text-xs rounded border border-border px-2 py-1 text-muted-foreground opacity-50">Parar</button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col p-3 gap-2">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Chat Hermes</div>
        <pre className="flex-1 min-h-0 overflow-auto rounded border border-border bg-background/60 p-3 text-xs text-foreground whitespace-pre-wrap break-words leading-relaxed">
          {chatText || (state.hermesSession ? 'Esperando salida de Hermes…' : 'Pulsa “Pedir plan” para arrancar Hermes y abrir el chat.')}
        </pre>
        <div className="flex gap-2 shrink-0">
          <textarea
            value={message}
            disabled={!state.hermesSession || sending}
            onChange={e => setMessage(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendMessage()
              }
            }}
            placeholder={state.hermesSession ? 'Escribe a Hermes…' : 'Arranca Hermes primero'}
            className="flex-1 h-16 resize-none rounded border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary disabled:opacity-50"
          />
          <button
            disabled={!state.hermesSession || !message.trim() || sending}
            onClick={sendMessage}
            className="self-end rounded border border-border px-3 py-2 text-xs text-foreground hover:bg-accent disabled:text-muted-foreground disabled:opacity-50">
            {sending ? '…' : 'Enviar'}
          </button>
        </div>
      </div>
    </aside>
  )
}
