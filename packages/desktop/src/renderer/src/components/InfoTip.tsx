import { useState } from 'react'
import { InfoIcon } from './icons'

// A tip's widest, and roughly how tall its text runs: about 22 characters a line of 17px.
const TIP_WIDTH = 288
const tipHeight = (text: string) => Math.ceil(text.length / 22) * 17 + 16

// The longer why of a setting, on hover or focus, so a form reads as a list of choices. It opens
// towards whichever side of the scrolling area around it (the nearest [data-tip-area]) has room,
// as it stands when pointed at: an icon in a right column would have its tip cut off opening right,
// one near the bottom opening down.
export function InfoTip({ text }: { text: string }) {
  const [place, setPlace] = useState<{ right: boolean; up: boolean }>({ right: true, up: false })
  const fit = (icon: HTMLElement) => {
    const box = icon.getBoundingClientRect()
    const area = (icon.closest('[data-tip-area]') ?? document.documentElement).getBoundingClientRect()
    const toRight = area.right - box.left
    const below = area.bottom - box.bottom
    setPlace({ right: toRight >= TIP_WIDTH || toRight >= box.right - area.left, up: below < tipHeight(text) && box.top - area.top > below })
  }
  // data-tooltip's four corners: right and down is align start, left and down the default, right
  // and up side top, left and up side top-end.
  const corner = place.up ? { 'data-tooltip-side': place.right ? 'top' : 'top-end' } : place.right ? { 'data-tooltip-align': 'start' } : {}
  return <span className="agent-profile-info info-tip" tabIndex={0} aria-label={text} data-tooltip={text} {...corner}
    onPointerEnter={(event) => fit(event.currentTarget)} onFocus={(event) => fit(event.currentTarget)}><InfoIcon /></span>
}
