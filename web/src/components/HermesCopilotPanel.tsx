import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { type Session } from '../hooks/useSessions'

type CopilotMode = 'manual' | 'assisted' | 'automatic'
type RunnerStatus = 'idle' | 'thinking' | 'running' | 'waiting' | 'paused' | 'blocked' | 'completed' | 'failed'
type ChatRole = 'user' | 'assistant' | 'system'
type CopilotPhase = 'idle' | 'capturing' | 'calling' | 'parsing' | 'injecting' | 'blocked'

interface PlanStep {
  index: number
  text: string
}

interface DetectedPlan {
  steps: PlanStep[]
  risks: string | null
  messageIndex: number
}

type PlanAction = 'pending' | 'approved' | 'modified' | 'rejected'

interface CopilotMessage {
  role: ChatRole
  text: string
  at: string
}

interface CopilotTraceEvent {
  at: string
  label: string
  detail?: string
}

interface CopilotSessionState {
  mode: CopilotMode
  runnerStatus: RunnerStatus
  messages: CopilotMessage[]
  lastAction: string
  activeObjective: string
  trace: CopilotTraceEvent[]
  updatedAt: string
}

interface HermesCopilotPanelProps {
  open: boolean
  currentSessionName: string
  sessions: Session[]
  onClose: () => void
  draft?: { id: number; text: string } | null
}

const STORAGE_KEY = 'guppi:hermes-copilot-state'

function loadState(): Record<string, CopilotSessionState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch { return {} }
}

function saveState(state: Record<string, CopilotSessionState>) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)) } catch {}
}

function defaultState(): CopilotSessionState {
  return { mode: 'manual', runnerStatus: 'idle', messages: [], lastAction: '', activeObjective: '', trace: [], updatedAt: new Date().toISOString() }
}

function statusLabel(status: RunnerStatus): string {
  switch (status) {
    case 'idle': return 'Idle'
    case 'thinking': return 'Pensando'
    case 'running': return 'Activo'
    case 'waiting': return 'Necesita atención'
    case 'paused': return 'Pausado'
    case 'blocked': return 'Bloqueado'
    case 'completed': return 'Completado'
    case 'failed': return 'Error'
  }
}

function modeDescription(mode: CopilotMode): string {
  switch (mode) {
    case 'manual': return 'Analiza y propone antes de actuar.'
    case 'assisted': return 'Prepara acciones seguras y pide confirmación.'
    case 'automatic': return 'Inyecta automáticamente acciones seguras en la sesión visible.'
  }
}

function transcript(messages: CopilotMessage[]): string {
  return messages.slice(-10).map(m => `${m.role}: ${m.text}`).join('\n\n')
}

function extractInjectBlock(text: string): { text: string; session: string | null } | null {
  const m = text.match(/GUPPI_INJECT_BEGIN\s*(\S*)\s*\n([\s\S]*?)\n?GUPPI_INJECT_END/i) || text.match(/```guppi-inject\s*(\S*)\s*\n([\s\S]*?)```/i)
  if (!m) return null
  const session = m[1]?.trim() || null
  return { text: m[2].trimEnd(), session }
}

function canAutoInject(text: string): boolean {
  if (text.length > 2500) return false
  if (/^\s*(diff --git|PATCH|@@\s|---\s|\+\+\+\s)/m.test(text)) return false
  if (/```/.test(text)) return false
  if ((text.match(/\n/g) || []).length > 20) return false
  return true
}

function isCredibleCompletion(text: string, objective = ''): boolean {
  const normalizedText = text.trim()
  const firstLine = normalizedText.split(/\r?\n/, 1)[0]?.trim() || ''
  if (!/^COMETIDO_TERMINADO\b/i.test(firstLine)) return false
  if (extractInjectBlock(normalizedText)) return false
  if (/\b(no|sigue|contin[uú]a|continuar|no\s+ha\s+terminado|apenas\s+est[aá]|no\s+est[aá]\s+(hecho|terminado|completado)|nunca\s+recibi[oó]|se\s+qued[oó]\s+esperando|dime\s+qu[eé]|no\s+hay\s+nada\s+que\s+continuar)\b/i.test(normalizedText)) return false
  if (/\b(queda|falta|pendiente|debe\s+|deber[ií]a|haz\s+commit|commitea|inyecto|voy\s+a\s+inyectar|pr[oó]ximo\s+paso)\b/i.test(normalizedText)) return false
  const hasBasicEvidence = /\b(checks?|verificaci[oó]n|build|tests?|working tree limpio|git status|commit|sin cambios pendientes|resumen)\b/i.test(normalizedText)
  if (!hasBasicEvidence) return false
  const webLike = /\b(web|frontend|ui|ux|diseñ|diseñ|panel|dashboard|css|html|responsive|visual|página|pagina)\b/i.test(`${objective}\n${normalizedText}`)
  if (!webLike) return true
  if (/\b(no\s+(se\s+)?pudo|no\s+fue\s+posible|sin\s+navegador|no\s+se\s+arranc[oó]|no\s+se\s+pudo\s+arrancar|validaci[oó]n\s+de\s+regresi[oó]n\s+a\s+nivel\s+c[oó]digo|plan\s+alternativo)\b/i.test(normalizedText)) return false
  const hasVisualEvidence = /\b(abr[ií]|abierto|acced[ií]|accedido|navegador|browser|como\s+usuario|playwright|screenshot|captura|viewport|responsive|tema\s+(claro|oscuro)|dark\s*mode|light\s*mode|e2e)\b/i.test(normalizedText)
  const hasTestEvidence = /\b(test|tests|unitari[oa]s?|e2e|playwright|cypress|vitest|jest|pytest|npm\s+(run\s+)?test|build)\b/i.test(normalizedText)
  return hasVisualEvidence && hasTestEvidence
}

function parsePlan(text: string): DetectedPlan | null {
  // Look for plan indicator: 📋 emoji or "Plan:" keyword
  const hasPlanEmoji = /📋/.test(text)
  const hasPlanKeyword = /(?:^|\n)\s*(?:\*\*)?Plan(?:\*\*)?:/i.test(text)

  if (!hasPlanEmoji && !hasPlanKeyword) return null

  // Extract steps — look for numbered items (1. step text)
  const steps: PlanStep[] = []
  const lines = text.split('\n')

  for (const line of lines) {
    const stepMatch = line.match(/^\s*(\d+)\.\s+(.+)$/)
    if (stepMatch) {
      steps.push({ index: parseInt(stepMatch[1]), text: stepMatch[2].trim() })
    }
  }

  if (steps.length === 0) return null

  // Extract risks — look for ⚠️ or "Riesgo"/"Nota"/"Warning" patterns
  let risks: string | null = null
  const risksPatterns = [
    /⚠️\s*([\s\S]*?)(?=\n\n|¿Procedo|$)/i,
    /(?:Riesg[oa]s?|Notas?|Advertencia|Warning):\s*([\s\S]*?)(?=\n\n|¿Procedo|$)/i,
  ]
  for (const pattern of risksPatterns) {
    const match = text.match(pattern)
    if (match && match[1].trim()) {
      risks = match[1].trim()
      break
    }
  }

  // Find which message index this plan is in (passed externally via caller)
  return { steps, risks, messageIndex: -1 }
}

export function HermesCopilotPanel({ open, currentSessionName, sessions, onClose, draft }: HermesCopilotPanelProps) {
  const [allState, setAllState] = useState<Record<string, CopilotSessionState>>(() => loadState())
  const [managedSessions, setManagedSessions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('guppi:copilot-sessions:' + currentSessionName) || '[]') } catch { return [] }
  })
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false)
  const [sessionPickerSearch, setSessionPickerSearch] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<CopilotPhase>('idle')
  const [busySince, setBusySince] = useState<number | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [currentPlan, setCurrentPlan] = useState<DetectedPlan | null>(null)
  const [planStatus, setPlanStatus] = useState<PlanAction | null>(null)
  const [modifyText, setModifyText] = useState('')
  const [showModifyInput, setShowModifyInput] = useState(false)
  const [planMessageIndex, setPlanMessageIndex] = useState<number>(-1)
  const session = sessions.find(s => s.name === currentSessionName)
  const rawState = currentSessionName ? (allState[currentSessionName] || defaultState()) : defaultState()
  const state: CopilotSessionState = {
    ...defaultState(),
    ...rawState,
    messages: Array.isArray(rawState.messages) ? rawState.messages : [],
    trace: Array.isArray(rawState.trace) ? rawState.trace : [],
  }
  const scrollRef = useRef<HTMLDivElement>(null)
  const followUpTimerRef = useRef<number | null>(null)
  const latestStateRef = useRef<CopilotSessionState>(state)
  const latestSessionNameRef = useRef(currentSessionName)
  const busyRef = useRef(busy)
  latestStateRef.current = state
  latestSessionNameRef.current = currentSessionName
  busyRef.current = busy

  useEffect(() => { saveState(allState) }, [allState])
  useEffect(() => {
    try { localStorage.setItem('guppi:copilot-sessions:' + currentSessionName, JSON.stringify(managedSessions)) } catch {}
  }, [managedSessions, currentSessionName])
  useEffect(() => {
    if (!busySince) { setElapsedMs(0); return }
    const tick = () => setElapsedMs(Date.now() - busySince)
    tick()
    const id = window.setInterval(tick, 250)
    return () => window.clearInterval(id)
  }, [busySince])
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [state.messages.length])

  // Detect plan from latest assistant messages
  useEffect(() => {
    if (!state.messages.length) {
      setCurrentPlan(null)
      setPlanStatus(null)
      setPlanMessageIndex(-1)
      return
    }

    // Search backwards for the most recent assistant message containing a plan
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i]
      if (m.role !== 'assistant') continue
      const plan = parsePlan(m.text)
      if (plan) {
        // Only update if this is a new plan (different message than current)
        if (i !== planMessageIndex) {
          setCurrentPlan({ ...plan, messageIndex: i })
          setPlanStatus('pending')
          setPlanMessageIndex(i)
          setModifyText('')
          setShowModifyInput(false)
        }
        return
      }
    }

    // No plan found in any assistant message
    if (planMessageIndex !== -1) {
      setCurrentPlan(null)
      setPlanStatus(null)
      setPlanMessageIndex(-1)
    }
  }, [state.messages, planMessageIndex])
  useEffect(() => {
    if (!open || !draft?.text) return
    setMessage(prev => prev.trim() ? prev : draft.text)
  }, [open, draft?.id, draft?.text])
  useEffect(() => {
    return () => {
      if (followUpTimerRef.current) window.clearTimeout(followUpTimerRef.current)
    }
  }, [])

  const title = useMemo(() => {
    if (!currentSessionName) return 'Sin sesión activa'
    try {
      const taskTitle = localStorage.getItem('guppi:notion-title:' + currentSessionName) || ''
      return taskTitle ? `${currentSessionName} — ${taskTitle}` : currentSessionName
    } catch { return currentSessionName }
  }, [currentSessionName])

  if (!open) return null

  const phaseLabelFor = (value: CopilotPhase) => {
    switch (value) {
      case 'capturing': return 'Contexto'
      case 'calling': return 'LLM'
      case 'parsing': return 'Respuesta'
      case 'injecting': return 'Inyección'
      case 'blocked': return 'Bloqueado'
      default: return 'Listo'
    }
  }

  const phaseLabel = () => {
    switch (phase) {
      case 'capturing': return 'Leyendo contexto de la sesión visible'
      case 'calling': return 'Consultando Copilot con DeepSeek v4 Flash'
      case 'parsing': return 'Procesando respuesta y buscando acción inyectable'
      case 'injecting': return 'Inyectando acción en la tmux visible'
      case 'blocked': return 'Esperando revisión manual'
      default: return 'Listo'
    }
  }

  const startBusy = (nextPhase: CopilotPhase, lastAction?: string) => {
    busyRef.current = true
    setBusy(true)
    setPhase(nextPhase)
    setBusySince(Date.now())
    if (lastAction) {
      appendTrace(phaseLabelFor(nextPhase), lastAction)
      updateSessionState({ runnerStatus: 'thinking', lastAction })
    }
  }

  const stopBusy = () => {
    busyRef.current = false
    setBusy(false)
    setPhase('idle')
    setBusySince(null)
  }

  const updateSessionState = (patch: Partial<CopilotSessionState>) => {
    if (!currentSessionName) return
    const base = latestStateRef.current || defaultState()
    latestStateRef.current = { ...base, ...patch, updatedAt: new Date().toISOString() }
    setAllState(prev => ({
      ...prev,
      [currentSessionName]: { ...(prev[currentSessionName] || defaultState()), ...patch, updatedAt: new Date().toISOString() },
    }))
  }

  const formatTime = (iso: string) => {
    try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch { return '' }
  }

  const appendTrace = (label: string, detail?: string) => {
    if (!currentSessionName) return
    setAllState(prev => {
      const cur = prev[currentSessionName] || defaultState()
      const trace = [...(cur.trace || []), { at: new Date().toISOString(), label, detail }].slice(-30)
      return { ...prev, [currentSessionName]: { ...cur, trace, updatedAt: new Date().toISOString() } }
    })
  }

  const appendMessage = (msg: CopilotMessage) => {
    if (!currentSessionName) return
    setAllState(prev => {
      const cur = prev[currentSessionName] || defaultState()
      return { ...prev, [currentSessionName]: { ...cur, messages: [...(cur.messages || []), msg], updatedAt: new Date().toISOString() } }
    })
  }

  const scheduleFollowUp = (delayMs = 18000) => {
    if (followUpTimerRef.current) window.clearTimeout(followUpTimerRef.current)
    const latest = latestStateRef.current
    if (latest.mode !== 'automatic' || !latestSessionNameRef.current || !latest.activeObjective) return
    followUpTimerRef.current = window.setTimeout(() => {
      followUpTimerRef.current = null
      requestFollowUp()
    }, delayMs)
  }

  async function requestFollowUp() {
    const latest = latestStateRef.current
    const session = latestSessionNameRef.current
    if (!session || busyRef.current || latest.mode !== 'automatic' || !latest.activeObjective) return
    const objective = latest.activeObjective
    startBusy('capturing', 'Copilot está revisando si debe continuar…')
    try {
      setPhase('calling')
      updateSessionState({ runnerStatus: 'thinking', lastAction: 'Revisando progreso de la sesión visible…' })
      const res = await fetch('/api/hermes/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session,
          mode: latest.mode,
          message: `Seguimiento automático del cometido activo: ${objective}\n\nHaz primero una reflexión crítica interna sobre si el resultado está bien hecho: objetivo cumplido, evidencias visibles, checks/pruebas, commits si proceden, y ausencia de acciones pendientes.\n\nSi el cometido ya terminó de verdad, empieza la respuesta con una línea que contenga solo COMETIDO_TERMINADO y después resume evidencias concretas. No incluyas GUPPI_INJECT si marcas terminado.\n\nSi falta cualquier acción (por ejemplo commitear, corregir, verificar, revisar algo, limpiar working tree), NO escribas COMETIDO_TERMINADO en ninguna parte. Si requiere atención del usuario, pregunta claramente. Si debe continuar, devuelve un único bloque GUPPI_INJECT con la siguiente instrucción corta para la sesión visible.`,
          transcript: transcript(latest.messages),
        }),
      })
      if (!res.ok) throw new Error(await res.text())
      await handleAssistantResponse(await res.json(), true)
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error en seguimiento automático', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error en seguimiento automático' })
    } finally { stopBusy() }
  }

  const injectIntoSession = async (text: string, targetSession?: string, auto = false) => {
    const sess = targetSession || currentSessionName
    if (!sess || !text || (busy && !auto)) return
    startBusy('injecting', auto ? 'Auto-inyectando en la sesión visible…' : 'Inyectando en la sesión visible…')
    appendMessage({ role: 'system', text: auto ? 'Auto: inyectando en la sesión visible…' : 'Inyectando en la sesión visible…', at: new Date().toISOString() })
    try {
      const res = await fetch('/api/hermes/inject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: sess, text, enter: true }),
      })
      if (!res.ok) throw new Error(await res.text())
      appendMessage({ role: 'system', text: 'Texto inyectado y enviado en la sesión tmux visible. Copilot seguirá vigilando el resultado.', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'running', lastAction: 'Acción inyectada; seguimiento automático activo.' })
      if (auto) scheduleFollowUp()
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error inyectando texto', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error inyectando texto' })
    } finally {
      stopBusy()
    }
  }

  const handleAssistantResponse = async (data: any, fromFollowUp = false) => {
    setPhase('parsing')
    appendTrace('Respuesta', `${data.session_id ? `session_id ${data.session_id} · ` : ''}${data.duration_ms ? `${(data.duration_ms / 1000).toFixed(1)}s · ` : ''}${data.output_len ? `${data.output_len} chars` : 'recibida'}`)
    const text = data.message || data.error || 'Sin respuesta'
    appendMessage({ role: 'assistant', text, at: new Date().toISOString() })
    const done = isCredibleCompletion(text, latestStateRef.current.activeObjective)
    const latest = latestStateRef.current
    updateSessionState({
      runnerStatus: data.ok === false ? 'failed' : done ? 'completed' : 'running',
      lastAction: data.ok === false ? (data.error || 'Copilot falló') : done ? 'Cometido terminado.' : (fromFollowUp ? 'Seguimiento revisado.' : 'Respuesta recibida.'),
      activeObjective: done ? '' : latest.activeObjective,
    })
    if (done) {
      if (followUpTimerRef.current) {
        window.clearTimeout(followUpTimerRef.current)
        followUpTimerRef.current = null
      }
      return
    }
    const inject = extractInjectBlock(text)
    if (latest.mode === 'automatic' && data.ok !== false && inject) {
      if (canAutoInject(inject.text)) {
        appendTrace('Auto', `Bloque inyectable detectado (${inject.text.length} chars)`)
        await injectIntoSession(inject.text, inject.session || undefined, true)
      } else {
        setPhase('blocked')
        appendTrace('Bloqueado', `Auto-inyección rechazada (${inject.text.length} chars)`)
        appendMessage({ role: 'system', text: 'Auto-inyección bloqueada: Copilot intentó inyectar un bloque demasiado largo o con pinta de patch/código. Revísalo manualmente.', at: new Date().toISOString() })
        updateSessionState({ runnerStatus: 'waiting', lastAction: 'Auto-inyección bloqueada para revisión.' })
      }
    } else if (latest.mode === 'automatic' && fromFollowUp && data.ok !== false) {
      const needsAttention = /(necesito|requiere|requiero|pido|pedir)\s+(tu\s+)?(aprobaci[oó]n|autorizaci[oó]n|permiso)|¿?autorizas\??|no\s+puedo\s+continuar|bloquead[oa]|necesita\s+atenci[oó]n|pregunta\s+al\s+usuario|dime\s+qu[eé]/i.test(text)
      if (needsAttention) {
        updateSessionState({ runnerStatus: 'waiting', lastAction: 'Copilot necesita atención del usuario.' })
      } else {
        updateSessionState({ runnerStatus: 'running', lastAction: 'El agente visible sigue trabajando; próxima revisión automática programada.' })
        scheduleFollowUp(45000)
      }
    }
  }

  const takeControl = async () => {
    if (!currentSessionName || busy) return
    startBusy('capturing', 'Copilot está leyendo el contexto de la sesión visible…')
    appendMessage({ role: 'user', text: 'Toma el control de esta sesión.', at: new Date().toISOString() })
    try {
      setPhase('calling')
      updateSessionState({ runnerStatus: 'thinking', lastAction: 'Consultando Copilot con contexto de la sesión…' })
      const res = await fetch('/api/hermes/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: currentSessionName, sessions: managedSessions.length > 0 ? managedSessions : undefined, mode: state.mode }),
      })
      if (!res.ok) throw new Error(await res.text())
      await handleAssistantResponse(await res.json())
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error contactando con Copilot', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error contactando con Copilot' })
    } finally { stopBusy() }
  }

  const approveRequest = (assistantText: string) => {
    setMessage(`Autorizo esta acción. Continúa, pero cualquier comando, edición o cambio debe devolverse entre GUPPI_INJECT_BEGIN y GUPPI_INJECT_END para que GUPPI lo inyecte en mi sesión visible.\n\nSolicitud autorizada:\n${assistantText}`)
  }

  const clearChat = () => {
    updateSessionState({ messages: [], trace: [], runnerStatus: 'idle', lastAction: 'Chat limpiado.' })
    setMessage('')
  }

  const sendMessage = async (overrideText?: string) => {
    if (!currentSessionName || busy) return
    const text = (overrideText || message).trim()
    if (!text) return
    if (!overrideText) setMessage('')
    startBusy('calling', 'Enviando mensaje a Copilot…')
    const nextMessages = [...state.messages, { role: 'user' as const, text, at: new Date().toISOString() }]
    latestStateRef.current = { ...state, messages: nextMessages, activeObjective: text, runnerStatus: 'thinking', lastAction: 'Copilot está respondiendo…' }
    appendMessage(nextMessages[nextMessages.length - 1])
    updateSessionState({ runnerStatus: 'thinking', lastAction: 'Copilot está respondiendo…', activeObjective: text })
    try {
      const res = await fetch('/api/hermes/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: currentSessionName, sessions: managedSessions.length > 0 ? managedSessions : undefined, mode: state.mode, message: text, transcript: transcript(nextMessages) }),
      })
      if (!res.ok) throw new Error(await res.text())
      await handleAssistantResponse(await res.json())
    } catch (e: any) {
      appendMessage({ role: 'system', text: e.message || 'Error enviando mensaje', at: new Date().toISOString() })
      updateSessionState({ runnerStatus: 'failed', lastAction: e.message || 'Error enviando mensaje' })
    } finally { stopBusy() }
  }

  const approvePlan = () => {
    setPlanStatus('approved')
    setShowModifyInput(false)
    sendMessage('Plan aprobado. Procede.')
  }

  const rejectPlan = () => {
    setPlanStatus('rejected')
    setShowModifyInput(false)
    sendMessage('Plan rechazado. Necesito un enfoque diferente.')
  }

  const submitModification = () => {
    if (!modifyText.trim()) return
    setPlanStatus('modified')
    setShowModifyInput(false)
    sendMessage(`Plan modificado. Instrucciones adicionales: ${modifyText.trim()}`)
    setModifyText('')
  }

  const renderMessage = (m: CopilotMessage) => {
    const injection = m.role === 'assistant' ? extractInjectBlock(m.text) : null
    const wantsApproval = m.role === 'assistant' && !injection && /(necesito|requiere|requiero|pido|pedir)\s+(tu\s+)?(aprobaci[oó]n|autorizaci[oó]n|permiso)|¿?autorizas\??|autor[ií]zame|permiso\s+para|¿?confirmas\s+(que|si)\??/i.test(m.text)
    return (
      <>
        <div className={`rounded border p-2 break-words leading-relaxed text-foreground ${m.role === 'user' ? 'border-primary/40 bg-primary/10' : m.role === 'assistant' ? 'border-border bg-card' : 'border-red-500/40 bg-red-500/10'}`}>
          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              p: ({ children }) => <p className="my-1 text-foreground">{children}</p>,
              ul: ({ children }) => <ul className="my-1 ml-4 list-disc text-foreground">{children}</ul>,
              ol: ({ children }) => <ol className="my-1 ml-4 list-decimal text-foreground">{children}</ol>,
              li: ({ children }) => <li className="my-0.5 text-foreground">{children}</li>,
              strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
              code({ className, children, ...props }) {
                const match = /language-(\w+)/.exec(className || '')
                const code = String(children).replace(/\n$/, '')
                if (match) return <pre className="bg-muted/40 text-foreground border border-border rounded p-2 my-1 overflow-x-auto"><code className={className}>{code}</code></pre>
                return <code className="bg-muted/40 text-foreground border border-border rounded px-1" {...props}>{children}</code>
              },
              a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">{children}</a>,
            }}
          >{m.text}</Markdown>
        </div>
        {injection && state.mode !== 'automatic' && (
          <button disabled={busy} onClick={() => injection && injectIntoSession(injection.text, injection.session || undefined)} className="mt-2 rounded border border-primary bg-primary/10 px-2 py-1 text-[11px] text-primary hover:bg-primary/15 disabled:opacity-50">
            Inyectar y enviar
          </button>
        )}
        {wantsApproval && (
          <button disabled={busy} onClick={() => approveRequest(m.text)} className="mt-2 rounded border border-yellow-500/50 bg-yellow-500/10 px-2 py-1 text-[11px] text-yellow-700 hover:bg-yellow-500/15 disabled:opacity-50">
            Aprobar y preparar respuesta
          </button>
        )}
      </>
    )
  }

  return (
    <aside className="fixed inset-0 z-50 md:static md:inset-auto md:z-auto md:w-[460px] md:max-w-[48vw] md:border-l border-border bg-card flex flex-col shrink-0 font-mono text-sm text-foreground">
      <div className="h-11 px-3 border-b border-border flex items-center gap-2 shrink-0">
        <div className="flex-1 min-w-0">
          <div className="text-foreground font-semibold truncate">Copilot</div>
          <div className="text-[10px] text-muted-foreground truncate">{statusLabel(state.runnerStatus)} · {state.mode === 'automatic' ? 'Auto' : state.mode === 'assisted' ? 'Asistido' : 'Manual'} · {title}</div>
        </div>
        <button onClick={() => setSettingsOpen(v => !v)} title="Opciones" className="px-2 py-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground min-h-[44px] min-w-[44px] flex items-center justify-center">⚙</button>
        <button onClick={onClose} title="Cerrar Copilot" className="px-2 py-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground min-h-[44px] min-w-[44px] flex items-center justify-center">×</button>
      </div>

      {settingsOpen && (
        <div className="p-2 border-b border-border bg-background/40 shrink-0 space-y-2">
          <div className="text-[11px] text-muted-foreground truncate">Sesión: <span className="text-foreground">{title}</span>{session ? ` · ${session.windows?.length || 0} ventanas · ${session.attached ? 'attached' : 'detached'}` : ''}</div>
          <div className="grid grid-cols-3 gap-1">
            {(['manual', 'assisted', 'automatic'] as CopilotMode[]).map(mode => (
              <button key={mode} disabled={!currentSessionName || busy} onClick={() => updateSessionState({ mode })}
                className={`text-[11px] rounded border px-2 py-1 transition-colors disabled:opacity-40 ${state.mode === mode ? 'bg-primary/15 border-primary text-primary' : 'border-border text-muted-foreground hover:bg-accent'}`}>
                {mode === 'manual' ? 'Manual' : mode === 'assisted' ? 'Asistido' : 'Auto'}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] text-muted-foreground flex-1">{modeDescription(state.mode)} {state.lastAction}</div>
            <button
              disabled={busy || state.messages.length === 0}
              onClick={clearChat}
              className="text-[11px] rounded border border-border px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
              title="Limpiar chat de Copilot"
            >
              Limpiar chat
            </button>
          </div>
          {/* Session picker */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Sesiones gestionadas</div>
              <button onClick={() => setSessionPickerOpen(v => !v)} className="text-[10px] text-primary hover:underline">
                {sessionPickerOpen ? 'Cerrar' : '+ Añadir'}
              </button>
            </div>
            {managedSessions.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {managedSessions.map(s => (
                  <span key={s} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] bg-primary/10 border border-primary/20 text-primary">
                    {s}
                    <button onClick={() => setManagedSessions(prev => prev.filter(x => x !== s))} className="text-primary/60 hover:text-primary ml-0.5">&times;</button>
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-muted-foreground/60">Solo la sesión visible ({currentSessionName || 'ninguna'})</div>
            )}
            {sessionPickerOpen && (
              <div className="rounded border border-border bg-background p-2 space-y-1 max-h-32 overflow-auto">
                <input
                  value={sessionPickerSearch}
                  onChange={e => setSessionPickerSearch(e.target.value)}
                  placeholder="Buscar sesión..."
                  className="w-full text-[11px] px-2 py-1 rounded border border-border bg-card text-foreground outline-none focus:border-primary"
                />
                {sessions.filter(s => s.name !== currentSessionName && (sessionPickerSearch === '' || s.name.toLowerCase().includes(sessionPickerSearch.toLowerCase()))).slice(0, 10).map(s => (
                  <button
                    key={s.name}
                    onClick={() => {
                      if (!managedSessions.includes(s.name)) setManagedSessions(prev => [...prev, s.name])
                      setSessionPickerSearch('')
                    }}
                    disabled={managedSessions.includes(s.name)}
                    className="w-full text-left text-[11px] px-2 py-1 rounded hover:bg-accent text-foreground disabled:opacity-40 disabled:cursor-default"
                  >
                    {s.name} {managedSessions.includes(s.name) ? '(ya añadida)' : ''}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="rounded border border-border bg-card/60 p-2 max-h-32 overflow-auto">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">Actividad</div>
            {state.trace.length === 0 ? (
              <div className="text-[11px] text-muted-foreground">Sin actividad registrada todavía.</div>
            ) : state.trace.slice(-10).map((ev, i) => (
              <div key={`${ev.at}-${i}`} className="text-[11px] text-foreground py-0.5">
                <span className="text-muted-foreground">{formatTime(ev.at)}</span>
                <span className="mx-1 text-primary">{ev.label}</span>
                {ev.detail && <span className="text-muted-foreground">{ev.detail}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="p-2 border-b border-border shrink-0 space-y-2">
        {state.activeObjective ? (
          <div className="grid grid-cols-[1fr_auto_auto] gap-2">
            <div className="rounded border border-green-500/40 bg-green-500/10 px-3 py-2 text-xs text-foreground min-w-0">
              <div className="font-semibold text-green-700">Copilot en control</div>
              <div className="truncate text-muted-foreground">{state.activeObjective}</div>
            </div>
            <button disabled={busy} onClick={() => requestFollowUp()}
              className="rounded border border-border px-3 py-2 text-xs text-foreground hover:bg-accent disabled:opacity-50">
              Revisar
            </button>
            <button disabled={busy} onClick={() => updateSessionState({ activeObjective: '', runnerStatus: 'paused', lastAction: 'Control pausado por el usuario.' })}
              className="rounded border border-border px-3 py-2 text-xs text-foreground hover:bg-accent disabled:opacity-50">
              Pausar
            </button>
          </div>
        ) : (
          <button disabled={!currentSessionName || busy} onClick={takeControl}
            className="w-full text-sm rounded border border-primary bg-primary/10 px-3 py-2 text-primary hover:bg-primary/15 disabled:text-muted-foreground disabled:border-border disabled:bg-transparent disabled:opacity-50">
            {busy ? phaseLabel() : 'Toma el control'}
          </button>
        )}
        {busy && (
          <div className="rounded border border-border bg-background/70 px-2 py-1.5 text-[11px] text-foreground">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-yellow-500 animate-pulse" />
              <span className="font-semibold">{phaseLabel()}</span>
              <span className="ml-auto text-muted-foreground">{Math.floor(elapsedMs / 1000)}s</span>
            </div>
            <div className="mt-1 text-muted-foreground truncate">{state.lastAction || 'Preparando siguiente paso…'}</div>
            {state.trace.length > 0 && (
              <div className="mt-1 border-t border-border pt-1 space-y-0.5">
                {state.trace.slice(-3).map((ev, i) => (
                  <div key={`${ev.at}-${i}`} className="truncate text-muted-foreground">
                    {formatTime(ev.at)} · {ev.label}{ev.detail ? ` · ${ev.detail}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 flex flex-col p-2 gap-2">
        {/* Plan approval UI — shown above chat when a plan is detected */}
        {currentPlan && planStatus !== null && (
          <div className="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-2.5 shrink-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-primary">
              <span>📋</span>
              <span>Plan Propuesto</span>
              {planStatus !== 'pending' && (
                <span className={`ml-auto text-[10px] font-medium px-1.5 py-0.5 rounded ${
                  planStatus === 'approved' ? 'bg-[color-mix(in_oklch,var(--success)_15%,transparent)] text-[var(--success)]' :
                  planStatus === 'modified' ? 'bg-[color-mix(in_oklch,var(--warning)_15%,transparent)] text-[var(--warning)]' :
                  'bg-[color-mix(in_oklch,var(--destructive)_15%,transparent)] text-[var(--destructive)]'
                }`}>
                  {planStatus === 'approved' ? '✓ Aprobado' : planStatus === 'modified' ? '✎ Modificado' : '✗ Rechazado'}
                </span>
              )}
            </div>

            {/* Steps as read-only checklist */}
            <div className="space-y-1.5 pl-1">
              {currentPlan.steps.map((step) => (
                <div key={step.index} className="flex items-start gap-2 text-xs text-foreground">
                  <span className="mt-0.5 shrink-0 text-muted-foreground">
                    {planStatus === 'approved' ? '☑' : '☐'}
                  </span>
                  <span className="leading-relaxed">{step.text}</span>
                </div>
              ))}
            </div>

            {/* Risks / notes warning box */}
            {currentPlan.risks && (
              <div className="rounded border border-[color-mix(in_oklch,var(--warning)_30%,transparent)] bg-[color-mix(in_oklch,var(--warning)_8%,transparent)] p-2 text-xs text-foreground leading-relaxed">
                <span className="font-semibold text-[var(--warning)]">⚠️ Nota: </span>
                {currentPlan.risks}
              </div>
            )}

            {/* Action buttons — only shown while plan is pending */}
            {planStatus === 'pending' && !showModifyInput && (
              <div className="flex gap-2 pt-0.5">
                <button
                  disabled={busy}
                  onClick={approvePlan}
                  className="flex-1 rounded-md border border-[color-mix(in_oklch,var(--success)_50%,transparent)] bg-[color-mix(in_oklch,var(--success)_12%,transparent)] px-2 py-2 md:py-1.5 text-xs font-medium min-h-[44px] text-[var(--success)] hover:bg-[color-mix(in_oklch,var(--success)_20%,transparent)] transition-colors disabled:opacity-50"
                >
                  ✓ Aprobar y proceder
                </button>
                <button
                  disabled={busy}
                  onClick={() => setShowModifyInput(true)}
                  className="flex-1 rounded-md border border-[color-mix(in_oklch,var(--warning)_50%,transparent)] bg-[color-mix(in_oklch,var(--warning)_12%,transparent)] px-2 py-2 md:py-1.5 text-xs font-medium min-h-[44px] text-[var(--warning)] hover:bg-[color-mix(in_oklch,var(--warning)_20%,transparent)] transition-colors disabled:opacity-50"
                >
                  ✎ Modificar
                </button>
                <button
                  disabled={busy}
                  onClick={rejectPlan}
                  className="flex-1 rounded-md border border-[color-mix(in_oklch,var(--destructive)_50%,transparent)] bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] px-2 py-2 md:py-1.5 text-xs font-medium min-h-[44px] text-[var(--destructive)] hover:bg-[color-mix(in_oklch,var(--destructive)_20%,transparent)] transition-colors disabled:opacity-50"
                >
                  ✗ Rechazar
                </button>
              </div>
            )}

            {/* Modification input */}
            {planStatus === 'pending' && showModifyInput && (
              <div className="space-y-2 pt-0.5">
                <textarea
                  value={modifyText}
                  onChange={e => setModifyText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitModification() } }}
                  placeholder="Describe las modificaciones al plan…"
                  rows={2}
                  className="w-full resize-none rounded border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                />
                <div className="flex gap-2">
                  <button
                    disabled={!modifyText.trim() || busy}
                    onClick={submitModification}
                    className="rounded-md border border-[color-mix(in_oklch,var(--warning)_50%,transparent)] bg-[color-mix(in_oklch,var(--warning)_12%,transparent)] px-3 py-1 text-xs font-medium text-[var(--warning)] hover:bg-[color-mix(in_oklch,var(--warning)_20%,transparent)] transition-colors disabled:opacity-50"
                  >
                    Enviar modificación
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => { setShowModifyInput(false); setModifyText('') }}
                    className="rounded-md border border-border px-3 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto rounded border border-border bg-background/60 p-3 space-y-3 text-xs">
          {state.messages.length === 0 ? (
            <div className="text-muted-foreground leading-relaxed">Pulsa “Toma el control” para que Copilot lea la sesión actual. En Auto, las acciones seguras se inyectan y envían directamente en la tmux visible.</div>
          ) : state.messages.map((m, i) => (
            <div key={`${m.at || i}-${i}`} className={`${m.role === 'user' ? 'ml-6' : m.role === 'assistant' ? 'mr-6' : ''}`}>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1 flex justify-between gap-2">
                <span>{m.role === 'user' ? 'Tú' : m.role === 'assistant' ? 'Copilot' : 'Sistema'}</span>
                <span>{formatTime(m.at)}</span>
              </div>
              {renderMessage(m)}
            </div>
          ))}
        </div>
        <div className="flex gap-2 shrink-0">
          <textarea value={message} disabled={!currentSessionName || busy} onChange={e => setMessage(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage() } }}
            placeholder={currentSessionName ? 'Dile a Copilot qué hacer…' : 'Abre una sesión primero'}
            className="flex-1 h-16 md:h-16 min-h-[48px] resize-none rounded border border-border bg-background px-3 py-2 text-xs md:text-xs text-[16px] md:text-xs text-foreground outline-none focus:border-primary disabled:opacity-50" />
          <button disabled={!currentSessionName || !message.trim() || busy} onClick={() => sendMessage()}
            className="self-end rounded border border-border px-3 py-2 text-xs text-foreground hover:bg-accent disabled:text-muted-foreground disabled:opacity-50">
            Enviar
          </button>
        </div>
      </div>
    </aside>
  )
}
