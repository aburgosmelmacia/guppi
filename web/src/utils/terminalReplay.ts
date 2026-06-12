import type { Terminal } from '@xterm/xterm'

export interface InitialTerminalReplayWriter {
  write(data: string | ArrayBuffer | Uint8Array): void
  dispose(): void
}

interface InitialTerminalReplayOptions {
  /** Time without new chunks before flushing the initial tmux redraw. */
  idleMs?: number
  /** Maximum time to coalesce chunks before starting a flush. */
  maxBatchMs?: number
  /** Reveal an empty terminal if the PTY never sends initial data. */
  emptyRevealMs?: number
}

const encoder = new TextEncoder()

function toBytes(data: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof data === 'string') return encoder.encode(data)
  if (data instanceof Uint8Array) return data
  return new Uint8Array(data)
}

function joinChunks(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const joined = new Uint8Array(total)
  let offset = 0

  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }

  return joined
}

/**
 * Hide and coalesce the initial tmux attach redraw so xterm.js does not visibly
 * scroll through the whole session history while parsing the first burst.
 */
export function createInitialTerminalReplayWriter(
  term: Terminal,
  container: HTMLElement,
  options: InitialTerminalReplayOptions = {}
): InitialTerminalReplayWriter {
  const idleMs = options.idleMs ?? 120
  const maxBatchMs = options.maxBatchMs ?? 800
  const emptyRevealMs = options.emptyRevealMs ?? 1500
  const target = container.querySelector<HTMLElement>('.xterm') ?? container
  const previousOpacity = target.style.opacity

  let disposed = false
  let replaying = true
  let writing = false
  let receivedData = false
  let pending: Uint8Array[] = []
  let idleTimer: number | undefined
  let maxTimer: number | undefined
  let emptyRevealTimer: number | undefined

  target.style.opacity = '0'

  const clearTimer = (timer: number | undefined) => {
    if (timer !== undefined) window.clearTimeout(timer)
  }

  const clearTimers = () => {
    clearTimer(idleTimer)
    clearTimer(maxTimer)
    clearTimer(emptyRevealTimer)
    idleTimer = undefined
    maxTimer = undefined
    emptyRevealTimer = undefined
  }

  const reveal = () => {
    if (disposed || !replaying) return
    replaying = false
    clearTimers()
    pending = []

    // Wait one frame after the parser callback so the viewport can be forced to
    // the final line before the terminal becomes visible again.
    term.scrollToBottom()
    window.requestAnimationFrame(() => {
      if (disposed) return
      term.scrollToBottom()
      target.style.opacity = previousOpacity
    })
  }

  const scheduleFlush = () => {
    clearTimer(idleTimer)
    idleTimer = window.setTimeout(flush, idleMs)
    if (maxTimer === undefined) {
      maxTimer = window.setTimeout(flush, maxBatchMs)
    }
  }

  const flush = () => {
    if (disposed || !replaying || writing) return

    clearTimer(idleTimer)
    clearTimer(maxTimer)
    idleTimer = undefined
    maxTimer = undefined

    if (pending.length === 0) {
      reveal()
      return
    }

    const chunk = joinChunks(pending)
    pending = []
    writing = true

    term.write(chunk, () => {
      writing = false
      if (disposed || !replaying) return
      term.scrollToBottom()

      if (pending.length > 0) {
        scheduleFlush()
        return
      }

      reveal()
    })
  }

  emptyRevealTimer = window.setTimeout(() => {
    if (!receivedData) reveal()
  }, emptyRevealMs)

  return {
    write(data: string | ArrayBuffer | Uint8Array) {
      if (disposed) return

      if (!replaying) {
        term.write(typeof data === 'string' || data instanceof Uint8Array ? data : new Uint8Array(data))
        return
      }

      if (!receivedData) {
        receivedData = true
        clearTimer(emptyRevealTimer)
        emptyRevealTimer = undefined
      }

      pending.push(toBytes(data))
      scheduleFlush()
    },

    dispose() {
      if (disposed) return
      disposed = true
      clearTimers()
      pending = []
      target.style.opacity = previousOpacity
    },
  }
}
