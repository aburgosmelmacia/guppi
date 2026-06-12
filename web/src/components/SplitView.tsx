import { useState, useEffect, useRef, useCallback } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { ClipboardAddon } from '@xterm/addon-clipboard'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { type Session } from '../hooks/useSessions'
import { usePreferences } from '../hooks/usePreferences'
import { getXtermTheme } from '../theme'
import { createInitialTerminalReplayWriter } from '../utils/terminalReplay'
import '@xterm/xterm/css/xterm.css'

interface PanelLayout {
  sessionName: string | null
  windowIdx: number | null
}

const STORAGE_KEY = 'guppi:split-layout'

interface SavedLayout {
  cols: number
  rows: number
  panels: PanelLayout[]
}

function saveLayout(panels: PanelLayout[], cols: number, rows: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ cols, rows, panels }))
  } catch {}
}

function loadLayout(): SavedLayout | null {
  try {
    const data = localStorage.getItem(STORAGE_KEY)
    if (!data) return null
    const parsed = JSON.parse(data)
    // Handle legacy format (just an array of panels)
    if (Array.isArray(parsed)) return { cols: 0, rows: 0, panels: parsed }
    return { cols: parsed.cols || 0, rows: parsed.rows || 0, panels: parsed.panels || [] }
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

export function SplitView({ sessions, onSessionSelect, onNavigateSplit }: SplitViewProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const panelsRef = useRef<Panel[]>([])
  const nextIdRef = useRef(1)
  const [panelCount, setPanelCount] = useState(0)
  const [pickerPanel, setPickerPanel] = useState<number | null>(null)
  const [showGridPicker, setShowGridPicker] = useState(false)
  const [cols, setCols] = useState(2)
  const [rows, setRows] = useState(1)
  const { prefs } = usePreferences()
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const colsRef = useRef(cols)
  const rowsRef = useRef(rows)
  colsRef.current = cols
  rowsRef.current = rows

  // Update terminal themes when dark/light mode changes
  useEffect(() => {
    const newTheme = getXtermTheme(prefs.theme)
    for (const panel of panelsRef.current) {
      try {
        panel.term.options.theme = newTheme
        panel.term.refresh(0, panel.term.rows - 1)
      } catch {}
    }
  }, [prefs.theme])

  const connectSession = useCallback((panel: Panel, name: string, windowIdx?: number | null) => {
    console.log('[split] connectSession', {panelId: panel.id, sessionName: name, windowIdx})
    if (panel.ws) {
      console.log('[split] closing existing WS for panel', panel.id)
      panel.ws.onclose = null; panel.ws.close()
    }
    ;(panel.term as any).__replayWriter?.dispose()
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
    const replayWriter = createInitialTerminalReplayWriter(panel.term, panel.term.element ?? panel.element)
    ;(panel.term as any).__replayWriter = replayWriter
    ws.onmessage = e => {
      replayWriter.write(e.data)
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
    panel.term.onData(d => {
      if (ws.readyState === WebSocket.OPEN) {
        // Replace newlines with CSI u Shift+Enter for multi-line input
        const processed = d.includes('\n') ? d.replace(/\r?\n/g, '\x1b[13;2u') : d
        ws.send(new TextEncoder().encode(processed))
      }
    })
    panel.term.onResize(({cols, rows}) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'resize', cols, rows}))
    })
  }, [])

  const persistLayout = useCallback(() => {
    const layout: PanelLayout[] = panelsRef.current.map(p => ({
      sessionName: p.sessionName,
      windowIdx: p.windowIdx,
    }))
    saveLayout(layout, colsRef.current, rowsRef.current)
  }, [])

  const closePanelHandler = useCallback((id: number) => {
    const idx = panelsRef.current.findIndex(p => p.id === id)
    if (idx === -1) return
    const p = panelsRef.current[idx]
    if (p.ws) { p.ws.onclose = null; p.ws.close() }
    ;(p.term as any).__replayWriter?.dispose()
    // Cleanup resize observer
    const ro = (p.term as any).__resizeObserver
    if (ro) ro.disconnect()
    // Cleanup shift+enter handler
    const sh = (p.term as any).__shiftEnterHandler
    if (sh) p.term.element?.removeEventListener('keydown', sh, true)
    // Cleanup paste handler
    const ph = (p.term as any).__docPasteHandler
    if (ph) document.removeEventListener('paste', ph, true)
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
    el.style.cssText = 'border:1px solid var(--border);border-radius:4px;display:flex;flex-direction:column;overflow:hidden;min-height:0;background:var(--background);position:relative'

    // Header with name and close button
    const header = document.createElement('div')
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:2px 8px;background:var(--card);font-size:11px;color:var(--muted-foreground);user-select:none;flex-shrink:0'

    const nameSpan = document.createElement('span')
    const idBadge = document.createElement('span')
    idBadge.style.cssText = 'font-size:9px;color:var(--muted-foreground);margin-right:6px'
    idBadge.textContent = '#' + id
    nameSpan.appendChild(idBadge)
    const nameStrong = document.createElement('span')
    nameStrong.className = 'split-name'
    nameStrong.style.cssText = 'font-weight:600;color:var(--foreground)'
    nameStrong.textContent = sessionName || '\u2014'
    nameSpan.appendChild(nameStrong)

    const closeSpan = document.createElement('span')
    closeSpan.className = 'split-close-btn'
    closeSpan.dataset.panelId = String(id)
    closeSpan.style.cssText = 'cursor:pointer;padding:0 4px;color:var(--muted-foreground);font-size:13px'
    closeSpan.textContent = '\u2715'
    closeSpan.title = 'Close panel'

    const rightBtns = document.createElement('span')
    rightBtns.style.cssText = 'display:flex;align-items:center;gap:4px'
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
    emptyEl.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--muted-foreground);font-size:13px;cursor:pointer;z-index:2;flex-direction:column;gap:6px'
    emptyEl.innerHTML = '\u2B24 Click para asignar sesi\u00f3n<div style="font-size:10px;color:var(--border)">o pulsa \uff0b Panel</div>'
    emptyEl.addEventListener('click', () => setPickerPanel(id))
    if (!sessionName) body.appendChild(emptyEl)

    // Drag & drop overlay
    const dropOverlay = document.createElement('div')
    dropOverlay.className = 'guppi-drop-overlay'
    dropOverlay.dataset.panelId = String(id)
    dropOverlay.style.cssText = 'position:absolute;inset:0;background:color-mix(in oklch, var(--primary) 15%, transparent);border:2px dashed var(--primary);border-radius:4px;display:none;align-items:center;justify-content:center;z-index:10;font-size:14px;color:var(--primary);font-weight:600;pointer-events:none'
    dropOverlay.textContent = 'Soltar archivo para subir'
    body.appendChild(dropOverlay)

    // Mark this panel as a drop zone
    el.dataset.dropPanel = String(id)

    grid.appendChild(el)

    // Terminal — use dynamic theme from preferences, same as regular view
    const xtermTheme = getXtermTheme(prefs.theme)
    const term = new Terminal({ cursorBlink:true, cursorStyle:'bar', fontSize:13,
      fontFamily:"'JetBrains Mono','Fira Code',Menlo,Monaco,monospace", theme: xtermTheme,
      scrollback:5000, allowProposedApi:true, rightClickSelectsWord:true,
      macOptionClickForcesSelection:true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new ClipboardAddon())
    term.loadAddon(new WebLinksAddon())
    term.open(body)
    // Fit to container — connect WebSocket only after dimensions are correct
    const doFit = () => { try { fit.fit(); return true } catch { return false } }
    const ro = new ResizeObserver(doFit)
    ro.observe(body)
    ;(term as any).__resizeObserver = ro

    // Ctrl+C: copy selection to clipboard (same as regular terminal view)
    term.attachCustomKeyEventHandler((e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'c' && e.type === 'keydown') {
        const selection = term.getSelection()
        if (selection) {
          navigator.clipboard?.writeText(selection)
          term.clearSelection()
          return false
        }
      }
      return true
    })

    // Auto-copy to clipboard on text selection (like iTerm2)
    term.onSelectionChange(() => {
      const sel = term.getSelection()
      if (sel) {
        navigator.clipboard?.writeText(sel).catch(() => {})
      }
    })

    // Multi-line paste: intercept paste events and replace newlines
    // with CSI u Shift+Enter sequences for proper multi-line input in pi/tmux.
    const onDocPaste = (e: ClipboardEvent) => {
      if (!body.contains(e.target as Node)) return
      if (!el.isConnected) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const text = e.clipboardData?.getData('text/plain')
      if (!text) return
      const p = panelsRef.current.find(x => x.id === id)
      const ws = p?.ws
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode(text.replace(/\r?\n/g, '\x1b[13;2u')))
      }
    }
    document.addEventListener('paste', onDocPaste, true)
    ;(term as any).__docPasteHandler = onDocPaste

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
      // Connect once terminal is dimensioned (any non-zero size)
      if (cols > 0 && rows > 0 && sessionName) {
        connectSession(panel, sessionName, windowIdx)
      } else if (sessionName) {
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

    const saved = loadLayout()
    // Restore grid dimensions
    let restoredCols = 2
    let restoredRows = 1
    if (saved && saved.cols > 0 && saved.rows > 0) {
      restoredCols = saved.cols
      restoredRows = saved.rows
    } else if (saved && saved.panels.length >= 3) {
      // Legacy: compute grid from panel count
      restoredCols = Math.min(saved.panels.length, 6)
    }
    setCols(restoredCols)
    setRows(restoredRows)
    grid.style.gridTemplateColumns = `repeat(${restoredCols}, 1fr)`
    grid.style.gridTemplateRows = `repeat(${restoredRows}, 1fr)`

    if (saved) {
      if (saved.panels.length === 0) {
        createPanel()
      } else {
        saved.panels.forEach(p => createPanel(p.sessionName || undefined, undefined, p.windowIdx ?? undefined))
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
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 12px', background:'var(--card)', borderBottom:'1px solid var(--border)', flexShrink:0 }}>
        <span style={{ fontSize:14, fontWeight:600, color:'var(--muted-foreground)' }}>split view</span>
        <button onClick={() => setShowGridPicker(p => !p)} style={{...btnStyle, background: showGridPicker ? 'var(--border)' : 'var(--secondary)'}} title="Grid size">▦ {cols}x{rows}</button>
        <span style={{ fontSize:11, color:'var(--muted-foreground)' }}>{panelCount} paneles</span>
        <span style={{ flex:1 }} />
        <button onClick={(e) => { if (e.isTrusted) openPicker() }} style={{...btnStyle, background:'var(--primary)', color:'var(--primary-foreground)'}}>+ Panel</button>
        <button onClick={onNavigateSplit} style={btnStyle}>{'\u2B20'} Overview</button>
      </div>

      <div ref={gridRef} style={{ flex:1, display:'grid', gap:4, padding:4, minHeight:0 }} />

      {pickerPanel !== null && (
        <div id="split-picker" style={{
          position: 'absolute', top: 42, right: 12, background: 'var(--card)',
          border: '1px solid var(--border)', borderRadius: 6, padding: 8,
          minWidth: 220, maxHeight: '50vh', overflowY: 'auto', zIndex: 100,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
        }}>
          <div style={{ color:'var(--muted-foreground)', marginBottom:6, fontSize:11, textTransform:'uppercase', letterSpacing:0.5 }}>
            Seleccionar sesi&oacute;n
          </div>
          {pickerSessions.length === 0 ? (
            <div style={{ color:'var(--muted-foreground)', fontSize:12, padding:8 }}>No hay sesiones disponibles</div>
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
                      style={{ ...pickerBtnStyle, paddingLeft: 24, fontSize: 11, color: used ? 'var(--muted-foreground)' : 'var(--muted-foreground)', cursor: used ? 'default' : 'pointer' }}
                      onMouseEnter={e => { if (!used) (e.target as HTMLElement).style.background = 'var(--secondary)' }}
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
          position: 'absolute', top: 42, left: 80, background: 'var(--card)',
          border: '1px solid var(--border)', borderRadius: 6, padding: 12, zIndex: 100,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
        }}>
          <div style={{ color:'var(--muted-foreground)', marginBottom:8, fontSize:11, textTransform:'uppercase', letterSpacing:0.5 }}>
            Tama&ntilde;o del grid
          </div>
          <div style={{ display:'flex', gap:12, alignItems:'center' }}>
            <div>
              <div style={{ fontSize:11, color:'var(--muted-foreground)', marginBottom:4 }}>Columnas</div>
              <div style={{ display:'flex', gap:4 }}>
                {[1,2,3,4,5,6].map(n => (
                  <button key={n}
                    onClick={() => {
                      setCols(n)
                      if (gridRef.current) gridRef.current.style.gridTemplateColumns = `repeat(${n}, 1fr)`
                    }}
                    style={{
                      width:28, height:28, borderRadius:4, cursor:'pointer', fontSize:12,
                      background: cols === n ? 'var(--primary)' : 'var(--secondary)',
                      border: cols === n ? '1px solid var(--primary)' : '1px solid var(--border)',
                      color: cols === n ? 'var(--primary-foreground)' : 'var(--foreground)'
                    }}>{n}</button>
                ))}
              </div>
            </div>
            <div>
              <div style={{ fontSize:11, color:'var(--muted-foreground)', marginBottom:4 }}>Filas</div>
              <div style={{ display:'flex', gap:4 }}>
                {[1,2,3,4,5,6].map(n => (
                  <button key={n}
                    onClick={() => {
                      setRows(n)
                      if (gridRef.current) gridRef.current.style.gridTemplateRows = `repeat(${n}, 1fr)`
                    }}
                    style={{
                      width:28, height:28, borderRadius:4, cursor:'pointer', fontSize:12,
                      background: rows === n ? 'var(--primary)' : 'var(--secondary)',
                      border: rows === n ? '1px solid var(--primary)' : '1px solid var(--border)',
                      color: rows === n ? 'var(--primary-foreground)' : 'var(--foreground)'
                    }}>{n}</button>
                ))}
              </div>
            </div>
          </div>
          <div style={{ marginTop:8, display:'flex', justifyContent:'center' }}>
            <div style={{
              display:'grid', gap:2, padding:4, background:'var(--background)', borderRadius:4,
              gridTemplateColumns: `repeat(${cols}, 16px)`,
              gridTemplateRows: `repeat(${rows}, 16px)`
            }}>
              {Array.from({length: cols * rows}).map((_, i) => (
                <div key={i} style={{ background:'var(--border)', borderRadius:2, width:16, height:16 }} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const btnStyle: React.CSSProperties = {
  background: 'var(--secondary)', border: '1px solid var(--border)', color: 'var(--foreground)',
  padding: '4px 10px', borderRadius: 4, cursor: 'pointer', fontSize: 12,
}

const pickerBtnStyle: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px',
  background: 'none', border: 'none', color: 'var(--foreground)', cursor: 'pointer',
  borderRadius: 3, fontSize: 12,
}
