// What a QNAP reading says needs doing, as plain sentences with the next step, and the buttons that already exist for it.
// Pure, so it is tested without a page.

import type { Reading } from './QnapVisual'

export interface Attention {
  key: string
  tone: 'bad' | 'warn'
  title: string
  next: string
  /** A button the page already has: a quick SMART test on that bay. */
  smartBay?: number
}

const FULL = 0.9
const gib = (b: number) => (b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(1)} TiB` : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(b / 1024 ** 2)} MiB`)

export function attention(r: Pick<Reading, 'disks' | 'volumes' | 'shares' | 'fans' | 'thresholds'>, diskWarnC: number | null = null): Attention[] {
  const out: Attention[] = []
  const warnC = diskWarnC ?? r.thresholds.diskWarnC ?? 55
  for (const d of r.disks) {
    const who = `Bay ${d.bay}${d.model ? ` (${d.model})` : ''}`
    if (d.smart === 'bad') out.push({ key: `smart${d.bay}`, tone: 'bad', title: `${who}: the disk says it is failing`, next: 'Back up what matters now, then replace this disk. A quick SMART test confirms what the disk reports.', smartBay: d.bay })
    else if (d.smart === 'warning') out.push({ key: `smart${d.bay}`, tone: 'warn', title: `${who}: the disk reports a warning`, next: 'Run a quick SMART test and watch it. If it keeps warning, plan to replace the disk.', smartBay: d.bay })
    if (d.tempC !== null && d.tempC >= warnC) out.push({ key: `temp${d.bay}`, tone: 'warn', title: `${who} is running hot (${d.tempC} °C)`, next: 'Check the NAS fans and that nothing blocks its airflow.' })
  }
  for (const v of r.volumes) {
    if (v.degraded || v.health === 'bad') {
      out.push({ key: `deg${v.id}`, tone: 'bad', title: `Volume ${v.name} is ${v.degraded ? 'degraded' : 'in trouble'}`, next: `It still works, but it has lost its protection against another disk failing${v.disks.length ? ` (bays ${v.disks.join(', ')})` : ''}. Replace the failed disk in the NAS's Storage page so it can rebuild.` })
    }
    if (v.totalBytes && v.usedBytes !== null && v.usedBytes / v.totalBytes >= FULL) {
      const biggest = r.shares.filter(s => (s.volume === v.name || s.volume === v.id) && s.usedBytes).sort((a, b) => (b.usedBytes ?? 0) - (a.usedBytes ?? 0)).slice(0, 3)
      out.push({ key: `full${v.id}`, tone: 'warn', title: `Volume ${v.name} is ${Math.round((v.usedBytes / v.totalBytes) * 100)}% full`,
        next: biggest.length ? `The biggest shares on it: ${biggest.map(s => `${s.name} ${gib(s.usedBytes!)}`).join(', ')}. Free space there first.` : 'Free space on it, or add disks. The Shares panel below shows what is on the NAS.' })
    }
  }
  for (const f of r.fans) if (f.ok === false) out.push({ key: `fan${f.index}`, tone: 'warn', title: `Fan ${f.index} is not turning properly`, next: 'Check that the fan is not blocked; a failing fan makes the disks run hot.' })
  return out
}
