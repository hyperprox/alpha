// =============================================================================
//  HyperProx — the raw "create a guest" form: what its fields may hold
//
//  POST /api/proxmox/lxc and /vm pass the form's fields on to Proxmox as the cluster's own login. Each field is put in
//  a Proxmox property string (`storage:size`, `net0`, `features`), where a "," adds another option and a leading "/"
//  names a host folder, so a field is checked for its shape here before it is sent. Pure functions: the route calls
//  guestCreateProblem and sends nothing when it returns text.
// =============================================================================

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const NODE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/
/** `storage:vztmpl/file` or `storage:iso/file`: a volume the storage manages, never a path. */
const VOLUME = (kind: 'vztmpl' | 'iso') => new RegExp(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}:${kind}/[A-Za-z0-9][A-Za-z0-9._+~-]{0,200}$`)
const FEATURES = /^[a-z0-9_=,;-]{1,120}$/
const NET = /^[A-Za-z0-9_=,.:/-]{1,200}$/
const KEYS = /^[\x20-\x7e\n]{1,4000}$/

const isInt = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/** The first problem with a raw create request, in plain words, or null when every field has a safe shape. */
export function guestCreateProblem(kind: 'lxc' | 'vm', node: unknown, params: unknown): string | null {
  if (typeof node !== 'string' || !NODE.test(node)) return 'The node name is not valid.'
  if (!params || typeof params !== 'object' || Array.isArray(params)) return 'The form sent no settings.'
  const p = params as Record<string, unknown>
  if (!isInt(Number(p.vmid), 100, 999_999_999)) return 'The ID must be a whole number from 100 up.'
  if (typeof p.storage !== 'string' || !NAME.test(p.storage)) return 'The storage name is not valid. It is a name such as local-lvm, never a path.'
  for (const [k, max] of [['memory', 1_048_576], ['cores', 512]] as const) {
    if (p[k] !== undefined && !isInt(Number(p[k]), 1, max)) return `${k} must be a whole number.`
  }
  if (p.net0 !== undefined && p.net0 !== '' && (typeof p.net0 !== 'string' || !NET.test(p.net0))) return 'The network line is not valid.'
  if (kind === 'lxc') {
    if (typeof p.hostname !== 'string' || !NAME.test(p.hostname)) return 'The host name is not valid.'
    if (typeof p.ostemplate !== 'string' || !VOLUME('vztmpl').test(p.ostemplate)) return 'Choose a container template from a storage (storage:vztmpl/file); a path is not accepted.'
    if (!isInt(Number(p.rootfs_size), 1, 1_048_576)) return 'The disk size must be a whole number of GB.'
    if (p.swap !== undefined && !isInt(Number(p.swap), 0, 1_048_576)) return 'swap must be a whole number.'
    if (p.features !== undefined && p.features !== '' && (typeof p.features !== 'string' || !FEATURES.test(p.features))) return 'The features line is not valid.'
    if (p.ssh_public_keys !== undefined && p.ssh_public_keys !== '' && (typeof p.ssh_public_keys !== 'string' || !KEYS.test(p.ssh_public_keys))) return 'The public keys are not valid.'
    if (p.password !== undefined && typeof p.password !== 'string') return 'The password is not valid.'
  } else {
    if (typeof p.name !== 'string' || !NAME.test(p.name)) return 'The VM name is not valid.'
    if (!isInt(Number(p.disk_size), 1, 1_048_576)) return 'The disk size must be a whole number of GB.'
    if (p.sockets !== undefined && !isInt(Number(p.sockets), 1, 16)) return 'sockets must be a whole number.'
    if (p.iso !== undefined && p.iso !== '' && (typeof p.iso !== 'string' || !VOLUME('iso').test(p.iso))) return 'Choose an ISO from a storage (storage:iso/file); a path is not accepted.'
    if (p.ostype !== undefined && (typeof p.ostype !== 'string' || !/^[a-z0-9]{2,12}$/.test(p.ostype))) return 'The OS type is not valid.'
  }
  return null
}
