import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { type Session } from '../hooks/useSessions'

type HermesMode = 'manual' | 'assisted' | 'automatic'
type RunnerStatus = 'idle' | 'thinking' | 'running' | 'waiting' | 'paused' | 'blocked' | 'completed' | 'failed'
type ChatRole = 'user' | 'assistant' | 'system'

interface HermesMessage {
  role: ChatRole
  text: string
  at: string
}

interface HermesSessionState {
  mode: HermesMode
  runnerStatus: RunnerStatus
  messages: HermesMessage[]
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
    messages: [],
    lastAction: '',
    updatedAt: new Date().toISOString(),
  }
}

function statusLabel(status: RunnerStatus): string {
  switch (status) {
    case 'idle': return 'Idle'
    case 'thinking': return 'Pensando'
    case 'running': return 'En control'
    case 'waiting': return 'Esperando aprobación'
    case 'paused': return 'Pausado'
    case 'blocked': return 'Bloqueado'
    case 'completed': return 'Completado'
    case 'failed': return 'Error'
  }
}

function modeDescription(mode: HermesMode): string {
  switch (mode) {
    case 'manual': return 'Hermes analiza y propone antes de actuar.'
    case 'assisted': return 'Hermes puede preparar acciones seguras y pedir confirmación.'
    case 'automatic': return 'Hermes intentará avanzar con límites conservadores.'
  }
}

function transcript(messages: HermesMessage[]): string {
  return messages.slice(-10).map(m => `${m.role}: ${m.text}`).join('\n\n')
}

function extractInjectBlock(text: string): string | null {
  const m = text.match(/GUPPI_INJECT_BEGIN\s*\n([\s\S]*?)\n?GUPPI_INJECT_END/i) || text.match(/```guppi-inject\s*\n([\s\S]*?)```/i)
  return m ? m[1].trimEnd() : null
}

export function HermesCopilotPanel({ open, currentSessionName, sessions, onClose }: HermesCopilotPanelProps) {
  const [allState, setAllState] = useState<Record<string, HermesSessionState>>(() => loadState())
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const session = sessions.find(s => s.name === currentSessionName)
  const rawState = currentSessionName ? (allState[currentSessionName] || defaultState()) : defaultState()
  const state: HermesSessionState = { ...defaultState(), ...rawState, messages: Array.isArray(rawState.messages) ? rawState.messages : [] }

  const scrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [state.messages.length])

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

  const appendMessage = (msg: HermesMessage) => {
    if (!currentSessionName) return
    setAllState(prev => {
      const cur = prev[currentSessionName] || defaultState()
      return {
        ...prev,
        [currentSessionName]: {
          ...cur,
          messages: [...(cur.messages || []), msg],
          updatedAt: new Date().toISOString(),
        },
      }
    })
  }

  const takeControl = async () => {
    if (!currentSessionName || busy) return
    setBusy(true)
    const userMsg: HermesMessage = { role: 'user', text: 'Toma el control de esta sesión.', at: new Date().toISOString() }
    appendMessage(userMsg)
    updateSessionState({ runnerStatus: 'thinking', lastAction: 'Hermes está tomando contexto…' })
    try {
      const res = await fetch('/api/hermes/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: currentSessionName, mode: state.mode }),
      })
      if (!res.ok) throw new Error(await res.text())
      const data = await res.json()
      appendMessage({ role: 'assistant', text: data.message || data.error || 'Sin respuesta', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: data.ok === false ? 'failed' : 'running', lastAction: data.ok === false ? (data.error || 'Hermes falló') : 'Hermes ha tomado control conversacional.' })
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error contactando con Hermes', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error contactando con Hermes' })
    } finally {
      setBusy(false)
    }
  }

  const injectIntoSession = async (text: string) => {
    if (!currentSessionName || !text || busy) return
    setBusy(true)
    appendMessage({ role: 'system', text: 'Inyectando en la sesión visible…', at: new Date().toISOString() })
    try {
      const res = await fetch('/api/hermes/inject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: currentSessionName, text }),
      })
      if (!res.ok) throw new Error(await res.text())
      appendMessage({ role: 'system', text: 'Texto inyectado en la sesión tmux visible.', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'running', lastAction: 'Acción inyectada en la sesión visible.' })
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error inyectando texto', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error inyectando texto' })
    } finally {
      setBusy(false)
    }
  }

  const approveRequest = (assistantText: string) => {
    setMessage(`Autorizo esta acción. Continúa, pero cualquier comando, edición o cambio debe devolverse entre GUPPI_INJECT_BEGIN y GUPPI_INJECT_END para que GUPPI lo inyecte en mi sesión visible.\n\nSolicitud autorizada:\n${assistantText}`)
  }

  const sendMessage = async () => {
    if (!currentSessionName || !message.trim() || busy) return
    const text = message.trim()
    setMessage('')
    setBusy(true)
    const nextMessages = [...(state.messages || []), { role: 'user' as const, text, at: new Date().toISOString() }]
    appendMessage(nextMessages[nextMessages.length - 1])
    updateSessionState({ runnerStatus: 'thinking', lastAction: 'Hermes está respondiendo…' })
    try {
      const res = await fetch('/api/hermes/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: currentSessionName, mode: state.mode, message: text, transcript: transcript(nextMessages) }),
      })
      if (!res.ok) throw new Error(await res.text())
      const data = await res.json()
      appendMessage({ role: 'assistant', text: data.message || data.error || 'Sin respuesta', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: data.ok === false ? 'failed' : 'running', lastAction: data.ok === false ? (data.error || 'Hermes falló') : 'Respuesta recibida.' })
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error enviando mensaje', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error enviando mensaje' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="w-[420px] max-w-[46vw] border-l border-border bg-card flex flex-col shrink-0 font-mono text-sm">
      <div className="h-12 px-3 border-b border-border flex items-center gap-2 shrink-0">
        <div className="flex-1 min-w-0">
          <div className="text-foreground font-semibold truncate">Hermes Copilot</div>
          <div className="text-[10px] text-muted-foreground truncate">Melmacia Dev · headless control</div>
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
              disabled={!currentSessionName || busy}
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
          <span className={`w-2 h-2 rounded-full ${busy ? 'bg-yellow-500' : state.runnerStatus === 'failed' ? 'bg-red-500' : state.runnerStatus === 'running' ? 'bg-green-500' : 'bg-muted-foreground'}`} />
          <span className="text-foreground">{statusLabel(state.runnerStatus)}</span>
        </div>
        <div className="mt-2 text-[11px] text-muted-foreground">
          {state.lastAction || 'Hermes todavía no ha tomado control de esta sesión.'}
        </div>
      </div>

      <div className="p-3 border-b border-border">
        <button disabled={!currentSessionName || busy} onClick={takeControl}
          className="w-full text-sm rounded border border-primary bg-primary/10 px-3 py-2 text-primary hover:bg-primary/15 disabled:text-muted-foreground disabled:border-border disabled:bg-transparent disabled:opacity-50">
          {busy ? 'Hermes está pensando…' : 'Toma el control'}
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col p-3 gap-2">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Chat Hermes</div>
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto rounded border border-border bg-background/60 p-3 space-y-3 text-xs">
          {state.messages.length === 0 ? (
            <div className="text-muted-foreground leading-relaxed">Pulsa "Toma el control" para que Hermes lea la sesión actual y empiece a dirigir el siguiente paso.</div>
          ) : state.messages.map((m, i) => (
            <div key={`${m.at || i}-${i}`} className={`${m.role === 'user' ? 'ml-6' : m.role === 'assistant' ? 'mr-6' : ''}`}>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">{m.role === 'user' ? 'Tú' : m.role === 'assistant' ? 'Hermes' : 'Sistema'}</div>
              <div className={`rounded border p-2 break-words leading-relaxed prose prose-sm max-w-none dark:prose-invert ${m.role === 'user' ? 'border-primary/40 bg-primary/10 text-foreground' : m.role === 'assistant' ? 'border-border bg-card text-foreground' : 'border-red-500/40 bg-red-500/10 text-foreground'}`}>
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    code({ className, children, ...props }) {
                      const match = /language-(\w+)/.exec(className || '')
                      const code = String(children).replace(/\n$/, '')
                      if (match) {
                        return (
                          <pre className="bg-background/80 border border-border rounded p-2 my-1 overflow-x-auto">
                            <code className={className}>{code}</code>
                          </pre>
                        )
                      }
                      return <code className="bg-background/80 border border-border rounded px-1" {...props}>{children}</code>
                    },
                    a({ href, children }) {
                      return <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">{children}</a>
                    }
                  }}
                >
                  {m.text}
                </Markdown>
              </div>
              {m.role === 'assistant' && extractInjectBlock(m.text) && (
                <button disabled={busy} onClick={() => injectIntoSession(extractInjectBlock(m.text)!)}
                  className="mt-2 rounded border border-primary bg-primary/10 px-2 py-1 text-[11px] text-primary hover:bg-primary/15 disabled:opacity-50">
                  Inyectar en sesión
                </button>
              )}
              {m.role === 'assistant' && !extractInjectBlock(m.text) && /aproba|autoriza|permiso|confirm/i.test(m.text) && (
                <button disabled={busy} onClick={() => approveRequest(m.text)}
                  className="mt-2 rounded border border-yellow-500/50 bg-yellow-500/10 px-2 py-1 text-[11px] text-yellow-700 hover:bg-yellow-500/15 disabled:opacity-50">
                  Aprobar y preparar respuesta
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="flex gap-2 shrink-0">
          <textarea
            value={message}
            disabled={!currentSessionName || busy}
            onChange={e => setMessage(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendMessage()
              }
            }}
            placeholder={currentSessionName ? 'Dile a Hermes qué hacer…' : 'Abre una sesión primero'}
            className="flex-1 h-16 resize-none rounded border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary disabled:opacity-50"
          />
          <button
            disabled={!currentSessionName || !message.trim() || busy}
            onClick={sendMessage}
            className="self-end rounded border border-border px-3 py-2 text-xs text-foreground hover:bg-accent disabled:text-muted-foreground disabled:opacity-50">
            Enviar
          </button>
        </div>
      </div>
    </aside>
  )
}
