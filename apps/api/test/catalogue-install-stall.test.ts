// An install that stops making progress, or fails part-way, never leaves a silent bare guest: it is marked failed,
// the journal says what each step did, and clean-up of what the job created is offered.
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  previewInstall, applyPreview, removeFailedInstall, cleanupCandidates, isCreating, setInstallerLogger, watchStall,
  type InstallJob,
} from "../src/lib/catalogue-installer"
import { FakePve, deps, INPUT, settled } from "./fakes/catalogue-pve"

const OWNER = "a@example.com"

test("stall: an install script that never answers is failed, offered for clean-up, and releases its ID", async () => {
  const f = new FakePve()
  const d = deps(f, { stallMs: 80, exec: () => new Promise(() => {}) as any })
  const { preview } = await previewInstall(INPUT(), OWNER, d)
  const job = await settled((await applyPreview(preview!.id, OWNER, d)).jobId)
  for (let i = 0; i < 200 && job.status === "running"; i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(job.status, "failed")
  assert.equal(job.stalled, true)
  assert.equal(job.created, true)
  assert.match(job.error!, /stopped making progress/)
  assert.match(job.error!, /half-installed/)
  assert.equal(job.steps.find(s => s.id === "install")!.status, "failed")
  assert.deepEqual(cleanupCandidates(OWNER).map(j => j.jobId).includes(job.jobId), true)
  for (let i = 0; i < 50 && isCreating(102); i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(isCreating(102), false)
  assert.match(await removeFailedInstall(job.jobId, OWNER, d), /CT 102 was removed/)
})

test("stall: output from the install script counts as progress", async () => {
  const f = new FakePve()
  const d = deps(f, {
    stallMs: 120,
    exec: (async (o: any) => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 40)); o.onData(`line ${i}\n`) } return { code: 0, output: "", timedOut: false } }) as any,
  })
  const { preview } = await previewInstall(INPUT(), OWNER, d)
  const job = await settled((await applyPreview(preview!.id, OWNER, d)).jobId)
  for (let i = 0; i < 200 && job.status === "running"; i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(job.status, "completed", job.error)
  assert.equal(job.stalled, undefined)
})

test("stall: the settle hook runs once, whichever of the watch and the work gets there first", async () => {
  let n = 0
  const job = { jobId: "j", recipeId: "x", status: "running", log: "", steps: [{ id: "container", label: "c", status: "running" }], startedAt: Date.now(), owner: OWNER } as unknown as InstallJob
  const w = watchStall(job, 40, () => { n++ })
  await new Promise(r => setTimeout(r, 400))
  assert.equal(job.status, "failed")
  await w.settle()
  assert.equal(n, 1)
})

test("journal: every step start and end and the job's end are logged, with the error of a failure", async () => {
  const lines: Array<{ lvl: string; obj: any; msg?: string }> = []
  setInstallerLogger({ info: (obj, msg) => lines.push({ lvl: "info", obj, msg }), warn: (obj, msg) => lines.push({ lvl: "warn", obj, msg }), error: (obj, msg) => lines.push({ lvl: "error", obj, msg }) })
  try {
    const f = new FakePve()
    const d = deps(f, { exec: async () => ({ code: 3, output: "boom", timedOut: false }) as any })
    const { preview } = await previewInstall(INPUT(), OWNER, d)
    const job = await settled((await applyPreview(preview!.id, OWNER, d)).jobId)
    assert.equal(job.status, "failed")
    const mine = lines.filter(l => l.obj?.jobId === job.jobId)
    assert.ok(mine.some(l => l.msg === "install step" && l.obj.step === "container" && l.obj.status === "running"))
    assert.ok(mine.some(l => l.msg === "install step" && l.obj.step === "container" && l.obj.status === "done"))
    assert.ok(mine.some(l => l.lvl === "warn" && l.obj.step === "install" && l.obj.status === "failed" && /exited 3/.test(l.obj.detail)))
    const end = mine.find(l => l.msg === "install job ended")!
    assert.deepEqual([end.obj.status, end.obj.created], ["failed", true])
    assert.match(end.obj.error, /exited 3/)
    assert.equal(cleanupCandidates(OWNER).some(j => j.jobId === job.jobId), true, "a failure part-way offers the clean-up")
  } finally { setInstallerLogger((await import("../src/lib/log-once")).appLog) }
})
