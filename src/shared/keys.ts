/** Electron accelerator from a key press, or null for a bare modifier, Escape, or no modifier. */
export function acceleratorFrom(e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift', 'Escape'].includes(e.key) || !(e.metaKey || e.ctrlKey || e.altKey)) return null
  const named: Record<string, string> = { Space: 'Space', Enter: 'Return', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`' }
  // The physical key, so Option does not turn Y into ¥.
  const k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : /^F\d{1,2}$/.test(e.code) ? e.code : named[e.code]
  if (!k) return null
  return [e.metaKey && 'CommandOrControl', e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+')
}
/** "CommandOrControl+Shift+P" → "⇧⌘P", in the order macOS shows them. */
export function formatAccelerator(a: string) {
  const parts = a.split('+'), key = parts.pop() ?? '', m = new Set(parts.map((p) => p.toLowerCase()))
  const sym: Record<string, string> = { Return: '↩', Space: 'Space', Up: '↑', Down: '↓', Left: '←', Right: '→', Backspace: '⌫', Delete: '⌦', Tab: '⇥' }
  const ctrl = m.has('control') || m.has('ctrl'), cmd = m.has('commandorcontrol') || m.has('cmdorctrl') || m.has('command') || m.has('cmd') || m.has('super')
  return `${ctrl ? '⌃' : ''}${m.has('alt') || m.has('option') ? '⌥' : ''}${m.has('shift') ? '⇧' : ''}${cmd ? '⌘' : ''}${sym[key] ?? key.toUpperCase()}`
}
