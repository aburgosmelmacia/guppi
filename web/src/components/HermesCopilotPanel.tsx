import { useEffect, useMemo, useState } from 'react'
import { type Session } from '../hooks/useSessions'

type HermesMode = 'manual' | 'assisted' | 'automatic'
type RunnerStatus = 'idle' | 'planning' | 'running' | 'waiting' | 'paused' | 'blocked' | 'completed' | 'failed'

interface HermesSessionState {
  mode: HermesMode
  runnerStatus: RunnerStatus
  currentPlan: string[]
  lastAction: string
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
  const session = sessions.find(s => s.name === currentSessionName)
  const state = currentSessionName ? (allState[currentSessionName] || defaultState()) : defaultState()

  useEffect(() => { saveState(allState) }, [allState])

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

      <div className="flex-1 min-h-0 overflow-auto p-3">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-2">Chat / decisiones</div>
        <div className="rounded border border-border bg-background/40 p-3 text-xs text-muted-foreground leading-relaxed">
          Próximo paso de implementación: conectar este panel con un endpoint de planning para que Hermes lea la sesión visible y proponga objetivo, plan, riesgos y preguntas.
        </div>
      </div>
    </aside>
  )
}
