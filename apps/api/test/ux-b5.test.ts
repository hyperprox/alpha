// The Home Assistant "ignore" list (left out of needs-attention, never of controls), and the K3s "read it from the guest" route's guard.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildHealthDetail } from '../src/plugins/home-assistant'
import { cleanPolicy } from '../src/lib/ha-control/instances'
import { requiredRole, needsReconfirm } from '../src/lib/roles'

const st = (id: string, state: string, extra: Record<string, unknown> = {}) => ({ entity_id: id, state, last_changed: new Date(Date.now() - 3600_000).toISOString(), attributes: { friendly_name: id, ...extra } })

test('health: an ignored entity is not counted or listed as needing attention, and is listed under Ignored', () => {
  const states = [st('sensor.garage_temp', 'unavailable'), st('sensor.porch', 'unavailable'), st('sensor.remote', 'on', { battery_level: 5, device_class: 'battery' })]
  const all = buildHealthDetail(states, {}, '', 20)
  assert.equal(all.stats.find(x => x.label === 'Unavailable')!.value, '2')
  const some = buildHealthDetail(states, {}, '', 20, { ignored: ['sensor.garage_temp'] })
  assert.equal(some.stats.find(x => x.label === 'Unavailable')!.value, '1')
  const need = some.tables.find(t => t.title.startsWith('Needs you'))!
  assert.ok(!need.rows.some((r: any) => r.entityId === 'sensor.garage_temp'))
  assert.ok(need.rows.some((r: any) => r.entityId === 'sensor.porch'), 'each row carries the entity id the Ignore button sends')
  const ign = some.tables.find(t => t.title.startsWith('Ignored'))!
  assert.deepEqual(ign.rows.map((r: any) => r.entityId), ['sensor.garage_temp'])
})

test('policy: ignored is a list of entity ids, kept when other settings change, refused when malformed', () => {
  const p = cleanPolicy({ ignored: ['sensor.a', 'sensor.a', 'sensor.b'] })
  assert.deepEqual(p.ignored, ['sensor.a', 'sensor.b'])
  assert.deepEqual(cleanPolicy({ notifySecurity: false }, p).ignored, ['sensor.a', 'sensor.b'])
  assert.throws(() => cleanPolicy({ ignored: ['not an entity'] }))
  assert.deepEqual(cleanPolicy({}).ignored, [])
})

test('K3s "read it from the guest": admin only and confirmed', () => {
  assert.equal(requiredRole('POST', '/api/plugins/k3s/waiting/retry'), 'admin')
  assert.equal(needsReconfirm('POST', '/api/plugins/k3s/waiting/retry'), true)
})
