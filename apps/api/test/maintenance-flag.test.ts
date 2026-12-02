import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { isUpdatingItself, refusedWhileUpdating, FLAG_MAX_AGE_MS, UPDATING_CODE } from '../src/lib/maintenance'
import { maintenanceHook } from '../src/lib/maintenance-hook'

const dir = fs.mkdtempSync(path.join(process.env.HPX_TEST_TMP_BASE ?? os.tmpdir(), 'flag-'))
const flag = path.join(dir, 'deploying')
process.env.HYPERPROX_DEPLOY_FLAG = flag

test('the flag is "updating" only while it exists and is fresh', () => {
  assert.equal(isUpdatingItself(), false)
  fs.writeFileSync(flag, '1')
  assert.equal(isUpdatingItself(), true)
  assert.equal(isUpdatingItself(Date.now() + FLAG_MAX_AGE_MS + 1000), false, 'a flag nobody removed expires')
  fs.unlinkSync(flag)
  assert.equal(isUpdatingItself(), false)
})

test('changes are refused while updating, reads and signing in are not', () => {
  assert.equal(refusedWhileUpdating('POST', '/api/updates/jobs'), true)
  assert.equal(refusedWhileUpdating('PUT', '/api/plugins/x?y=1'), true)
  assert.equal(refusedWhileUpdating('POST', '/api/updates/jobs/abc/resume'), true)
  assert.equal(refusedWhileUpdating('GET', '/api/updates/jobs'), false)
  assert.equal(refusedWhileUpdating('POST', '/api/auth/login'), false)
  assert.equal(refusedWhileUpdating('POST', '/health'), false)
})

test('the API answers a plain "try again in a minute" (503, code updating) to a job start while the flag is set, and works again once it is gone', async () => {
  const app = Fastify()
  maintenanceHook(app)
  app.post('/api/updates/jobs', async () => ({ ok: true }))
  app.get('/api/updates/jobs', async () => ({ ok: true }))
  fs.writeFileSync(flag, '1')
  const refused = await app.inject({ method: 'POST', url: '/api/updates/jobs', payload: {} })
  assert.equal(refused.statusCode, 503)
  assert.equal(refused.json().code, UPDATING_CODE)
  assert.match(refused.json().error, /updating itself.*in a minute/)
  assert.equal((await app.inject({ method: 'GET', url: '/api/updates/jobs' })).statusCode, 200)
  fs.unlinkSync(flag)
  assert.equal((await app.inject({ method: 'POST', url: '/api/updates/jobs', payload: {} })).statusCode, 200)
  await app.close()
})
