// =============================================================================
//  HyperProx — Templates: generated logins
//
//  A new guest's root password or SSH key is made here, on the server, and goes
//  to the vault before the guest exists (a password that lives only in a guest
//  that is already running is a lockout). Nothing in this file logs or returns a
//  secret except to the caller that stores it.
// =============================================================================

import { generateKeyPairSync, randomBytes } from 'node:crypto'

export const generatePassword = (): string => randomBytes(18).toString('base64url')

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const str = (b: Buffer | string) => { const x = Buffer.isBuffer(b) ? b : Buffer.from(b); return Buffer.concat([u32(x.length), x]) }

/** A new ed25519 key pair: the public line for authorized_keys and the private key in OpenSSH's own format. */
export function generateSshKey(comment: string): { publicKey: string; privateKey: string } {
  const { privateKey } = generateKeyPairSync('ed25519')
  const jwk = privateKey.export({ format: 'jwk' }) as { d: string; x: string }
  const seed = Buffer.from(jwk.d, 'base64url'), pub = Buffer.from(jwk.x, 'base64url')
  const cmt = comment.replace(/[^\x20-\x7e]/g, '').slice(0, 80)
  const blob = Buffer.concat([str('ssh-ed25519'), str(pub)])
  const check = randomBytes(4)
  let priv = Buffer.concat([check, check, str('ssh-ed25519'), str(pub), str(Buffer.concat([seed, pub])), str(cmt)])
  const pad = (8 - (priv.length % 8)) % 8
  priv = Buffer.concat([priv, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))])
  const body = Buffer.concat([Buffer.from('openssh-key-v1\0'), str('none'), str('none'), str(''), u32(1), str(blob), str(priv)])
  const b64 = body.toString('base64').replace(/(.{70})/g, '$1\n').trimEnd()
  return {
    publicKey: `ssh-ed25519 ${blob.toString('base64')}${cmt ? ` ${cmt}` : ''}`,
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`,
  }
}
