import { useState, useEffect, useRef, useCallback } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { type Session } from '../hooks/useSessions'
import '@xterm/xterm/css/xterm.css'

interface SplitViewProps {
  sessions: Session[]
  onSessionSelect: (session: Session) => void
  onNavigateSplit: () => void
}

interface Panel {
  id: number
  sessionName: string | null
  term: Terminal
  fitAddon: FitAddon
  ws: WebSocket | null
  element: HTMLDivElement
  emptyEl?: HTMLDivElement
}

const XTERM_THEME = { background:'#0d1117', foreground:'#c9d1d9', cursor:'#c9d1d9',
  selectionBackground:'#264f78', black:'#484f58', red:'#ff7b72', green:'#3fb950',
  yellow:'#d29922', blue:'#58a6ff', magenta:'#bc8cff', cyan:'#39c5cf', white:'#c9d1d9' }

export function SplitView({ sessions, onSessionSelect, onNavigateSplit }: SplitViewProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const panelsRef = useRef<Panel[]>([])
  const nextIdRef = useRef(1)
  const [panelCount, setPanelCount] = useState(0)
  const [pickerPanel, setPickerPanel] = useState<number | null>(null)
  const [cols, setCols] = useState(2)
  const [rows, setRows] = useState(1)

  const connectSession = useCallback((panel: Panel, name: string) => {
    if (panel.ws) { panel.ws.onclose = null; panel.ws.close() }
    panel.sessionName = name
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${proto}//${window.location.host}/ws/session?name=${encodeURIComponent(name)}&cols=${panel.term.cols||80}&rows=${panel.term.rows||24}`
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    panel.ws = ws
    ws.onopen = () => {
      const h = panel.element.querySelector('.split-name')
      if (h) h.textContent = name
      if (panel.emptyEl) panel.emptyEl.style.display = 'none'
    }
    ws.onmessage = e => {
      if (e.data instanceof ArrayBuffer) panel.term.write(new Uint8Array(e.data))
      else panel.term.write(e.data)
    }
    ws.onclose = () => {
      setTimeout(() => { if (panel.ws === ws) connectSession(panel, name) }, 2000)
    }
    panel.term.onData(d => { if (ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d)) })
    panel.term.onResize(({cols, rows}) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'resize', cols, rows}))
    })
  }, [])

  const createPanel = useCallback((sessionName?: string, assignToId?: number) => {
    let panel: Panel | undefined
    if (assignToId) panel = panelsRef.current.find(p => p.id === assignToId)

    if (panel) {
      // Assign session to existing panel
      if (sessionName) connectSession(panel, sessionName)
      return
    }

    const id = nextIdRef.current++
    const grid = gridRef.current
    if (!grid) return

    const el = document.createElement('div')
    el.className = 'split-panel'
    el.dataset.panel = String(id)
    el.style.cssText = 'border:1px solid #30363d;border-radius:4px;display:flex;flex-direction:column;overflow:hidden;min-height:0;background:#0d1117;position:relative'

    const header = document.createElement('div')
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:2px 8px;background:#161b22;font-size:11px;color:#8b949e;user-select:none;flex-shrink:0'
    header.innerHTML = `<span><span class="split-name" style="font-weight:600;color:#c9d1d9">${sessionName || '—'}</span></span>
      <span style="cursor:pointer;padding:0 4px;color:#484f58;font-size:13px" onclick="(function(id){document.querySelector('[data-panel=\\"'+id+'\\"] .split-close-btn')?.click()})(${id})">✕</span>`
    el.appendChild(header)

    const body = document.createElement('div')
    body.style.cssText = 'flex:1;min-height:0;padding:2px;position:relative'
    el.appendChild(body)

    const emptyEl = document.createElement('div')
    emptyEl.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#484f58;font-size:13px;cursor:pointer;z-index:2;flex-direction:column;gap:6px'
    emptyEl.innerHTML = '⬤ Click para asignar sesión<div style="font-size:10px;color:#30363d">o pulsa ＋ Panel</div>'
    emptyEl.addEventListener('click', () => setPickerPanel(id))

    if (!sessionName) body.appendChild(emptyEl)
    grid.appendChild(el)

    const term = new Terminal({ cursorBlink:true, cursorStyle:'bar', fontSize:13,
      fontFamily:"'JetBrains Mono','Fira Code',Menlo,Monaco,monospace", theme: XTERM_THEME,
      scrollback:5000, allowProposedApi:true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(body)
    requestAnimationFrame(() => { try { fit.fit() } catch {} })
    setTimeout(() => { try { fit.fit() } catch {} }, 300)

    panel = { id, sessionName: sessionName || null, term, fitAddon: fit, ws: null, element: el, emptyEl }
    if (sessionName) connectSession(panel, sessionName)
    panelsRef.current = [...panelsRef.current, panel]
    setPanelCount(panelsRef.current.length)
    setPickerPanel(null)
  }, [connectSession])

  const removePanel = useCallback((id: number) => {
    const idx = panelsRef.current.findIndex(p => p.id === id)
    if (idx === -1) return
    const p = panelsRef.current[idx]
    if (p.ws) { p.ws.onclose = null; p.ws.close() }
    p.term.dispose()
    p.element.remove()
    panelsRef.current = panelsRef.current.filter(x => x.id !== id)
    setPanelCount(panelsRef.current.length)
  }, [])

  // Close button handler via refs
  useEffect(() => {
    const handler = (e: Event) => {
      const target = e.target as HTMLElement
      if (target.classList.contains('split-close-btn')) {
        const id = parseInt(target.dataset.panelId || '0')
        if (id) removePanel(id)
      }
    }
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }, [removePanel])

  // Get local sessions only (no host prefix)
  const localSessions = sessions.filter(s => !s.host)

  // Init
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    grid.style.gridTemplateColumns = '1fr 1fr'
    grid.style.gridTemplateRows = '1fr'
    const names = localSessions.slice(0, 2).map(s => s.name)
    if (names.length >= 2) { createPanel(names[0]); createPanel(names[1]) }
    else if (names.length === 1) { createPanel(names[0]); createPanel() }
    else { createPanel(); createPanel() }
  }, [])

  // Close picker on outside click
  useEffect(() => {
    if (pickerPanel === null) return
    const handler = (e: MouseEvent) => {
      const picker = document.getElementById('split-picker')
      if (picker && !picker.contains(e.target as Node) && !(e.target as HTMLElement).closest('.split-panel')) {
        setPickerPanel(null)
      }
    }
    setTimeout(() => document.addEventListener('click', handler), 0)
    return () => document.removeEventListener('click', handler)
  }, [pickerPanel])

  const addColumn = () => {
    setCols(c => { const n = c + 1; if (gridRef.current) gridRef.current.style.gridTemplateColumns = `repeat(${n}, 1fr)`; return n })
  }
  const addRow = () => {
    setRows(r => { const n = r + 1; if (gridRef.current) gridRef.current.style.gridTemplateRows = `repeat(${n}, 1fr)`; return n })
  }

  const openPicker = () => {
    // Find first empty panel, or null (will show floating picker)
    const empty = panelsRef.current.find(p => !p.sessionName)
    setPickerPanel(empty?.id ?? null)
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ position: 'relative' }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 12px', background:'#161b22', borderBottom:'1px solid #30363d', flexShrink:0 }}>
        <span style={{ fontSize:14, fontWeight:600, color:'#8b949e' }}>split view</span>
        <button onClick={addColumn} style={btnStyle}>＋ Col</button>
        <button onClick={addRow} style={btnStyle}>＋ Row</button>
        <span style={{ fontSize:11, color:'#8b949e' }}>{panelCount} paneles</span>
        <span style={{ flex:1 }} />
        <button onClick={openPicker} style={{...btnStyle, background:'#1f6feb'}}>＋ Panel</button>
        <button onClick={onNavigateSplit} style={btnStyle}>⬥ Overview</button>
      </div>

      {/* Grid */}
      <div ref={gridRef} style={{ flex:1, display:'grid', gap:4, padding:4, minHeight:0 }} />

      {/* Session picker dropdown */}
      {pickerPanel !== null && (
        <div id="split-picker" style={{
          position: 'absolute', top: 42, right: 12, background: '#161b22',
          border: '1px solid #30363d', borderRadius: 6, padding: 8,
          minWidth: 220, maxHeight: '50vh', overflowY: 'auto', zIndex: 100,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
        }}>
          <div style={{ color:'#8b949e', marginBottom:6, fontSize:11, textTransform:'uppercase', letterSpacing:0.5 }}>
            Seleccionar sesión
          </div>
          {localSessions.length === 0 ? (
            <div style={{ color:'#484f58', fontSize:12, padding:8 }}>No hay sesiones tmux locales</div>
          ) : localSessions.map(s => {
            const name = s.name
            const used = panelsRef.current.some(p => p.sessionName === name && p.id !== pickerPanel)
            return (
              <button key={name}
                onClick={() => { createPanel(name, pickerPanel); setPickerPanel(null) }}
                disabled={used}
                style={{
                  display:'block', width:'100%', textAlign:'left', padding:'6px 8px',
                  background:'none', border:'none', color: used ? '#484f58' : '#c9d1d9',
                  cursor: used ? 'default' : 'pointer', borderRadius:3, fontSize:12
                }}
                onMouseEnter={e => { if (!used) (e.target as HTMLElement).style.background = '#21262d' }}
                onMouseLeave={e => { (e.target as HTMLElement).style.background = 'none' }}>
                ⬤ {name}{s.windows ? ` (${s.windows.length} ventanas)` : ''}{used ? ' — en uso' : ''}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

const btnStyle: React.CSSProperties = {
  background: '#21262d', border: '1px solid #30363d', color: '#c9d1d9',
  padding: '4px 10px', borderRadius: 4, cursor: 'pointer', fontSize: 12,
}
