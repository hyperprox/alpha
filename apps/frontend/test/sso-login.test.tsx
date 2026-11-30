// The sign-in page's single sign-on pieces: the plain-words error for each way a sign-in can be sent back.
//   cd apps/frontend && node ../api/node_modules/tsx/dist/cli.mjs --tsconfig test/tsconfig.json --test test/sso-login.test.tsx
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './css-stub'
import { renderToStaticMarkup } from 'react-dom/server'
import { SsoOptions, SSO_ERRORS } from '../app/login/SsoOptions'

test('every failure code the API can send back has plain words, and an unknown one still gets a sentence', () => {
  for (const code of ['locked', 'disabled', 'expired', 'invalid', 'idp_unreachable', 'idp_refused', 'token_invalid', 'no_group', 'unverified_email', 'no_identity', 'bad_credentials', 'tls_required', 'too_many_attempts', 'unreachable']) {
    assert.ok(SSO_ERRORS[code] && SSO_ERRORS[code].length > 20, code)
  }
  assert.match(SSO_ERRORS.locked, /cannot unlock/)
  const html = renderToStaticMarkup(<SsoOptions next={null} errorCode="no_group" />)
  assert.match(html, /none of your groups gives access/)
  assert.match(renderToStaticMarkup(<SsoOptions next={null} errorCode="made-up" />), /could not be completed/)
  assert.equal(renderToStaticMarkup(<SsoOptions next={null} />), '', 'nothing shown until the providers answer')
})
