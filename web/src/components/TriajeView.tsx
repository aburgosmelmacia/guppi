export function TriajeView() {
  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-background">
      <div className="h-11 shrink-0 border-b border-border bg-card px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-2.5 h-2.5 rounded-full bg-primary shadow-[0_0_12px_rgba(125,211,252,0.6)]" />
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground leading-tight">Triaje</div>
            <div className="text-[11px] text-muted-foreground truncate">Communication triage integrado en Melmacia Dev</div>
          </div>
        </div>
        <a
          href="/triaje/"
          target="_blank"
          rel="noreferrer"
          className="text-xs rounded border border-border px-2 py-1 text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
        >
          Abrir aparte
        </a>
      </div>
      <iframe
        title="Triaje"
        src="/triaje/"
        className="flex-1 w-full border-0 bg-background"
        referrerPolicy="same-origin"
      />
    </div>
  )
}
