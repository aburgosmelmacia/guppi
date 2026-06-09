import { useState, useEffect, useRef, useCallback } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { type Session } from '../hooks/useSessions'
import { type ToolEvent } from '../hooks/useToolEvents'
import { type ActivitySnapshot } from '../hooks/useActivity'
import { usePreferences } from '../hooks/usePreferences'
import { uploadFile } from '../hooks/useTerminal'
import { getXtermTheme } from '../theme'
import '@xterm/xterm/css/xterm.css'

// ─── Types ────────────────────────────────────────────────
interface PaneDef {
  id: string
  sessionName: string      // empty = unassigned cell
  windowIdx: number | null
}

interface TabDef {
  id: string
  customName?: string   // manually set name; if empty, auto-derive from panes
  cols: number
  rows: number
  panes: PaneDef[]
}

interface LivePane {
  paneId: string
  term: Terminal
  fitAddon: FitAddon
  ws: WebSocket | null
  termEl: HTMLDivElement
}

const STORAGE_KEY = 'guppi:tabs'

// Shell-like commands that don't indicate meaningful activity
const idleCommands = new Set(['bash','zsh','fish','sh','dash','ksh','csh','tcsh','tmux','login','ssh','git','make','node'])

function isPaneBusy(cmd: string): boolean {
  if (!cmd) return false
  return !idleCommands.has(cmd)
}

function loadTabs(): TabDef[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return (Array.isArray(parsed) ? parsed : []).map((t: any) => {
// Upgrade legacy: tabs with fixed "name" → customName
      if (t.name && !t.customName) { t.customName = t.name; delete t.name }
      // Upgrade legacy: single-pane tabs without cols/rows
      if (!t.panes && t.sessionName) {
        return { id: t.id, customName: t.name, cols: 1, rows: 1, panes: [{ id: makeId(), sessionName: t.sessionName, windowIdx: t.windowIdx ?? null }] }
      }
      // Upgrade: tabs with panes but no cols/rows
      if (!t.cols || !t.rows) {
        const n = (t.panes || []).length || 1
        const cols = n === 1 ? 1 : n === 2 ? 2 : Math.min(Math.ceil(Math.sqrt(n)), 6)
        const rows = Math.ceil(n / cols)
        return { ...t, cols, rows }
      }
      return t
    })
  } catch { return [] }
}

function saveTabs(tabs: TabDef[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tabs)) } catch {}
}

function makeId(): string { return Math.random().toString(36).slice(2, 10) }

function getCachedTaskTitle(taskId: string): string {
  try { return localStorage.getItem('guppi:notion-title:' + taskId) || '' } catch { return '' }
}

function formatSessionLabel(sessionName: string, windowIdx?: number | null): string {
  const title = getCachedTaskTitle(sessionName)
  const base = title ? `${sessionName} — ${title}` : sessionName
  return windowIdx != null ? `${base}:${windowIdx}` : base
}

// deriveTabName builds a display name from the pane assignments
function deriveTabName(tab: TabDef, sessions: Session[]): string {
  const names: string[] = []
  const seen = new Set<string>()
  for (const p of tab.panes) {
    if (!p.sessionName) continue
    const session = sessions.find(s => s.name === p.sessionName)
    let label = formatSessionLabel(p.sessionName, p.windowIdx)
    if (p.windowIdx != null && session) {
      const win = session.windows?.find(w => w.index === p.windowIdx)
      if (win && !getCachedTaskTitle(p.sessionName)) label = win.name
    }
    if (!seen.has(label)) {
      seen.add(label)
      names.push(label)
    }
  }
  return names.length > 0 ? names.join(' / ') : 'New tab'
}

// ─── Component ────────────────────────────────────────────
interface TabbedViewProps {
  sessions: Session[]
  onNavigateSplit: () => void
  onFullscreen: (tabIdx: number) => void
  getSessionEvents: (session: string) => ToolEvent[]
  getSessionActivity: (session: string) => ActivitySnapshot | undefined
  sessionNeedsAttention: (session: string) => boolean
}

export function TabbedView({ sessions, onNavigateSplit, onFullscreen, getSessionEvents, getSessionActivity, sessionNeedsAttention }: TabbedViewProps) {
  const { prefs } = usePreferences()
  const gridRef = useRef<HTMLDivElement>(null)
  const [tabs, setTabs] = useState<TabDef[]>(() => loadTabs())
  const [activeId, setActiveId] = useState<string | null>(() => {
    const saved = loadTabs()
    return saved.length > 0 ? saved[0].id : null
  })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [showPicker, setShowPicker] = useState(false)
  const [pickTarget, setPickTarget] = useState<{ tabId: string; paneId: string } | null>(null)

  // Track when each tab was last opened (for unread event detection).
  // Events newer than the last-open timestamp are "unread".
  const [lastOpened, setLastOpened] = useState<Record<string, number>>(() => {
    try {
      const raw = localStorage.getItem('guppi:tab-last-opened')
      return raw ? JSON.parse(raw) : {}
    } catch { return {} }
  })
  const persistLastOpened = (lo: Record<string, number>) => {
    setLastOpened(lo)
    try { localStorage.setItem('guppi:tab-last-opened', JSON.stringify(lo)) } catch {}
  }

  // Compute attention status for a tab based on its panes + session data
  const getTabStatus = useCallback((tab: TabDef): { waiting: number; error_: number; active: boolean; busy: boolean; attached: boolean } => {
    let waiting = 0, error_ = 0, active = false, busy = false, attached = false
    const since = lastOpened[tab.id] ?? 0
    for (const p of tab.panes) {
      if (!p.sessionName) continue
      // Check tool events for this session
      const evts = getSessionEvents(p.sessionName)
      for (const e of evts) {
        if (new Date(e.timestamp).getTime() <= since) continue
        if (e.status === 'waiting') waiting++
        if (e.status === 'error') error_++
        if (e.status === 'active') active = true
      }
      // Check session-level activity
      const session = sessions.find(s => s.name === p.sessionName)
      if (session) {
        if (session.attached) attached = true
        if (session.windows) {
          for (const w of session.windows) {
            if (w.panes?.some(pp => isPaneBusy(pp.current_command))) {
              busy = true
            }
          }
        }
      }
    }
    return { waiting, error_, active, busy, attached }
  }, [getSessionEvents, lastOpened, sessions])
  const [showGridPicker, setShowGridPicker] = useState(false)
  const livePanesRef = useRef<Map<string, LivePane>>(new Map())

  useEffect(() => { saveTabs(tabs) }, [tabs])

  const activeTab = tabs.find(t => t.id === activeId)
  const totalCells = activeTab ? activeTab.cols * activeTab.rows : 0

  // Ensure panes fill all grid cells (missing cells = empty panes)
  const getCells = useCallback((tab: TabDef): PaneDef[] => {
    const total = tab.cols * tab.rows
    const result: PaneDef[] = []
    for (let i = 0; i < total; i++) {
      if (i < tab.panes.length) {
        result.push(tab.panes[i])
      } else {
        result.push({ id: makeId(), sessionName: '', windowIdx: null })
      }
    }
    return result
  }, [])

  // ─── Connect a pane's terminal ──────────────────────────
  const connectPane = useCallback((paneId: string, sessionName: string, windowIdx: number | null, term: Terminal, termEl: HTMLDivElement) => {
    const existing = livePanesRef.current.get(paneId)
    if (existing) {
      if (existing.ws) { existing.ws.onclose = null; existing.ws.close() }
      // Clean up old paste/key handlers from previous connection
      const oldPaste = (existing.term as any).__onPaste
      if (oldPaste) document.removeEventListener('paste', oldPaste, true)
      const oldShiftEnter = (existing.term as any).__onShiftEnter
      if (oldShiftEnter) existing.termEl.removeEventListener('keydown', oldShiftEnter, true)
      if (existing.termEl !== termEl) { existing.term.dispose(); livePanesRef.current.delete(paneId) }
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    let url = `${proto}//${window.location.host}/ws/session?name=${encodeURIComponent(sessionName)}&cols=${term.cols||80}&rows=${term.rows||24}`
    if (windowIdx != null) url += `&window=${windowIdx}`
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'

    // Scroll to bottom after initial history dump settles (same approach as useTerminal)
    let initialScrollDone = false
    const scrollToBottom = () => { if (!initialScrollDone) { initialScrollDone = true; term.scrollToBottom() } }
    const scrollTimer = setTimeout(scrollToBottom, 500)

    ws.onopen = () => {}
    ws.onmessage = e => {
      if (e.data instanceof ArrayBuffer) term.write(new Uint8Array(e.data))
      else term.write(e.data)
      if (!initialScrollDone) { clearTimeout(scrollTimer); setTimeout(scrollToBottom, 200) }
    }
    ws.onclose = () => {
      setTimeout(() => {
        if (livePanesRef.current.has(paneId)) connectPane(paneId, sessionName, windowIdx, term, termEl)
      }, 2000)
    }

    const onShiftEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !e.shiftKey) return
      e.preventDefault(); e.stopImmediatePropagation()
      if (ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode('\x1b[13;2u'))
    }
    termEl.addEventListener('keydown', onShiftEnter, true)

    term.attachCustomKeyEventHandler((e) => {
      // Let Alt+Arrow pass through for tab navigation
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.type === 'keydown') {
        e.preventDefault()
        return false
      }
      // Let Alt+Shift+Arrow pass through for pane navigation
      if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.type === 'keydown') {
        e.preventDefault()
        return false
      }
      // Let Alt+1..9 pass through for direct tab access
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key >= '1' && e.key <= '9' && e.type === 'keydown') {
        return false
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'c' && e.type === 'keydown') {
        const sel = term.getSelection()
        if (sel) { navigator.clipboard?.writeText(sel); term.clearSelection(); return false }
      }
      return true
    })
    term.onSelectionChange(() => {
      const sel = term.getSelection()
      if (sel) navigator.clipboard?.writeText(sel).catch(() => {})
    })

    // Image paste only — text paste is handled natively by xterm.js
    const onPaste = (e: ClipboardEvent) => {
      if (!termEl.contains(e.target as Node)) return

      // If clipboard has text, let xterm.js handle it natively
      const text = e.clipboardData?.getData('text/plain')
      if (text) return

      // No text — must be an image
      e.preventDefault(); e.stopImmediatePropagation()
      const lp = livePanesRef.current.get(paneId)
      if (!lp || !lp.ws || lp.ws.readyState !== WebSocket.OPEN) {
        console.warn('GUPPI PASTE: ws not open, cannot upload')
        return
      }

      // Try image paste — try navigator.clipboard.read() first
      // (clipboardData.items may be empty for images on Linux)
      if (navigator.clipboard?.read) {
        navigator.clipboard.read().then(async (clipItems) => {
          for (const ci of clipItems) {
            for (const type of ci.types) {
              if (type.startsWith('image/')) {
                const blob = await ci.getType(type)
                const ext = type.split('/')[1] || 'png'
                const file = new File([blob], `clipboard-${Date.now()}.${ext}`, { type })
                uploadFile(file, lp.ws)
                return
              }
            }
          }
          console.warn('GUPPI PASTE: clipboard.read() found no images')
        }).catch((err) => {
          console.error('GUPPI PASTE: clipboard.read() failed', err)
          tryClipboardDataItems(lp.ws)
        })
      } else {
        tryClipboardDataItems(lp.ws)
      }

      function tryClipboardDataItems(ws: WebSocket | null) {
        const items = e.clipboardData?.items
        if (!items || items.length === 0) {
          console.warn('GUPPI PASTE: no clipboardData items (fallback)')
          return
        }
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          console.log('GUPPI PASTE: item', i, item.type)
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile()
            if (file) uploadFile(file, ws)
          }
        }
      }
    }
    document.addEventListener('paste', onPaste, true)

    term.onData(d => {
      if (ws.readyState === WebSocket.OPEN) {
        const processed = d.includes('\n') ? d.replace(/\r?\n/g, '\x1b[13;2u') : d
        ws.send(new TextEncoder().encode(processed))
      }
    })
    term.onResize(({cols, rows}) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'resize', cols, rows}))
    })

    livePanesRef.current.set(paneId, { paneId, term, fitAddon: (term as any).__fitAddon, ws, termEl })
    ;(term as any).__onPaste = onPaste
    ;(term as any).__onShiftEnter = onShiftEnter
  }, [])

  // ─── Theme sync ─────────────────────────────────────────
  useEffect(() => {
    const newTheme = getXtermTheme(prefs.theme)
    for (const [, lp] of livePanesRef.current) {
      try { lp.term.options.theme = newTheme; lp.term.refresh(0, lp.term.rows - 1) } catch {}
    }
  }, [prefs.theme])

  // ─── Tab operations ─────────────────────────────────────
  const closeTab = useCallback((id: string) => {
    const tab = tabs.find(t => t.id === id)
    if (tab) {
      for (const pane of tab.panes) {
        const lp = livePanesRef.current.get(pane.id)
        if (lp) {
          if (lp.ws) { lp.ws.onclose = null; lp.ws.close() }
          const onPaste = (lp.term as any).__onPaste
          if (onPaste) document.removeEventListener('paste', onPaste, true)
          const onShiftEnter = (lp.term as any).__onShiftEnter
          if (onShiftEnter) lp.termEl.removeEventListener('keydown', onShiftEnter, true)
          lp.term.dispose()
          livePanesRef.current.delete(pane.id)
        }
      }
    }
    setTabs(prev => {
      const next = prev.filter(t => t.id !== id)
      if (activeId === id) setActiveId(next.length > 0 ? next[0].id : null)
      return next
    })
  }, [activeId, tabs])

  const addTab = useCallback((sessionName: string, windowIdx?: number) => {
    const def: TabDef = {
      id: makeId(), cols: 1, rows: 1,
      panes: [{ id: makeId(), sessionName, windowIdx: windowIdx ?? null }]
    }
    setTabs(prev => [...prev, def])
    setActiveId(def.id)
    setShowPicker(false)
    setPickTarget(null)
  }, [sessions])

  const assignPane = useCallback((tabId: string, paneId: string, sessionName: string, windowIdx?: number) => {
    setTabs(prev => prev.map(t => {
      if (t.id !== tabId) return t
      const panes = t.panes.map(p => p.id === paneId ? { ...p, sessionName, windowIdx: windowIdx ?? null } : p)
      if (!panes.find(p => p.id === paneId)) {
        panes.push({ id: paneId, sessionName, windowIdx: windowIdx ?? null })
      }
      // Clear custom name so it auto-derives from the new pane assignment
      const { customName: _, ...rest } = t
      return { ...rest, panes }
    }))
    setShowPicker(false)
    setPickTarget(null)
  }, [])

  const unassignPane = useCallback((tabId: string, paneId: string) => {
    setTabs(prev => prev.map(t => {
      if (t.id !== tabId) return t
      // Clear custom name so name re-derives after unassign
      const { customName: _, ...rest } = t
      return { ...rest, panes: t.panes.map(p => p.id === paneId ? { ...p, sessionName: '', windowIdx: null } : p) }
    }))
    // Also disconnect if active
    const lp = livePanesRef.current.get(paneId)
    if (lp) {
      if (lp.ws) { lp.ws.onclose = null; lp.ws.close() }
      const onPaste = (lp.term as any).__onPaste
      if (onPaste) document.removeEventListener('paste', onPaste, true)
      lp.term.dispose()
      livePanesRef.current.delete(paneId)
    }
  }, [])

  const setGridSize = useCallback((tabId: string, cols: number, rows: number) => {
    setTabs(prev => prev.map(t => {
      if (t.id !== tabId) return t
      const newCols = Math.max(1, Math.min(cols, 6))
      const newRows = Math.max(1, Math.min(rows, 6))
      return { ...t, cols: newCols, rows: newRows }
    }))
    setShowGridPicker(false)
  }, [])

  // ─── Rename ─────────────────────────────────────────────
  const startRename = (tab: TabDef) => { setEditingId(tab.id); setEditValue(tab.customName || deriveTabName(tab, sessions)) }
  const commitRename = () => {
    if (editingId) {
      const trimmed = editValue.trim()
      setTabs(prev => prev.map(t => t.id === editingId
        ? { ...t, customName: trimmed || undefined }
        : t))
      setEditingId(null)
    }
  }

  // ─── Render panes for active tab ────────────────────────
  useEffect(() => {
    if (!activeId || !gridRef.current || !activeTab) return

    const cells = getCells(activeTab)
    if (cells.length === 0) return

    const cols = activeTab.cols
    const rows = activeTab.rows

    const grid = gridRef.current
    grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`
    grid.style.gridTemplateRows = `repeat(${rows}, 1fr)`
    grid.innerHTML = ''

    for (let i = 0; i < cells.length; i++) {
      const pane = cells[i]
      const paneEl = document.createElement('div')
      paneEl.style.cssText = 'border:1px solid var(--border);border-radius:4px;display:flex;flex-direction:column;overflow:hidden;min-height:0;background:var(--background)'

      // Pane header
      const hdr = document.createElement('div')
      hdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:2px 6px;background:var(--card);font-size:10px;color:var(--muted-foreground);user-select:none;flex-shrink:0;gap:4px'
      
      const lbl = document.createElement('span')
      lbl.style.cssText = 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
      const displayName = pane.sessionName
        ? formatSessionLabel(pane.sessionName, pane.windowIdx)
        : '(vacío)'

      // Look up Notion page ID for this session
      const notionPageId = pane.sessionName
        ? (() => { try { return localStorage.getItem('guppi:notion:' + pane.sessionName) } catch { return null } })()
        : null

      if (notionPageId) {
        const link = document.createElement('a')
        link.href = `https://www.notion.so/${notionPageId}`
        link.target = '_blank'
        link.rel = 'noopener'
        link.textContent = displayName
        link.style.cssText = 'color:var(--primary);text-decoration:none;font-weight:600'
        link.onmouseenter = () => { link.style.textDecoration = 'underline' }
        link.onmouseleave = () => { link.style.textDecoration = 'none' }
        lbl.appendChild(link)
      } else {
        lbl.textContent = displayName
      }
      hdr.appendChild(lbl)

      const btns = document.createElement('span')
      btns.style.cssText = 'display:flex;align-items:center;gap:2px'

      if (pane.sessionName) {
        // Kill session button
        const btnKill = document.createElement('button')
        btnKill.textContent = '⏻'
        btnKill.title = `Matar sesión ${pane.sessionName}`
        btnKill.style.cssText = 'background:none;border:none;color:var(--destructive);cursor:pointer;font-size:13px;padding:0 3px;opacity:0.6'
        btnKill.onmouseenter = () => { btnKill.style.opacity = '1' }
        btnKill.onmouseleave = () => { btnKill.style.opacity = '0.6' }
        btnKill.onclick = (e) => {
          e.stopPropagation()
          if (!confirm(`¿Matar sesión ${pane.sessionName}?`)) return
          fetch('/api/session/kill', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session: pane.sessionName }),
          }).then(() => {
            unassignPane(activeTab.id, pane.id)
          }).catch(() => {})
        }
        btns.appendChild(btnKill)

        // Unassign button
        const btnClear = document.createElement('button')
        btnClear.textContent = '✕'
        btnClear.title = 'Quitar sesión (dejar celda vacía)'
        btnClear.style.cssText = 'background:none;border:none;color:var(--muted-foreground);cursor:pointer;font-size:11px;padding:0 3px'
        btnClear.onclick = () => unassignPane(activeTab.id, pane.id)
        btns.appendChild(btnClear)
      }

      hdr.appendChild(btns)
      paneEl.appendChild(hdr)

      // Body
      const body = document.createElement('div')
      body.style.cssText = 'flex:1;min-height:0;padding:2px;position:relative'
      paneEl.appendChild(body)

      // Drag & drop — use document-level capture like paste handler
      const onDragOver = (e: DragEvent) => {
        if (!paneEl.contains(e.target as Node)) return
        e.preventDefault()
        e.stopPropagation()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
        paneEl.style.border = '2px solid var(--primary)'
        paneEl.style.background = 'color-mix(in oklch, var(--primary) 5%, var(--background))'
      }
      const onDragLeave = (e: DragEvent) => {
        if (!paneEl.contains(e.target as Node)) return
        if (!paneEl.contains((e as any).relatedTarget as Node)) {
          paneEl.style.border = '1px solid var(--border)'
          paneEl.style.background = 'var(--background)'
        }
      }
      const onDrop = (e: DragEvent) => {
        if (!paneEl.contains(e.target as Node)) return
        e.preventDefault()
        e.stopPropagation()
        paneEl.style.border = '1px solid var(--border)'
        paneEl.style.background = 'var(--background)'
        const file = e.dataTransfer?.files?.[0]
        if (!file || !pane.sessionName) return
        const lp = livePanesRef.current.get(pane.id)
        if (lp && lp.ws && lp.ws.readyState === WebSocket.OPEN) {
          uploadFile(file, lp.ws)
        }
      }
      document.addEventListener('dragover', onDragOver, true)
      document.addEventListener('dragleave', onDragLeave, true)
      document.addEventListener('drop', onDrop, true)

      if (!pane.sessionName) {
        // Empty cell
        const emptyEl = document.createElement('div')
        emptyEl.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--muted-foreground);font-size:13px;cursor:pointer;z-index:2'
        emptyEl.textContent = '⬤ Asignar sesión'
        emptyEl.onclick = () => { setPickTarget({ tabId: activeTab.id, paneId: pane.id }); setShowPicker(true) }
        body.appendChild(emptyEl)
      }

      grid.appendChild(paneEl)

      if (pane.sessionName) {
        const termEl = document.createElement('div')
        termEl.style.cssText = 'width:100%;height:100%'
        body.appendChild(termEl)

        const xtermTheme = getXtermTheme(prefs.theme)
        const term = new Terminal({
          theme: xtermTheme, cursorBlink: true, cursorStyle: 'bar', fontSize: 13,
          fontFamily: "'JetBrains Mono','Fira Code',Menlo,Monaco,monospace",
          scrollback: 5000, allowProposedApi: true,
          rightClickSelectsWord: true, macOptionClickForcesSelection: true,
        })
        const fitAddon = new FitAddon()
        term.loadAddon(fitAddon)
        term.loadAddon(new WebLinksAddon())
        ;(term as any).__fitAddon = fitAddon
        term.open(termEl)

        const doFit = () => { try { fitAddon.fit() } catch {} }
        // Connect once terminal has real dimensions, with fallback timeout
        let connected = false
        const tryConnect = () => {
          doFit()
          if (!connected && term.cols > 0 && term.rows > 0) {
            connected = true
            connectPane(pane.id, pane.sessionName, pane.windowIdx, term, termEl)
          }
        }
        const ro = new ResizeObserver(tryConnect)
        ro.observe(termEl)
        // Retry at multiple delays to catch late layout
        setTimeout(tryConnect, 80)
        setTimeout(tryConnect, 250)
        setTimeout(tryConnect, 600)
        // Fallback: if terminal still has no dimensions after 1.2s, connect anyway
        // (ResizeObserver will send a resize event once the layout settles)
        setTimeout(() => {
          if (!connected) {
            connected = true
            connectPane(pane.id, pane.sessionName, pane.windowIdx, term, termEl)
          }
        }, 1200)
        ;(paneEl as any).__resizeObserver = ro
      }
    }
  }, [activeId, tabs, prefs.theme, connectPane, unassignPane, getCells])

  // ─── Keyboard shortcuts ─────────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey

      // Ctrl+Tab → next tab (may be captured by browser)
      if (mod && e.key === 'Tab' && !e.shiftKey && tabs.length > 1) {
        e.preventDefault()
        const idx = tabs.findIndex(t => t.id === activeId)
        const next = tabs[(idx + 1) % tabs.length]
        setActiveId(next.id)
        return
      }

      // Ctrl+Shift+Tab → previous tab (may be captured by browser)
      if (mod && e.key === 'Tab' && e.shiftKey && tabs.length > 1) {
        e.preventDefault()
        const idx = tabs.findIndex(t => t.id === activeId)
        const prev = tabs[(idx - 1 + tabs.length) % tabs.length]
        setActiveId(prev.id)
        return
      }

      // Alt+ArrowRight → next tab
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight' && tabs.length > 1) {
        e.preventDefault()
        const idx = tabs.findIndex(t => t.id === activeId)
        const nextIdx = (idx + 1) % tabs.length
        setActiveId(tabs[nextIdx].id)
        // Focus first pane's terminal in the new tab
        setTimeout(() => {
          const cells = getCells(tabs[nextIdx])
          for (const c of cells) {
            if (c.sessionName) {
              const lp = livePanesRef.current.get(c.id)
              if (lp) { lp.term.focus(); break }
            }
          }
        }, 50)
        return
      }

      // Alt+ArrowLeft → previous tab
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft' && tabs.length > 1) {
        e.preventDefault()
        const idx = tabs.findIndex(t => t.id === activeId)
        const prevIdx = (idx - 1 + tabs.length) % tabs.length
        setActiveId(tabs[prevIdx].id)
        setTimeout(() => {
          const cells = getCells(tabs[prevIdx])
          for (const c of cells) {
            if (c.sessionName) {
              const lp = livePanesRef.current.get(c.id)
              if (lp) { lp.term.focus(); break }
            }
          }
        }, 50)
        return
      }

      // Alt+1..9 → jump to tab by position
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        e.preventDefault()
        const num = parseInt(e.key) - 1
        if (num < tabs.length) {
          const tab = tabs[num]
          setActiveId(tab.id)
          // Focus first pane's terminal
          setTimeout(() => {
            const cells = getCells(tab)
            for (const c of cells) {
              if (c.sessionName) {
                const lp = livePanesRef.current.get(c.id)
                if (lp) { lp.term.focus(); break }
              }
            }
          }, 50)
        }
        return
      }

      // Ctrl+W → close current tab
      if (mod && e.key === 'w' && !e.shiftKey && activeId) {
        e.preventDefault()
        closeTab(activeId)
        return
      }

      // Alt+Shift+Arrow → move focus between all open panes in the active split grid.
      // Skip empty cells/missing terminals and wrap until a real pane is found.
      if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && activeTab &&
          (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const cols = activeTab.cols
        const rows = activeTab.rows
        const cells = getCells(activeTab)
        if (cells.length <= 1) return

        const isOpenPane = (idx: number) => {
          const cell = cells[idx]
          return !!cell?.sessionName && !!livePanesRef.current.get(cell.id)
        }

        let focusedIdx = -1
        for (let i = 0; i < cells.length; i++) {
          const lp = livePanesRef.current.get(cells[i].id)
          if (lp && lp.termEl.contains(document.activeElement as Node)) {
            focusedIdx = i
            break
          }
        }

        // If focus is outside any pane, start from the first open pane.
        if (focusedIdx < 0) focusedIdx = cells.findIndex((_, i) => isOpenPane(i))
        if (focusedIdx < 0) return

        const openIndexes = cells.map((_, i) => i).filter(isOpenPane)
        if (openIndexes.length <= 1) return

        const currentOpenPos = openIndexes.includes(focusedIdx)
          ? openIndexes.indexOf(focusedIdx)
          : 0
        const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown'
        const targetOpenPos = forward
          ? (currentOpenPos + 1) % openIndexes.length
          : (currentOpenPos - 1 + openIndexes.length) % openIndexes.length
        const targetIdx = openIndexes[targetOpenPos]
        const targetLp = livePanesRef.current.get(cells[targetIdx].id)
        if (targetLp) {
          e.preventDefault()
          targetLp.term.focus()
        }
        return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tabs, activeId, closeTab])

  // ─── Picker sessions ────────────────────────────────────
  const pickerSessions = sessions
  // Sessions already open in some tab (to avoid duplicates)
  const openSessions = new Set<string>()
  for (const tab of tabs) {
    for (const p of tab.panes) {
      if (p.sessionName) openSessions.add(p.sessionName)
    }
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ position: 'relative' }}>
      {/* Tab bar */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 0,
        background: 'var(--card)', borderBottom: '1px solid var(--border)',
        flexShrink: 0, minHeight: 32, overflowX: 'auto',
      }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted-foreground)', padding: '0 10px', whiteSpace: 'nowrap' }}>tabs</span>
        {(() => {
          // Count totals for the header
          let totalWaiting = 0, totalErrors = 0
          tabs.forEach(t => { const s = getTabStatus(t); totalWaiting += s.waiting; totalErrors += s.error_ })
          return (totalWaiting > 0 || totalErrors > 0) ? (
            <span style={{
              fontSize: 10, fontWeight: 600, marginLeft: -4, padding: '1px 6px', borderRadius: 10,
              background: totalWaiting > 0 ? 'var(--warning)' : 'var(--destructive)',
              color: '#000', whiteSpace: 'nowrap',
            }}>
              {totalWaiting > 0 && `${totalWaiting} ⏳`}
              {totalWaiting > 0 && totalErrors > 0 && ' · '}
              {totalErrors > 0 && `${totalErrors} ✗`}
            </span>
          ) : null
        })()}
        {tabs.map(tab => {
          const st = getTabStatus(tab)
          const needsAttn = st.waiting > 0
          const hasError = st.error_ > 0
          return (
          <div key={tab.id} style={{
            display: 'flex', alignItems: 'center', gap: 4,
            padding: '4px 8px', fontSize: 12, cursor: 'pointer',
            background: tab.id === activeId ? 'var(--background)' : needsAttn ? 'color-mix(in oklch, var(--warning) 6%, transparent)' : 'transparent',
            borderRight: '1px solid var(--border)',
            borderBottom: tab.id === activeId ? '2px solid var(--primary)' : needsAttn ? '2px solid var(--warning)' : '2px solid transparent',
            color: tab.id === activeId ? 'var(--foreground)' : 'var(--muted-foreground)',
            whiteSpace: 'nowrap', userSelect: 'none',
            fontWeight: tab.id === activeId ? 600 : 400,
          }}
            onClick={() => {
              setActiveId(tab.id)
              persistLastOpened({ ...lastOpened, [tab.id]: Date.now() })
              // Focus first pane's terminal after tab switch
              setTimeout(() => {
                const cells = getCells(tab)
                for (const c of cells) {
                  if (c.sessionName) {
                    const lp = livePanesRef.current.get(c.id)
                    if (lp) { lp.term.focus(); break }
                  }
                }
              }, 80)
            }}
            onDoubleClick={() => startRename(tab)}
            title={tab.cols + '×' + tab.rows + ' — ' + tab.panes.filter(p => p.sessionName).length + ' sesiones — doble click para renombrar'}
          >
            {/* Activity indicator dot */}
            {needsAttn && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--warning)', flexShrink: 0,
                animation: 'pulse 1.5s ease-in-out infinite' }} />
            )}
            {hasError && !needsAttn && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--destructive)', flexShrink: 0 }} />
            )}
            {st.active && !needsAttn && !hasError && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)', flexShrink: 0,
                animation: 'pulse 1.5s ease-in-out infinite' }} />
            )}
            {st.busy && !needsAttn && !hasError && !st.active && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--primary)', flexShrink: 0 }} />
            )}
            {st.attached && !needsAttn && !hasError && !st.active && !st.busy && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)', flexShrink: 0, opacity: 0.5 }} />
            )}
            {editingId === tab.id ? (
              <input value={editValue} onChange={e => setEditValue(e.target.value)}
                onBlur={commitRename} onKeyDown={e => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setEditingId(null) }}
                autoFocus style={{ width: Math.max(editValue.length * 8 + 16, 60), background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--primary)', borderRadius: 3, padding: '0 4px', fontSize: 12, outline: 'none' }} />
            ) : (
              <span style={{ fontSize: 12 }}>
                {tab.customName || deriveTabName(tab, sessions)}
                {st.waiting > 0 && <span style={{ fontSize: 9, marginLeft: 4, color: 'var(--warning)', fontWeight: 600 }}>{st.waiting}</span>}
              </span>
            )}
            <span onClick={e => { e.stopPropagation(); closeTab(tab.id) }}
              style={{ cursor: 'pointer', color: 'var(--muted-foreground)', fontSize: 14, padding: '0 2px', lineHeight: 1 }}
              title="Close tab">×</span>
          </div>
        )})}
        <button onClick={() => setShowPicker(p => !p)} style={{ padding: '4px 10px', fontSize: 16, cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--muted-foreground)', fontWeight: 600, flexShrink: 0 }} title="Add tab">+</button>
        <span style={{ flex: 1 }} />
        {activeTab && (
          <button onClick={() => onFullscreen(tabs.findIndex(t => t.id === activeTab.id))}
            style={{ padding: '2px 8px', fontSize: 14, cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--muted-foreground)', flexShrink: 0 }}
            title="Fullscreen slideshow">⛶</button>
        )}
        {activeTab && (
          <button onClick={() => setShowGridPicker(p => !p)}
            style={{ padding: '2px 8px', fontSize: 11, cursor: 'pointer', background: showGridPicker ? 'var(--secondary)' : 'transparent', border: '1px solid var(--border)', borderRadius: 3, color: 'var(--muted-foreground)', flexShrink: 0 }}
            title="Cambiar disposición del grid">
            ▦ {activeTab.cols}×{activeTab.rows}
          </button>
        )}
        <button onClick={onNavigateSplit} style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--muted-foreground)', flexShrink: 0 }}>{'\u2B20'} Overview</button>
      </div>

      {/* Session picker */}
      {showPicker && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 199 }} onClick={() => { setShowPicker(false); setPickTarget(null) }} />
          <div style={{ position: 'absolute', top: 36, right: 60, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 6, padding: 8, minWidth: 240, maxHeight: '50vh', overflowY: 'auto', zIndex: 200, boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
            <div style={{ color: 'var(--muted-foreground)', marginBottom: 6, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              {pickTarget ? 'Asignar sesión a la celda' : 'Añadir pestaña'}
            </div>
            {pickerSessions.length === 0 ? (
              <div style={{ color: 'var(--muted-foreground)', fontSize: 12, padding: 8 }}>No hay sesiones</div>
            ) : pickerSessions.map(s => {
              const alreadyOpen = openSessions.has(s.name)
              const wins = s.windows || []
              return (
                <div key={s.name}>
                  <button onClick={() => {
                    if (pickTarget) assignPane(pickTarget.tabId, pickTarget.paneId, s.name)
                    else if (!alreadyOpen) addTab(s.name)
                  }} style={{
                    ...pickerBtn,
                    opacity: alreadyOpen ? 0.5 : 1,
                    cursor: alreadyOpen && !pickTarget ? 'default' : 'pointer',
                  }} title={alreadyOpen && !pickTarget ? 'Ya está abierta en una pestaña' : undefined}>
                    {alreadyOpen ? '✅' : '⬤'} {s.name} — sesión completa{alreadyOpen && !pickTarget ? ' (abierta)' : ''}
                  </button>
                  {wins.map(w => (
                    <button key={`${s.name}:${w.index}`}
                      onClick={() => {
                        if (pickTarget) assignPane(pickTarget.tabId, pickTarget.paneId, s.name, w.index)
                        else addTab(s.name, w.index)
                      }}
                      style={{ ...pickerBtn, paddingLeft: 22, fontSize: 11, color: 'var(--muted-foreground)' }}>{'└'} {s.name}:{w.index}{w.name ? ` (${w.name})` : ''}</button>
                  ))}
                </div>
              )
            })}
          </div>
        </>
      )}

      {/* Grid picker */}
      {showGridPicker && activeTab && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 199 }} onClick={() => setShowGridPicker(false)} />
          <div style={{ position: 'absolute', top: 36, right: 60, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 6, padding: 12, zIndex: 200, boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
            <div style={{ color: 'var(--muted-foreground)', marginBottom: 8, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>Disposición del grid</div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted-foreground)', marginBottom: 4 }}>Columnas</div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {[1,2,3,4,5,6].map(n => (
                    <button key={n} onClick={() => setGridSize(activeTab.id, n, activeTab.rows)}
                      style={{
                        width: 28, height: 28, borderRadius: 4, cursor: 'pointer', fontSize: 12,
                        background: activeTab.cols === n ? 'var(--primary)' : 'var(--secondary)',
                        border: activeTab.cols === n ? '1px solid var(--primary)' : '1px solid var(--border)',
                        color: activeTab.cols === n ? 'var(--primary-foreground)' : 'var(--foreground)',
                      }}>{n}</button>
                  ))}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted-foreground)', marginBottom: 4 }}>Filas</div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {[1,2,3,4,5,6].map(n => (
                    <button key={n} onClick={() => setGridSize(activeTab.id, activeTab.cols, n)}
                      style={{
                        width: 28, height: 28, borderRadius: 4, cursor: 'pointer', fontSize: 12,
                        background: activeTab.rows === n ? 'var(--primary)' : 'var(--secondary)',
                        border: activeTab.rows === n ? '1px solid var(--primary)' : '1px solid var(--border)',
                        color: activeTab.rows === n ? 'var(--primary-foreground)' : 'var(--foreground)',
                      }}>{n}</button>
                  ))}
                </div>
              </div>
            </div>
            <div style={{ marginTop: 8, display: 'flex', justifyContent: 'center' }}>
              <div style={{ display: 'grid', gap: 2, padding: 4, background: 'var(--background)', borderRadius: 4,
                gridTemplateColumns: `repeat(${activeTab.cols}, 14px)`,
                gridTemplateRows: `repeat(${activeTab.rows}, 14px)` }}>
                {Array.from({ length: activeTab.cols * activeTab.rows }).map((_, i) => {
                  const pane = activeTab.panes[i]
                  const filled = pane?.sessionName
                  return <div key={i} style={{
                    background: filled ? 'var(--primary)' : 'var(--border)', borderRadius: 2, width: 14, height: 14,
                    opacity: filled ? 1 : 0.4,
                  }} />
                })}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Terminal grid */}
      <div className="flex-1 overflow-hidden" style={{ background: 'var(--background)', position: 'relative' }}>
        {tabs.length === 0 ? (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted-foreground)', fontSize: 14, flexDirection: 'column', gap: 8 }}>
            <div>No hay pestañas abiertas</div>
            <button onClick={() => setShowPicker(true)} style={{ padding: '6px 14px', borderRadius: 4, cursor: 'pointer', background: 'var(--primary)', color: 'var(--primary-foreground)', border: 'none', fontSize: 13 }}>+ Añadir pestaña</button>
          </div>
        ) : (
          <div ref={gridRef} style={{ width: '100%', height: '100%', display: 'grid', gap: 4, padding: 4 }} />
        )}
      </div>
    </div>
  )
}

const pickerBtn: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px',
  background: 'none', border: 'none', color: 'var(--foreground)', cursor: 'pointer',
  borderRadius: 3, fontSize: 12,
}
