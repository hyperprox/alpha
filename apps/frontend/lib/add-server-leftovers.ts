// What an add left undone, from the add's own answer (apps/api lib/clusters/add-server.ts setup). Each leftover
// becomes a button on the "connected" page, so nothing is left as a sentence to remember.

export interface AddSetup {
  nodes: Array<{ node: string; key: string }>
  monitoring: string | null
  sending: string | null
}

export interface Leftovers {
  /** Nodes whose host key is not verified (nothing checked yet, or no evidence). A refused key is a warning, not a chore. */
  keys: string[]
  /** What is left about monitoring, or null when it is installed or was declined. */
  monitoring: string | null
  /** Send files could not be checked, or null. */
  sending: string | null
}

export function leftovers(setup: AddSetup | null, monitoringInstalled: boolean): Leftovers {
  if (!setup) return { keys: [], monitoring: null, sending: null }
  const keys = setup.nodes.filter(n => n.key !== 'verified' && n.key !== 'already' && n.key !== 'blocked').map(n => n.node)
  const monitoring = setup.monitoring && !monitoringInstalled ? setup.monitoring : null
  const sending = setup.sending && /could not be checked|not set up|not ready|cannot|failed/i.test(setup.sending) ? setup.sending : null
  return { keys, monitoring, sending }
}
