import { useRef, useCallback, useState, useEffect } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { ClipboardAddon, type IClipboardProvider, type ClipboardSelectionType } from '@xterm/addon-clipboard'
import { usePreferences } from './usePreferences'
import { getXtermTheme } from '../theme'
import '@xterm/xterm/css/xterm.css'

// Monotonically increasing ID to track which connection is "current"
let nextConnId = 0

// Upload a file via guppi's upload API and insert the path into the terminal
async function uploadFile(file: File, ws: WebSocket | null): Promise<void> {
  const form = new FormData()
  form.append('file', file)
  try {
    const res = await fetch('/api/upload', { method: 'POST', body: form })
    const data = await res.json()
    if (data.path && ws && ws.readyState === WebSocket.OPEN) {
      const text = (file.type.startsWith('image/') ? data.path : '"' + data.path + '"') + ' '
      ws.send(new TextEncoder().encode(text))
    }
  } catch {}
}

// Pending clipboard text to write on the next user interaction.
// Clipboard API requires user activation; OSC 52 and selection events arrive
// asynchronously, so we stash the text and flush it on the next mousedown/keydown.
let pendingClipboard: string | null = null

// Synchronous fallback using execCommand('copy') — works inside and outside
// user-gesture context in most browsers because the textarea selection counts
// as a copy-eligible action.
function execCommandCopy(text: string): boolean {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.left = '-9999px'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch { /* ignored */ }
  document.body.removeChild(ta)
  return ok
}

// Try to write to clipboard immediately; on failure, use execCommand fallback;
// if that also fails, stash for deferred write on next user gesture.
function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard) {
    return navigator.clipboard.writeText(text).catch(() => {
      if (!execCommandCopy(text)) {
        pendingClipboard = text
      }
    })
  }
  if (!execCommandCopy(text)) {
    pendingClipboard = text
  }
  return Promise.resolve()
}

// Flush any stashed clipboard text — call from a user gesture handler.
function flushPendingClipboard(): void {
  if (pendingClipboard !== null) {
    const text = pendingClipboard
    pendingClipboard = null
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {
        if (!execCommandCopy(text)) {
          pendingClipboard = text
        }
      })
    } else if (!execCommandCopy(text)) {
      pendingClipboard = text
    }
  }
}

// Request clipboard-write permission so future writes don't require user activation.
// Chromium grants this persistently once allowed; Firefox/Safari ignore it (harmless).
function requestClipboardPermission(): void {
  navigator.permissions?.query({ name: 'clipboard-write' as PermissionName }).catch(() => {})
}

// Custom clipboard provider that uses the fallback copy for OSC 52 writes
const clipboardProvider: IClipboardProvider = {
  readText(selection: ClipboardSelectionType): Promise<string> {
    if (selection !== 'c') return Promise.resolve('')
    return navigator.clipboard?.readText?.() ?? Promise.resolve('')
  },
  writeText(selection: ClipboardSelectionType, text: string): Promise<void> {
    if (selection !== 'c') return Promise.resolve()
    return copyToClipboard(text)
  },
}

export function useTerminal(sessionName: string, hostId?: string) {
  const termRef = useRef<Terminal | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const containerRef = useRef<HTMLElement | null>(null)
  const reconnectTimer = useRef<number | undefined>(undefined)
  const activeConnId = useRef(0)
  const [termConnected, setTermConnected] = useState(false)
  const { prefs } = usePreferences()

  const cleanupWs = useCallback(() => {
    if (wsRef.current) {
      // Nullify handlers BEFORE closing to prevent ghost reconnects
      wsRef.current.onclose = null
      wsRef.current.onerror = null
      wsRef.current.onmessage = null
      wsRef.current.close()
      wsRef.current = null
    }
  }, [])

  const connect = useCallback((container: HTMLElement) => {
    // Invalidate any previous connection's reconnect attempts
    const connId = ++nextConnId
    activeConnId.current = connId

    // Clean up any existing terminal and WS
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current)
      reconnectTimer.current = undefined
    }
    cleanupWs()
    if (termRef.current) {
      termRef.current.dispose()
    }

    containerRef.current = container

    const xtermTheme = getXtermTheme(prefs.theme)
    const fontFamily = `'${prefs.terminal.font_family}', 'JetBrains Mono', 'Fira Code', Menlo, Monaco, monospace`

    // Create terminal with theme from preferences
    const term = new Terminal({
      theme: xtermTheme,
      fontSize: prefs.terminal.font_size,
      fontFamily,
      cursorBlink: true,
      scrollback: prefs.terminal.scrollback,
      allowProposedApi: true,
      rightClickSelectsWord: true,
      macOptionClickForcesSelection: true,
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())
    term.loadAddon(new ClipboardAddon(undefined, clipboardProvider))

    termRef.current = term
    fitAddonRef.current = fitAddon
    // DEBUG: expose for diagnostics (remove after debugging)
    ;(window as any).__term = term

    term.open(container)

    // Request clipboard-write permission early so OSC 52 writes may work directly
    requestClipboardPermission()

    // Cmd/Ctrl+C: copy selection to clipboard if text is selected,
    // otherwise let it pass through as SIGINT.
    // Also flush any pending clipboard on every keydown (user gesture context).
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown') {
        flushPendingClipboard()
      }
      // Don't let xterm process global app shortcuts (quick switcher, overview, etc.)
      if (e.type === 'keydown' && (e.metaKey || e.ctrlKey)) {
        const key = e.key.toLowerCase()
        if (!e.shiftKey && (key === 'k' || key === 'p' || key === 'h' ||
            key === 'l' || key === ',' || key === '\\' || key === ' ')) {
          return false
        }
        if (e.shiftKey && (key === '/' || key === '?')) {
          return false
        }
      }
      // Shift+Enter → send CSI u escape sequence for multi-line input.
      // Using native DOM listener because attachCustomKeyEventHandler
      // may not fire before xterm.js processes Shift+Enter internally.
      if ((e.metaKey || e.ctrlKey) && e.key === 'c' && e.type === 'keydown') {
        const selection = term.getSelection()
        if (selection) {
          // Direct user gesture — clipboard write succeeds without stashing
          navigator.clipboard?.writeText(selection)
          term.clearSelection()
          return false // prevent sending to terminal
        }
        // Explicitly send SIGINT (0x03) — iPad/tablets may not translate
        // Ctrl+C correctly, causing it to act as Enter instead
        const currentWs = wsRef.current
        if (currentWs && currentWs.readyState === WebSocket.OPEN) {
          currentWs.send(new Uint8Array([0x03]))
        }
        return false
      }
      return true
    })

    // Auto-copy to clipboard on selection (like iTerm2 / most terminal emulators)
    term.onSelectionChange(() => {
      const selection = term.getSelection()
      if (selection) {
        copyToClipboard(selection)
      }
    })

    // Flush deferred clipboard writes on mouse interaction (capture phase
    // to intercept before xterm.js can stopPropagation)
    container.addEventListener('mousedown', flushPendingClipboard, true)
    container.addEventListener('keydown', flushPendingClipboard, true)

        // Suppress browser's native context menu so right-click passes through to tmux
    container.addEventListener('contextmenu', (e) => {
      e.preventDefault()
    })

    // Shift+Enter → send CSI u escape sequence for multi-line input.
    // Uses native DOM listener on the container to intercept before xterm.js.
    const onShiftEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !e.shiftKey) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const ws = wsRef.current
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode('\x1b[13;2u'))
      }
    }
    container.addEventListener('keydown', onShiftEnter, true)
    ;(term as any).__shiftEnterHandler = onShiftEnter

    // Multi-line paste + image paste: intercept paste at document level
    const onDocPaste = (e: ClipboardEvent) => {
      if (!container.contains(e.target as Node)) return
      const ws = wsRef.current
      if (!ws || ws.readyState !== WebSocket.OPEN) return

      e.preventDefault()
      e.stopImmediatePropagation()

      // Try navigator.clipboard API first (handles images on Linux)
      if (navigator.clipboard?.read) {
        navigator.clipboard.read().then(async (clipItems) => {
          for (const ci of clipItems) {
            for (const type of ci.types) {
              if (type.startsWith('image/')) {
                const blob = await ci.getType(type)
                const ext = type.split('/')[1] || 'png'
                const file = new File([blob], `clipboard-${Date.now()}.${ext}`, { type })
                const form = new FormData(); form.append('file', file)
                const res = await fetch('/api/upload', { method: 'POST', body: form })
                const data = await res.json()
                if (data.path && ws.readyState === WebSocket.OPEN) {
                  ws.send(new TextEncoder().encode(data.path + ' '))
                }
                return
              }
            }
          }
        }).catch(() => {})
      }

      // Fallback: check clipboardData items (works for Ctrl+C/V images on Windows/Mac)
      const items = e.clipboardData?.items
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile()
            if (file) {
              const ext = file.type.split('/')[1] || 'png'
              const renamed = new File([file], `clipboard-${Date.now()}.${ext}`, { type: file.type })
              const form = new FormData(); form.append('file', renamed)
              fetch('/api/upload', { method: 'POST', body: form })
                .then(r => r.json())
                .then(data => {
                  if (data.path && ws.readyState === WebSocket.OPEN) {
                    ws.send(new TextEncoder().encode(data.path + ' '))
                  }
                }).catch(() => {})
              return
            }
          }
        }
      }

      // Paste as text (with newline replacement for multi-line)
      const text = e.clipboardData?.getData('text/plain')
      if (!text) return
      ws.send(new TextEncoder().encode(text.replace(/\r?\n/g, '\x1b[13;2u')))
    }
    document.addEventListener('paste', onDocPaste, true)
    ;(term as any).__docPasteHandler = onDocPaste

    // Fit terminal to container — retry a few times to handle layout settling
    const doFit = () => {
      try {
        if (container.clientWidth > 0 && container.clientHeight > 0) {
          fitAddon.fit()
        }
      } catch {}
    }
    doFit()
    requestAnimationFrame(doFit)
    setTimeout(doFit, 100)
    setTimeout(doFit, 300)

    // Get initial dimensions
    const cols = term.cols || 80
    const rows = term.rows || 24

    // Connect WebSocket for this session
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const hostParam = hostId ? `&host=${encodeURIComponent(hostId)}` : ''
    const wsUrl = `${protocol}//${window.location.host}/ws/session?name=${encodeURIComponent(sessionName)}&cols=${cols}&rows=${rows}${hostParam}`
    const ws = new WebSocket(wsUrl)
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws

    ws.onopen = () => {
      // Stale connection — a newer connect() was called
      if (activeConnId.current !== connId) {
        ws.close()
        return
      }
      setTermConnected(true)
    }

    // After the initial history dump settles, scroll to bottom.
    // This prevents the long "scroll from old to new" animation.
    let initialScrollDone = false
    const scrollToBottom = () => { if (!initialScrollDone) { initialScrollDone = true; term.scrollToBottom() } }
    const scrollTimer = setTimeout(scrollToBottom, 500)
    ws.onmessage = (evt) => {
      if (evt.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(evt.data))
      } else {
        term.write(evt.data)
      }
      if (!initialScrollDone) { clearTimeout(scrollTimer); setTimeout(scrollToBottom, 200) }
    }

    ws.onclose = () => {
      // Only handle if this is still the active connection
      if (activeConnId.current !== connId) return
      // Don't flash the disconnect overlay if the page is just hidden
      if (!document.hidden) {
        setTermConnected(false)
      }
      // If hidden (e.g. iPad app switch), defer reconnect until page is visible again
      if (document.hidden) {
        const onVisible = () => {
          if (activeConnId.current !== connId) return
          document.removeEventListener('visibilitychange', onVisible)
          window.removeEventListener('pageshow', onVisible)
          if (containerRef.current && activeConnId.current === connId) {
            connect(containerRef.current)
          }
        }
        document.addEventListener('visibilitychange', onVisible)
        window.addEventListener('pageshow', onVisible)
      } else if (containerRef.current) {
        reconnectTimer.current = window.setTimeout(() => {
          if (containerRef.current && activeConnId.current === connId) {
            connect(containerRef.current)
          }
        }, 2000)
      }
    }

    ws.onerror = (err) => {
      console.error(`Terminal WS error: session ${sessionName}`, err)
    }

    // Forward keystrokes as binary messages.
    // Replace newlines with CSI u Shift+Enter for multi-line input in pi.
    term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        const processed = data.includes('\n') ? data.replace(/\r?\n/g, '\x1b[13;2u') : data
        const encoder = new TextEncoder()
        ws.send(encoder.encode(processed))
      }
    })

    // Send resize events as JSON text messages
    term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }))
      }
    })

    // Drag & drop file upload
    containerRef.current = container
    const dropHandler = (e: DragEvent) => {
      if (!container.contains(e.target as Node)) return
      e.preventDefault()
      const file = e.dataTransfer?.files?.[0]
      if (!file) return
      const form = new FormData()
      form.append('file', file)
      uploadFile(file, ws)
    }
    const dragOverHandler = (e: DragEvent) => {
      if (container.contains(e.target as Node)) e.preventDefault()
    }
    document.addEventListener('dragover', dragOverHandler, true)
    document.addEventListener('drop', dropHandler, true)
    ;(term as any).__dragHandlers = { dragOverHandler, dropHandler }
  }, [sessionName, hostId, cleanupWs, prefs.theme, prefs.terminal.font_size, prefs.terminal.font_family, prefs.terminal.scrollback])

  const disconnect = useCallback(() => {
    // Invalidate any active connection
    activeConnId.current = ++nextConnId
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current)
      reconnectTimer.current = undefined
    }
    cleanupWs()
    if (termRef.current) {
      // Cleanup drag handlers
      const handlers = (termRef.current as any).__dragHandlers
      if (handlers) {
        document.removeEventListener('dragover', handlers.dragOverHandler, true)
        document.removeEventListener('drop', handlers.dropHandler, true)
      }
      // Cleanup paste handler
      const pasteH = (termRef.current as any).__docPasteHandler
      if (pasteH) document.removeEventListener('paste', pasteH, true)
      // Cleanup shift+enter handler
      const seH = (termRef.current as any).__shiftEnterHandler
      if (seH) containerRef.current?.removeEventListener('keydown', seH, true)
      termRef.current.dispose()
      termRef.current = null
    }
    containerRef.current = null
  }, [cleanupWs])

  const fit = useCallback(() => {
    if (fitAddonRef.current && containerRef.current) {
      try {
        if (containerRef.current.clientWidth > 0 && containerRef.current.clientHeight > 0) {
          fitAddonRef.current.fit()
        }
      } catch {}
    }
  }, [])

  const focus = useCallback(() => {
    termRef.current?.focus()
  }, [])

  // Update terminal theme when preferences change (e.g. dark/light toggle)
  useEffect(() => {
    if (termRef.current) {
      const newTheme = getXtermTheme(prefs.theme)
      termRef.current.options.theme = newTheme
      termRef.current.refresh(0, termRef.current.rows - 1)
    }
  }, [prefs.theme])

  return { termRef, connect, disconnect, fit, focus, termConnected }
}
