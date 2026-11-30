// =============================================================================
//  HyperProx — plug-in requests: what people have asked for, read from the public GitHub issues
//
//  The Catalogue offers "Request a plug-in" on every item that has none. The request is a GitHub issue the person
//  files from their own account (a plain link; HyperProx holds no token and sends no cluster data, only the app name and
//  catalogue id). This reads the open issues back, unauthenticated and cached for about six hours, so the Catalogue can
//  show how many people want each one. When GitHub does not answer, the last good answer is kept, or nothing is shown.
// =============================================================================

/** The one place the repository is named. When the project is renamed, change this line (and the site's copy). */
export const PLUGIN_REQUEST_REPO = 'hyperprox/hyperprox'
export const PLUGIN_REQUEST_LABEL = 'plugin-request'
export const CACHE_MS = 6 * 60 * 60_000

export interface PluginRequest { app: string; catalogueId: string; number: number; url: string; votes: number }

/** One issue from GitHub's list -> a request, or null when it is not one. Never trusts a field's type. */
export function requestOf(issue: any, repo = PLUGIN_REQUEST_REPO): PluginRequest | null {
  if (!issue || typeof issue !== 'object' || issue.pull_request) return null
  const number = Number(issue.number)
  const title = typeof issue.title === 'string' ? issue.title : ''
  if (!Number.isInteger(number) || number < 1) return null
  const app = title.replace(/^plug-?in request:\s*/i, '').trim().slice(0, 80)
  if (!app) return null
  const body = typeof issue.body === 'string' ? issue.body : ''
  // A GitHub issue form renders "### Catalogue id\n\n<value>".
  const id = /###\s*Catalogue id\s*\n+\s*([a-z0-9][a-z0-9._-]{0,63})/i.exec(body)?.[1]?.toLowerCase() ?? ''
  const votes = Math.max(0, Math.min(1_000_000, Number(issue.reactions?.['+1']) || 0))
  return { app, catalogueId: id, number, url: `https://github.com/${repo}/issues/${number}`, votes }
}

export function parseRequests(list: unknown, repo = PLUGIN_REQUEST_REPO): PluginRequest[] {
  return (Array.isArray(list) ? list : []).map(i => requestOf(i, repo)).filter((r): r is PluginRequest => r !== null)
    .sort((a, b) => b.votes - a.votes || a.number - b.number)
}

export interface RequestsView { repo: string; requests: PluginRequest[]; fetchedAt: string | null; ok: boolean }

export type Fetcher = (url: string) => Promise<unknown>
const realFetch: Fetcher = async url => {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'HyperProx' } })
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`)
  return r.json()
}

export class RequestsCache {
  private at = 0
  private view: RequestsView = { repo: PLUGIN_REQUEST_REPO, requests: [], fetchedAt: null, ok: false }
  constructor(private fetcher: Fetcher = realFetch, private now: () => number = Date.now) {}
  async get(): Promise<RequestsView> {
    if (this.view.fetchedAt && this.now() - this.at < CACHE_MS) return this.view
    // A failed try is not retried for ten minutes, so a GitHub outage is not hammered by every page load.
    if (!this.view.fetchedAt && this.at && this.now() - this.at < 10 * 60_000) return this.view
    try {
      const list = await this.fetcher(`https://api.github.com/repos/${PLUGIN_REQUEST_REPO}/issues?labels=${PLUGIN_REQUEST_LABEL}&state=open&per_page=100`)
      this.view = { repo: PLUGIN_REQUEST_REPO, requests: parseRequests(list), fetchedAt: new Date(this.now()).toISOString(), ok: true }
    } catch {
      this.view = { ...this.view, ok: this.view.fetchedAt !== null }
    }
    this.at = this.now()
    return this.view
  }
}
export const requestsCache = new RequestsCache()
