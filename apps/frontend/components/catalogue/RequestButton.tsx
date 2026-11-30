'use client'

import { styles } from '@/components/visual/kit'
import { requestFor, requestLink, type RequestsView } from '@/lib/plugin-requests'

/** "Request a plug-in" for an item with none, or "Add your vote" when an issue already exists. A plain link to GitHub:
 *  the person files it with their own account; HyperProx sends only the app name and id. */
export function RequestButton({ view, id, app, turnkey = false }: { view: RequestsView | null; id: string; app: string; turnkey?: boolean }) {
  if (!view) return null
  const ex = requestFor(view.requests, id, app)
  const href = ex ? ex.url : requestLink(view.repo, { app, id, turnkey })
  return (
    <a className={styles.btn} href={href} target="_blank" rel="noreferrer noopener" onClick={e => e.stopPropagation()}
      title="Opens GitHub in a new tab. Only the app name and id are sent; you file it with your own account."
      style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
      {ex ? `Add your vote · 👍 ${ex.votes}` : 'Request a plug-in'}
    </a>
  )
}
