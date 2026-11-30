// Tautulli as a Home Assistant add-on: read through the Supervisor, offered only when it is running and publishes a port,
// and never written to. A house with no Supervisor, or that cannot be asked, adds nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HAControlService } from '../src/lib/ha-control/service'
import type { HAClient } from '../src/lib/ha-control/client'

const house = (id: string, url: string, client: Partial<HAClient>) => ({ id, name: `House ${id}`, url, client })
function svc(houses: Array<ReturnType<typeof house>>) {
  const store: any = {
    list: async () => houses.map(h => ({ id: h.id, name: h.name })),
    connection: async (id: string) => { const h = houses.find(x => x.id === id)!; return { url: h.url, token: 't', insecureTLS: false } },
  }
  return new HAControlService({ store, audit: async () => {}, clientFor: (c: any) => houses.find(h => h.url === c.url)!.client as HAClient })
}

test('an add-on that is started and publishes a port is offered at the Home Assistant machine\'s address', async () => {
  const s = svc([house('a', 'http://192.0.2.80:8123', { tautulliAddons: async () => [{ slug: 'abc_tautulli', name: 'Tautulli', state: 'started', ingress: true, ports: { '8181/tcp': 8181 } }] })])
  assert.deepEqual(await s.tautulliAddons(), [{ instanceId: 'a', instanceName: 'House a', slug: 'abc_tautulli', state: 'started', address: 'http://192.0.2.80:8181' }])
})

test('an add-on with no published port (ingress only), a house with no Supervisor and a house that cannot be asked add nothing', async () => {
  const s = svc([
    house('a', 'http://192.0.2.80:8123', { tautulliAddons: async () => [{ slug: 'x_tautulli', name: 'Tautulli', state: 'started', ingress: true, ports: { '8181/tcp': null } }] }),
    house('b', 'http://192.0.2.81:8123', {}),
    house('c', 'http://192.0.2.82:8123', { tautulliAddons: async () => { throw new Error('no supervisor') } }),
  ])
  assert.deepEqual(await s.tautulliAddons(), [])
})
