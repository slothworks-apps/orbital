/** Whether a click on the desk's floor, and not on a mat or a control on it, is one that may close what is open. */
export function isFloorClick(target: EventTarget, current: EventTarget): boolean {
  return target === current || (target instanceof Element && target.hasAttribute('data-desk-floor'))
}
