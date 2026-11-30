// Words for the "Set up email" wizard: what mail will do after the change, and what happened when it stopped half way.

export interface MxRow { priority: number; data: string }

const bare = (h: string) => h.replace(/\.$/, '')

/** One line saying where mail will go, lowest priority number first. */
export function mailDestination(domain: string, rows: MxRow[]): string {
  const hosts = [...rows].sort((a, b) => a.priority - b.priority).map(r => bare(r.data))
  return `Mail for ${domain} will go to ${hosts.length > 1 ? `${hosts[0]} first, then ${hosts.slice(1).join(', ')}` : hosts[0] ?? 'nowhere'}.`
}

/** The message after a run that did not finish: which records exist now, which did not get made, and why. */
export function mxFailureText(made: MxRow[], failed: MxRow, why: string, notTried: MxRow[]): string {
  const list = (rows: MxRow[]) => rows.map(r => `${bare(r.data)} (priority ${r.priority})`).join(', ')
  return [
    `Stopped at ${bare(failed.data)}: ${why}.`,
    made.length ? `Already made and still live: ${list(made)}.` : 'Nothing was made.',
    notTried.length ? `Not tried: ${list(notTried)}.` : '',
    'Nothing old was removed. Press Create again to finish; records that already exist are not made twice.',
  ].filter(Boolean).join(' ')
}
