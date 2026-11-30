// Why a guest is on the Updates "Skipped" list, in words, and the fix that goes with it.

import type { UpdatesGuest } from '@hyperprox/types'
import { isNoLoginText } from './node-login'

export type SkipFix =
  | { kind: 'policy'; label: string }
  | { kind: 'stopped-choice'; on: boolean }
  | null

export interface SkipReason {
  /** The reason, first. */
  text: string
  /** The note the policy carries for it, when there is one. */
  note?: string
  /** What the person can do about it. */
  fix: SkipFix
  /** A second fix, e.g. "start it yourself, then Check again". */
  hint?: string
}

type G = Pick<UpdatesGuest, 'unmanagedReason' | 'error' | 'stoppedUpdate' | 'neverStart' | 'policyNote'>

const OTHER: Record<string, string> = {
  'no-apt':      'No apt (not a Debian-family guest)',
  'ignored':     'Tagged hyperprox-ignore: never looked inside',
  'remote-excluded':    "Excluded in Remote access: HyperProx doesn't look inside this guest",
  'exclusions-unknown': "Remote access's exclusion list could not be read, so no guest is looked inside until it can",
  'no-agent':    'No guest agent, so HyperProx cannot reach inside it',
}

export function skipReason(g: G): SkipReason {
  const note = g.policyNote ? { note: g.policyNote } : {}
  switch (g.unmanagedReason) {
    case 'excluded':
      return { text: 'Excluded by policy', ...note, fix: { kind: 'policy', label: 'Edit' } }
    case 'windows':
      return { text: 'Not updated by HyperProx (Windows)', ...note, fix: null }
    case 'not-running':
      if (g.neverStart) return { text: 'Stopped, and the policy says never start it', ...note, fix: { kind: 'policy', label: 'Edit' } }
      if (g.stoppedUpdate) return { text: 'Stopped: a run will start it, update it, then shut it down again', ...note, fix: { kind: 'stopped-choice', on: false } }
      return { text: 'Stopped, so it cannot be read or updated', ...note, fix: { kind: 'stopped-choice', on: true }, hint: 'Or start it yourself and press Check again.' }
    default:
      if (g.unmanagedReason) return { text: OTHER[g.unmanagedReason] ?? g.unmanagedReason, fix: null }
      if (isNoLoginText(g.error)) return { text: 'Needs a node login', fix: null }
      if (g.error) return { text: 'Could not be read', fix: null }
      return { text: 'Not reported', fix: null }
  }
}
