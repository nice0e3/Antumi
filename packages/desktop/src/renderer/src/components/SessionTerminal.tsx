import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useCore } from '../core-store'
import { acquirePooledTerminal, type AcquiredTerminal } from './terminal-pool'
import { attachTerminalSession } from './terminal-session'
import { terminalSelectionPlace, trackTerminalSelection, type TerminalSelectionPoint } from './terminal-selection'

const ignore = () => {}

// selectionAction: shown by a passage just selected with the mouse, until it is cleared, the view
// scrolls or the user types; dismiss puts it away. hidden keeps the terminal, and what it shows, for
// when it is shown again.
export function SessionTerminal({ sessionId, hidden = false, selectionAction }: { sessionId: string; hidden?: boolean; selectionAction?: (dismiss: () => void) => ReactNode }) {
  const slot = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const acquiredRef = useRef<AcquiredTerminal | null>(null)
  const rpc = useCore((s) => s.rpc)
  const [picked, setPicked] = useState<TerminalSelectionPoint | null>(null)
  const dismiss = useCallback(() => setPicked(null), [])

  // Mounts synchronously before paint so warm pooled terminals appear on the very first frame
  // without a blank flash, and cold attaches start their RPC immediately.
  useLayoutEffect(() => {
    const slotElement = slot.current
    const bounds = frame.current
    if (!slotElement || !bounds || !rpc) {
      return
    }
    const acquired = acquirePooledTerminal(rpc, sessionId, slotElement)
    acquiredRef.current = acquired
    const { host, term, sessionState, sendSize } = acquired
    // Opened by the user, so keystrokes should reach the shell at once.
    if (!hidden) term.focus()

    const stopSession = attachTerminalSession({ rpc, term, sessionId, state: sessionState, sendSize })
    const input = term.onData((data) => {
      setPicked(null)
      void rpc.call('sessions.write', { sessionId, data }).catch(ignore)
    })
    const stopPicking = trackTerminalSelection({ element: host, frame: bounds, getSelection: () => term.getSelection(), onPicked: setPicked })
    const selection = term.onSelectionChange(() => { if (!term.hasSelection()) setPicked(null) })
    const scroll = term.onScroll(() => setPicked(null))
    return () => {
      stopSession()
      input.dispose()
      stopPicking()
      selection.dispose()
      scroll.dispose()
      acquired.release()
      acquiredRef.current = null
    }
  }, [rpc, sessionId])

  useEffect(() => {
    if (hidden) {
      setPicked(null)
      return
    }
    acquiredRef.current?.term.focus()
  }, [hidden])

  // FitAddon sizes rows from the host's box and ignores its padding, so the
  // padding and background live on a frame around a padding-free host.
  return (
    <div className="terminal-frame" ref={frame} hidden={hidden}>
      <div className="terminal-slot" ref={slot} />
      {picked && selectionAction && <SelectionAction at={picked} frame={frame.current}>{selectionAction(dismiss)}</SelectionAction>}
    </div>
  )
}

function SelectionAction({ at, frame, children }: { at: TerminalSelectionPoint; frame: HTMLDivElement | null; children: ReactNode }) {
  const action = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState(at)
  useLayoutEffect(() => {
    const element = action.current
    if (!element || !frame) return
    const position = () => setPlace(terminalSelectionPlace({
      at,
      frame: { width: frame.clientWidth, height: frame.clientHeight },
      action: { width: element.offsetWidth, height: element.offsetHeight }
    }))
    position()
    const observer = new ResizeObserver(position)
    observer.observe(element)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [at, frame])
  return <div ref={action} className="terminal-selection-action" style={{ left: place.x, top: place.y }}>{children}</div>
}
