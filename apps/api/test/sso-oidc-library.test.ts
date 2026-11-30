// The real OIDC code (openid-client) against a tiny local identity provider: the ID token checks that must refuse a
// forged, misaddressed or stale sign-in. http://127.0.0.1 is allowed here only through the explicit lab option.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { generateKeyPairSync, sign, createPublicKey, type KeyObject } from 'node:crypto'
import { productionOidc, resetOidcCache, OidcRefusal, type OidcProvider } from '../src/lib/sso'
import { DEFAULT_CONFIG } from '../src/lib/sso'

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const good = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
let server: http.Server, base = ''
let issuerInDoc = ''
let claims: Record<string, unknown> = {}
let signer: KeyObject = good.privateKey
let userinfo: Record<string, unknown> = {}

function jwt(payload: Record<string, unknown>, key: KeyObject): string {
  const h = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' }))
  const p = b64(JSON.stringify(payload))
  return `${h}.${p}.${b64(sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key))}`
}

before(async () => {
  server = http.createServer((req, res) => {
    const send = (o: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)) }
    if (req.url === '/.well-known/openid-configuration') return send({
      issuer: issuerInDoc, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, userinfo_endpoint: `${base}/userinfo`,
      response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], subject_types_supported: ['public'],
    })
    if (req.url === '/jwks') return send({ keys: [{ ...createPublicKey(good.privateKey).export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] })
    if (req.url === '/userinfo') return send(userinfo)
    if (req.url === '/token') { req.resume(); return send({ access_token: 'at', token_type: 'Bearer', id_token: jwt(claims, signer) }) }
    res.statusCode = 404; res.end()
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as any).port}`
  issuerInDoc = base
})
after(() => { server.close() })

const settings = () => ({ ...DEFAULT_CONFIG.oidc, enabled: true, issuer: base, clientId: 'hyperprox', insecureHttp: true })
const now = () => Math.floor(Date.now() / 1000)
const goodClaims = (nonce: string) => ({ iss: base, aud: 'hyperprox', sub: 'user-1', iat: now(), exp: now() + 300, nonce, email: 'a@example.com', email_verified: true, groups: ['g1'] })

async function run(mutate: (c: Record<string, unknown>) => void = () => {}, opts: { key?: KeyObject; state?: string } = {}) {
  resetOidcCache()
  const p: OidcProvider = await productionOidc(settings(), 'client-secret')
  const verifier = 'v'.repeat(50), state = 'state-1', nonce = 'nonce-1'
  const url = new URL(await p.authorizationUrl({ redirectUri: 'https://hyperprox.example.com/api/auth/sso/oidc/callback', state, nonce, verifier, scopes: 'openid email' }))
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256', 'PKCE')
  assert.ok(url.searchParams.get('code_challenge'))
  assert.equal(url.searchParams.get('state'), state); assert.equal(url.searchParams.get('nonce'), nonce)
  assert.ok(url.searchParams.get('scope')!.split(' ').includes('openid'))
  claims = goodClaims(nonce); mutate(claims); signer = opts.key ?? good.privateKey
  return p.exchange({ callbackUrl: `https://hyperprox.example.com/api/auth/sso/oidc/callback?code=c&state=${opts.state ?? state}`, redirectUri: 'https://hyperprox.example.com/api/auth/sso/oidc/callback', state, nonce, verifier, groupsClaim: 'groups' })
}
const refused = async (p: Promise<unknown>, code: string) => assert.rejects(p, (e: any) => e instanceof OidcRefusal && e.code === code, `expected ${code}`)

test('a valid ID token gives the identity and groups', async () => {
  const id = await run()
  assert.equal(id.sub, 'user-1'); assert.equal(id.email, 'a@example.com'); assert.deepEqual(id.groups, ['g1']); assert.equal(id.emailVerified, true)
})
test('wrong issuer in the token is refused', async () => refused(run(c => { c.iss = 'https://evil.example' }), 'token_invalid'))
test('wrong audience (another app\'s token) is refused', async () => refused(run(c => { c.aud = 'someone-else' }), 'token_invalid'))
test('wrong nonce is refused', async () => refused(run(c => { c.nonce = 'replayed' }), 'token_invalid'))
test('an expired token is refused', async () => refused(run(c => { c.exp = now() - 3600; c.iat = now() - 7200 }), 'token_invalid'))
test('a token signed by another key is refused', async () => refused(run(() => {}, { key: other.privateKey }), 'token_invalid'))
test('a missing subject is refused', async () => refused(run(c => { delete c.sub }), 'token_invalid'))
test('a state that does not match is refused', async () => refused(run(() => {}, { state: 'forged' }), 'token_invalid'))
test('groups missing from the ID token are read from userinfo', async () => {
  userinfo = { sub: 'user-1', groups: ['from-userinfo'] }
  const id = await run(c => { delete c.groups })
  assert.deepEqual(id.groups, ['from-userinfo'])
  userinfo = {}
})
test('discovery that names another issuer is refused', async () => {
  issuerInDoc = 'https://evil.example'; resetOidcCache()
  await refused(productionOidc(settings(), 'client-secret'), 'idp_unreachable')
  issuerInDoc = base
})
test('an http provider is not reachable unless the lab option is on', async () => {
  resetOidcCache()
  await refused(productionOidc({ ...settings(), insecureHttp: false }, 'client-secret'), 'idp_unreachable')
})
