import { useLayoutEffect, useRef } from 'react'

export function useCompactToolbar() {
  const bar = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = bar.current
    if (!element) return
    // Measure with every label visible so a wider bar can restore them without flicker.
    const measure = () => {
      element.removeAttribute('data-compact')
      element.setAttribute('data-measuring', '')
      const style = getComputedStyle(element)
      const children = [...element.children]
      const needed = children.reduce((width, child) => {
        const childStyle = getComputedStyle(child)
        return width + child.getBoundingClientRect().width + (parseFloat(childStyle.marginLeft) || 0) + (parseFloat(childStyle.marginRight) || 0)
      }, parseFloat(style.columnGap) * Math.max(0, children.length - 1))
      const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      element.toggleAttribute('data-compact', needed > available + 1)
      element.removeAttribute('data-measuring')
    }
    let frame = 0
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure) }
    const resize = new ResizeObserver(schedule)
    resize.observe(element)
    const content = new MutationObserver(schedule)
    content.observe(element, { subtree: true, childList: true, characterData: true })
    document.fonts.addEventListener('loadingdone', schedule)
    measure()
    return () => {
      resize.disconnect()
      content.disconnect()
      document.fonts.removeEventListener('loadingdone', schedule)
      cancelAnimationFrame(frame)
    }
  }, [])
  return bar
}
