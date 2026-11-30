'use client'

// =============================================================================
//  HyperProx — install wizard: the Media folders step
//
//  Pick the folders that hold your media, say what each holds, and (per folder) whether the app may only read it.
//  The list is the wizard's `mediaFolders`; the server checks every folder on every node, mounts them into the new
//  container, gives the app access by a group map and creates one library per folder by type. This component only
//  chooses: it never touches a node except through the read-only browse and check calls.
//
//    <MediaFolders recipeId="jellyfin" node="node1" value={folders} onChange={setFolders} />
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { IN_PAGE } from '@/lib/confirm-bus'
import { apiJson } from '@/lib/api'
import { GhostButton, INPUT, LABEL, Notice } from '@/components/vault/ui'

export const FOLDER_KINDS = [['movies', 'Movies'], ['tv', 'TV'], ['music', 'Music'], ['photos', 'Photos'], ['other', 'Other']] as const
export type FolderKind = typeof FOLDER_KINDS[number][0]
export interface MediaFolderChoice { path: string; kind: FolderKind; readOnly: boolean }
export interface MediaCheck { errors: string[]; warnings: string[]; libraries: Array<{ name: string; path: string; type: string }> }

interface Browse { path: string; fs: string; canRead: boolean; canWrite: boolean; dirs: Array<{ name: string }> }

/** Guess what a folder holds from its name, so most people only press Add. */
export function guessKind(path: string): FolderKind {
  const n = (path.split('/').pop() ?? '').toLowerCase()
  if (/movie|film/.test(n)) return 'movies'
  if (/\b(tv|show|series)\b|^tv|shows|series/.test(n)) return 'tv'
  if (/music|audio|album/.test(n)) return 'music'
  if (/photo|picture|image/.test(n)) return 'photos'
  return 'other'
}

export function MediaFolders({ recipeId, node, value, onChange, onProblems }: {
  recipeId: string; node: string; value: MediaFolderChoice[]; onChange: (v: MediaFolderChoice[]) => void; onProblems?: (blocking: boolean) => void
}) {
  const [saved, setSaved] = useState<MediaFolderChoice[]>([])
  const [roots, setRoots] = useState<Array<{ path: string; fs: string }> | null>(null)
  const [here, setHere] = useState<Browse | null>(null)
  const [err, setErr] = useState('')
  const [check, setCheck] = useState<MediaCheck | null>(null)
  const [note, setNote] = useState('')

  useEffect(() => {
    void apiJson<{ data: { saved: { folders: MediaFolderChoice[] } } }>('/api/catalogue/wizard/media-folders').then(r => setSaved(r.ok ? r.body!.data.saved.folders : []))
  }, [])
  useEffect(() => {
    if (!node) return
    setRoots(null); setHere(null); setErr('')
    void apiJson<{ data: { roots: Array<{ path: string; fs: string }> } }>(`/api/catalogue/wizard/media-folders/roots?node=${encodeURIComponent(node)}`)
      .then(r => { if (r.ok) setRoots(r.body!.data.roots); else setErr(r.error ?? 'The node could not be read.') })
  }, [node])

  // The server's own reading of the choice: every node asked, the group read, the libraries it will make.
  useEffect(() => {
    if (!node || !value.length) { setCheck(null); onProblems?.(false); return }
    let live = true
    const t = setTimeout(() => {
      void apiJson<{ data: MediaCheck }>('/api/catalogue/wizard/media-folders/check', 'POST', { recipeId, node, folders: value }).then(r => {
        if (!live) return
        const c = r.ok ? r.body!.data : { errors: [r.error ?? 'The folders could not be checked.'], warnings: [], libraries: [] }
        setCheck(c); onProblems?.(c.errors.length > 0)
      })
    }, 400)
    return () => { live = false; clearTimeout(t) }
  }, [recipeId, node, value, onProblems])

  const open = useCallback(async (path: string) => {
    setErr('')
    const r = await apiJson<{ data: Browse }>(`/api/catalogue/wizard/media-folders/browse?node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}`)
    if (r.ok) setHere(r.body!.data); else setErr(r.error ?? 'That folder could not be read.')
  }, [node])

  const has = (p: string) => value.some(f => f.path === p)
  const add = (path: string) => { if (!has(path)) onChange([...value, { path, kind: guessKind(path), readOnly: true }]) }
  const patch = (path: string, p: Partial<MediaFolderChoice>) => onChange(value.map(f => (f.path === path ? { ...f, ...p } : f)))
  const remember = async () => {
    const r = await apiJson('/api/catalogue/wizard/media-folders', 'PUT', { folders: value }, IN_PAGE)
    if (r.ok) { setSaved(value); setNote('Remembered as your media folders: later installs start from these.') } else setNote(r.error ?? 'Could not save.')
  }
  const crumbs = here ? here.path.split('/').filter(Boolean) : []

  return (
    <div className="space-y-3" data-testid="media-folders">
      <div>
        <span style={LABEL}>Media folders</span>
        <p className="text-[12px]" style={{ color: 'var(--text-dim)' }}>
          Pick the folders on <strong>{node || 'the node'}</strong> that hold your media. Each is mounted into the new container and becomes a library of the type you choose. Read-only means the app can never change or delete a file.
        </p>
      </div>
      {saved.length > 0 && value.length === 0 && (
        <GhostButton type="button" onClick={() => onChange(saved)}>Use my media folders ({saved.length})</GhostButton>
      )}
      {err && <Notice kind="error">{err}</Notice>}

      {/* The chosen folders */}
      {value.length > 0 && (
        <ul className="space-y-2">
          {value.map(f => (
            <li key={f.path} className="flex flex-wrap items-center gap-2 rounded-lg p-2" style={{ border: '1px solid var(--border-strong)' }}>
              <code className="min-w-0 flex-1 truncate font-mono text-[12px]" title={f.path}>{f.path}</code>
              <select aria-label={`What ${f.path} holds`} value={f.kind} onChange={e => patch(f.path, { kind: e.target.value as FolderKind })} style={{ ...INPUT, width: 120, height: 34 }}>
                {FOLDER_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <label className="flex items-center gap-1 text-[12px]"><input type="checkbox" checked={f.readOnly} onChange={e => patch(f.path, { readOnly: e.target.checked })} /> read-only</label>
              <GhostButton type="button" onClick={() => onChange(value.filter(x => x.path !== f.path))} aria-label={`Remove ${f.path}`}>Remove</GhostButton>
            </li>
          ))}
        </ul>
      )}

      {/* The browser */}
      <div className="rounded-lg p-3" style={{ border: '1px solid var(--border)' }}>
        {!here ? (
          <div className="flex flex-wrap gap-2">
            {roots === null && !err && <span className="text-[12px]" style={{ color: 'var(--text-dim)' }}>Reading {node}…</span>}
            {roots?.length === 0 && <span className="text-[12px]" style={{ color: 'var(--text-dim)' }}>No mounted storage or media folder found under /mnt, /srv or /media.</span>}
            {roots?.map(r => <GhostButton key={r.path} type="button" onClick={() => void open(r.path)}>{r.path} <span style={{ color: 'var(--text-dim)' }}>· {r.fs}</span></GhostButton>)}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1 font-mono text-[12px]">
              <button type="button" className="underline" onClick={() => setHere(null)}>storages</button>
              {crumbs.map((c, i) => <span key={i}>/<button type="button" className="underline" onClick={() => void open('/' + crumbs.slice(0, i + 1).join('/'))}>{c}</button></span>)}
              <span className="flex-1" />
              <GhostButton type="button" disabled={has(here.path)} onClick={() => add(here.path)}>{has(here.path) ? 'Added' : 'Add this folder'}</GhostButton>
            </div>
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {here.dirs.length === 0 && <li className="text-[12px]" style={{ color: 'var(--text-dim)' }}>No sub-folders.</li>}
              {here.dirs.map(d => (
                <li key={d.name} className="flex items-center gap-2">
                  <button type="button" className="flex-1 text-left font-mono text-[12px] underline" onClick={() => void open(`${here.path}/${d.name}`)}>{d.name}/</button>
                  <GhostButton type="button" disabled={has(`${here.path}/${d.name}`)} onClick={() => add(`${here.path}/${d.name}`)}>{has(`${here.path}/${d.name}`) ? 'Added' : 'Add'}</GhostButton>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {check?.errors.map((e, i) => <Notice key={i} kind="error">{e}</Notice>)}
      {check?.warnings.map((w, i) => <Notice key={i} kind="warn">{w}</Notice>)}
      {check && check.errors.length === 0 && check.libraries.length > 0 && (
        <p className="text-[12px]" style={{ color: 'var(--text-dim)' }}>It will create: {check.libraries.map(l => `${l.name} (${l.type})`).join(', ')}.</p>
      )}
      {value.length > 0 && <div className="flex items-center gap-3"><GhostButton type="button" onClick={() => void remember()}>Remember these as my media folders</GhostButton>{note && <span className="text-[12px]" style={{ color: 'var(--text-dim)' }}>{note}</span>}</div>}
    </div>
  )
}
