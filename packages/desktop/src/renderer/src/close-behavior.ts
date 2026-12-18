import { create } from 'zustand'
import { DEFAULT_CLOSE_BEHAVIOR, type CloseBehavior, type CloseConfirmAction } from '../../shared/close-behavior'
import { getCloseBehavior, onCloseBehaviorChanged, onCloseConfirmRequest, respondCloseConfirm, setCloseBehavior } from './desktop-bridge'

type CloseBehaviorStore = {
  supported: boolean
  behavior: CloseBehavior
  confirmOpen: boolean
  submitting: boolean
}

const useCloseBehaviorStore = create<CloseBehaviorStore>()(() => ({
  supported: false,
  behavior: DEFAULT_CLOSE_BEHAVIOR,
  confirmOpen: false,
  submitting: false
}))

let started = false
let revision = 0
let promptVersion = 0

// Starts once in the main window: subscribes to main's tray/close pushes and loads the saved choice.
export function startCloseBehavior(): void {
  if (started) return
  started = true
  onCloseBehaviorChanged((behavior) => {
    revision += 1
    useCloseBehaviorStore.setState({ behavior })
  })
  onCloseConfirmRequest(() => {
    promptVersion += 1
    useCloseBehaviorStore.setState({ confirmOpen: true })
  })
  const initialRevision = revision
  void getCloseBehavior().then((state) => {
    useCloseBehaviorStore.setState((current) => ({
      supported: state.supported,
      behavior: revision === initialRevision ? state.behavior : current.behavior
    }))
  })
}

export function useCloseBehavior(): CloseBehavior {
  return useCloseBehaviorStore((state) => state.behavior)
}

export function useCloseBehaviorSupported(): boolean {
  return useCloseBehaviorStore((state) => state.supported)
}

export function useCloseConfirmOpen(): boolean {
  return useCloseBehaviorStore((state) => state.confirmOpen)
}

export function useCloseConfirmSubmitting(): boolean {
  return useCloseBehaviorStore((state) => state.submitting)
}

export async function updateCloseBehavior(next: CloseBehavior): Promise<void> {
  const current = useCloseBehaviorStore.getState()
  if (!current.supported) return
  const previous = current.behavior
  const ticket = ++revision
  useCloseBehaviorStore.setState({ behavior: next })
  const state = await setCloseBehavior(next)
  if (revision !== ticket) return
  if (state.supported) useCloseBehaviorStore.setState({ supported: true, behavior: state.behavior })
  else useCloseBehaviorStore.setState({ behavior: previous })
}

export async function submitCloseConfirm(action: CloseConfirmAction, remember: boolean): Promise<void> {
  const current = useCloseBehaviorStore.getState()
  if (!current.confirmOpen || current.submitting) return
  const version = promptVersion
  useCloseBehaviorStore.setState({ submitting: true })
  try {
    await respondCloseConfirm({ action, remember: action === 'cancel' ? false : remember })
  } catch {
    // Main may have already canceled the prompt or closed; release the modal state either way.
  } finally {
    useCloseBehaviorStore.setState((state) => ({
      submitting: false,
      confirmOpen: promptVersion === version ? false : state.confirmOpen
    }))
  }
}
