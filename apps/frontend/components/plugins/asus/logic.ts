// A line of what to do next for each reason the router's health list gives. Pure, so it is tested without a page.

/** The next step for one health reason, or null when the reason says enough. */
export function reasonAdvice(reason: string): string | null {
  if (/^The internet connection is down/.test(reason)) return 'Check the cable to the modem and that the modem has power; restarting the modem first, then this router, fixes most outages.'
  if (/^CPU is at/.test(reason)) return 'A busy minute is normal. If it stays high, a restart usually clears it; the Reboot router button is further down this page.'
  if (/^Memory is at/.test(reason)) return 'High memory builds up over weeks of uptime. A restart frees it; the Reboot router button is further down this page.'
  if (/firmware update is available/.test(reason) && /^A firmware/.test(reason)) return 'Install it from the router itself (Administration → Firmware Upgrade).'
  if (/is offline\.$/.test(reason)) return 'Check that node has power and a cable or a clear signal to the main router. It comes back on its own; once it does, this clears.'
  if (/weak wireless link/.test(reason)) return 'Move that node closer to the main router, or connect it with a cable.'
  if (/has a firmware update/.test(reason)) return 'Update it from the mesh page of the main router (AiMesh), one node at a time.'
  return null
}
