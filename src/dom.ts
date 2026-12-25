/** Small helpers for reading DOM events, shared by the components. */

/** The numeric value of the input an event came from. */
export function numberFrom(event: Event): number {
  return Number((event.target as HTMLInputElement).value)
}

/** Whether a key event came from a field that takes text, so global shortcuts must leave it alone. */
export function isTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  const tag = el?.tagName
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || el?.isContentEditable === true
}

/** Input types that hold no typed text, so they have no undo of their own. */
const TEXTLESS_INPUTS = ['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset']

/**
 * Whether a key event came from a field with its own undo, i.e. one that is typed into. A
 * menu or a checkbox is a field to `isTextField` (it uses Space and the letters), but Ctrl+Z
 * means nothing to it.
 */
export function hasOwnUndo(target: EventTarget | null): boolean {
  if (!isTextField(target)) return false
  const el = target as HTMLElement
  if (el.tagName === 'SELECT') return false
  return el.tagName !== 'INPUT' || !TEXTLESS_INPUTS.includes((el as HTMLInputElement).type)
}

/**
 * Take focus off the field being edited, if any, committing what was typed. For presses that
 * prevent the browser's default, which would otherwise leave the field focused and swallowing
 * the global shortcuts.
 */
export function leaveField() {
  const el = document.activeElement
  if (isTextField(el)) (el as HTMLElement).blur()
}
