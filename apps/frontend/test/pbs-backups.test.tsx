// The backup chip on the guest lists: backed up (with the newest backup's age), in a job but nothing here yet, not backed
// up with the reason, a failed last run, a stale newest backup, and a template that shows nothing.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/pbs-backups.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import "./css-stub"
import { renderToStaticMarkup } from 'react-dom/server'
import { BackupChip, type BackupInfo } from '../components/plugins/pbs/BackupChip'

const now = Date.now() / 1000
const base: BackupInfo = { server: 's', backedUp: true, why: null, jobs: ['daily'], template: false, last: { time: now - 3 * 3600, verify: 'ok', count: 5, size: 1e9 }, lastTask: { ok: true, at: now, status: 'OK' } }

test('a guest in a job with a recent backup says so, with its age', () => {
  const h = renderToStaticMarkup(<BackupChip info={base} />)
  assert.match(h, /backed up · 3 h ago/)
  assert.match(h, /Jobs: daily/)
})

test('a guest in no job says not backed up and why', () => {
  const h = renderToStaticMarkup(<BackupChip info={{ ...base, backedUp: false, jobs: [], last: null, why: 'job weekly lists it but is turned off' }} />)
  assert.match(h, /not backed up/)
  assert.match(h, /turned off/)
})

test('in a job but no backup here yet, a failed last run and a stale backup are not shown as healthy', () => {
  assert.match(renderToStaticMarkup(<BackupChip info={{ ...base, last: null }} />), /in a job · no backup here yet/)
  assert.match(renderToStaticMarkup(<BackupChip info={{ ...base, lastTask: { ok: false, at: now, status: 'job errors' } }} />), /var\(--warn-2\)/)
  assert.match(renderToStaticMarkup(<BackupChip info={{ ...base, last: { ...base.last!, time: now - 60 * 3600 } }} />), /var\(--warn-2\)/)
})

test('a template or an unknown guest shows nothing', () => {
  assert.equal(renderToStaticMarkup(<BackupChip info={{ ...base, template: true }} />), '')
  assert.equal(renderToStaticMarkup(<BackupChip info={undefined} />), '')
})
