import { useEffect, useRef, useState } from 'react'

interface NewTaskModalProps {
  mode: 'task' | 'task-session'
  onCreate: (title: string, startSession: boolean) => Promise<void>
  onClose: () => void
}

export function NewTaskModal({ mode, onCreate, onClose }: NewTaskModalProps) {
  const [title, setTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const startSession = mode === 'task-session'

  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose() }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onClose])

  const handleSubmit = async () => {
    const trimmed = title.trim()
    if (!trimmed || creating) return
    setCreating(true)
    try {
      await onCreate(trimmed, startSession)
      onClose()
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-start justify-center pt-[20vh] bg-black/50" onClick={onClose}>
      <div className="w-[460px] bg-card border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="p-4 border-b border-border">
          <div className="text-sm text-foreground font-semibold mb-1">
            {startSession ? 'Nueva tarea + sesión' : 'Nueva tarea'}
          </div>
          <div className="text-xs text-muted-foreground mb-3">
            {startSession
              ? 'Crea la tarea en Notion y arranca una sesión con el prompt de trabajo.'
              : 'Crea una tarea en Notion sin arrancar sesión.'}
          </div>
          <input
            ref={inputRef}
            value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleSubmit() } }}
            placeholder="Título de la tarea..."
            className="w-full text-[15px] text-foreground bg-input border border-border rounded px-3 py-1.5 outline-none font-mono placeholder:text-muted-foreground focus:border-primary"
          />
        </div>
        <div className="py-2 px-4 border-t border-border flex justify-between items-center">
          <span className="text-[11px] text-muted-foreground">↵ crear &nbsp; esc cancelar</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground px-3 py-1 rounded transition-colors">Cancel</button>
            <button
              onClick={handleSubmit}
              disabled={!title.trim() || creating}
              className="text-xs text-foreground bg-primary/20 hover:bg-primary/30 border border-primary/40 px-3 py-1 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {creating ? 'Creando…' : startSession ? 'Crear y ejecutar' : 'Crear tarea'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
