// The Ollama plug-in's logic with a made-up Ollama: reading the models and what is loaded, the problems and their fixes,
// each action (checked, audited first, read back), pulls with their progress, the speed test, the recommendations against
// a machine's memory, and the card's reading. Every name and number is invented.
import { test } from "node:test"
import assert from "node:assert/strict"
import { OllamaService, MemoryBenchStore, parseAction, parseLoaded, parseModelsFromTags, benchFrom, newer, problemsOf, OllamaRefusal, type OllamaDeps, type ConsumerSeed } from "../src/lib/ollama/service"
import { fitOf, smallerFitting, CATALOG, quantHint, type HostFacts } from "../src/lib/ollama/catalog"
import { PullTracker } from "../src/lib/ollama/pulls"
import { baseOf, ollamaIo } from "../src/lib/ollama/client"
import { makeLatest } from "../src/lib/ollama"
import { readingOf, tileOf, detailOf, ollamaPlugin } from "../src/plugins/ollama"
import { findPlugin } from "../src/plugins"

const GB = 1024 ** 3
const tags = { models: [
  { name: "alpha:7b", size: 4.7 * GB, modified_at: "2026-01-01T00:00:00Z", details: { family: "alpha", parameter_size: "7B", quantization_level: "Q4_K_M", format: "gguf" } },
  { name: "beta:70b-q8_0", size: 70 * GB, details: { family: "beta", parameter_size: "70B", quantization_level: "Q8_0", format: "gguf" } },
] }
const HOST: HostFacts = { name: "model-box", ramBytes: 16 * GB, gpu: null, vramBytes: null }

interface World { tags: any; ps: any; version: any; down: boolean; calls: string[]; pullLines: any[]; pullHold?: Promise<void> }
function fakeIo(w: World) {
  return {
    async get(p: string) {
      w.calls.push(`GET ${p}`)
      if (w.down) throw new Error("connect ECONNREFUSED 10.0.0.9:11434")
      if (p === "/api/version") return w.version
      if (p === "/api/tags") return w.tags
      if (p === "/api/ps") return w.ps
      throw new Error("unexpected " + p)
    },
    async post(p: string, b: any) {
      w.calls.push(`POST ${p} ${JSON.stringify(b)}`)
      if (p === "/api/generate" && b.keep_alive === 0) { w.ps = { models: (w.ps.models as any[]).filter(m => m.name !== b.model) }; return { done: true, done_reason: "unload" } }
      if (p === "/api/generate") return { eval_count: 96, eval_duration: 3_000_000_000, prompt_eval_count: 20, prompt_eval_duration: 500_000_000, load_duration: 1_200_000_000 }
      if (p === "/api/show") return { model_info: { "general.architecture": "alpha", "alpha.context_length": 8192 }, capabilities: ["completion", "tools"] }
      throw new Error("unexpected " + p)
    },
    async del(p: string, b: any) { w.calls.push(`DELETE ${p} ${JSON.stringify(b)}`); w.tags = { models: w.tags.models.filter((m: any) => m.name !== b.model) }; return null },
    async stream(p: string, b: any, onLine: (o: any) => void, o: { signal?: AbortSignal } = {}) {
      w.calls.push(`STREAM ${p} ${JSON.stringify(b)}`)
      for (const l of w.pullLines) onLine(l)
      if (w.pullHold) await new Promise<void>((res, rej) => { o.signal?.addEventListener("abort", () => rej(new Error("aborted"))); w.pullHold!.then(res) })
    },
  }
}

function build(over: Partial<World> = {}, deps: Partial<OllamaDeps> = {}) {
  const w: World = { tags, ps: { models: [] }, version: { version: "0.9.0" }, down: false, calls: [], pullLines: [], ...over }
  const audits: string[] = []
  const seeds: ConsumerSeed[] = [{ id: "assistant", name: "HyperProx assistant", detail: "The AI panel", connected: true, usesThis: true, model: "alpha:7b" }, { id: "chat", name: "Open WebUI", detail: "Chat page", connected: false, usesThis: null, model: null }]
  const d: OllamaDeps = {
    io: async () => fakeIo(w) as any, host: async () => HOST, latest: async () => "0.9.0", consumers: async () => seeds,
    bench: new MemoryBenchStore(), canRestart: async () => true, restart: async () => { w.calls.push("RESTART"); w.down = false },
    audit: async (a, x) => { audits.push(`${a} ${JSON.stringify(x)}`) }, sleep: async () => {}, ...deps,
  }
  return { w, svc: new OllamaService(d), audits, d }
}

test("tags and ps are read into models with their details, and what is loaded with its GPU share", () => {
  const m = parseModelsFromTags(tags)
  assert.deepEqual([m[0].name, m[0].parameterSize, m[0].quantization, m[0].family, m[0].format], ["alpha:7b", "7B", "Q4_K_M", "alpha", "gguf"])
  const l = parseLoaded({ models: [{ name: "alpha:7b", size: 6 * GB, size_vram: 3 * GB, expires_at: "2026-01-01T00:05:00Z", context_length: 4096 }] })
  assert.deepEqual(l.get("alpha:7b"), { sizeBytes: 6 * GB, vramBytes: 3 * GB, gpuPercent: 50, expiresAt: "2026-01-01T00:05:00Z", contextLength: 4096 })
  assert.equal(parseModelsFromTags(null).length, 0); assert.equal(parseLoaded(undefined).size, 0)
  assert.equal(parseLoaded({ models: [{ name: "x", size: 0, size_vram: 0 }] }).get("x:latest")?.gpuPercent, 0)
})

test("overview: models, disk, what is loaded, speed as last measured, who uses it, and a recommendation list weighed against the machine", async () => {
  const { svc, d } = build({ ps: { models: [{ name: "alpha:7b", size: 6 * GB, size_vram: 6 * GB, expires_at: "2026-01-01T00:05:00Z" }] } })
  await d.bench.put("alpha:7b", { tokensPerSecond: 31.5, evalCount: 96, promptTokensPerSecond: 40, loadMs: 900, at: "2026-01-01T00:00:00Z", gpuPercent: 100 })
  const o = await svc.overview()
  assert.equal(o.answering, true); assert.equal(o.version, "0.9.0"); assert.equal(o.updateAvailable, false)
  assert.equal(o.models.length, 2); assert.equal(o.diskBytes, 74.7 * GB); assert.equal(o.loadedCount, 1)
  assert.equal(o.models[0].loaded?.gpuPercent, 100); assert.equal(o.models[0].bench?.tokensPerSecond, 31.5); assert.equal(o.models[1].loaded, null)
  assert.equal(o.consumers.find(c => c.id === "assistant")?.loadedNow, true, "its model is loaded now")
  assert.equal(o.consumers.find(c => c.id === "chat")?.connected, false)
  const big = o.recommendations.find(r => r.id === "qwen3:32b")!, small = o.recommendations.find(r => r.id === "llama3.2:3b")!
  assert.equal(big.fit, "no"); assert.equal(small.fit, "cpu")
  assert.ok(!JSON.stringify(o).includes("10.0.0."), "no address in the answer")
})

test("recommendations: the same model fits a GPU, memory, barely or not at all", () => {
  const gpuHost: HostFacts = { name: "g", ramBytes: 32 * GB, gpu: { vendor: "nvidia", via: "devN" }, vramBytes: 12 * GB }
  assert.equal(fitOf(8.1, gpuHost), "gpu"); assert.equal(fitOf(20, gpuHost), "cpu")
  assert.equal(fitOf(14, { name: "s", ramBytes: 15 * GB, gpu: null, vramBytes: null }), "tight")
  assert.equal(fitOf(20, { name: "s", ramBytes: 8 * GB, gpu: null, vramBytes: null }), "no")
  assert.equal(fitOf(2, null), "unknown"); assert.equal(fitOf(2, { name: null, ramBytes: null, gpu: null, vramBytes: null }), "unknown")
  assert.ok(CATALOG.every(c => c.sizeGb > 0 && /^[a-z0-9.:_-]+$/.test(c.id)))
})

test("problems: not responding gets a restart, CPU only gets an explanation and a link (never an automatic GPU change), too big gets a smaller choice", () => {
  const base = { answering: true, error: null, models: [] as any[], host: HOST as HostFacts | null, canRestart: true, pulls: [], version: "0.9.0", latestVersion: "0.9.0", updateAvailable: false }
  const down = problemsOf({ ...base, answering: false, error: "refused" })
  assert.deepEqual([down.length, down[0].severity, down[0].fix?.action], [1, "bad", "restart-service"])
  assert.equal(problemsOf({ ...base, answering: false, canRestart: false })[0].fix, null, "no guest, no restart button")
  const m = parseModelsFromTags({ models: [{ name: "alpha:7b", size: 4 * GB, details: {} }] })[0]
  m.loaded = { sizeBytes: 5 * GB, vramBytes: 0, gpuPercent: 0, expiresAt: null, contextLength: null }
  const cpu = problemsOf({ ...base, models: [m] }).find(p => p.id === "cpu-only")!
  assert.equal(cpu.title, "Running on CPU only"); assert.equal(cpu.fix, null); assert.equal(cpu.help?.href, "/infrastructure"); assert.match(cpu.detail, /no GPU is shared/)
  const withGpu = problemsOf({ ...base, models: [m], host: { ...HOST, gpu: { vendor: "nvidia", via: "devN" } } }).find(p => p.id === "cpu-only")!
  assert.match(withGpu.detail, /although a GPU is shared/)
  m.loaded = { sizeBytes: 5 * GB, vramBytes: 2 * GB, gpuPercent: 40, expiresAt: null, contextLength: null }
  assert.ok(problemsOf({ ...base, models: [m] }).some(p => p.id === "partial-gpu"))
  const hugeAlpha = parseModelsFromTags({ models: [{ name: "alpha:70b-q8_0", size: 70 * GB, details: { quantization_level: "Q8_0" } }] })[0]
  const tooBig = problemsOf({ ...base, models: [hugeAlpha] })[0]
  assert.equal(tooBig.severity, "bad"); assert.match(tooBig.title, /too big for this machine's memory/); assert.match(tooBig.detail, /q4_K_M/)
  assert.equal(tooBig.fix, null, "no smaller alpha in the list, so only advice")
  const llama = parseModelsFromTags({ models: [{ name: "llama3.1:70b", size: 40 * GB, details: {} }] })[0]
  const withFix = problemsOf({ ...base, models: [llama] })[0]
  assert.deepEqual([withFix.fix?.action, withFix.fix?.model], ["pull", "llama3.1:8b"])
  assert.match(withFix.fix!.confirm, /Pull llama3.1:8b/)
  assert.deepEqual(smallerFitting("llama3.1:70b", 40 * GB, HOST).map(c => c.id), ["llama3.1:8b"])
  assert.match(quantHint("x:7b-fp16", null), /full precision/); assert.match(quantHint("x", "Q4_K_M"), /already 4-bit/)
  const upd = problemsOf({ ...base, updateAvailable: true, latestVersion: "0.9.5" })[0]
  assert.match(upd.title, /0\.9\.5 is available/); assert.equal(upd.fix, null)
})

test("an Ollama that does not answer is a card with a Restart button, not a failure; its address is not in the words", async () => {
  const { svc, w } = build({ down: true })
  const o = await svc.overview()
  assert.equal(o.answering, false); assert.equal(o.models.length, 0)
  assert.equal(o.problems[0].id, "not-answering"); assert.equal(o.problems[0].fix?.action, "restart-service")
  assert.doesNotMatch(JSON.stringify(o), /10\.0\.0\.9|11434/)
  assert.ok(w.calls.length > 0)
})

test("no address known: the service says so in plain words", async () => {
  const { svc } = build({}, { io: async () => null })
  await assert.rejects(() => svc.overview(), (e: any) => e instanceof OllamaRefusal && e.code === "not_connected" && e.status === 409)
  assert.equal(await svc.connected(), false)
})

test("action bodies: a fixed list, a plain model name, no other registry host", () => {
  assert.deepEqual(parseAction({ action: "pull", model: "llama3.2:3b" }), { action: "pull", model: "llama3.2:3b" })
  assert.deepEqual(parseAction({ action: "pull", model: "hf.co/someone/repo:Q4_K_M" }), { action: "pull", model: "hf.co/someone/repo:Q4_K_M" })
  assert.deepEqual(parseAction({ action: "restart-service" }), { action: "restart-service", model: null })
  for (const bad of [null, [], "x", { action: "format-disk", model: "a" }, { action: "pull" }, { action: "pull", model: "evil.example.com/x/y:1" }, { action: "pull", model: "a b" }, { action: "delete", model: "../../etc" }, { action: "pull", model: "x".repeat(300) }]) {
    assert.throws(() => parseAction(bad), OllamaRefusal, JSON.stringify(bad))
  }
})

test("delete: audited first, only an installed model, read back, and its speed record goes too", async () => {
  const { svc, w, audits, d } = build()
  await d.bench.put("alpha:7b", { tokensPerSecond: 1, evalCount: 1, promptTokensPerSecond: null, loadMs: null, at: "x", gpuPercent: null })
  await assert.rejects(() => svc.run({ action: "delete", model: "ghost:1b" }, "admin@example.com"), (e: any) => e.code === "not_found")
  assert.deepEqual(audits, [], "nothing audited for a refusal before it reached Ollama")
  const r = await svc.run({ action: "delete", model: "alpha:7b" }, "admin@example.com")
  assert.match(r.message, /alpha:7b was deleted, freeing 4\.7 GB/)
  assert.deepEqual(audits, ['ollama.delete {"by":"admin@example.com","model":"alpha:7b"}'])
  assert.ok(w.calls.some(c => c.startsWith("DELETE /api/delete")))
  assert.equal(await d.bench.get("alpha:7b"), null)
  assert.equal((await svc.overview()).models.length, 1)
})

test("delete that Ollama does not honour is reported, not claimed", async () => {
  const { svc, w } = build()
  const io = fakeIo(w) as any; io.del = async () => null
  const s = new OllamaService({ ...build().d, io: async () => io })
  await assert.rejects(() => s.run({ action: "delete", model: "alpha:7b" }, "a"), (e: any) => e.code === "not_applied")
})

test("unload: keep_alive 0 to a loaded model, then read back from ps; an unloaded one is left alone", async () => {
  const { svc, w, audits } = build({ ps: { models: [{ name: "alpha:7b", size: 5 * GB, size_vram: 5 * GB }] } })
  const r = await svc.run({ action: "unload", model: "alpha:7b" }, "admin@example.com")
  assert.match(r.message, /unloaded/)
  assert.ok(w.calls.some(c => c.includes('"keep_alive":0') && c.includes("/api/generate")))
  assert.equal(audits.length, 1)
  const again = await svc.run({ action: "unload", model: "alpha:7b" }, "admin@example.com")
  assert.match(again.message, /is not loaded/); assert.equal(audits.length, 1, "no second audit, nothing done")
})

test("speed test: tokens per second from eval_count over eval_duration, stored, one at a time", async () => {
  const { svc, audits, d } = build()
  const r = await svc.run({ action: "benchmark", model: "alpha:7b" }, "admin@example.com")
  assert.match(r.message, /32 tokens per second/)
  const b = await d.bench.get("alpha:7b")
  assert.deepEqual([b?.tokensPerSecond, b?.evalCount, b?.promptTokensPerSecond, b?.loadMs], [32, 96, 40, 1200])
  assert.equal(audits[0].startsWith("ollama.benchmark"), true)
  assert.equal((await svc.overview()).models[0].bench?.tokensPerSecond, 32)
  assert.equal(benchFrom({ eval_count: 0, eval_duration: 5 }, null, "x"), null, "no timings, no speed")
  assert.equal(benchFrom({}, null, "x"), null)
})

test("a pull: audited, returns at once, progress is summed over the layers, success ends it, a model already being pulled is refused", async () => {
  let release!: () => void
  const hold = new Promise<void>(res => { release = res })
  const { svc, w, audits } = build({
    pullLines: [{ status: "pulling manifest" }, { status: "pulling aaa", digest: "sha256:aaa", total: 1000, completed: 250 }, { status: "pulling bbb", digest: "sha256:bbb", total: 3000, completed: 750 }],
    pullHold: hold,
  })
  const r = await svc.run({ action: "pull", model: "gamma:3b" }, "admin@example.com")
  assert.match(r.message, /Pulling gamma:3b/)
  await new Promise(res => setImmediate(res))
  const p = svc.pulls.list()[0]
  assert.deepEqual([p.state, p.percent, p.totalBytes, p.completedBytes], ["running", 25, 4000, 1000])
  assert.equal((await svc.overview()).recommendations.length > 0, true)
  await assert.rejects(() => svc.run({ action: "pull", model: "gamma:3b" }, "a"), (e: any) => e.code === "already")
  assert.equal(audits.length, 1)
  assert.ok(w.calls.some(c => c.startsWith("STREAM /api/pull") && c.includes('"model":"gamma:3b"')))
  w.pullLines.push({ status: "success" })
  release()
  await new Promise(res => setTimeout(res, 10))
  const done = svc.pulls.list()[0]
  assert.equal(done.state, "failed", "the success line arrived after the stream ended in this fake, so it is not claimed")
})

test("a pull that reaches success is done at 100 percent; an error line fails it with Ollama's words and a retry fix", async () => {
  const ok = new PullTracker(); const w: World = { tags, ps: { models: [] }, version: {}, down: false, calls: [], pullLines: [{ status: "pulling x", digest: "d", total: 10, completed: 10 }, { status: "verifying sha256 digest" }, { status: "success" }] }
  ok.start(fakeIo(w) as any, "gamma:3b")
  await new Promise(res => setTimeout(res, 5))
  assert.deepEqual([ok.list()[0].state, ok.list()[0].percent], ["done", 100])
  const bad = new PullTracker(); const w2: World = { ...w, pullLines: [{ status: "pulling manifest" }, { error: "pull model manifest: file does not exist at 10.0.0.5" }] }
  bad.start(fakeIo(w2) as any, "nope:1b")
  await new Promise(res => setTimeout(res, 5))
  const f = bad.list()[0]
  assert.equal(f.state, "failed"); assert.doesNotMatch(f.error!, /10\.0\.0\.5/); assert.match(f.error!, /file does not exist/)
  const probs = problemsOf({ answering: true, error: null, models: [], host: HOST, canRestart: false, pulls: [f], version: null, latestVersion: null, updateAvailable: null })
  assert.deepEqual([probs[0].id, probs[0].fix?.action, probs[0].fix?.model], ["pull-failed:nope:1b", "pull", "nope:1b"])
})

test("a pull can be cancelled; it registers as running work while it runs and ends that mark either way", async () => {
  const marks: string[] = []
  let release!: () => void
  const hold = new Promise<void>(res => { release = res })
  const t = new PullTracker({ busy: { start: id => marks.push(`start ${id}`), end: id => marks.push(`end ${id}`) } })
  const w: World = { tags, ps: { models: [] }, version: {}, down: false, calls: [], pullLines: [{ status: "pulling manifest" }], pullHold: hold }
  t.start(fakeIo(w) as any, "gamma:3b")
  await new Promise(res => setImmediate(res))
  assert.deepEqual(marks, ["start ollama-pull-gamma_3b"])
  assert.equal(t.cancel("gamma:3b"), true)
  await new Promise(res => setTimeout(res, 5))
  assert.deepEqual(marks, ["start ollama-pull-gamma_3b", "end ollama-pull-gamma_3b"])
  assert.equal(t.list().length, 0, "a cancelled pull leaves no failure behind")
  assert.equal(t.cancel("gamma:3b"), false)
  release()
})

test("at most two pulls at once", async () => {
  const hold = new Promise<void>(() => {})
  const { svc } = build({ pullHold: hold })
  await svc.run({ action: "pull", model: "a1:1b" }, "x"); await svc.run({ action: "pull", model: "a2:1b" }, "x")
  await assert.rejects(() => svc.run({ action: "pull", model: "a3:1b" }, "x"), (e: any) => e.code === "busy")
})

test("restart: audited first, then the guest's service restarted, then read back until it answers", async () => {
  const { svc, w, audits } = build({ down: true })
  const r = await svc.run({ action: "restart-service" }, "admin@example.com")
  assert.match(r.message, /answers again/)
  assert.deepEqual(audits, ['ollama.restart-service {"by":"admin@example.com"}'])
  assert.ok(w.calls.includes("RESTART"))
  const none = build({}, { canRestart: async () => false })
  await assert.rejects(() => none.svc.run({ action: "restart-service" }, "x"), (e: any) => e.code === "no_guest")
  assert.deepEqual(none.audits, [])
  const stuck = build({ down: true }, { restart: async () => {} })
  await assert.rejects(() => stuck.svc.run({ action: "restart-service" }, "x"), (e: any) => e.code === "not_applied")
})

test("show: context length and abilities of one model", async () => {
  const { svc } = build()
  assert.deepEqual(await svc.show("alpha:7b"), { contextLength: 8192, capabilities: ["completion", "tools"], architecture: "alpha" })
  await assert.rejects(() => svc.show("a b"), OllamaRefusal)
})

test("update check: newer versions compare as numbers; a failed look-up is not repeated for ten minutes", async () => {
  assert.equal(newer("0.10.0", "0.9.5"), true); assert.equal(newer("0.9.5", "0.9.5"), false); assert.equal(newer(null, "1.0.0"), null); assert.equal(newer("x", "1.0.0"), null)
  let n = 0, t = 0
  const latest = makeLatest(async () => { n++; throw new Error("rate limited") }, () => t)
  assert.equal(await latest(), null); assert.equal(await latest(), null); assert.equal(n, 1)
  t = 11 * 60_000; await latest(); assert.equal(n, 2)
  assert.equal(await makeLatest(async () => ({ tag_name: "v0.9.1" }))(), "0.9.1")
  assert.equal(await makeLatest(async () => ({ tag_name: "nightly" }))(), null)
})

test("the client: only web addresses, no redirects followed, Ollama's error words kept without addresses, a stream read line by line", async () => {
  assert.equal(baseOf("http://example-host:11434/"), "http://example-host:11434"); assert.equal(baseOf("ftp://x"), null); assert.equal(baseOf("http://u:p@x"), null); assert.equal(baseOf(""), null)
  assert.throws(() => ollamaIo("javascript:alert(1)"))
  const redirect = ollamaIo("http://example-host:11434", (async () => new Response(null, { status: 302, headers: { location: "http://elsewhere/" } })) as any)
  await assert.rejects(() => redirect.get("/api/tags"), /redirect/)
  const err = ollamaIo("http://example-host:11434", (async () => new Response(JSON.stringify({ error: "model at 10.0.0.7 not found" }), { status: 404 })) as any)
  await assert.rejects(() => err.get("/api/tags"), (e: any) => e.status === 404 && /not found/.test(e.message) && !/10\.0\.0\.7/.test(e.message))
  const body = new ReadableStream({ start(c) { const e = new TextEncoder(); c.enqueue(e.encode('{"status":"a"}\n{"stat')); c.enqueue(e.encode('us":"b"}\n{"status":"c"}')); c.close() } })
  const seen: string[] = []
  await ollamaIo("http://example-host:11434", (async () => new Response(body, { status: 200 })) as any).stream("/api/pull", {}, l => seen.push(l.status))
  assert.deepEqual(seen, ["a", "b", "c"])
  const one = ollamaIo("http://example-host:11434", (async () => new Response('{"done":true}\n', { status: 200 })) as any)
  assert.deepEqual(await one.post("/api/generate", {}), { done: true })
  assert.equal(await ollamaIo("http://example-host:11434", (async () => new Response("", { status: 200 })) as any).del("/api/delete", {}), null)
})

test("the plug-in card: counts and names only, GPU or CPU per loaded model, a manifest that needs no settings and the About sentence", () => {
  const r = readingOf({ version: "0.9.0" }, tags, { models: [{ name: "alpha:7b", size: 5 * GB, size_vram: 0 }] })
  const t = tileOf(r)
  assert.equal(t.headline, "2 models installed"); assert.equal(t.tone, "warn")
  assert.deepEqual(t.rows.find(x => x.label === "Loaded now"), { label: "Loaded now", value: "1 · on CPU only", tone: "warn" })
  const d = detailOf(r)
  assert.deepEqual(d.tables![0].rows[0], { name: "alpha:7b", size: "4.7 GB", state: "loaded · CPU" })
  assert.equal(tileOf(readingOf({}, { models: [] }, null)).headline, "no models yet")
  const p = findPlugin("ollama")!
  assert.equal(p, ollamaPlugin)
  assert.deepEqual([p.manifest.coreTransport, p.manifest.settings.length, p.manifest.auth.kind, p.manifest.id], [true, 0, "none", "ollama"])
  assert.match(p.manifest.about!, /Ollama/)
  assert.ok(typeof p.summary === "function" && typeof p.detail === "function")
})
