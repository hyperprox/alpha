'use client'

// =============================================================================
//  HyperProx — the Catalogue's detail drawer: "Update to <version>" for an app that is installed
//
//  For each guest the app runs in, asks the Updates inventory (admin only; anyone else sees nothing here) which apps it
//  found there, and offers the update button for the one that is this recipe's app and has a newer version. The button
//  is the same dialog as everywhere else (components/updates/AppUpdateDialog.tsx).
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import type { UpdatesAppEntry } from '@hyperprox/types'
import { apiRead } from '@/lib/updates-read'
import { AppUpdateButton } from '@/components/updates/AppUpdateDialog'
import { updateLabel } from '@/lib/app-update'

/** The entries that belong to this recipe and can be updated: the provider is the recipe's id, or the app has its name. */
export function entriesForRecipe(entries: UpdatesAppEntry[], recipe: { id: string; name: string }): UpdatesAppEntry[] {
  return entries.filter(e => e.updateAvailable && e.app.mode !== 'off' && (e.app.provider === recipe.id || e.app.name.toLowerCase() === recipe.name.toLowerCase()))
}

export function AppUpdates({ recipe, vmids }: { recipe: { id: string; name: string }; vmids: number[] }) {
  const [entries, setEntries] = useState<UpdatesAppEntry[]>([])
  const key = vmids.join(',')
  const load = useCallback(async () => {
    const all: UpdatesAppEntry[] = []
    for (const v of key.split(',').filter(Boolean)) {
      const r = await apiRead<{ apps: UpdatesAppEntry[] }>(`/api/updates/apps?vmid=${encodeURIComponent(v)}`)
      if (r.ok && Array.isArray(r.body?.apps)) all.push(...r.body!.apps)
    }
    setEntries(entriesForRecipe(all, recipe))
  }, [key, recipe.id, recipe.name]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [load])
  if (!entries.length) return null
  return (
    <ul style={{ margin: '0 0 14px', padding: 0, listStyle: 'none', display: 'grid', gap: 6 }} aria-label={`Updates for ${recipe.name}`}>
      {entries.map(e => (
        <li key={`${e.vmid}:${e.app.key}`} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: 'var(--text-soft)', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {e.app.name} {e.app.installed} in {e.guestName} ({e.vmid}) has {e.app.latest} available.
          </span>
          <AppUpdateButton app={{ vmid: e.vmid, provider: e.app.provider, appKey: e.app.key }} label={updateLabel(e.app.name, e.app.latest)} kind="primary" onChanged={() => void load()} />
        </li>
      ))}
    </ul>
  )
}
