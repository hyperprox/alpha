'use client'

// A small Copy button: puts text on the clipboard and says "Copied" for a moment. If the browser refuses
// (an insecure page, blocked permission) it says so instead of looking as though it worked.

import { useState } from 'react'

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall back below */ }
  try {
    const el = document.createElement('textarea')
    el.value = text; el.setAttribute('readonly', ''); el.style.position = 'fixed'; el.style.opacity = '0'
    document.body.appendChild(el); el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch { return false }
}

export function CopyButton({ text, label = 'Copy', title }: { text: string; label?: string; title?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'failed'>('idle')
  const press = async () => {
    setState((await copyText(text)) ? 'ok' : 'failed')
    setTimeout(() => setState('idle'), 2000)
  }
  return (
    <button type="button" onClick={() => void press()} title={title} className="text-xs font-mono px-2 py-1 rounded"
      style={{ background: 'transparent', color: state === 'failed' ? 'var(--crit-2)' : 'var(--accent)', border: '1px solid var(--border-strong)', cursor: 'pointer' }}>
      {state === 'ok' ? 'Copied' : state === 'failed' ? 'Copy failed: select it by hand' : label}
    </button>
  )
}
