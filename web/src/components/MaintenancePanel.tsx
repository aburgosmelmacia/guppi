import { useEffect, useMemo, useState } from 'react'
import { Terminal } from './Terminal'
import { type Session } from '../hooks/useSessions'

interface MaintenancePanelProps {
  open: boolean
  sessions: Session[]
  selectedSession: string
  prefix: string
  onSelectSession: (name: string) => void
  onCreateSession: (objective: string) => Promise<string>
  onClose: () => void
}

function shortName(name: string, prefix: string): string {
  return name.startsWith(prefix + '-') ? name.slice(prefix.length + 1) : name
}

function isMaintenanceName(name: string, prefix: string): boolean {
  return name === prefix || name.startsWith(prefix + '-')
}

export function MaintenancePanel({ open, sessions, selectedSession, prefix, onSelectSession, onCreateSession, onClose }: MaintenancePanelProps) {
  const [objective, setObjective] = useState('')
  const [creating, setCreating] = useState(false)
  const [composerOpen, setComposerOpen] = useState(true)
  const [localSessionNames, setLocalSessionNames] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('melmacia-dev:maintenance-sessions') || '[]') } catch { return [] }
  })

  const maintenanceSessions = useMemo(() => sessions.filter(s => isMaintenanceName(s.name, prefix)), [sessions, prefix])
  const sessionNames = useMemo(() => {
    const names = new Set<string>()
    maintenanceSessions.forEach(s => names.add(s.name))
    localSessionNames.filter(n => isMaintenanceName(n, prefix)).forEach(n => names.add(n))
    return Array.from(names).sort().reverse()
  }, [maintenanceSessions, localSessionNames, prefix])
  const selectedExists = !!selectedSession && sessionNames.includes(selectedSession)
  const activeSession = selectedExists ? selectedSession : (sessionNames[0] || '')

  useEffect(() => {
    if (!open) return
    if (!selectedSession && activeSession) onSelectSession(activeSession)
  }, [open, selectedSession, activeSession, onSelectSession])

  useEffect(() => {
    try { localStorage.setItem('melmacia-dev:maintenance-sessions', JSON.stringify(localSessionNames.slice(0, 50))) } catch {}
  }, [localSessionNames])

  if (!open) return null

  const create = async () => {
    const text = objective.trim()
    if (!text || creating) return
    setCreating(true)
    try {
      const name = await onCreateSession(text)
      setLocalSessionNames(prev => [name, ...prev.filter(n => n !== name)].slice(0, 50))
      onSelectSession(name)
      setObjective('')
      setComposerOpen(false)
    } catch (e: any) {
      alert(e.message || 'No se pudo crear la sesión de mantenimiento')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[9990] pointer-events-none">
      <div className="absolute inset-0 bg-black/25 pointer-events-auto" onClick={onClose} />
      <div className="absolute inset-3 md:inset-6 pointer-events-auto rounded-xl border border-border bg-background shadow-2xl overflow-hidden flex flex-col">
        <div className="h-12 px-4 border-b border-border flex items-center justify-between gap-3 bg-card shrink-0">
          <div className="min-w-0 flex items-center gap-3">
            <div>
              <div className="text-sm font-bold text-foreground">Mantenimiento de melmacia-dev</div>
              <div className="text-[11px] text-muted-foreground truncate">Focus privado: solo sesiones Pi de mantenimiento</div>
            </div>
            <span className="text-[11px] px-2 py-1 rounded bg-secondary text-muted-foreground border border-border">{sessionNames.length} sesiones</span>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setComposerOpen(o => !o)} className="px-3 py-1.5 rounded border border-border bg-secondary text-foreground text-xs hover:bg-accent">
              {composerOpen ? 'Ocultar nuevo' : 'Nuevo trabajo'}
            </button>
            <button onClick={onClose} className="px-3 py-1.5 rounded border border-border bg-secondary text-foreground text-xs hover:bg-accent">Cerrar</button>
          </div>
        </div>

        {composerOpen && (
          <div className="border-b border-border bg-card/70 p-3 shrink-0">
            <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
              <label className="block">
                <div className="text-[11px] font-semibold text-muted-foreground mb-1">Nuevo trabajo de mantenimiento</div>
                <textarea
                  value={objective}
                  onChange={e => setObjective(e.target.value)}
                  onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') create() }}
                  placeholder="Ej.: Mejorar la vista Kanban de tareas, revisar Triaje, ajustar acceso Tailscale…"
                  className="w-full h-20 resize-none rounded border border-border bg-input text-foreground text-xs p-2 outline-none focus:ring-1 focus:ring-primary"
                />
              </label>
              <button
                onClick={create}
                disabled={!objective.trim() || creating}
                className="px-4 py-2 rounded bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50 h-10"
              >
                {creating ? 'Creando Pi…' : 'Crear sesión Pi'}
              </button>
            </div>
          </div>
        )}

        <div className="h-12 border-b border-border bg-card/90 flex items-center gap-1 px-2 overflow-x-auto shrink-0">
          {sessionNames.length === 0 ? (
            <div className="text-xs text-muted-foreground px-2">No hay sesiones de mantenimiento todavía.</div>
          ) : sessionNames.map(name => {
            const live = maintenanceSessions.some(s => s.name === name)
            return (
              <button
                key={name}
                onClick={() => onSelectSession(name)}
                title={name}
                className={`shrink-0 max-w-[260px] px-3 py-2 rounded-md border text-xs transition-colors ${activeSession === name ? 'border-primary bg-primary/12 text-foreground' : 'border-border bg-background hover:bg-accent text-muted-foreground'}`}
              >
                <span className={`inline-block w-2 h-2 rounded-full mr-2 ${live ? 'bg-green-500' : 'bg-yellow-500'}`} />
                <span className="font-semibold">{shortName(name, prefix)}</span>
              </button>
            )
          })}
        </div>

        <main className="min-h-0 flex-1 flex bg-background">
          {activeSession ? (
            <div className="min-h-0 flex-1 flex flex-col">
              <Terminal sessionName={activeSession} />
            </div>
          ) : (
            <div className="h-full flex-1 flex items-center justify-center text-sm text-muted-foreground p-8 text-center">
              Crea un trabajo para abrir una sesión Pi oculta de mantenimiento.
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
