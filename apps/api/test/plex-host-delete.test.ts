// The server-side delete script, run for real against a temp folder: every safety rule refuses, and only the plain,
// single-named, in-root file with a different, non-empty kept copy is deleted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, existsSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { hostDeleteScript, mapToHost, runHostDelete, shq } from '../src/lib/plex-remove/host-delete'

const run = (s: { root: string; hostPath: string; keepHostPath: string }) => {
  try { return { code: 0, output: execFileSync('sh', ['-c', hostDeleteScript(s)], { encoding: 'utf8' }) } }
  catch (e: any) { return { code: e.status as number, output: String(e.stdout) } }
}
function fx() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hpx-dupes-')))
  const root = join(dir, 'media'); mkdirSync(join(root, 'a'), { recursive: true }); mkdirSync(join(root, 'b'), { recursive: true })
  writeFileSync(join(root, 'a', 'film.mkv'), 'extra copy'); writeFileSync(join(root, 'b', 'film.mkv'), 'kept copy')
  return { dir, root, extra: join(root, 'a', 'film.mkv'), keep: join(root, 'b', 'film.mkv') }
}

test('a plain, single-named file in the root, with a different kept copy, is deleted', () => {
  const f = fx()
  const r = run({ root: f.root, hostPath: f.extra, keepHostPath: f.keep })
  assert.equal(r.code, 0, r.output); assert.match(r.output, /DELETED/)
  assert.equal(existsSync(f.extra), false); assert.equal(existsSync(f.keep), true, 'the kept copy is untouched')
  rmSync(f.dir, { recursive: true })
})

test('refused: outside the root, a symlink, a path through a link, a hard link, the same file, a missing or empty or outside kept copy', () => {
  const f = fx()
  const other = join(f.dir, 'elsewhere.mkv'); writeFileSync(other, 'x')
  const cases: Array<[string, { hostPath: string; keepHostPath?: string }, RegExp]> = []
  cases.push(['outside the root', { hostPath: other }, /outside the media folder/])
  symlinkSync(other, join(f.root, 'a', 'link.mkv'))
  cases.push(['a symlink', { hostPath: join(f.root, 'a', 'link.mkv') }, /not a plain file/])
  symlinkSync(f.dir, join(f.root, 'escape'))
  cases.push(['a link in the path', { hostPath: join(f.root, 'escape', 'elsewhere.mkv') }, /through a link/])
  linkSync(f.extra, join(f.root, 'a', 'second-name.mkv')); 
  cases.push(['a hard link', { hostPath: f.extra }, /hard link/])
  cases.push(['the same file as kept', { hostPath: join(f.root, 'b', 'film.mkv'), keepHostPath: join(f.root, 'b', 'film.mkv') }, /same file/])
  cases.push(['kept copy missing', { hostPath: join(f.root, 'a', 'second-name.mkv'), keepHostPath: join(f.root, 'b', 'nope.mkv') }, /not there/])
  writeFileSync(join(f.root, 'b', 'empty.mkv'), '')
  cases.push(['kept copy empty', { hostPath: join(f.root, 'a', 'second-name.mkv'), keepHostPath: join(f.root, 'b', 'empty.mkv') }, /not a real file/])
  cases.push(['kept copy outside', { hostPath: join(f.root, 'a', 'second-name.mkv'), keepHostPath: other }, /outside the media folder/])
  cases.push(['a folder', { hostPath: join(f.root, 'a') }, /not a plain file/])
  for (const [name, c, why] of cases) {
    const r = run({ root: f.root, keepHostPath: c.keepHostPath ?? f.keep, hostPath: c.hostPath })
    assert.equal(r.code, 3, `${name}: ${r.output}`); assert.match(r.output, why, name)
  }
  assert.equal(existsSync(f.extra) && existsSync(other) && existsSync(f.keep) && existsSync(join(f.root, 'a')), true, 'nothing was deleted')
  rmSync(f.dir, { recursive: true })
})

test('a path with quotes or shell characters cannot break out', () => {
  const f = fx()
  const nasty = join(f.root, 'a', `it's $HOME $(id) \`id\` ; x.mkv`)
  writeFileSync(nasty, 'x')
  const r = run({ root: f.root, hostPath: nasty, keepHostPath: f.keep })
  assert.equal(r.code, 0, r.output)
  assert.equal(existsSync(nasty), false, 'deleted by its literal name, nothing expanded')
  assert.equal(shq("a'b"), `'a'\\''b'`)
  rmSync(f.dir, { recursive: true })
})

test('mapping: only paths under a configured folder, no .., no newlines', () => {
  assert.deepEqual(mapToHost('/media/Movies/a.mkv', '/media=/mnt/x'), { root: '/mnt/x', host: '/mnt/x/Movies/a.mkv' })
  assert.equal(mapToHost('/other/a.mkv', '/media=/mnt/x'), null)
  assert.equal(mapToHost('/media/../etc/passwd', '/media=/mnt/x'), null)
  assert.equal(mapToHost('/media/a\nb.mkv', '/media=/mnt/x'), null)
  assert.equal(mapToHost('/mediafoo/a.mkv', '/media=/mnt/x'), null, 'a prefix is a folder, not a string prefix')
  assert.equal(mapToHost('/media/a.mkv', undefined), null)
  assert.equal(mapToHost('/media/a.mkv', '/media=relative'), null)
})

test('the answer is read back: only DELETED with exit 0 counts; no login or a timeout is not a removal', async () => {
  const step = { node: 'n', root: '/r', hostPath: '/r/a', keepHostPath: '/r/b' }
  assert.equal((await runHostDelete(async () => ({ code: 0, output: 'DELETED\n' }), step)).removed, true)
  const refused = await runHostDelete(async () => ({ code: 3, output: 'REFUSED it is outside the media folder\n' }), step)
  assert.equal(refused.removed, false); assert.match(refused.message, /outside the media folder/)
  assert.equal((await runHostDelete(async () => ({ code: 124, output: '' }), step)).removed, false)
  assert.equal((await runHostDelete(async () => null, step)).removed, false)
  assert.equal((await runHostDelete(async () => ({ code: 0, output: 'something else' }), step)).removed, false)
})
