import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { type Session } from '../hooks/useSessions'
import { type ToolEvent } from '../hooks/useToolEvents'
import { type ActivitySnapshot } from '../hooks/useActivity'
import { usePreferences } from '../hooks/usePreferences'
import { getXtermTheme } from '../theme'
import { uploadFile } from '../hooks/useTerminal'
import '@xterm/xterm/css/xterm.css'

// ─── Types ────────────────────────────────────────────────
export interface TabInfo {
  id: string
  name: string
  sessionName: string
  taskTitle?: string
  windowIdx: number | null
  needsAttention: boolean
  hasError: boolean
  active: boolean
}
interface FullscreenViewProps {
  tabs: TabInfo[]
  initialIndex: number
  sessions: Session[]
  onExit: () => void
  onEmpty?: () => void
  onKillSession?: (sessionName: string) => Promise<void>
  onRenameSession?: (oldName: string, newName: string) => Promise<void>
  onActiveSessionChange?: (sessionName: string) => void
  getSessionEvents: (session: string) => ToolEvent[]
  getSessionActivity: (session: string) => ActivitySnapshot | undefined
}

// Keep summary state outside React so re-renders/remounts cannot trigger re-generation.
const globalSummaryCache = new Map<string, string>()
const globalLoadingSessions = new Set<string>()
const globalPreloadedSessions = new Set<string>()
const FOCUS_TIME_KEY = 'guppi:focus-time-seconds'
const FOCUS_SUMMARY_WIDTH_KEY = 'fullscreen-summary-width'
const FOCUS_SUMMARY_COLLAPSED_KEY = 'fullscreen-summary-hidden'
const MIN_SUMMARY_WIDTH = 180
const MAX_SUMMARY_WIDTH = 600

function clampSummaryWidth(value: number): number {
  return Math.max(MIN_SUMMARY_WIDTH, Math.min(MAX_SUMMARY_WIDTH, value))
}

function loadSummaryWidth(): number {
  try {
    const raw = localStorage.getItem(FOCUS_SUMMARY_WIDTH_KEY)
    const parsed = raw ? Number(raw) : NaN
    return Number.isFinite(parsed) ? clampSummaryWidth(parsed) : 360
  } catch { return 360 }
}

function saveSummaryWidth(value: number) {
  try { localStorage.setItem(FOCUS_SUMMARY_WIDTH_KEY, String(clampSummaryWidth(value))) } catch {}
}

function loadSummaryCollapsed(): boolean {
  try { return localStorage.getItem(FOCUS_SUMMARY_COLLAPSED_KEY) === '1' } catch { return false }
}

function saveSummaryCollapsed(value: boolean) {
  try { localStorage.setItem(FOCUS_SUMMARY_COLLAPSED_KEY, value ? '1' : '0') } catch {}
}

function loadFocusTimes(): Record<string, number> {
  try {
    const raw = localStorage.getItem(FOCUS_TIME_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch { return {} }
}

function saveFocusTimes(times: Record<string, number>) {
  try { localStorage.setItem(FOCUS_TIME_KEY, JSON.stringify(times)) } catch {}
}

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

function matchesSearch(query: string, text: string): boolean {
  const q = normalizeSearchText(query).trim()
  if (!q) return true
  const haystack = normalizeSearchText(text)
  return q.split(/\s+/).every(part => haystack.includes(part))
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`
  return `${sec}s`
}

function renderClickableText(text: string) {
  const urlRe = /(https?:\/\/[^\s<>()]+|www\.[^\s<>()]+)/gi
  const parts: any[] = []
  let last = 0
  let match: RegExpExecArray | null
  while ((match = urlRe.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index))
    let raw = match[0]
    let trailing = ''
    while (/[.,;:!?)]$/.test(raw)) {
      trailing = raw.slice(-1) + trailing
      raw = raw.slice(0, -1)
    }
    const href = raw.startsWith('www.') ? `https://${raw}` : raw
    parts.push(
      <a key={`${match.index}-${raw}`} href={href} target="_blank" rel="noreferrer"
        style={{ color: 'var(--primary)', textDecoration: 'underline', textUnderlineOffset: 2 }}>
        {raw}
      </a>
    )
    if (trailing) parts.push(trailing)
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

// ─── Component ────────────────────────────────────────────
export function FullscreenView({
  tabs, initialIndex, sessions, onExit, onEmpty, onKillSession, onRenameSession, onActiveSessionChange,
  getSessionEvents, getSessionActivity,
}: FullscreenViewProps) {
  const { prefs } = usePreferences()
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const bottomBarRef = useRef<HTMLDivElement>(null)
  const tabButtonRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
  const contentRef = useRef<HTMLDivElement>(null)
  const [currentIdx, setCurrentIdx] = useState(Math.max(0, Math.min(initialIndex, tabs.length - 1)))

  const currentTab = tabs[currentIdx]
  const sessionName = currentTab?.sessionName || ''
  const [summary, setSummary] = useState<string>('')
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryError, setSummaryError] = useState<string | null>(null)
  const [summaryWidth, setSummaryWidth] = useState(loadSummaryWidth)
  const [summaryCollapsed, setSummaryCollapsed] = useState(loadSummaryCollapsed)
  const [resizingSummary, setResizingSummary] = useState(false)
  const [killing, setKilling] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [nowMs, setNowMs] = useState(Date.now())
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchIdx, setSearchIdx] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const focusTimesRef = useRef<Record<string, number>>(loadFocusTimes())
  const focusStartedAtRef = useRef(Date.now())
  const currentSessionRef = useRef(sessionName)
  const previousSessionRef = useRef<string>('')
  currentSessionRef.current = sessionName

  const baseFocusSeconds = sessionName ? (focusTimesRef.current[sessionName] || 0) : 0
  const liveFocusSeconds = sessionName ? Math.floor((nowMs - focusStartedAtRef.current) / 1000) : 0
  const currentFocusSeconds = baseFocusSeconds + liveFocusSeconds
  const filteredSearchTabs = useMemo(() => {
    return tabs.filter(t => matchesSearch(searchQuery, `${t.name} ${t.sessionName} ${t.taskTitle || ''}`))
  }, [tabs, searchQuery])

  const toggleSummaryCollapsed = () => {
    setSummaryCollapsed(prev => {
      const next = !prev
      saveSummaryCollapsed(next)
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')))
      return next
    })
  }

  const startSummaryResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (summaryCollapsed) return
    e.preventDefault()
    ;(e.currentTarget as HTMLDivElement).setPointerCapture?.(e.pointerId)
    setResizingSummary(true)
  }

  useEffect(() => {
    if (!resizingSummary) return
    const onMove = (e: PointerEvent) => {
      const rect = contentRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      setSummaryWidth(clampSummaryWidth(e.clientX - rect.left))
    }
    const onUp = () => setResizingSummary(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [resizingSummary])

  useEffect(() => {
    saveSummaryWidth(summaryWidth)
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')))
  }, [summaryWidth])

  useEffect(() => {
    if (!resizingSummary) return
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
    }
  }, [resizingSummary])

  useEffect(() => {
    onActiveSessionChange?.(sessionName)
  }, [sessionName, onActiveSessionChange])

  // ─── Fetch AI summary (cached per session) ─────────────
  const fetchSummary = async (name: string, force = false) => {
    if (!name) return
    if (!force && globalSummaryCache.has(name)) return  // already cached
    if (globalLoadingSessions.has(name)) return          // already loading
    globalLoadingSessions.add(name)
    if (name === currentSessionRef.current) {
      setSummaryLoading(true)
      setSummaryError(null)
    }
    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 35000)
      const currentTitle = tabs.find(t => t.sessionName === name)?.taskTitle || ''
      const qs = new URLSearchParams({ name })
      if (currentTitle) qs.set('title', currentTitle)
      if (force) qs.set('force', '1')
      const res = await fetch(`/api/session/summarize?${qs.toString()}`, {
        signal: controller.signal,
        credentials: 'include',
      })
      clearTimeout(timeout)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const data = await res.json()
      if (data.error) throw new Error(data.error)
      if (!data.summary) throw new Error('Empty summary')
      globalSummaryCache.set(name, data.summary)
      if (name === currentSessionRef.current) {
        setSummary(data.summary)
        setSummaryError(null)
      }
    } catch (e: any) {
      if (name === currentSessionRef.current) {
        if (e.name === 'AbortError') {
          setSummaryError('Timeout')
        } else {
          setSummaryError(e.message || 'Error')
        }
      }
    } finally {
      globalLoadingSessions.delete(name)
      if (name === currentSessionRef.current) setSummaryLoading(false)
    }
  }

  const flushFocusTime = (name: string) => {
    if (!name) return
    const elapsed = Math.max(0, Math.floor((Date.now() - focusStartedAtRef.current) / 1000))
    if (elapsed <= 0) return
    focusTimesRef.current = {
      ...focusTimesRef.current,
      [name]: (focusTimesRef.current[name] || 0) + elapsed,
    }
    saveFocusTimes(focusTimesRef.current)
    focusStartedAtRef.current = Date.now()
  }

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [])

  // Preload summaries for all tabs in background (concurrent, limited)
  useEffect(() => {
    const load = async () => {
      const names = tabs.map(t => t.sessionName).filter(Boolean)
      for (const name of names) {
        if (!globalPreloadedSessions.has(name)) {
          globalPreloadedSessions.add(name)
          fetchSummary(name)
          await new Promise(r => setTimeout(r, 300))
        }
      }
    }
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Show summary on session change and refresh the session being left in background.
  useEffect(() => {
    const previous = previousSessionRef.current
    if (previous && previous !== sessionName) {
      flushFocusTime(previous)
      globalSummaryCache.delete(previous)
      fetchSummary(previous, true)
    }
    focusStartedAtRef.current = Date.now()
    setNowMs(Date.now())
    previousSessionRef.current = sessionName

    if (!sessionName) return
    const cached = globalSummaryCache.get(sessionName)
    if (cached) {
      setSummary(cached)
      setSummaryError(null)
      setSummaryLoading(false)
    } else {
      setSummary('')
      fetchSummary(sessionName)
    }
  }, [currentIdx])

  // When leaving focus mode, refresh the last viewed session without blocking navigation.
  useEffect(() => {
    return () => {
      const name = currentSessionRef.current
      if (!name) return
      flushFocusTime(name)
      globalSummaryCache.delete(name)
      const qs = new URLSearchParams({ name, force: '1' })
      fetch(`/api/session/summarize?${qs.toString()}`, {
        credentials: 'include',
        keepalive: true,
      }).catch(() => {})
    }
  }, [])

  // ─── Connect terminal ─────────────────────────────────
  useEffect(() => {
    if (!containerRef.current || !sessionName) return

    // Cleanup old
    if (wsRef.current) { wsRef.current.onclose = null; wsRef.current.close() }
    if (termRef.current) termRef.current.dispose()

    const container = containerRef.current
    const xtermTheme = getXtermTheme(prefs.theme)
    const fontFamily = `'${prefs.terminal.font_family}', 'JetBrains Mono', 'Fira Code', Menlo, Monaco, monospace`

    const term = new Terminal({
      theme: xtermTheme, cursorBlink: true, cursorStyle: 'bar',
      fontSize: 13, fontFamily,
      scrollback: prefs.terminal.scrollback,
      allowProposedApi: true,
      rightClickSelectsWord: true, macOptionClickForcesSelection: true,
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())
    termRef.current = term

    term.open(container)
    // Fit immediately and on any container resize
    const doFit = () => {
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        try { fitAddon.fit() } catch {}
      }
    }
    doFit()
    requestAnimationFrame(doFit)
    setTimeout(doFit, 100)
    setTimeout(doFit, 300)
    setTimeout(doFit, 600)
    const resizeObserver = new ResizeObserver(doFit)
    resizeObserver.observe(container)

    const cols = term.cols || 80
    const rows = term.rows || 24

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    let url = `${proto}//${window.location.host}/ws/session?name=${encodeURIComponent(sessionName)}&cols=${cols}&rows=${rows}`
    if (currentTab.windowIdx != null) url += `&window=${currentTab.windowIdx}`
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws

    // After the initial history dump settles, scroll to bottom.
    let initialScrollDone = false
    const scrollToBottom = () => { if (!initialScrollDone) { initialScrollDone = true; term.scrollToBottom() } }
    const scrollTimer = setTimeout(scrollToBottom, 500)

    ws.onmessage = e => {
      if (e.data instanceof ArrayBuffer) term.write(new Uint8Array(e.data))
      else term.write(e.data as string)
      if (!initialScrollDone) { clearTimeout(scrollTimer); setTimeout(scrollToBottom, 200) }
    }

    // Shift+Enter must behave like the other terminal views: send CSI-u Shift+Enter
    // before xterm turns it into a plain Enter.
    const onShiftEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !e.shiftKey) return
      e.preventDefault(); e.stopImmediatePropagation()
      if (ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode('\x1b[13;2u'))
    }
    container.addEventListener('keydown', onShiftEnter, true)

    term.onData(d => {
      if (ws.readyState === WebSocket.OPEN) {
        // Plain Enter from xterm is usually "\r" and must stay as Enter to submit.
        // Multiline paste contains "\n"/"\r\n"; convert only those line breaks to Shift+Enter.
        const processed = d.includes('\n') ? d.replace(/\r?\n/g, '\x1b[13;2u') : d
        ws.send(new TextEncoder().encode(processed))
      }
    })

    term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }))
      }
    })

    // Copy on select
    term.onSelectionChange(() => {
      const sel = term.getSelection()
      if (sel) navigator.clipboard?.writeText(sel).catch(() => {})
    })

    // Paste
    const onPaste = (e: ClipboardEvent) => {
      if (!container.contains(e.target as Node)) return
      const text = e.clipboardData?.getData('text/plain')
      if (text) return // let xterm handle text paste

      // Image paste
      e.preventDefault(); e.stopImmediatePropagation()
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      if (navigator.clipboard?.read) {
        navigator.clipboard.read().then(async (clipItems) => {
          for (const ci of clipItems) {
            for (const type of ci.types) {
              if (type.startsWith('image/')) {
                const blob = await ci.getType(type)
                const ext = type.split('/')[1] || 'png'
                const file = new File([blob], `clipboard-${Date.now()}.${ext}`, { type })
                uploadFile(file, ws)
                return
              }
            }
          }
        }).catch(() => {})
      }
      const items = e.clipboardData?.items
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile()
            if (file) uploadFile(file, ws)
          }
        }
      }
    }
    document.addEventListener('paste', onPaste, true)

    // Drag & drop file upload — same behavior as normal/split terminals.
    const dragOverHandler = (e: DragEvent) => {
      if (container.contains(e.target as Node)) e.preventDefault()
    }
    const dropHandler = (e: DragEvent) => {
      if (!container.contains(e.target as Node)) return
      e.preventDefault()
      const file = e.dataTransfer?.files?.[0]
      if (!file || ws.readyState !== WebSocket.OPEN) return
      uploadFile(file, ws)
    }
    document.addEventListener('dragover', dragOverHandler, true)
    document.addEventListener('drop', dropHandler, true)

    // Custom key handler
    term.attachCustomKeyEventHandler((e) => {
      // Let Alt+Arrow / Alt+Shift+Arrow pass through for navigation
      if (e.altKey && !e.metaKey && !e.ctrlKey &&
          (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
          e.type === 'keydown') {
        e.preventDefault()
        return false
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'c' && e.type === 'keydown') {
        const sel = term.getSelection()
        if (sel) { navigator.clipboard?.writeText(sel); term.clearSelection(); return false }
      }
      return true
    })

    return () => {
      clearTimeout(scrollTimer)
      resizeObserver.disconnect()
      container.removeEventListener('keydown', onShiftEnter, true)
      document.removeEventListener('paste', onPaste, true)
      document.removeEventListener('dragover', dragOverHandler, true)
      document.removeEventListener('drop', dropHandler, true)
      if (wsRef.current) { wsRef.current.onclose = null; wsRef.current.close() }
      term.dispose()
    }
  }, [currentIdx, sessionName, prefs.theme, prefs.terminal.font_family, prefs.terminal.scrollback, currentTab?.windowIdx])

  // ─── Auto-focus and keep bottom session bar in sync ───
  useEffect(() => {
    setTimeout(() => {
      termRef.current?.focus()
      const btn = tabButtonRefs.current.get(currentIdx)
      btn?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
    }, 150)
  }, [currentIdx])

  const killCurrentSession = async () => {
    if (!sessionName || !onKillSession || killing) return
    if (!confirm(`¿Matar sesión "${sessionName}"? Desaparecerá de Focus, tabs/splits y la lista de sesiones.`)) return
    setKilling(true)
    try {
      const wasLastTab = tabs.length <= 1
      await onKillSession(sessionName)
      flushFocusTime(sessionName)
      const { [sessionName]: _removed, ...rest } = focusTimesRef.current
      focusTimesRef.current = rest
      saveFocusTimes(focusTimesRef.current)
      globalSummaryCache.delete(sessionName)
      globalPreloadedSessions.delete(sessionName)
      if (wasLastTab) {
        setCurrentIdx(0)
        onEmpty?.()
      } else {
        setCurrentIdx(i => i >= tabs.length - 1 ? 0 : i)
      }
    } finally {
      setKilling(false)
    }
  }

  const renameCurrentSession = async () => {
    if (!sessionName || !onRenameSession || renaming) return
    const next = prompt('Nuevo nombre de sesión:', sessionName)?.trim()
    if (!next || next === sessionName) return
    setRenaming(true)
    try {
      await onRenameSession(sessionName, next)
      const cached = globalSummaryCache.get(sessionName)
      flushFocusTime(sessionName)
      const previousFocusSeconds = focusTimesRef.current[sessionName]
      if (previousFocusSeconds) {
        focusTimesRef.current = { ...focusTimesRef.current, [next]: previousFocusSeconds }
        delete focusTimesRef.current[sessionName]
        saveFocusTimes(focusTimesRef.current)
      }
      focusStartedAtRef.current = Date.now()
      if (cached) {
        globalSummaryCache.set(next, cached)
        globalSummaryCache.delete(sessionName)
      }
      if (globalPreloadedSessions.has(sessionName)) {
        globalPreloadedSessions.delete(sessionName)
        globalPreloadedSessions.add(next)
      }
    } finally {
      setRenaming(false)
    }
  }

  useEffect(() => {
    if (searchOpen) {
      setSearchQuery('')
      setSearchIdx(0)
      requestAnimationFrame(() => searchInputRef.current?.focus())
    }
  }, [searchOpen])

  useEffect(() => { setSearchIdx(0) }, [searchQuery])

  // ─── Keyboard navigation ──────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setSearchOpen(true)
        return
      }

      // Alt+Right → next pane (circular)
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault()
        if (tabs.length > 0) setCurrentIdx(i => (i + 1) % tabs.length)
        return
      }
      // Alt+Left → previous pane (circular)
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        if (tabs.length > 0) setCurrentIdx(i => (i - 1 + tabs.length) % tabs.length)
        return
      }
      // Alt+1..9 → jump
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        e.preventDefault()
        const n = parseInt(e.key) - 1
        if (n < tabs.length) setCurrentIdx(n)
        return
      }
      // Ctrl+W → close
      if ((e.metaKey || e.ctrlKey) && e.key === 'w' && !e.shiftKey) {
        e.preventDefault()
        const newTabs = tabs.filter((_, i) => i !== currentIdx)
        if (newTabs.length === 0) { (onEmpty || onExit)(); return }
        // Remove tab from localStorage
        try {
          const raw = localStorage.getItem('guppi:tabs')
          if (raw) {
            const stored = JSON.parse(raw)
            const filtered = stored.filter((_: any, i: number) => i !== currentIdx)
            localStorage.setItem('guppi:tabs', JSON.stringify(filtered))
          }
        } catch {}
        setCurrentIdx(i => Math.min(i, tabs.length - 2))
        return
      }
      // Do not steal Escape from the terminal/agent. Esc is often used to stop/cancel.
      // Exit Focus via the bottom “Split” button instead.
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [currentIdx, tabs.length, onExit, onEmpty])

  // ─── Render ───────────────────────────────────────────
  const jumpToSearchItem = (tab: TabInfo | undefined) => {
    if (!tab) return
    const idx = tabs.findIndex(t => t.id === tab.id)
    if (idx >= 0) setCurrentIdx(idx)
    setSearchOpen(false)
  }

  return (
    <div className="flex-1 flex flex-col" style={{ background: 'var(--background)', overflow: 'hidden' }}>
      {searchOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: '20vh' }}
          onClick={() => setSearchOpen(false)}>
          <div style={{ width: 520, maxHeight: 420, display: 'flex', flexDirection: 'column', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.35)' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
              <input ref={searchInputRef}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') { e.preventDefault(); setSearchOpen(false) }
                  if (e.key === 'ArrowDown') { e.preventDefault(); setSearchIdx(i => Math.min(i + 1, filteredSearchTabs.length - 1)) }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setSearchIdx(i => Math.max(i - 1, 0)) }
                  if (e.key === 'Enter') { e.preventDefault(); jumpToSearchItem(filteredSearchTabs[searchIdx]) }
                }}
                placeholder="Buscar sesión en Focus…"
                style={{ width: '100%', background: 'transparent', border: 0, outline: 0, color: 'var(--foreground)', fontSize: 15, fontFamily: 'inherit' }} />
            </div>
            <div style={{ overflowY: 'auto', padding: '4px 0' }}>
              {filteredSearchTabs.length === 0 && <div style={{ padding: 16, color: 'var(--muted-foreground)', textAlign: 'center', fontSize: 13 }}>No hay coincidencias</div>}
              {filteredSearchTabs.map((tab, i) => (
                <div key={tab.id} onClick={() => jumpToSearchItem(tab)}
                  onMouseEnter={() => setSearchIdx(i)}
                  style={{ padding: '9px 14px', cursor: 'pointer', background: i === searchIdx ? 'color-mix(in oklch, var(--primary) 15%, transparent)' : 'transparent', color: 'var(--foreground)' }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{tab.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--muted-foreground)' }}>{tab.sessionName}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* Two-panel content */}
      <div ref={contentRef} className="flex-1 flex items-stretch" style={{ minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        {/* Left panel: context / recent activity */}
        <div style={{
          width: summaryCollapsed ? 0 : summaryWidth,
          minWidth: summaryCollapsed ? 0 : MIN_SUMMARY_WIDTH,
          maxWidth: summaryCollapsed ? 0 : MAX_SUMMARY_WIDTH,
          display: 'flex', flexDirection: 'column',
          borderRight: summaryCollapsed ? 0 : '1px solid var(--border)',
          background: 'var(--card)',
          overflow: 'hidden',
          flexShrink: 0,
          transition: resizingSummary ? 'none' : 'width 120ms ease, min-width 120ms ease, max-width 120ms ease',
        }}>
          {/* Header */}
          <div style={{
            padding: '6px 10px', fontSize: 11, fontWeight: 600,
            color: 'var(--muted-foreground)', borderBottom: '1px solid var(--border)',
            display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0,
          }}>
            <button onClick={toggleSummaryCollapsed}
              title="Ocultar resumen"
              style={{
                background: 'transparent', border: '1px solid var(--border)',
                borderRadius: 3, cursor: 'pointer', padding: '2px 6px',
                color: 'var(--foreground)', fontSize: 10,
              }}>
              ◀
            </button>
            <span>{currentTab?.name || sessionName}</span>
            {sessionName && (
              <span title="Tiempo acumulado en Focus para esta sesión" style={{
                color: 'var(--muted-foreground)', fontSize: 10,
                border: '1px solid var(--border)', borderRadius: 999,
                padding: '1px 6px', whiteSpace: 'nowrap',
              }}>
                ⏱ {formatDuration(currentFocusSeconds)}
              </span>
            )}
            {currentTab?.needsAttention && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--warning)',
                animation: 'pulse 1.5s ease-in-out infinite' }} />
            )}
            <span style={{ flex: 1 }} />
            {onRenameSession && (
              <button onClick={renameCurrentSession}
                disabled={renaming || !sessionName}
                title={`Renombrar sesión ${sessionName}`}
                style={{
                  background: 'transparent', border: '1px solid var(--border)',
                  borderRadius: 3, cursor: renaming ? 'default' : 'pointer', padding: '2px 6px',
                  color: 'var(--foreground)', fontSize: 10,
                  opacity: renaming ? 0.5 : 0.8,
                }}>
                {renaming ? '...' : '✎'}
              </button>
            )}
            {onKillSession && (
              <button onClick={killCurrentSession}
                disabled={killing || !sessionName}
                title={`Matar sesión ${sessionName}`}
                style={{
                  background: 'transparent', border: '1px solid var(--border)',
                  borderRadius: 3, cursor: killing ? 'default' : 'pointer', padding: '2px 6px',
                  color: 'var(--destructive)', fontSize: 10,
                  opacity: killing ? 0.5 : 0.8,
                }}>
                {killing ? '...' : '⏻'}
              </button>
            )}
            <button onClick={() => { globalSummaryCache.delete(sessionName); fetchSummary(sessionName, true) }}
              disabled={summaryLoading}
              style={{
                background: 'var(--secondary)', border: '1px solid var(--border)',
                borderRadius: 3, cursor: 'pointer', padding: '2px 6px',
                color: 'var(--foreground)', fontSize: 10,
                opacity: summaryLoading ? 0.5 : 1,
              }}>
              {summaryLoading ? '...' : '🔄'}
            </button>
          </div>
          {/* Summary content */}
          <div style={{
            flex: 1, overflow: 'auto', padding: '8px 10px',
            fontFamily: "'JetBrains Mono','Fira Code',Menlo,Monaco,monospace",
            color: 'var(--foreground)', lineHeight: 1.6,
          }}>
            {summaryLoading && !summary ? (
              <div style={{ fontSize: 12, color: 'var(--muted-foreground)' }}>Generando resumen...</div>
            ) : summaryError ? (
              <div style={{ fontSize: 12, color: 'var(--destructive)' }}>
                Error: {summaryError}
                <div style={{ marginTop: 8 }}>
                  <button onClick={() => { globalSummaryCache.delete(sessionName); fetchSummary(sessionName, true) }}
                    style={{
                      background: 'var(--secondary)', border: '1px solid var(--border)',
                      borderRadius: 4, cursor: 'pointer', padding: '4px 12px',
                      color: 'var(--foreground)', fontSize: 12,
                    }}>
                    Reintentar
                  </button>
                </div>
              </div>
            ) : summary ? (
              <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{renderClickableText(summary)}</div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--muted-foreground)' }}>
                No hay resumen. Pulsa 🔄 para generar uno con IA.
              </div>
            )}
          </div>
        </div>

        {!summaryCollapsed && (
          <div
            onPointerDown={startSummaryResize}
            title="Arrastra para redimensionar el resumen"
            style={{
              width: 7,
              flexShrink: 0,
              cursor: 'col-resize',
              background: resizingSummary ? 'var(--primary)' : 'transparent',
              borderRight: '1px solid var(--border)',
              position: 'relative',
            }}>
            <div style={{
              position: 'absolute', left: 2, top: '50%', transform: 'translateY(-50%)',
              width: 3, height: 42, borderRadius: 999,
              background: resizingSummary ? 'var(--primary-foreground)' : 'var(--border)',
            }} />
          </div>
        )}

        {summaryCollapsed && (
          <button onClick={toggleSummaryCollapsed}
            title="Mostrar resumen"
            style={{
              position: 'absolute', left: 8, top: 10, zIndex: 20,
              background: 'var(--card)', border: '1px solid var(--border)',
              borderRadius: 999, cursor: 'pointer', padding: '4px 8px',
              color: 'var(--foreground)', fontSize: 11,
              boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
            }}>
            Resumen ▶
          </button>
        )}

        {/* Right panel: terminal */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <div ref={containerRef} style={{ flex: 1, minHeight: 0, padding: 2, overflow: 'hidden' }} />
        </div>
      </div>

      {/* Bottom indicator bar */}
      <div ref={bottomBarRef} style={{
        display: 'flex', alignItems: 'center', gap: 6,
        padding: '6px 12px', background: 'var(--card)',
        borderTop: '1px solid var(--border)', flexShrink: 0,
        fontFamily: "'JetBrains Mono','Fira Code',Menlo,Monaco,monospace",
        fontSize: 11, overflowX: 'auto',
      }}>
        <button onClick={onExit} title="Back to split view"
          style={{
            background: 'var(--secondary)', border: '1px solid var(--border)',
            borderRadius: 3, cursor: 'pointer', padding: '2px 8px',
            color: 'var(--foreground)', fontSize: 11, flexShrink: 0,
          }}>
          ⛶ Split
        </button>

        <span style={{ color: 'var(--muted-foreground)', flexShrink: 0 }}>
          {currentIdx + 1}/{tabs.length}
        </span>

        {tabs.map((tab, i) => (
          <button key={tab.id}
            ref={el => { if (el) tabButtonRefs.current.set(i, el); else tabButtonRefs.current.delete(i) }}
            onClick={() => setCurrentIdx(i)}
            style={{
              display: 'flex', alignItems: 'center', gap: 4,
              padding: '2px 8px', borderRadius: 4, cursor: 'pointer',
              background: i === currentIdx ? 'var(--primary)' : 'transparent',
              border: i === currentIdx ? '1px solid var(--primary)' : '1px solid transparent',
              color: i === currentIdx ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
              whiteSpace: 'nowrap', flexShrink: 0,
              fontWeight: i === currentIdx ? 600 : 400,
              fontSize: 11,
            }}
          >
            {tab.needsAttention && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--warning)',
                animation: 'pulse 1.5s ease-in-out infinite' }} />
            )}
            {tab.hasError && !tab.needsAttention && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--destructive)' }} />
            )}
            {tab.active && !tab.needsAttention && !tab.hasError && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)' }} />
            )}
            <span>{tab.name}</span>
            <span style={{ opacity: 0.7, fontSize: 10 }}>⏱ {formatDuration((focusTimesRef.current[tab.sessionName] || 0) + (tab.sessionName === sessionName ? liveFocusSeconds : 0))}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
