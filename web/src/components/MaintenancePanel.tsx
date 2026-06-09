import { useMemo, useState } from 'react'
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

export function MaintenancePanel({ open, sessions, selectedSession, prefix, onSelectSession, onCreateSession, onClose }: MaintenancePanelProps) {
  const [objective, setObjective] = useState('')
  const [creating, setCreating] = useState(false)
  const maintenanceSessions = useMemo(() => sessions.filter(s => s.name === prefix || s.name.startsWith(prefix + '-')), [sessions, prefix])

  if (!open) return null

  const create = async () => {
    const text = objective.trim()
    if (!text || creating) return
    setCreating(true)
    try {
      await onCreateSession(text)
      setObjective('')
    } catch (e: any) {
      alert(e.message || 'No se pudo crear la sesión de mantenimiento')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[9990] pointer-events-none">
      <div className="absolute inset-0 bg-black/20 pointer-events-auto" onClick={onClose} />
      <div className="absolute right-4 top-16 bottom-6 w-[min(1180px,calc(100vw-2rem))] pointer-events-auto rounded-xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col">
        <div className="h-12 px-4 border-b border-border flex items-center justify-between gap-3 bg-card">
          <div className="min-w-0">
            <div className="text-sm font-bold text-foreground">Mantenimiento de melmacia-dev</div>
            <div className="text-[11px] text-muted-foreground truncate">Sesiones ocultas de Pi para trabajos internos sobre melmacia-dev</div>
          </div>
          <button onClick={onClose} className="px-3 py-1.5 rounded border border-border bg-secondary text-foreground text-xs hover:bg-accent">Cerrar</button>
        </div>

        <div className="grid grid-cols-[300px_1fr] min-h-0 flex-1">
          <aside className="border-r border-border bg-background/60 p-3 flex flex-col gap-3 min-h-0">
            <div className="space-y-2">
              <label className="text-[11px] font-semibold text-muted-foreground">Nuevo trabajo</label>
              <textarea
                value={objective}
                onChange={e => setObjective(e.target.value)}
                placeholder="Ej.: Revisar por qué el calendario no arrastra bien tareas multi-día…"
                className="w-full h-28 resize-none rounded border border-border bg-input text-foreground text-xs p-2 outline-none focus:ring-1 focus:ring-primary"
              />
              <button
                onClick={create}
                disabled={!objective.trim() || creating}
                className="w-full px-3 py-2 rounded bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50"
              >
                {creating ? 'Creando sesión Pi…' : 'Crear sesión Pi'}
              </button>
            </div>

            <div className="border-t border-border pt-3 min-h-0 flex-1 flex flex-col">
              <div className="text-[11px] font-semibold text-muted-foreground mb-2">Sesiones de mantenimiento</div>
              <div className="flex-1 overflow-auto space-y-1">
                {maintenanceSessions.length === 0 ? (
                  <div className="text-xs text-muted-foreground border border-dashed border-border rounded p-3">Crea un trabajo para abrir una sesión Pi oculta.</div>
                ) : maintenanceSessions.map(s => (
                  <button
                    key={s.name}
                    onClick={() => onSelectSession(s.name)}
                    className={`w-full text-left px-2 py-2 rounded border text-xs transition-colors ${selectedSession === s.name ? 'border-primary bg-primary/10 text-foreground' : 'border-transparent hover:bg-accent text-muted-foreground'}`}
                    title={s.name}
                  >
                    <div className="font-semibold truncate">{shortName(s.name, prefix)}</div>
                    <div className="text-[10px] opacity-70 truncate">{s.windows?.[0]?.name || 'Pi'}</div>
                  </button>
                ))}
              </div>
            </div>
          </aside>

          <main className="min-h-0 bg-background">
            {selectedSession ? (
              <Terminal sessionName={selectedSession} />
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-muted-foreground p-8 text-center">
                Selecciona una sesión de mantenimiento o crea una nueva para empezar a trabajar con Pi.
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}
