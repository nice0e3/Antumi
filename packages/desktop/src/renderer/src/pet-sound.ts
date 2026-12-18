import type { PetEventKind } from './pet-events'

let context: AudioContext | null = null

declare global {
  interface Window { webkitAudioContext?: typeof AudioContext }
}

export function playPetSound(kind: PetEventKind): void {
  try {
    if (typeof window === 'undefined') return
    const Audio = window.AudioContext ?? window.webkitAudioContext
    if (!Audio) return
    context ??= new Audio()
    const audio = context
    const play = () => {
      const notes = kind === 'completed' ? [523.25, 659.25] : kind === 'failed' ? [329.63, 261.63] : [440, 587.33]
      notes.forEach((frequency, i) => {
        const oscillator = audio.createOscillator()
        const gain = audio.createGain()
        const at = audio.currentTime + i * 0.13
        oscillator.type = 'sine'
        oscillator.frequency.setValueAtTime(frequency, at)
        gain.gain.setValueAtTime(0, at)
        gain.gain.linearRampToValueAtTime(0.055, at + 0.012)
        gain.gain.exponentialRampToValueAtTime(0.001, at + 0.14)
        oscillator.connect(gain)
        gain.connect(audio.destination)
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect() }
        oscillator.start(at)
        oscillator.stop(at + 0.15)
      })
    }
    if (audio.state === 'suspended') void audio.resume().then(play).catch(() => {})
    else play()
  } catch {
    // Audio may be unavailable or blocked by the host.
  }
}
