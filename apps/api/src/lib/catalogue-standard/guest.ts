// =============================================================================
//  HyperProx — the Catalogue standard: a guest's address from its config
// =============================================================================

/** The address a guest's config fixes (a container's net0 ip=, a VM's ipconfig0), or null for DHCP or none. */
export function ipFromConfig(type: 'lxc' | 'qemu', cfg: Record<string, any>): string | null {
  const line = type === 'lxc' ? cfg.net0 : cfg.ipconfig0
  if (typeof line !== 'string') return null
  const m = /(?:^|,)ip=(\d{1,3}(?:\.\d{1,3}){3})(?:\/\d+)?(?:,|$)/.exec(line)
  return m ? m[1] : null
}
