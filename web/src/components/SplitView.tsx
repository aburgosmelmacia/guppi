import { useState, useEffect, useRef, useCallback } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { type Session } from '../hooks/useSessions'
import '@xterm/xterm/css/xterm.css'

interface PanelLayout {
  sessionName: string | null
  windowIdx: number | null
}

const STORAGE_KEY = 'guppi:split-layout'

function saveLayout(panels: PanelLayout[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(panels))
  } catch {}
}

function loadLayout(): PanelLayout[] | null {
  try {
    const data = localStorage.getItem(STORAGE_KEY)
    if (!data) return null
    return JSON.parse(data) as PanelLayout[]
  } catch { return null }
}

interface SplitViewProps {
  sessions: Session[]
  onSessionSelect: (session: Session) => void
  onNavigateSplit: () => void
}

interface Panel {
  id: number
  sessionName: string | null
  windowIdx: number | null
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
  const [showGridPicker, setShowGridPicker] = useState(false)
  const [cols, setCols] = useState(2)
  const [rows, setRows] = useState(1)
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions

  const connectSession = useCallback((panel: Panel, name: string, windowIdx?: number | null) => {
    console.log('[split] connectSession', {panelId: panel.id, sessionName: name, windowIdx})
    if (panel.ws) {
      console.log('[split] closing existing WS for panel', panel.id)
      panel.ws.onclose = null; panel.ws.close()
    }
    panel.sessionName = name
    panel.windowIdx = windowIdx ?? null
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    let url = `${proto}//${window.location.host}/ws/session?name=${encodeURIComponent(name)}&cols=${panel.term.cols||80}&rows=${panel.term.rows||24}`
    if (windowIdx != null) url += `&window=${windowIdx}`
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    panel.ws = ws
    ws.onopen = () => {
      const h = panel.element.querySelector('.split-name')
      if (h) h.textContent = name + (windowIdx != null ? ':' + windowIdx : '')
      if (panel.emptyEl) panel.emptyEl.style.display = 'none'
    }
    ws.onmessage = e => {
      if (e.data instanceof ArrayBuffer) panel.term.write(new Uint8Array(e.data))
      else panel.term.write(e.data)
    }
    ws.onclose = () => {
      setTimeout(() => { if (panel.ws === ws) connectSession(panel, name) }, 2000)
    }
    // Shift+Enter → send \n (newline) for multi-line input
    // We listen directly on xterm's hidden textarea to intercept before xterm
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        if (ws.readyState === WebSocket.OPEN) {
          // Send CSI u sequence for Shift+Enter (like native terminal)
          ws.send(new TextEncoder().encode('\x1b[13;2u'))
        }
      }
    }
    panel.term.element?.addEventListener('keydown', onKeyDown, true)
    ;(panel.term as any).__shiftEnterHandler = onKeyDown
    // Auto-copy to clipboard on selection
    panel.term.onSelectionChange(() => {
      const sel = panel.term.getSelection()
      if (sel) {
        navigator.clipboard?.writeText(sel).catch(() => {})
      }
    })
    panel.term.onData(d => { if (ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d)) })
    panel.term.onResize(({cols, rows}) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'resize', cols, rows}))
    })
  }, [])

  const persistLayout = useCallback(() => {
    const layout: PanelLayout[] = panelsRef.current.map(p => ({
      sessionName: p.sessionName,
      windowIdx: p.windowIdx,
    }))
    saveLayout(layout)
  }, [])

  const closePanelHandler = useCallback((id: number) => {
    const idx = panelsRef.current.findIndex(p => p.id === id)
    if (idx === -1) return
    const p = panelsRef.current[idx]
    if (p.ws) { p.ws.onclose = null; p.ws.close() }
    // Cleanup resize observer
    const ro = (p.term as any).__resizeObserver
    if (ro) ro.disconnect()
    // Cleanup shift+enter handler
    const sh = (p.term as any).__shiftEnterHandler
    if (sh) p.term.element?.removeEventListener('keydown', sh, true)
    p.term.dispose()
    p.element.remove()
    panelsRef.current = panelsRef.current.filter(x => x.id !== id)
    setPanelCount(panelsRef.current.length)
    persistLayout()
  }, [persistLayout])

  const createPanel = useCallback((sessionName?: string, assignToId?: number, windowIdx?: number | null) => {
    console.log('[split] createPanel', {sessionName, assignToId, windowIdx}, new Error().stack?.split('\n').slice(2,6).join(' | '))
    let panel: Panel | undefined
    if (assignToId) {
      panel = panelsRef.current.find(p => p.id === assignToId)
      console.log('[split] found panel by assignToId:', panel?.id, 'current panels:', panelsRef.current.map(p => ({id: p.id, sn: p.sessionName})))
    }

    if (panel) {
      if (sessionName) { connectSession(panel, sessionName, windowIdx); persistLayout() }
      return
    }

    const id = nextIdRef.current++
    const grid = gridRef.current
    if (!grid) return

    const el = document.createElement('div')
    el.className = 'split-panel'
    el.dataset.panel = String(id)
    el.style.cssText = 'border:1px solid #30363d;border-radius:4px;display:flex;flex-direction:column;overflow:hidden;min-height:0;background:#0d1117;position:relative'

    // Header with name and close button
    const header = document.createElement('div')
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:2px 8px;background:#161b22;font-size:11px;color:#8b949e;user-select:none;flex-shrink:0'

    const nameSpan = document.createElement('span')
    const idBadge = document.createElement('span')
    idBadge.style.cssText = 'font-size:9px;color:#484f58;margin-right:6px'
    idBadge.textContent = '#' + id
    nameSpan.appendChild(idBadge)
    const nameStrong = document.createElement('span')
    nameStrong.className = 'split-name'
    nameStrong.style.cssText = 'font-weight:600;color:#c9d1d9'
    nameStrong.textContent = sessionName || '\u2014'
    nameSpan.appendChild(nameStrong)

    const closeSpan = document.createElement('span')
    closeSpan.className = 'split-close-btn'
    closeSpan.dataset.panelId = String(id)
    closeSpan.style.cssText = 'cursor:pointer;padding:0 4px;color:#484f58;font-size:13px'
    closeSpan.textContent = '\u2715'
    closeSpan.title = 'Close panel'

    const killSpan = document.createElement('span')
    killSpan.className = 'split-kill-btn'
    killSpan.dataset.panelId = String(id)
    killSpan.style.cssText = 'cursor:pointer;padding:0 4px;color:#484f58;font-size:13px'
    killSpan.textContent = '\u2620'
    killSpan.title = 'Kill tmux session'

    const rightBtns = document.createElement('span')
    rightBtns.style.cssText = 'display:flex;align-items:center;gap:4px'
    rightBtns.appendChild(killSpan)
    rightBtns.appendChild(closeSpan)

    header.appendChild(nameSpan)
    header.appendChild(rightBtns)
    el.appendChild(header)

    // Terminal body
    const body = document.createElement('div')
    body.style.cssText = 'flex:1;min-height:0;padding:2px;position:relative'
    el.appendChild(body)

    // Empty state
    const emptyEl = document.createElement('div')
    emptyEl.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#484f58;font-size:13px;cursor:pointer;z-index:2;flex-direction:column;gap:6px'
    emptyEl.innerHTML = '\u2B24 Click para asignar sesi\u00f3n<div style="font-size:10px;color:#30363d">o pulsa \uff0b Panel</div>'
    emptyEl.addEventListener('click', () => setPickerPanel(id))
    if (!sessionName) body.appendChild(emptyEl)

    // Drag & drop overlay
    const dropOverlay = document.createElement('div')
    dropOverlay.className = 'guppi-drop-overlay'
    dropOverlay.dataset.panelId = String(id)
    dropOverlay.style.cssText = 'position:absolute;inset:0;background:rgba(31,111,235,0.15);border:2px dashed #1f6feb;border-radius:4px;display:none;align-items:center;justify-content:center;z-index:10;font-size:14px;color:#58a6ff;font-weight:600;pointer-events:none'
    dropOverlay.textContent = 'Soltar archivo para subir'
    body.appendChild(dropOverlay)

    // Mark this panel as a drop zone
    el.dataset.dropPanel = String(id)

    grid.appendChild(el)

    // Terminal
    const term = new Terminal({ cursorBlink:true, cursorStyle:'bar', fontSize:13,
      fontFamily:"'JetBrains Mono','Fira Code',Menlo,Monaco,monospace", theme: XTERM_THEME,
      scrollback:5000, allowProposedApi:true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(body)
    // Fit to container — connect WebSocket only after dimensions are correct
    const doFit = () => { try { fit.fit(); return true } catch { return false } }
    const ro = new ResizeObserver(doFit)
    ro.observe(body)
    ;(term as any).__resizeObserver = ro

    panel = { id, sessionName: sessionName || null, windowIdx: windowIdx ?? null, term, fitAddon: fit, ws: null, element: el, emptyEl }
    panelsRef.current = [...panelsRef.current, panel]
    setPanelCount(panelsRef.current.length)
    setPickerPanel(null)
    persistLayout()

    // Delay connection until terminal has correct dimensions
    const connectWhenReady = () => {
      doFit()
      const cols = term.cols
      const rows = term.rows
      // cols/rows should be > 80/24 if fit worked
      if (cols > 80 && rows > 24 && sessionName) {
        connectSession(panel, sessionName, windowIdx)
      } else {
        setTimeout(connectWhenReady, 50)
      }
    }
    if (sessionName) {
      // First fit attempt
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          connectWhenReady()
        })
      })
    }
  }, [connectSession, persistLayout])

  // Close button delegation
  useEffect(() => {
    const handler = (e: Event) => {
      const target = e.target as HTMLElement
      if (target.classList.contains('split-close-btn')) {
        const id = parseInt(target.dataset.panelId || '0')
        if (id) closePanelHandler(id)
      }
      if (target.classList.contains('split-kill-btn')) {
        const id = parseInt(target.dataset.panelId || '0')
        const p = panelsRef.current.find(x => x.id === id)
        if (p?.sessionName && confirm(`Kill tmux session "${p.sessionName}"?`)) {
          fetch('/api/session/kill', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session: p.sessionName })
          }).then(() => closePanelHandler(id)).catch(() => {})
        }
      }
    }
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }, [closePanelHandler])

  const pickerSessions = sessions

  // Init panels: runs exactly once per component mount
  const initDone = useRef(false)
  useEffect(() => {
    if (initDone.current) return
    initDone.current = true
    const grid = gridRef.current
    if (!grid) return
    grid.style.gridTemplateColumns = '1fr 1fr'
    grid.style.gridTemplateRows = '1fr'

    const saved = loadLayout()
    if (saved) {
      if (saved.length === 0) {
        createPanel()
      } else {
        saved.forEach(p => createPanel(p.sessionName || undefined, undefined, p.windowIdx ?? undefined))
      }
      return
    }
    // No saved layout — use sessions when available
    const waitSessions = setInterval(() => {
      const s = sessionsRef.current
      if (s.length > 0) {
        clearInterval(waitSessions)
        const names = s.slice(0, 2).map(x => x.name)
        if (names.length >= 2) { createPanel(names[0]); createPanel(names[1]) }
        else if (names.length === 1) { createPanel(names[0]); createPanel() }
        else { createPanel(); createPanel() }
      }
    }, 200)
  }, [])  // empty deps — only runs once on mount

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

  // Close grid picker on outside click
  useEffect(() => {
    if (!showGridPicker) return
    const handler = (e: MouseEvent) => {
      const picker = document.querySelector('[data-grid-picker]') as HTMLElement
      if (picker && !picker.contains(e.target as Node) && !(e.target as HTMLElement).closest('button[title*="Grid"]')) {
        setShowGridPicker(false)
      }
    }
    setTimeout(() => document.addEventListener('click', handler), 0)
    return () => document.removeEventListener('click', handler)
  }, [showGridPicker])

  const addColumn = () => {
    setCols(c => { const n = Math.min(c + 1, 6); if (gridRef.current) gridRef.current.style.gridTemplateColumns = `repeat(${n}, 1fr)`; return n })
  }
  const removeColumn = () => {
    setCols(c => { const n = Math.max(c - 1, 1); if (gridRef.current) gridRef.current.style.gridTemplateColumns = `repeat(${n}, 1fr)`; return n })
  }
  const addRow = () => {
    setRows(r => { const n = Math.min(r + 1, 6); if (gridRef.current) gridRef.current.style.gridTemplateRows = `repeat(${n}, 1fr)`; return n })
  }
  const removeRow = () => {
    setRows(r => { const n = Math.max(r - 1, 1); if (gridRef.current) gridRef.current.style.gridTemplateRows = `repeat(${n}, 1fr)`; return n })
  }

  // Track last real user interaction — extensions dispatch trusted-looking
  // events via element.click() but cannot fake real pointerdown events.
  const lastPointerDown = useRef(0)
  useEffect(() => {
    const handler = () => { lastPointerDown.current = Date.now() }
    document.addEventListener('pointerdown', handler, true)
    return () => document.removeEventListener('pointerdown', handler, true)
  }, [])

  // Global drag & drop — works across all panels (capture phase)
  const activeDropPanel = useRef<number | null>(null)
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      console.log('[drag] dragover', e.target)
      const panel = (e.target as HTMLElement)?.closest?.('[data-drop-panel]') as HTMLElement | null
      if (panel) {
        e.preventDefault()
        const id = panel.dataset.dropPanel
        if (id) {
          activeDropPanel.current = parseInt(id)
          const overlay = panel.querySelector('.guppi-drop-overlay') as HTMLElement
          if (overlay) overlay.style.display = 'flex'
        }
      }
    }
    const onDragLeave = (e: DragEvent) => {
      const panel = (e.target as HTMLElement)?.closest?.('[data-drop-panel]') as HTMLElement | null
      if (panel) {
        const overlay = panel.querySelector('.guppi-drop-overlay') as HTMLElement
        if (overlay) overlay.style.display = 'none'
      }
      activeDropPanel.current = null
    }
    const onDrop = async (e: DragEvent) => {
      const panel = (e.target as HTMLElement)?.closest?.('[data-drop-panel]') as HTMLElement | null
      if (!panel) return
      e.preventDefault()
      const overlay = panel.querySelector('.guppi-drop-overlay') as HTMLElement
      if (overlay) overlay.style.display = 'none'

      const file = e.dataTransfer?.files?.[0]
      if (!file) return

      const form = new FormData()
      form.append('file', file)
      try {
        if (overlay) { overlay.textContent = 'Subiendo...'; overlay.style.display = 'flex' }
        const res = await fetch('/api/upload', { method: 'POST', body: form })
        const data = await res.json()
        if (overlay) overlay.style.display = 'none'
        if (data.path) {
          const id = parseInt(panel.dataset.dropPanel || '0')
          const p = panelsRef.current.find(x => x.id === id)
          const ws = p?.ws
          if (ws && ws.readyState === WebSocket.OPEN) {
            const text = (file.type.startsWith('image/') ? data.path : '"' + data.path + '"') + ' '
            ws.send(new TextEncoder().encode(text))
          }
        }
      } catch {
        if (overlay) overlay.style.display = 'none'
      }
    }
    document.addEventListener('dragover', onDragOver, true)  // capture
    document.addEventListener('dragleave', onDragLeave, true)  // capture
    document.addEventListener('drop', onDrop, true)  // capture
    return () => {
      document.removeEventListener('dragover', onDragOver, true)
      document.removeEventListener('dragleave', onDragLeave, true)
      document.removeEventListener('drop', onDrop, true)
    }
  }, [])

  const openPicker = (forPanelId?: number | React.MouseEvent) => {
    // Only allow if a real pointer interaction happened in the last 300ms
    if (Date.now() - lastPointerDown.current > 300) return
    const targetId = typeof forPanelId === 'number' ? forPanelId : undefined
    if (targetId !== undefined) { setPickerPanel(targetId); return }
    if (!initDone.current || pickerSessions.length === 0) return

    const empty = panelsRef.current.find(p => !p.sessionName)
    if (empty) { setPickerPanel(empty.id); return }
    // Expand grid before adding panel
    const grid = gridRef.current
    if (grid && panelsRef.current.length >= cols * rows) {
      if (cols < 6) {
        const n = cols + 1
        setCols(n)
        grid.style.gridTemplateColumns = `repeat(${n}, 1fr)`
      } else {
        const n = Math.min(rows + 1, 6)
        setRows(n)
        grid.style.gridTemplateRows = `repeat(${n}, 1fr)`
      }
    }
    createPanel()
    requestAnimationFrame(() => {
      const newEmpty = panelsRef.current.find(p => !p.sessionName)
      if (newEmpty) setPickerPanel(newEmpty.id)
    })
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ position: 'relative' }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 12px', background:'#161b22', borderBottom:'1px solid #30363d', flexShrink:0 }}>
        <span style={{ fontSize:14, fontWeight:600, color:'#8b949e' }}>split view</span>
        <button onClick={() => setShowGridPicker(p => !p)} style={{...btnStyle, background: showGridPicker ? '#30363d' : '#21262d'}} title="Grid size">▦ {cols}x{rows}</button>
        <span style={{ fontSize:11, color:'#8b949e' }}>{panelCount} paneles</span>
        <span style={{ flex:1 }} />
        <button onClick={(e) => { if (e.isTrusted) openPicker() }} style={{...btnStyle, background:'#1f6feb'}}>+ Panel</button>
        <button onClick={onNavigateSplit} style={btnStyle}>{'\u2B20'} Overview</button>
      </div>

      <div ref={gridRef} style={{ flex:1, display:'grid', gap:4, padding:4, minHeight:0 }} />

      {pickerPanel !== null && (
        <div id="split-picker" style={{
          position: 'absolute', top: 42, right: 12, background: '#161b22',
          border: '1px solid #30363d', borderRadius: 6, padding: 8,
          minWidth: 220, maxHeight: '50vh', overflowY: 'auto', zIndex: 100,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
        }}>
          <div style={{ color:'#8b949e', marginBottom:6, fontSize:11, textTransform:'uppercase', letterSpacing:0.5 }}>
            Seleccionar sesi&oacute;n
          </div>
          {pickerSessions.length === 0 ? (
            <div style={{ color:'#484f58', fontSize:12, padding:8 }}>No hay sesiones disponibles</div>
          ) : pickerSessions.map(s => {
            const name = s.name
            const wins = s.windows || []
            return (
              <div key={name}>
                <button onClick={() => { createPanel(name, pickerPanel); setPickerPanel(null) }} style={pickerBtnStyle}>
                  {'\u2B24'} {name} ({wins.length} ventanas) &mdash; sesi&oacute;n completa
                </button>
                {wins.map(w => {
                  const label = name + ':' + w.index
                  const used = panelsRef.current.some(p => p.sessionName === name && p.windowIdx === w.index && p.id !== pickerPanel)
                  return (
                    <button key={label}
                      onClick={() => { createPanel(name, pickerPanel, w.index); setPickerPanel(null) }}
                      disabled={used}
                      style={{ ...pickerBtnStyle, paddingLeft: 24, fontSize: 11, color: used ? '#484f58' : '#8b949e', cursor: used ? 'default' : 'pointer' }}
                      onMouseEnter={e => { if (!used) (e.target as HTMLElement).style.background = '#21262d' }}
                      onMouseLeave={e => { (e.target as HTMLElement).style.background = 'none' }}>
                      {'\u2514'} {label}{w.name ? ' (' + w.name + ')' : ''}{used ? ' \u2014 en uso' : ''}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}

      {showGridPicker && (
        <div data-grid-picker style={{
          position: 'absolute', top: 42, left: 80, background: '#161b22',
          border: '1px solid #30363d', borderRadius: 6, padding: 12, zIndex: 100,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
        }}>
          <div style={{ color:'#8b949e', marginBottom:8, fontSize:11, textTransform:'uppercase', letterSpacing:0.5 }}>
            Tama&ntilde;o del grid
          </div>
          <div style={{ display:'flex', gap:12, alignItems:'center' }}>
            <div>
              <div style={{ fontSize:11, color:'#8b949e', marginBottom:4 }}>Columnas</div>
              <div style={{ display:'flex', gap:4 }}>
                {[1,2,3,4,5,6].map(n => (
                  <button key={n}
                    onClick={() => {
                      setCols(n)
                      if (gridRef.current) gridRef.current.style.gridTemplateColumns = `repeat(${n}, 1fr)`
                    }}
                    style={{
                      width:28, height:28, borderRadius:4, cursor:'pointer', fontSize:12,
                      background: cols === n ? '#1f6feb' : '#21262d',
                      border: cols === n ? '1px solid #1f6feb' : '1px solid #30363d',
                      color: cols === n ? '#fff' : '#c9d1d9'
                    }}>{n}</button>
                ))}
              </div>
            </div>
            <div>
              <div style={{ fontSize:11, color:'#8b949e', marginBottom:4 }}>Filas</div>
              <div style={{ display:'flex', gap:4 }}>
                {[1,2,3,4,5,6].map(n => (
                  <button key={n}
                    onClick={() => {
                      setRows(n)
                      if (gridRef.current) gridRef.current.style.gridTemplateRows = `repeat(${n}, 1fr)`
                    }}
                    style={{
                      width:28, height:28, borderRadius:4, cursor:'pointer', fontSize:12,
                      background: rows === n ? '#1f6feb' : '#21262d',
                      border: rows === n ? '1px solid #1f6feb' : '1px solid #30363d',
                      color: rows === n ? '#fff' : '#c9d1d9'
                    }}>{n}</button>
                ))}
              </div>
            </div>
          </div>
          <div style={{ marginTop:8, display:'flex', justifyContent:'center' }}>
            <div style={{
              display:'grid', gap:2, padding:4, background:'#0d1117', borderRadius:4,
              gridTemplateColumns: `repeat(${cols}, 16px)`,
              gridTemplateRows: `repeat(${rows}, 16px)`
            }}>
              {Array.from({length: cols * rows}).map((_, i) => (
                <div key={i} style={{ background:'#30363d', borderRadius:2, width:16, height:16 }} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const btnStyle: React.CSSProperties = {
  background: '#21262d', border: '1px solid #30363d', color: '#c9d1d9',
  padding: '4px 10px', borderRadius: 4, cursor: 'pointer', fontSize: 12,
}

const pickerBtnStyle: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px',
  background: 'none', border: 'none', color: '#c9d1d9', cursor: 'pointer',
  borderRadius: 3, fontSize: 12,
}
