// =============================================================================
//  HyperProx — vault broker configuration (environment only, read lazily)
// =============================================================================

import fs from 'node:fs'
import path from 'node:path'

/**
 * Base URL of the bundled Vaultwarden. Must be HTTPS: the Bitwarden CLI
 * (2026.10.0) refuses every non-https URL in production builds
 * (`InsecureUrlNotAllowedError`, no override). The vault serves TLS itself
 * (Rocket `ROCKET_TLS`) with a self-signed certificate that `VAULT_CA_CERT` trusts.
 */
export function vaultUrl(): string {
  return (process.env.VAULT_URL || 'https://127.0.0.1:8222').replace(/\/+$/, '')
}

/** PEM file (certificate only, no key) that the API and the CLI trust for `VAULT_URL`. */
export function vaultCaCertPath(): string | undefined {
  return process.env.VAULT_CA_CERT || undefined
}

let caCache: { path: string; pem: Buffer } | null = null
export function vaultCaCert(): Buffer | undefined {
  const p = vaultCaCertPath()
  if (!p) return undefined
  if (caCache?.path === p) return caCache.pem
  caCache = { path: p, pem: fs.readFileSync(p) }
  return caCache.pem
}

export function vaultAdminToken(): string | undefined {
  return process.env.VAULT_ADMIN_TOKEN || undefined
}

/**
 * Origin put on Send links instead of `VAULT_URL` (which is loopback-only and
 * useless to a recipient). Unset → the link keeps the vault's own origin.
 */
export function vaultPublicUrl(): string | undefined {
  const v = process.env.VAULT_PUBLIC_URL
  return v ? v.replace(/\/+$/, '') : undefined
}

/** The idle-lock length saved in Settings (minutes), read at start-up and on every save; the environment is the fallback. */
let savedIdleMinutes: number | undefined

/** The shortest and longest idle-lock a person may save, in minutes. */
export const IDLE_LOCK_MIN = 5
export const IDLE_LOCK_MAX = 240

export function setSavedIdleLockMinutes(n: number | undefined): void { savedIdleMinutes = n }

/** Minutes, and where the number came from: what was saved in Settings, the environment variable, or the default. */
export function idleLockMinutes(): { minutes: number; source: 'saved' | 'env' | 'default' } {
  if (savedIdleMinutes !== undefined) return { minutes: savedIdleMinutes, source: 'saved' }
  const n = Number(process.env.VAULT_IDLE_LOCK_MINUTES ?? '30')
  if (process.env.VAULT_IDLE_LOCK_MINUTES !== undefined && Number.isFinite(n) && n > 0) return { minutes: n, source: 'env' }
  return { minutes: 30, source: 'default' }
}

export function idleLockMs(): number {
  return idleLockMinutes().minutes * 60_000
}

/**
 * Sign in through Vaultwarden's API directly (./native.ts) instead of the CLI.
 * On unless VAULT_FAST_SIGNIN=0; the CLI still takes over when the fast path cannot run.
 */
export function fastSignInEnabled(): boolean {
  return process.env.VAULT_FAST_SIGNIN !== '0'
}

/**
 * The keyholder's unix socket (./keyholder.ts). Set (by the hyperprox-api systemd drop-in the installer and
 * deploy.sh write), the unlocked state is held by the hyperprox-keyholder service and survives an API restart.
 * Unset, it is held in this process only, as before: a restart locks.
 */
export function keyholderSocket(): string | undefined {
  return process.env.VAULT_KEYHOLDER_SOCKET || undefined
}

/** The keyholder's systemd unit: restarted (which wipes it) when it does not confirm a lock. */
export function keyholderUnit(): string {
  return process.env.VAULT_KEYHOLDER_UNIT || 'hyperprox-keyholder.service'
}

/** Where small non-secret state lives (whether HyperProx was unlocked, for the lock alert after a restart). */
export function dataDir(): string {
  return process.env.HYPERPROX_DATA_DIR || '/opt/hyperprox/data'
}

/** tmpfs root for the per-session CLI data dirs. */
export function sessionRoot(): string {
  return process.env.VAULT_SESSION_ROOT || '/dev/shm/hyperprox-vault'
}

/** `apps/api/node_modules/.bin/bw` — same depth from src/lib/vault and dist/lib/vault. */
export function bwBinary(): string {
  if (process.env.BW_CLI_PATH) return process.env.BW_CLI_PATH
  return path.resolve(__dirname, '..', '..', '..', 'node_modules', '.bin', 'bw')
}
