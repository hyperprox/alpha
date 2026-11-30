// Plug-in requests in the Catalogue: the link that opens a pre-filled GitHub issue, and matching the open ones back to
// an item. Only the app name, its catalogue id and a TurnKey yes/no go in the link; nothing about the cluster.

import { useEffect, useState } from 'react'

export interface PluginRequest { app: string; catalogueId: string; number: number; url: string; votes: number }
export interface RequestsView { repo: string; requests: PluginRequest[]; fetchedAt: string | null; ok: boolean }

/** The new-issue link for an app. The repository comes from the API (one constant there), never from this file. */
export function requestLink(repo: string, o: { app: string; id: string; turnkey: boolean }): string {
  const q = new URLSearchParams({ template: 'plugin_request.yml', labels: 'plugin-request', title: `Plug-in request: ${o.app}`, app: o.app, catalogue_id: o.id, turnkey: o.turnkey ? 'Yes' : 'No' })
  return `https://github.com/${repo}/issues/new?${q.toString()}`
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

/** The open request for an item: its catalogue id, else its name. */
export function requestFor(requests: PluginRequest[], id: string, app: string): PluginRequest | null {
  return requests.find(r => r.catalogueId && r.catalogueId === id.toLowerCase()) ?? requests.find(r => norm(r.app) === norm(app)) ?? null
}

/** Most requested first; everything else keeps its order. */
export function byDemand<T>(items: T[], votes: (t: T) => number): T[] {
  return items.map((t, i) => ({ t, i, v: votes(t) })).sort((a, b) => b.v - a.v || a.i - b.i).map(x => x.t)
}

let shared: Promise<RequestsView | null> | null = null
export function usePluginRequests(): RequestsView | null {
  const [v, setV] = useState<RequestsView | null>(null)
  useEffect(() => {
    let live = true
    shared ??= fetch('/api/catalogue/plugin-requests').then(r => r.json()).then(j => (j?.success ? j.data as RequestsView : null)).catch(() => null)
    void shared.then(x => { if (live) setV(x) })
    return () => { live = false }
  }, [])
  return v
}
