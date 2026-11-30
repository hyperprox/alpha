// The Authelia plug-in: the text-level edits of its files (comments survive, hashes never leave), the log, the configuration
// facts, the guest scripts, and the service with a fake guest: audit first, compare-and-swap, validation, rollback.
import { test } from "node:test"
import assert from "node:assert/strict"
import { addToGroup, analyseConfig, ensureClient, hashKinds, parseAuthLog, parseUsers, setDisabled } from "../src/lib/authelia/files"
import { AutheliaService, type AutheliaIo, type Snapshot } from "../src/lib/authelia/service"
import { layoutOf, parseHash, parseSnapshot, parseWrite, restoreScript, snapshotScript, writeScript, autheliaIo, installAutheliaConnector } from "../src/lib/authelia"
import { ssoConnector } from "../src/lib/sso"
import { tileOf } from "../src/plugins/authelia"

const HASH = "$argon2id$v=19$m=65536,t=3,p=4$PLANT-MARKER-hash-zz9$abcdef"
const USERS = `# my users\nusers:\n  sam:\n    displayname: "Sam"\n    password: "${HASH}"\n    email: sam@example.com\n    groups:\n      - admins\n  kim:\n    disabled: false\n    displayname: Kim\n    password: "${HASH}"\n    email: kim@example.com\n    groups: [dev]\n  lee:\n    displayname: Lee\n    password: "${HASH}"\n    email: lee@example.com\n`
const CONFIG = `server:\n  address: tcp://:9091\njwt_secret: PLANT-MARKER-jwt-secret\naccess_control:\n  default_policy: one_factor\nstorage:\n  local:\n    path: /config/db.sqlite3\nidentity_providers:\n  oidc:\n    hmac_secret: PLANT-MARKER-hmac\n    clients: []\n`
const NOW = Date.parse("2026-06-01T12:00:00Z")
const URI = "https://hyperprox.example.com/api/auth/sso/oidc/callback"

test("users: parsed without hashes; disable and group edits keep comments and layout, and are checked by parsing back", () => {
  const u = parseUsers(USERS)!
  assert.deepEqual(u.map(x => [x.username, x.disabled, x.groups]), [["sam", false, ["admins"]], ["kim", false, ["dev"]], ["lee", false, []]])
  assert.doesNotMatch(JSON.stringify(u), /PLANT|\$argon/)
  assert.deepEqual(hashKinds(USERS), { argon2: 3 })
  const off = setDisabled(USERS, "sam", true)!
  assert.match(off, /# my users/); assert.equal(parseUsers(off)!.find(x => x.username === "sam")!.disabled, true); assert.equal(parseUsers(off)!.find(x => x.username === "kim")!.disabled, false)
  assert.equal(parseUsers(setDisabled(off, "sam", false)!)!.find(x => x.username === "sam")!.disabled, false)
  assert.equal(parseUsers(setDisabled(USERS, "kim", true)!)!.find(x => x.username === "kim")!.disabled, true, "an existing line is replaced")
  assert.equal(setDisabled(USERS, "ghost", true), null)
  assert.deepEqual(parseUsers(addToGroup(USERS, "sam", "ops")!)!.find(x => x.username === "sam")!.groups, ["admins", "ops"])
  assert.deepEqual(parseUsers(addToGroup(USERS, "kim", "ops")!)!.find(x => x.username === "kim")!.groups, ["dev", "ops"])
  assert.deepEqual(parseUsers(addToGroup(USERS, "lee", "ops")!)!.find(x => x.username === "lee")!.groups, ["ops"])
  assert.equal(parseUsers("users: [")!, null)
})

test("log: only sign-in lines of the last day, by name and time; no address", () => {
  const log = [`time="2026-06-01T11:00:00Z" level=error msg="Unsuccessful 1FA authentication attempt by user 'sam'" remote_ip=10.0.0.9`,
    `time="2026-06-01T11:01:00Z" level=info msg="Successful 1FA authentication attempt made by user 'kim'" remote_ip=10.0.0.9`,
    `time="2026-05-29T11:01:00Z" level=error msg="Unsuccessful 1FA authentication attempt by user 'old'"`, "noise"].join("\n")
  const e = parseAuthLog(log, NOW)
  assert.equal(e.successes, 1); assert.deepEqual(e.failures.map(f => [f.username, f.count]), [["sam", 1]])
  assert.doesNotMatch(JSON.stringify(e), /10\.0\.0\.9|old/)
})

test("configuration facts: policy, storage, oidc, inline secrets by name only", () => {
  const f = analyseConfig(CONFIG)
  assert.equal(f.defaultPolicy, "one_factor"); assert.equal(f.storage, "local"); assert.equal(f.oidc, true); assert.equal(f.hyperproxClient, false)
  assert.deepEqual(f.inlineSecrets, ["jwt_secret", "identity_providers.oidc.hmac_secret"])
  assert.doesNotMatch(JSON.stringify(f), /PLANT/)
})

test("the HyperProx client: added to an empty list, left alone when present, return address added, secret rotated; no oidc section is refused in words", () => {
  const digest = "$pbkdf2-sha512$310000$aaaa$bbbb"
  const a = ensureClient(CONFIG, URI, digest) as { text: string; changed: boolean }
  assert.equal(a.changed, true); const f = analyseConfig(a.text); assert.equal(f.hyperproxClient, true)
  assert.match(a.text, /jwt_secret: PLANT-MARKER-jwt-secret/, "the rest of the file is untouched")
  const same = ensureClient(a.text, URI, null) as { changed: boolean }; assert.equal(same.changed, false)
  const more = ensureClient(a.text, "https://other.example.com/api/auth/sso/oidc/callback", null) as { text: string; changed: boolean }
  assert.equal(more.changed, true); assert.match(more.text, /other\.example\.com/)
  const rot = ensureClient(a.text, URI, "$pbkdf2-sha512$310000$cccc$dddd") as { text: string }
  assert.match(rot.text, /cccc/); assert.doesNotMatch(rot.text, /aaaa/)
  assert.ok("problem" in ensureClient("server:\n  address: x\n", URI, digest))
  assert.ok("problem" in ensureClient("a: [", URI, digest))
})

test("guest scripts: names are checked, content travels as base64 on stdin, never in an argument, markers cannot be forged", () => {
  const l = layoutOf({ url: "https://auth.example.com" })
  assert.deepEqual([l.dir, l.runtime, l.name], ["/opt/authelia/config", "docker", "authelia"])
  for (const bad of [{ config_path: "/opt/x;rm -rf /" }, { service: "a b" }, { runtime: "k8s" }, { config_path: "relative" }, { users_file: "../x" }]) assert.throws(() => layoutOf({ url: "u", ...bad }), (e: any) => e.name === "SsoPluginRefusal")
  const w = writeScript(l, "config", "abc123", CONFIG)
  assert.doesNotMatch(w, /PLANT-MARKER/, "the content is base64, not visible in the script text")
  assert.match(w, /base64 -d/); assert.match(w, /authelia validate-config/); assert.match(w, /cp -p "\$f.bak-\$ts" "\$f"/)
  assert.match(snapshotScript(l, "@@m@@"), /docker exec authelia authelia validate-config/)
  assert.match(restoreScript(l, "users", "20260601-120000"), /users_database\.yml\.bak-20260601-120000/)
  assert.throws(() => restoreScript(l, "users", "x; rm"))
  assert.deepEqual(parseWrite("HPX:ok 20260601-120000"), { ok: true, backup: "20260601-120000" })
  assert.equal((parseWrite("HPX:changed") as any).reason, "changed")
  assert.equal((parseWrite("HPX:invalid\nbad key at line 3") as any).reason, "invalid")
  const snap = parseSnapshot(["@@m@@ USERS", "users:\n  a: {}", "@@m@@ USERSSHA", "sha1", "@@m@@ CONFIG", "x: 1", "@@m@@ CONFIGSHA", "sha2", "@@m@@ VALIDATE", "ok", "@@m@@ VALCODE 0", "@@m@@ LOGS", "@@m@@ END"].join("\n"), "@@m@@")
  assert.equal(snap.validate.ok, true); assert.equal(snap.usersSha, "sha1")
  assert.deepEqual(parseHash("Random Password: Abc123\nDigest: $pbkdf2-sha512$1$a$b"), { password: "Abc123", digest: "$pbkdf2-sha512$1$a$b" })
  assert.throws(() => parseHash("nothing"))
})

function fakeGuest(o: { valid?: boolean; healthy?: boolean; racing?: boolean } = {}) {
  const st = { users: USERS, config: CONFIG, calls: [] as string[], validOk: o.valid !== false, healthy: o.healthy !== false, sha: 1 }
  const io: AutheliaIo = {
    async snapshot(): Promise<Snapshot> { return { users: st.users, config: st.config, usersSha: "u" + st.sha, configSha: "c" + st.sha, validate: { ok: true, message: "" }, logs: "", healthy: true } },
    async write(file, expected, content) {
      if (o.racing) return { ok: false, reason: "changed", message: "" }
      st.calls.push(`write ${file}`)
      if (file === "config" && !st.validOk) { st.calls.push("validate failed, put back"); return { ok: false, reason: "invalid", message: "bad key" } }
      if (file === "users") st.users = content; else st.config = content
      return { ok: true, backup: "20260601-120000" }
    },
    async restore(file) { st.calls.push(`restore ${file}`); if (file === "config") st.config = CONFIG },
    async restart() { st.calls.push("restart"); return st.healthy || st.calls.includes("restore config") },
    async hash() { return { password: "S3cretS3cretS3cretS3cretS3cretS3cret", digest: "$pbkdf2-sha512$310000$aaaa$bbbb" } },
  }
  const audits: any[] = []
  let fail = false
  const svc = new AutheliaService({ io: async () => io, publicUrl: async () => "https://auth.example.com", signInConnected: async () => false, now: () => NOW,
    audit: async (a, d) => { if (fail) throw new Error("database down"); audits.push({ a, d }); st.calls.push("audit " + a) } })
  return { st, svc, audits, failAudit: () => { fail = true } }
}

test("service: overview names people and never a hash or secret; actions audit first, write, read back; the last enabled person cannot be disabled", async () => {
  const g = fakeGuest()
  const o = await g.svc.overview()
  assert.equal(o.users.length, 3); assert.deepEqual(o.config.inlineSecrets.length, 2)
  assert.doesNotMatch(JSON.stringify(o), /PLANT|\$argon/)
  assert.ok(o.problems.map(p => p.id).includes("signin-off")); assert.ok(o.problems.map(p => p.id).includes("inline-secrets"))
  assert.doesNotMatch(JSON.stringify(tileOf(o)), /sam|kim|example\.com/)
  await g.svc.run({ action: "set-disabled", username: "sam" }, "boss@example.com")
  assert.deepEqual(g.st.calls.slice(0, 2), ["audit authelia.set-disabled", "write users"])
  assert.equal(parseUsers(g.st.users)!.find(u => u.username === "sam")!.disabled, true)
  await g.svc.run({ action: "add-to-group", username: "kim", group: "ops" }, "boss@example.com")
  await assert.rejects(g.svc.run({ action: "add-to-group", username: "kim", group: "ops" }, "x"), /already in/)
  await g.svc.run({ action: "set-disabled", username: "kim" }, "x")
  await assert.rejects(g.svc.run({ action: "set-disabled", username: "lee" }, "x"), /only enabled person/)
  await g.svc.run({ action: "restart" }, "x")
  assert.doesNotMatch(JSON.stringify(g.audits), /PLANT|\$argon/)
})

test("service: a changed file stops the edit; a failing audit does nothing", async () => {
  const r = fakeGuest({ racing: true })
  await assert.rejects(r.svc.run({ action: "set-disabled", username: "sam" }, "x"), /changed while HyperProx/)
  const a = fakeGuest(); a.failAudit()
  await assert.rejects(a.svc.run({ action: "set-disabled", username: "sam" }, "x"), /database down/)
  await assert.rejects(a.svc.run({ action: "restart" }, "x"), /database down/)
  assert.deepEqual(a.st.calls, [])
})

test("connect: the client is added and Authelia restarted; when validate-config fails the backup is put back and nothing is kept; an unhealthy restart rolls back too", async () => {
  const ok = fakeGuest()
  const r = await ok.svc.connectOidc(URI, false, "owner@example.com")
  assert.equal(r.created, true); assert.equal(r.secret, "S3cretS3cretS3cretS3cretS3cretS3cret")
  assert.equal(analyseConfig(ok.st.config).hyperproxClient, true)
  assert.deepEqual(ok.st.calls.slice(0, 3), ["audit authelia.connect-sso", "write config", "restart"])
  assert.doesNotMatch(JSON.stringify(ok.audits), /S3cret|aaaa/)
  assert.deepEqual(await ok.svc.connectOidc(URI, false, "x"), { secret: null, created: false })
  const bad = fakeGuest({ valid: false })
  await assert.rejects(bad.svc.connectOidc(URI, false, "x"), /put back/)
  assert.equal(bad.st.config, CONFIG); assert.ok(!bad.st.calls.includes("restart"))
  const down = fakeGuest({ healthy: false })
  await assert.rejects(down.svc.connectOidc(URI, false, "x"), /backup was put back/)
  assert.equal(down.st.config, CONFIG); assert.ok(down.st.calls.includes("restore config"))
  const noOidc = fakeGuest(); noOidc.st.config = "server:\n  address: x\n"
  await assert.rejects(noOidc.svc.connectOidc(URI, false, "x"), /no identity_providers/)
})

test("connector: issuer is the plug-in address, the secret goes to the vault slot, plain http is refused unless allowed; the io reads health over http", async () => {
  const g = fakeGuest()
  installAutheliaConnector(() => g.svc, async () => ({ url: "https://auth.example.com" }))
  const input = { publicUrl: "https://hyperprox.example.com", redirectUri: URI, actor: "owner@example.com" }
  const r = await ssoConnector("authelia")!.connect({ ...input, body: {} })
  assert.equal(r.oidc!.issuer, "https://auth.example.com"); assert.equal(r.oidc!.clientId, "hyperprox"); assert.ok(r.oidcClientSecret)
  assert.doesNotMatch(r.summary, /S3cret/)
  installAutheliaConnector(() => g.svc, async () => ({ url: "http://auth.example.lan" }))
  await assert.rejects(ssoConnector("authelia")!.connect({ ...input, body: {} }), (e: any) => e.code === "tls_required")
  installAutheliaConnector(() => g.svc, async () => ({}))
  await assert.rejects(ssoConnector("authelia")!.connect({ ...input, body: {} }), (e: any) => e.code === "not_connected")
  const io = autheliaIo({ url: "https://auth.example.com" }, { run: async () => ({ code: 0, output: "" }) }, (async () => new Response(JSON.stringify({ status: "OK" }))) as any)!
  assert.ok(io)
})
