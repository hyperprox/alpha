// =============================================================================
//  The shared Updates types, as the API compiles them.
//
//  The source of truth is packages/types/src/updates.ts (@hyperprox/types). The
//  API cannot import it: apps/api compiles with rootDir ./src, and a .ts file
//  outside it fails the build (TS6059) — which is why no API file imported
//  @hyperprox/types before this feature. Everything below the marker is a
//  verbatim copy, and test/updates-types.test.ts fails if the two drift.
// =============================================================================
// --- verbatim copy below ---
// --- Updates -----------------------------------------------------------------
// Shared by the Updates API (apps/api/src/routes/updates.ts) and page (apps/frontend/app/updates).

export type UpdatesPkgChange = {
  name: string; from: string | null; to: string
  /** From a -security suite (Debian-Security and the like). */
  security?: boolean
}

/** Which cluster an inventory, plan or check is for. Home is drawn teal, a remote amber with its name. */
export type UpdatesClusterRef = { id: string; name: string; kind: 'home' | 'remote' }

/**
 * A node's preview as apt itself simulates it (remote clusters, and the daily check): what the node upgrade
 * would install, upgrade or remove, and what that means.
 */
export type UpdatesNodePreview = {
  source:    'apt-simulation'
  verb:      'upgrade' | 'dist-upgrade'
  removals:  string[]
  kernel:    boolean            // a new kernel is installed: it runs only after a reboot
  firmware:  boolean            // firmware packages change: they load only after a reboot
  proxmoxVe: boolean            // proxmox-ve, pve-manager or another core Proxmox package changes
  rebootAfter: boolean          // a reboot will be needed after this upgrade
  error?:    string             // the simulation failed; nothing would be installed
}

export type UpdatesNodePolicyView = {
  upgrade:       'upgrade' | 'dist-upgrade'
  reboot:        'auto' | 'manual'
  order?:        'first' | 'last'
  requireHolds?: string[]
  requirePin?:   string
}

export type UpdatesNode = {
  node:           string
  online:         boolean
  pending:        UpdatesPkgChange[]
  cephPending:    boolean
  kernelPending:  boolean
  rebootRequired: boolean
  rebootPending:  boolean           // a reboot the run deferred (manual policy, streams, window ended)
  policy:         UpdatesNodePolicyView
  holdsOk:        boolean | null    // null: the policy requires none
  pinOk:          boolean | null
  /** The pinned kernel as read from the node (`proxmox-boot-tool kernel list`); null when none, absent when unread. */
  pinned?:        string | null
  /** Its holds and kernel pin could not be read (no node login, or the read failed): unknown, not "none". */
  factsUnknown?:  boolean
  isSelf:         boolean           // the node HyperProx itself runs on
  /** Packages on hold (`apt-mark showhold`): reported as held, never offered or installed. */
  held?:          string[]
  /** Pending packages that are held by policy (held, required held, or a kernel package on a kernel-pinned node): never installed, so not "behind". */
  heldPending?:   string[]
  /** Packages `apt-get upgrade --with-new-pkgs` still keeps back, held ones excluded: a node with any is behind. */
  keptBack?:      string[]
  /** apt's own simulation of the node upgrade (remote clusters). */
  preview?:       UpdatesNodePreview
  /** A one-node server with no cluster: no quorum or HA to check. */
  standalone?:    boolean
  /** Why this node gets `upgrade` although its policy default is `dist-upgrade` (holds or a pinned kernel seen). */
  upgradeNote?:   string
  error?:         string
}

/** `ignored`: tagged hyperprox-ignore in Proxmox, so HyperProx never looks inside it. */
/** `remote-excluded`: on Remote access's "never look inside" list. `exclusions-unknown`: that list could not be read. */
export type UpdatesUnmanagedReason = 'excluded' | 'ignored' | 'remote-excluded' | 'exclusions-unknown' | 'not-running' | 'no-apt' | 'no-agent' | 'windows'

/** A compose project in a guest: from the policy's compose_dirs, or found running there (`docker compose ls`). */
export type UpdatesComposeProject = {
  /** The project name Docker reports (`docker compose ls`); absent for a policy directory Docker does not list. */
  name?:   string
  /** Every config file of the project, as Docker reports them (`-f` each); absent for a policy directory. */
  files?:  string[]
  dir:     string
  source:  'policy' | 'found'
  images:  { image: string; current: string; latest: string | null }[]
  error?:  string
}

export type UpdatesGuest = {
  vmid:             number
  type:             'lxc' | 'qemu'
  name:             string
  node:             string
  running:          boolean
  managed:          boolean
  unmanagedReason?: UpdatesUnmanagedReason
  pending:          UpdatesPkgChange[]
  rebootRequired:   boolean
  keptBack?:        string[]          // held, or kept back by `apt-get upgrade`: never installed by a run
  phased?:          string[]          // the part of keptBack the distribution is rolling out in stages: this machine's turn has not come
  haManaged:        boolean
  snapshotCapable:  boolean
  docker:           'none' | 'auto' | 'manual'
  dockerImages?:    { image: string; current: string; latest: string | null }[]
  /** Apps a plug-in's app-update provider found in the guest (npm installs and the like). */
  apps?:            UpdatesApp[]
  /**
   * Remote clusters: a guest that cannot be snapshotted is updated only when this id is approved for the run
   * (an explicit "update without a snapshot"). Absent when a snapshot is possible.
   */
  noSnapshotAckId?: string
  /** The newest backup task HyperProx could see on this cluster, and whether it named this guest. */
  lastBackup?:      { at: string; ok: boolean; thisGuest: boolean } | null
  /** Compose projects in the guest and their images (home cluster). */
  compose?:         UpdatesComposeProject[]
  /** Stopped, and the policy lets a run start it, update it and shut it down again ("update while stopped"). */
  stoppedUpdate?:   boolean
  /** The policy says Updates must never start this guest. */
  neverStart?:      boolean
  /** The note the policy carries for this guest (why it is excluded, say). */
  policyNote?:      string
  error?:           string
}

// --- Apps installed outside apt and docker, found by plug-in providers -------------

/** `auto`: a run applies it. `manual` (the default): only when approved for a run. `off`: reported, never planned. */
export type UpdatesAppMode = 'auto' | 'manual' | 'off'

/** A configuration change a provider proposes. Applied only when approved by its own id, never as part of an update. */
export type UpdatesAppFix = {
  id:          string            // approval id; changes whenever the change itself would change
  description: string
  file:        string            // the file it edits, inside the guest
  change:      string            // exactly what is written, for a person to read before approving
}

export type UpdatesAppIssue = {
  message:  string
  /** A blocking issue keeps the update out of the plan until it is fixed (by hand, or by approving `fix`). */
  blocking: boolean
  fix?:     UpdatesAppFix
  /** "Someone is using it right now" (Plex streams): the dialog offers to wait until it is idle. */
  busy?:    boolean
  /** With busy: refused while it holds, so only wait-for-idle is offered. */
  idleOnly?: boolean
}

export type UpdatesAppNote = {
  version: string; url?: string; text: string
  /** A line of the notes talks about a breaking change, a migration or a deprecation. */
  breaking?: boolean
  /** Those lines, for the highlight. */
  breakingLines?: string[]
}

export type UpdatesApp = {
  provider:       string            // provider id, e.g. "meshcentral"
  name:           string            // what people call it
  key:            string            // stable id of this install within the guest
  installed:      string
  latest:         string | null     // null: not known (see error)
  location:       string            // where it is installed, inside the guest
  runAs:          string            // the user that owns the install
  service:        string | null     // systemd unit; without one HyperProx will not update it
  running:        boolean
  how:            string            // one line: how it is installed and run
  mode:           UpdatesAppMode
  isSecurity:     boolean
  securityNote?:  string            // the line or advisory that made it a security update
  notes:          UpdatesAppNote[]  // release notes between installed and latest, newest first, trimmed
  /** The page with the full release notes. */
  notesUrl?:      string
  /** An update is waiting but no release notes could be read for it: the dialog says "No changelog available" with the link. */
  notesMissing?:  boolean
  issues:         UpdatesAppIssue[]
  rollback:       string            // how to undo an update, in words (technical: the manual steps)
  /** HyperProx puts the old version back by itself when the check after an update fails. */
  autoRestore?:   boolean
  /** The version HyperProx kept to go back to after its last update of this app, and when; null/absent: none kept. */
  previous?:      { version: string | null; at: string } | null
  /** Send this id to approve the update to `latest` for one run; null when there is nothing to approve. */
  approvalId:     string | null
  error?:         string
}

// --- "Update this app": one app's plan, for the button wherever it appears --------------

/** An app the inventory found, with the guest it is in and the Updates target id that selects it. */
export type UpdatesAppEntry = {
  vmid:            number
  guestName:       string
  node:            string
  guestType:       'lxc' | 'qemu'
  snapshotCapable: boolean
  targetId:        string
  updateAvailable: boolean
  app:             UpdatesApp
}

/** What "Update <app> to <version>" will do, in words, and what to send to start it (POST /api/updates/jobs). */
export type UpdatesAppPlan = {
  app:      { provider: string; name: string; key: string; installed: string; latest: string | null; isSecurity: boolean; mode: UpdatesAppMode }
  guest:    { vmid: number; name: string; node: string; type: 'lxc' | 'qemu' }
  select:   string[]
  approve:  string[]
  planHash?: string
  steps:    { action: string; words: string }[]
  snapshot: { taken: boolean; words: string }
  issues:   { message: string; blocking: boolean; fix?: UpdatesAppFix; busy?: boolean; idleOnly?: boolean }[]
  notes:    UpdatesAppNote[]
  notesUrl?: string
  notesMissing?: boolean
  /** The manual steps, for a "Technical details" fold. */
  rollback: string
  /** What happens if the check after the update fails, in plain words. */
  rollbackWords: string
  /** HyperProx puts the old version back by itself, and a "Roll back" button is offered when a kept version exists. */
  autoRestore?: boolean
  previous?: { version: string | null; at: string } | null
  confirm:  string
  canStart: boolean
  blocked:  string | null
}

export type UpdatesInventory = { refreshedAt: string; nodes: UpdatesNode[]; guests: UpdatesGuest[]; cluster?: UpdatesClusterRef
  /** Something that makes this whole read incomplete (the "never look inside" list could not be read), in plain words. Shown at the top of the page. */
  notice?: string }

export type UpdatesStepAction =
  | 'preflight' | 'refresh' | 'snapshot' | 'apt' | 'docker' | 'check' | 'ceph'
  | 'node-upgrade' | 'node-reboot' | 'kernel-cleanup' | 'self' | 'app' | 'app-config'
  /** Chosen packages only: `apt-get install --only-upgrade`, never on a held or pinned package. */
  | 'node-packages' | 'apt-packages'
  /** Automatic reboots: a guest that asks for a reboot (/run/reboot-required), rebooted on its own. */
  | 'guest-reboot'

export type UpdatesStepStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped'

export type UpdatesStep = {
  id:         string
  seq:        number
  target:     string                // node name, or a guest's vmid as a string
  action:     UpdatesStepAction
  status:     UpdatesStepStatus
  detail?:    string
  reason?:    string | null
  output?:    string | null         // tail of captured output
  startedAt?: string | null
  endedAt?:   string | null
}

/** What a run may touch: everything, or the guests alone (no node, Ceph or node-reboot steps). */
export type UpdatesScope = 'all' | 'guests'

export type UpdatesPlan = {
  steps:     Omit<UpdatesStep, 'id' | 'status'>[]
  warnings:  string[]
  scope?:    UpdatesScope
  /** App updates and config changes approved for this run, by approval id. */
  approved?: string[]
  /** The cluster this plan is for. A job is only ever confirmed, resumed or rolled back for this cluster. */
  cluster?:  UpdatesClusterRef
  /** A run of chosen targets: what was chosen, and each item the plan made of it, in the order it runs. */
  selection?: string[]
  items?:    UpdatesPlanItem[]
  /** Chosen targets the plan will not run, and why (a held package, a pinned kernel, unknown holds...). */
  refused?:  { id: string; reason: string }[]
  /** A job's steps carry the plan's seq plus this (its preflight and refresh come first). */
  stepOffset?: number
  /**
   * Plan seqs of reboots a person asked for by name (a ticked reboot row, the Reboot button): they reboot even when
   * the node does not say it needs one. Kept apart from the step's words, which other checks append to.
   */
  forced?:   number[]
  /** An automatic (or "Reboot now") rolling reboot: what it is for, and what it found. Absent on update runs. */
  reboots?:  UpdatesRebootRun
}

// --- Automatic reboots ------------------------------------------------------------------

/** The reboot window: a start time (HH:MM, in the cluster's time zone), how long it lasts, and on which days. */
export type UpdatesRebootWindow = { start: string; hours: number; days: number[] }

export type UpdatesRebootSettings = {
  /** Reboot nodes that need it, in the window, one at a time. */
  nodes:    boolean
  /** Reboot guests that ask for it (/run/reboot-required), in the window. */
  guests:   boolean
  window:   UpdatesRebootWindow
  /** IANA time zone the window is read in. */
  timezone: string
  /** Wait while a media plug-in reports people watching. */
  quiet:    boolean
}

/** What one machine's reboot did, for the summary and the history. */
export type UpdatesRebootResult = {
  kernelBefore?: string | null
  kernelAfter?:  string | null
  /** Seconds from the reboot command until it answered again with a new boot id. */
  downSeconds?:  number | null
  /** Guests started again by HyperProx after the node came back (not HA, were running before). */
  started?:      string[]
  /** Guests that were running before and are running again. */
  back?:         string[]
  /** Restarted in place (guests that cannot move: no HA maintenance). */
  inPlace?:      boolean
  /** What this run set on the node before rebooting it, so a stop names only what it left on itself. */
  flags?:        { maintenance: boolean; noout: boolean }
  /** The guests running on the node before its reboot, for the check after it (kept with the job across a restart). */
  before?:       { vmid: number; type: 'lxc' | 'qemu'; name: string; onboot: boolean; ha: boolean }[]
}

export type UpdatesRebootRun = {
  /** `window`: started by the reboot window; `now`: a person pressed "Reboot now (rolling)". */
  kind:      'window' | 'now'
  /** No reboot starts after this (ISO). */
  windowEnd: string
  quiet:     boolean
  nodes:     string[]
  guests:    number[]
  /** Machines that needed a reboot but were left out, and why (policy says never, leave-alone, ...). */
  skipped:   { target: string; reason: string }[]
  results:   Record<string, UpdatesRebootResult>
  /** The run stopped with something left on for safety; the "Make safe" action names these. */
  leftOn?:   { node: string; maintenance: boolean; noout: boolean } | null
}

export type UpdatesRebootWaiting = {
  nodes:  { node: string; why: string }[]
  guests: { vmid: number; name: string; node: string }[]
  /** When the nodes reboot on their own: the window start (ISO), or null when automatic reboots are off for nodes. */
  at:       string | null
  /** The same for the guests. */
  guestsAt: string | null
}

export type UpdatesRebootHistoryRow = {
  id:         string
  kind:       'window' | 'now'
  status:     UpdatesJobStatus
  startedAt:  string
  finishedAt: string | null
  summary:    string
  machines:   { target: string; kind: 'node' | 'guest'; status: UpdatesStepStatus; reason?: string | null; result?: UpdatesRebootResult }[]
}

export type UpdatesRebootStatus = {
  cluster:     UpdatesClusterRef
  /** False on a cluster HyperProx does not reboot on its own (a remote), with the reason. */
  available:   boolean
  unavailable?: string
  settings:    UpdatesRebootSettings
  inWindow:    boolean
  nextWindow:  { start: string; end: string } | null
  /** A one-off "reboot automatically in the next window" from an update run, whatever the switches say. */
  queued:      { at: string; by: string } | null
  waiting:     UpdatesRebootWaiting
  /** Nodes the policy says never to reboot automatically. */
  never:       string[]
  /** Machines that need a reboot but will not get one on their own, and why (your policy says by hand, HyperProx itself...). */
  byHand:      { target: string; reason: string }[]
  /** The rolling reboot running now, with its steps. */
  active:      UpdatesJob | null
  /** The last stopped run left HA maintenance or noout on: what "Make safe" would clear. */
  leftOn:      { jobId: string; node: string; maintenance: boolean; noout: boolean } | null
  history:     UpdatesRebootHistoryRow[]
}

/** One thing a person chose, as the plan runs it: its steps (plan seqs) and the items it waits for. */
export type UpdatesPlanItem = {
  id:        string
  label:     string
  kind:      UpdatesTargetKind
  /** The chosen target ids this item covers. */
  ids:       string[]
  seqs:      number[]
  /** Item ids that must succeed first: if one fails, this item is skipped. */
  dependsOn: string[]
}

export type UpdatesItemOutcome = { id: string; label: string; status: UpdatesStepStatus; reason?: string | null }

// --- Targets: everything that can be updated, as a tree ------------------------------

export type UpdatesTargetKind =
  | 'ceph' | 'node' | 'node-pkg' | 'node-reboot'
  | 'guest' | 'guest-pkg' | 'compose' | 'app' | 'app-fix'

export type UpdatesTarget = {
  /** What a selection names, e.g. `node:<name>`, `guest:<vmid>:pkg:<package>`. */
  id:          string
  kind:        UpdatesTargetKind
  /** The row above it: null for nodes and Ceph (they sit under the cluster). */
  parent:      string | null
  label:       string
  /** One line under the label: a version change, an image, a note. */
  sub?:        string
  /** Updates this row covers (its own and its children's). */
  pending:     number
  security:    number
  /** Can be chosen. When false, `blocked` says why in words. */
  selectable:  boolean
  blocked?:    string
  /** Chosen by "Update everything": what a run of the whole plan does. */
  everything?: boolean
  needsReboot?: boolean
  node?:       string
  vmid?:       number
  guestType?:  'lxc' | 'qemu'
  /** The preview: the exact packages or images and versions. */
  packages?:   UpdatesPkgChange[]
  images?:     { image: string; current: string; latest: string | null }[]
  /** Approval ids this target needs sent with the run (a remote guest updated without a snapshot). */
  approvals?:  string[]
  notes?:      string[]
}

export type UpdatesTargetTree = { refreshedAt: string; cluster?: UpdatesClusterRef; targets: UpdatesTarget[] }

export type UpdatesReport = {
  summary:       string
  changed:       { target: string; packages: number }[]
  skipped:       { target: string; reason: string }[]
  rebootsPending: string[]
  /** Machines a run left behind (or held by policy), with the packages and why. */
  leftBehind?:   { target: string; heldByPolicy: string[]; keptBack: string[]; pending: string[] }[]
  /** A run of chosen targets: each item's outcome. */
  items?:        UpdatesItemOutcome[]
}

export type UpdatesJobStatus =
  | 'planned' | 'awaiting-confirm' | 'running' | 'paused' | 'failed' | 'done' | 'cancelled'

export type UpdatesJob = {
  id:           string
  trigger:      'manual' | 'schedule' | 'dry-run'
  status:       UpdatesJobStatus
  pauseReason?: string | null
  plan:         UpdatesPlan
  report?:      UpdatesReport | null
  startedAt:    string
  finishedAt?:  string | null
  steps:        UpdatesStep[]
}

/** What the Policy editor shows and changes (GET/PUT /api/updates/policy/editor). */
export type UpdatesPolicyEditMeta = { by: string; at: string; summary: string }
export type UpdatesPolicyEditor = {
  path: string
  /** Sent back with every change; a change made against an older file is refused. */
  etag: string
  guests: { vmid: number; excluded: boolean; note?: string; updateWhileStopped: boolean; neverStart: boolean }[]
  nodes: { node: string; upgrade: 'upgrade' | 'dist-upgrade'; reboot: 'auto' | 'manual'; requireHolds: string[]; requirePin?: string; protected: boolean; explicit: boolean }[]
  acceptedWarnings: string[]
  schedule: { enabled: boolean; cron: string; windowHours: number }
  edited: UpdatesPolicyEditMeta | null
  history: UpdatesPolicyEditMeta[]
}
export type UpdatesPolicyOp =
  | { kind: 'guest'; vmid: number; include?: boolean; note?: string | null; updateWhileStopped?: boolean; neverStart?: boolean }
  | { kind: 'node'; node: string; upgrade?: 'upgrade' | 'dist-upgrade'; addHold?: string; removeHold?: string; requirePin?: string | null; protected?: boolean }
  | { kind: 'warnings'; accepted: string[] }
  | { kind: 'schedule'; enabled?: boolean; cron?: string; windowHours?: number }

export type UpdatesPolicyStatus = {
  loaded:   boolean
  path:     string
  error?:   string
  schedule: { enabled: boolean; cron: string; nextRun: string | null; windowHours: number }
  cluster?: UpdatesClusterRef
  /** Remote clusters: the policy section used (`clusters.<id or name>`), or null for the built-in remote defaults. */
  section?: string | null
  /** Plain-language notes about how this cluster is treated (remote defaults, no scheduled runs, ...). */
  notes?:   string[]
  /** The daily read-only check. */
  check?:   { enabled: boolean; cron: string; nextRun: string | null; reminderDays: number }
  /** Which policy section applies to each cluster (null: home's top level, or a remote's built-in defaults). */
  sections?: { cluster: UpdatesClusterRef; section: string | null }[]
}

/** What a node reboot on a one-node server takes down, shown before the reboot is confirmed. */
export type UpdatesRebootPreview = {
  node:        string
  cluster:     UpdatesClusterRef
  standalone:  boolean
  /** Guests running now: they stop with the node. `onboot` ones are started again by Proxmox. */
  goingDown:   { vmid: number; type: 'lxc' | 'qemu'; name: string; onboot: boolean }[]
  runningKernel: string | null
  bootsKernel:   string | null
  rebootNeeded:  boolean
  warnings:    string[]
}

// --- The daily check (read-only) ------------------------------------------------

export type UpdatesCheckTarget = {
  kind:      'node' | 'lxc' | 'qemu'
  name:      string             // node name, or the guest's name
  vmid?:     number
  packages:  number
  security:  string[]           // package names from a -security suite
  kernel:    boolean
  rebootNeeded: boolean
  held:      number             // held or kept back: reported, never offered
}

export type UpdatesCheckCluster = {
  cluster:   UpdatesClusterRef
  at:        string
  /** ok: read; skipped: not read this time, with the reason (unreachable, locked, backup or job running). */
  result:    'ok' | 'skipped' | 'partial'
  reason?:   string
  /** When this cluster was last read in full; a skipped run keeps the targets from then. */
  lastOkAt?: string | null
  /** True while HyperProx is about to check again because an Updates job just ended (set when read, never stored). */
  recheck?: boolean
  targets:   UpdatesCheckTarget[]
  /** Machines that could not be read, with a short reason. */
  unread:    string[]
  /** A plain note about how this cluster was read (no policy file: nodes only). */
  note?:     string
  /** Why this read is incomplete as a whole, in plain words (the "never look inside" list could not be read). */
  notice?:   string
  available: number             // targets with packages to offer
  packages:  number
  security:  number
}

/** One machine in a running check. `key` is `node:<name>` or `guest:<vmid>`. */
export type UpdatesCheckProgressItem = {
  key:     string
  kind:    'node' | 'guest'
  name:    string
  /** waiting: nothing yet. refreshing: apt update (read-only). reading: working out what is pending. */
  state:   'waiting' | 'refreshing' | 'reading' | 'done' | 'failed' | 'skipped'
  /** Whether its package lists were refreshed (na: not applicable, e.g. a guest left alone or stopped). */
  lists:   'todo' | 'doing' | 'done' | 'na'
  /** When the current state began, for "taking longer than usual". */
  since?:  string
  packages?: number
  security?: boolean
  reason?:   string
}

/** Live progress of the running check, for the cluster it is reading now. */
export type UpdatesCheckProgress = {
  cluster:   UpdatesClusterRef
  startedAt: string
  /** What it is doing right now, in plain words. */
  phase:     'listing' | 'refreshing' | 'reading'
  note:      string
  items:     UpdatesCheckProgressItem[]
}

export type UpdatesCheckStatus = {
  running:   boolean
  /** Present only while a check runs. */
  progress?: UpdatesCheckProgress | null
  lastRun:   string | null
  nextRun:   string | null
  clusters:  UpdatesCheckCluster[]
  lastNotified: string | null
  /** Why the check is not running on its schedule (the policy file was rejected), in words. */
  blocked?:  string | null
  /** When the next manual check may start (manual checks are at least 15 minutes apart). */
  manualAfter?: string | null
  /** A check is owed or about to run because an Updates job ended. */
  recheck?: boolean
  /** HyperProx restarted while a check was running, so this check is the one that resumed. */
  resumed?: boolean
}

export type UpdatesWsPayload =
  | { kind: 'job';  job: Omit<UpdatesJob, 'steps'> }
  | { kind: 'step'; jobId: string; step: UpdatesStep }
  | { kind: 'log';  jobId: string; stepId: string; line: string }

// --- The Updates card inside a plug-in ----------------------------------------------------------------------

/** One program on a plug-in's Updates card: updatable here (an entry the inventory found) or shown only. */
export type UpdatesCardProgram = {
  /** `update`: HyperProx can update it. `show`: it only shows the version and notes. */
  kind:            'update' | 'show'
  name:            string
  where?:          string                // the guest, for programs HyperProx updates
  installed:       string | null
  latest:          string | null
  updateAvailable: boolean
  notes:           UpdatesAppNote[]
  notesUrl:        string | null
  /** Shown for `update` programs. */
  ref?:            { vmid: number; provider: string; key: string }
  /** Why it cannot be updated from here right now (a blocking issue), or null. */
  blocked:         string | null
  /** Its guest is excluded by the update policy: shown, never updated until it is included. */
  excluded?:       boolean
  /** The program says an update is waiting, but could not say which version (`show` programs). */
  unknown?:        string
  /** Shown for `show` programs: where to update it, why HyperProx does not, and a link when there is a page. */
  updateWhere?:    string
  why?:            string
  updateUrl?:      string | null
  updateLabel?:    string
  error?:          string
}

export type UpdatesCard = {
  plugin:       string
  /** When the guests were last read (the inventory's own time). */
  checkedAt:    string | null
  programs:     UpdatesCardProgram[]
  /** How many can be updated from here right now. */
  updatable:    number
  /** The ids "Update all in this plug-in" would run, for the plan. */
  updateAll:    boolean
}

/** The plan for "Update all in this plug-in": every program with an update waiting, one at a time. */
export type UpdatesAllPlan = {
  plugin:   string
  programs: { name: string; guest: string; installed: string; latest: string; notes: UpdatesAppNote[]; notesUrl?: string }[]
  skipped:  { name: string; why: string }[]
  /** Apps that could not be read (slow or failed), named; `retry` is the `provider:key` to ask again for just that one. */
  problems?: { name: string; guest: string; why: string; retry: string }[]
  select:   string[]
  approve:  string[]
  planHash?: string
  snapshots: string
  confirm:  string
  canStart: boolean
  blocked:  string | null
}
