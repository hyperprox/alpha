'use client'

// =============================================================================
//  HyperProx — the changelog of an update
//
//  The release notes of every version between the installed one and the one an update would install, newest first and
//  grouped by version. The lines that need a decision (a breaking change, a migration, a deprecation) are picked out at
//  the top and the version that holds them is open and marked. When no notes could be read it says "No changelog
//  available" and still links to the full notes. Only https links are ever drawn.
// =============================================================================

import type { UpdatesAppNote } from '@hyperprox/types'
import { Badge, Notice } from './ui'
import { changelogView } from '@/lib/app-update'

const safeHref = (u?: string | null) => (u && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null)

export function ChangelogList({ notes, notesUrl, name }: { notes: UpdatesAppNote[]; notesUrl?: string | null; name?: string }) {
  const v = changelogView(notes)
  const full = safeHref(notesUrl)
  return (
    <section aria-label={`Changelog${name ? ` for ${name}` : ''}`} className="space-y-2 text-sm" style={{ color: 'var(--text-soft)' }}>
      {v.empty && <p style={{ color: 'var(--text-muted)' }}>No changelog available.</p>}
      {v.breaking.length > 0 && (
        <Notice tone="warn">
          <b>Check before updating:</b>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{v.breaking.map((b, i) => <li key={i}><span className="font-mono text-xs">{b.version}</span> {b.line}</li>)}</ul>
        </Notice>
      )}
      {v.groups.map(g => (
        <details key={g.version} open={g.breaking} className="rounded-md border px-3 py-2" style={{ borderColor: g.breaking ? 'var(--warn)' : 'var(--border)' }}>
          <summary className="cursor-pointer font-mono text-xs">
            {g.version} {g.breaking && <Badge tone="warn">breaking change</Badge>}
          </summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs">{g.text || '(no notes for this version)'}</pre>
          {safeHref(g.url) && <a className="text-xs underline" href={safeHref(g.url)!} target="_blank" rel="noopener noreferrer">This version's notes</a>}
        </details>
      ))}
      {full && <p><a className="text-xs underline" href={full} target="_blank" rel="noopener noreferrer">Full release notes</a></p>}
    </section>
  )
}
