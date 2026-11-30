// =============================================================================
//  HyperProx — LLDAP, Authelia and Authentik as catalogue recipes
//
//  Three sign-in providers HyperProx can use as ITS OWN sign-in (lib/sso). Each installs the same way as every other recipe
//  (same wizard, placement and naming rules); the administrator password and every other secret are generated, saved in the
//  vault before the install runs and never shown in a note, a preview or a log. When the install answers, the app's plug-in
//  is connected for you (lib/ssoapps/setup.ts). Turning the app on as HyperProx's sign-in is a separate, deliberate step the
//  owner takes on the plug-in's page (POST /api/sso/connect/<app>): nothing here changes who can sign in to HyperProx.
// =============================================================================

import type { CatalogueRecipe, RecipeOption } from '../catalogue'
import { DETECT } from '../catalogue-detect'

export type SsoAppId = 'lldap' | 'authelia' | 'authentik'

/** Pinned releases. An upgrade is a changed tag in the install folder's compose file, then `docker compose pull && docker compose up -d`. */
export const LLDAP_VERSION = 'v0.6.1'
export const AUTHELIA_VERSION = '4.39.4'
export const AUTHENTIK_VERSION = '2025.8.4'
export const AUTHENTIK_POSTGRES = 'docker.io/library/postgres:16.9-alpine'
export const AUTHENTIK_REDIS = 'docker.io/library/redis:7.4.4-alpine'

export const LLDAP_PORT = 17170
export const LLDAP_LDAP_PORT = 3890
export const AUTHELIA_PORT = 9091
export const AUTHENTIK_PORT = 9000

/** The plug-in each recipe connects, and the port its plug-in talks to (the connection is undone by that port). */
export const SSO_APP_PORTS: Record<SsoAppId, number> = { lldap: LLDAP_PORT, authelia: AUTHELIA_PORT, authentik: AUTHENTIK_PORT }
export const SSO_APP_NAMES: Record<SsoAppId, string> = { lldap: 'LLDAP', authelia: 'Authelia', authentik: 'Authentik' }
export const isSsoApp = (id: string): id is SsoAppId => id === 'lldap' || id === 'authelia' || id === 'authentik'

/** Said on the finished install, next to the link to the plug-in page where the real button lives. */
export const SSO_BREAK_GLASS = 'Turning this on never unlocks the vault: the owner account still works as the break-glass sign-in.'

// ── LLDAP ───────────────────────────────────────────────────────────────────

export const LLDAP_OPTIONS: RecipeOption[] = [
  { key: 'LLDAP_LDAP_BASE_DN', label: 'Base DN', kind: 'text', default: 'dc=example,dc=com', maxLength: 120, placeholder: 'dc=example,dc=com',
    hint: 'The top of the directory, written as dc= parts. Pick it once: changing it later means starting the directory again.' },
]

const BASE_DN = /^dc=[a-z0-9-]+(,dc=[a-z0-9-]+)+$/
export function checkLldapOptions(v: Record<string, string>): string[] {
  return BASE_DN.test(v.LLDAP_LDAP_BASE_DN ?? '') ? [] : ['Base DN: lowercase dc= parts joined by commas, like dc=example,dc=com.']
}

/** LLDAP's compose file. Every secret is read from the private .env beside it, never written into this file. */
export const LLDAP_COMPOSE = `services:
  lldap:
    image: lldap/lldap:${LLDAP_VERSION}
    container_name: lldap
    restart: unless-stopped
    ports:
      - "${LLDAP_LDAP_PORT}:3890"
      - "${LLDAP_PORT}:17170"
    environment:
      - TZ=UTC
      - LLDAP_JWT_SECRET=\${LLDAP_JWT_SECRET}
      - LLDAP_KEY_SEED=\${LLDAP_KEY_SEED}
      - LLDAP_LDAP_BASE_DN=\${LLDAP_LDAP_BASE_DN}
      - LLDAP_LDAP_USER_PASS=\${LLDAP_LDAP_USER_PASS}
    volumes:
      - ./data:/data
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
`

export const LLDAP_RECIPE: CatalogueRecipe = {
  id: 'lldap',
  detect: DETECT['lldap'],
  name: 'LLDAP',
  summary: 'A small LDAP directory with a simple web page for your users and groups. One place for accounts that other apps (and HyperProx) can sign in against.',
  keywords: ['ldap', 'directory', 'users', 'groups', 'sso', 'single sign-on', 'login', 'accounts', 'identity'],
  category: 'identity',
  satisfies: { kind: 'plugin', id: 'lldap', setting: 'url' },
  ssoApp: 'lldap',
  port: LLDAP_PORT,
  healthPath: '/',
  expectStatus: [200],
  needsDocker: true,
  publishable: true,
  defaults: { cores: 1, memoryMb: 256, diskGb: 2 },
  minimum: { cores: 1, memoryMb: 256, diskGb: 2 },
  firstRun: {
    kind: 'env-admin', passwordEnv: 'LLDAP_LDAP_USER_PASS', user: 'admin',
    secrets: [{ env: 'LLDAP_JWT_SECRET', vaultKey: 'jwt_secret' }, { env: 'LLDAP_KEY_SEED', vaultKey: 'key_seed' }],
  },
  wizard: false,
  firstLogin: 'Sign in at the web page as admin. The password is generated, kept in the vault and shown once after the install.',
  notes: [
    `Pinned: LLDAP ${LLDAP_VERSION}, in /opt/app/docker-compose.yml, with its SQLite database in /opt/app/data.`,
    `The directory is on port ${LLDAP_LDAP_PORT} (LDAP, no encryption: keep it on your own network or put it behind a TLS proxy) and the web page on ${LLDAP_PORT}.`,
    'The administrator password, the JWT secret and the key seed are generated, kept in the vault, and written only to a private .env in the install folder (root only). Keep the key seed: it protects the stored password hashes.',
    'Once it is up, the LLDAP plug-in (Plug-ins, LLDAP) is connected for you. "Use as HyperProx\'s sign-in" on the finished install opens that page; the owner turns it on there.',
    SSO_BREAK_GLASS,
  ],
  options: LLDAP_OPTIONS,
  checkOptions: checkLldapOptions,
  setup: 'ssoapp',
  install: { kind: 'compose', dir: '/opt/app', compose: LLDAP_COMPOSE },
}

// ── Authelia ────────────────────────────────────────────────────────────────

export const AUTHELIA_DIR = '/opt/authelia'
export const AUTHELIA_CONFIG_DIR = '/opt/authelia/config'

export const AUTHELIA_OPTIONS: RecipeOption[] = [
  { key: 'AUTHELIA_PORTAL_URL', label: 'Portal address', kind: 'url', required: true, placeholder: 'https://auth.example.com', maxLength: 200,
    hint: 'The https:// address people will open to sign in. Authelia refuses to start without one, and its cookies need it to be HTTPS: publish it with a public name below, or point your own proxy at it.' },
  { key: 'AUTHELIA_COOKIE_DOMAIN', label: 'Cookie domain', kind: 'text', required: true, placeholder: 'example.com', maxLength: 120,
    hint: 'The domain the sign-in cookie covers: the portal\'s own domain, or its parent (example.com for auth.example.com). Apps protected by Authelia must be under it.' },
  { key: 'AUTHELIA_ADMIN_USER', label: 'Administrator name', kind: 'username', default: 'admin', maxLength: 40 },
  { key: 'AUTHELIA_ADMIN_EMAIL', label: 'Administrator email', kind: 'email', required: true, placeholder: 'you@example.com',
    hint: 'Where Authelia would send one-time codes. Mail is not set up: codes are written to a file in the config folder instead.' },
]

const DOMAIN = /^(?=.{3,120}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
export function checkAutheliaOptions(v: Record<string, string>): string[] {
  const out: string[] = []
  const domain = (v.AUTHELIA_COOKIE_DOMAIN ?? '').toLowerCase()
  if (!DOMAIN.test(domain) || /^\d+(\.\d+)+$/.test(domain)) out.push('Cookie domain: a real domain name like example.com, not an address or a bare name. Authelia needs one.')
  let u: URL | null = null
  try { u = new URL(v.AUTHELIA_PORTAL_URL ?? '') } catch { /* reported below */ }
  if (!u || u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash || u.username || u.password) out.push('Portal address: an https:// address with a host and nothing after it, like https://auth.example.com.')
  else if (domain && DOMAIN.test(domain) && u.hostname !== domain && !u.hostname.endsWith(`.${domain}`)) out.push(`Portal address: ${u.hostname} is not under the cookie domain ${domain}.`)
  return out
}

/** Authelia's compose file; the configuration is a folder beside it (written by the install script). */
export const AUTHELIA_COMPOSE = `services:
  authelia:
    image: authelia/authelia:${AUTHELIA_VERSION}
    container_name: authelia
    restart: unless-stopped
    ports:
      - "${AUTHELIA_PORT}:9091"
    environment:
      - TZ=UTC
    volumes:
      - ./config:/config
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
`

/**
 * The install script. Every value arrives as an exported environment variable (the secrets are generated by the installer
 * and saved in the vault first); none is on a command line. The administrator's password is hashed inside a throwaway
 * container that reads it from its own environment. The configuration (secrets included) is mode 0600 and root's.
 * OIDC is switched on with its HMAC secret and a fresh RSA signing key so the Authelia plug-in can add HyperProx's client
 * later; Authelia refuses to start OIDC with no client at all, so one placeholder public client (a redirect address that
 * cannot resolve) stands in until then.
 */
export const AUTHELIA_SCRIPT = `. /etc/os-release
if [ "$ID" = ubuntu ]; then COMPOSE_PKG=docker-compose-v2; else COMPOSE_PKG=docker-compose; fi
apt-get update -qq
apt-get install -y -qq ca-certificates curl docker.io "$COMPOSE_PKG"
systemctl enable --now docker
mkdir -p ${AUTHELIA_CONFIG_DIR}
cd ${AUTHELIA_DIR}
umask 077
IMAGE=authelia/authelia:${AUTHELIA_VERSION}
docker pull -q "$IMAGE" >/dev/null

HASH=$(docker run --rm -e AUTHELIA_ADMIN_PASSWORD "$IMAGE" sh -c 'authelia crypto hash generate argon2 --password "$AUTHELIA_ADMIN_PASSWORD"' | sed -n 's/^Digest: //p')
case "$HASH" in
  '$argon2id$'*) ;;
  *) echo "Authelia could not hash the administrator password." >&2; exit 1 ;;
esac

docker run --rm -v ${AUTHELIA_CONFIG_DIR}:/config "$IMAGE" authelia crypto pair rsa generate --bits 2048 --directory /config/keys >/dev/null
KEYTXT=$(sed 's/^/          /' ${AUTHELIA_CONFIG_DIR}/keys/private.pem)
rm -f ${AUTHELIA_CONFIG_DIR}/keys/private.pem ${AUTHELIA_CONFIG_DIR}/keys/public.pem
rmdir ${AUTHELIA_CONFIG_DIR}/keys

PORTAL_HOST=$(printf '%s' "$AUTHELIA_PORTAL_URL" | sed 's#^https://##; s#/*$##')

cat > ${AUTHELIA_CONFIG_DIR}/users_database.yml <<USERS
users:
  $AUTHELIA_ADMIN_USER:
    disabled: false
    displayname: Administrator
    password: '$HASH'
    email: $AUTHELIA_ADMIN_EMAIL
    groups:
      - admins
USERS

cat > ${AUTHELIA_CONFIG_DIR}/configuration.yml <<CONFIG
theme: auto
server:
  address: 'tcp://:9091/'
log:
  level: info
identity_validation:
  reset_password:
    jwt_secret: '$AUTHELIA_JWT_SECRET'
authentication_backend:
  file:
    path: /config/users_database.yml
access_control:
  default_policy: deny
  rules:
    - domain: '$PORTAL_HOST'
      policy: bypass
session:
  secret: '$AUTHELIA_SESSION_SECRET'
  cookies:
    - domain: '$AUTHELIA_COOKIE_DOMAIN'
      authelia_url: '$AUTHELIA_PORTAL_URL'
regulation:
  max_retries: 5
storage:
  encryption_key: '$AUTHELIA_STORAGE_KEY'
  local:
    path: /config/db.sqlite3
notifier:
  filesystem:
    filename: /config/notification.txt
identity_providers:
  oidc:
    hmac_secret: '$AUTHELIA_OIDC_HMAC'
    jwks:
      - key: |
$KEYTXT
    clients:
      - client_id: hyperprox-pending
        client_name: Placeholder until HyperProx adds its own client
        public: true
        authorization_policy: one_factor
        redirect_uris:
          - https://hyperprox.invalid/placeholder
        scopes:
          - openid
CONFIG
chmod 600 ${AUTHELIA_CONFIG_DIR}/configuration.yml ${AUTHELIA_CONFIG_DIR}/users_database.yml

docker run --rm -v ${AUTHELIA_CONFIG_DIR}:/config "$IMAGE" authelia validate-config --config /config/configuration.yml >/dev/null || { echo "Authelia rejected the configuration it was given (authelia validate-config)." >&2; exit 1; }

cat > ${AUTHELIA_DIR}/docker-compose.yml <<'HP_COMPOSE'
${AUTHELIA_COMPOSE}HP_COMPOSE
docker compose up -d --quiet-pull
`

export const AUTHELIA_RECIPE: CatalogueRecipe = {
  id: 'authelia',
  detect: DETECT['authelia'],
  name: 'Authelia',
  summary: 'A sign-in portal with two-factor for the apps behind your reverse proxy, and an OpenID Connect provider other apps (and HyperProx) can sign in with.',
  keywords: ['sso', 'single sign-on', 'login', '2fa', 'two factor', 'mfa', 'oidc', 'openid', 'forward auth', 'portal', 'identity'],
  category: 'identity',
  satisfies: { kind: 'plugin', id: 'authelia', setting: 'url' },
  ssoApp: 'authelia',
  port: AUTHELIA_PORT,
  healthPath: '/api/health',
  expectStatus: [200],
  healthBody: { contains: ['OK'] },
  needsDocker: true,
  publishable: true,
  defaults: { cores: 1, memoryMb: 256, diskGb: 2 },
  minimum: { cores: 1, memoryMb: 256, diskGb: 2 },
  firstRun: {
    kind: 'env-admin', passwordEnv: 'AUTHELIA_ADMIN_PASSWORD', user: 'admin', userOption: 'AUTHELIA_ADMIN_USER',
    secrets: [
      { env: 'AUTHELIA_JWT_SECRET', vaultKey: 'jwt_secret' }, { env: 'AUTHELIA_SESSION_SECRET', vaultKey: 'session_secret' },
      { env: 'AUTHELIA_STORAGE_KEY', vaultKey: 'storage_encryption_key' }, { env: 'AUTHELIA_OIDC_HMAC', vaultKey: 'oidc_hmac_secret' },
    ],
  },
  wizard: false,
  firstLogin: 'Sign in at the portal address you gave, as the administrator name you chose. The password is generated, kept in the vault and shown once after the install. The first sign-in asks you to register a second factor; its one-time code is written to /opt/authelia/config/notification.txt because no mail is set up.',
  notes: [
    'Authelia needs a domain and HTTPS in front of it to be useful: its cookie belongs to one domain, and the portal and the apps it protects must all be under it over https://. Use "Give it a public name" below (HyperProx makes the DNS record, the proxy host and the certificate), or your own proxy.',
    `Pinned: Authelia ${AUTHELIA_VERSION}, in ${AUTHELIA_DIR}/docker-compose.yml. Configuration is in ${AUTHELIA_CONFIG_DIR} (configuration.yml, users_database.yml, a SQLite database), container name authelia.`,
    'Access control starts at deny: nothing is let through until a rule allows it, except the portal itself. Add rules for your apps in configuration.yml.',
    'Users are a file (users_database.yml). The generated secrets (reset-password, session, storage encryption and the OpenID Connect HMAC) and a fresh RSA signing key live only in configuration.yml (root only) and, apart from the key, in the vault.',
    'OpenID Connect is on with one placeholder client that cannot be used; the Authelia plug-in replaces it with HyperProx\'s own client when the owner turns on "Use as HyperProx\'s sign-in".',
    'Mail is not set up: one-time codes and password resets are written to a file. Add an SMTP notifier in configuration.yml when you want mail.',
    'Once it is up, the Authelia plug-in (Plug-ins, Authelia) is connected for you; "Use as HyperProx\'s sign-in" on the finished install opens that page.',
    SSO_BREAK_GLASS,
  ],
  options: AUTHELIA_OPTIONS,
  checkOptions: checkAutheliaOptions,
  setup: 'ssoapp',
  install: { kind: 'script', script: AUTHELIA_SCRIPT },
}

// ── Authentik ───────────────────────────────────────────────────────────────

export const AUTHENTIK_OPTIONS: RecipeOption[] = [
  { key: 'AUTHENTIK_BOOTSTRAP_EMAIL', label: 'Administrator email', kind: 'email', required: true, placeholder: 'you@example.com',
    hint: 'The first account is named akadmin and uses this email. Its password is generated and kept in the vault.' },
]

/** Authentik's official compose layout (server, worker, PostgreSQL, Redis), pinned. Secrets are read from the private .env. */
export const AUTHENTIK_COMPOSE = `x-authentik-env: &authentik-env
  AUTHENTIK_REDIS__HOST: redis
  AUTHENTIK_POSTGRESQL__HOST: postgresql
  AUTHENTIK_POSTGRESQL__USER: authentik
  AUTHENTIK_POSTGRESQL__NAME: authentik
  AUTHENTIK_POSTGRESQL__PASSWORD: \${PG_PASS}
  AUTHENTIK_SECRET_KEY: \${AUTHENTIK_SECRET_KEY}
  AUTHENTIK_ERROR_REPORTING__ENABLED: "false"

services:
  postgresql:
    image: ${AUTHENTIK_POSTGRES}
    container_name: authentik-postgresql
    restart: unless-stopped
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -d authentik -U authentik"]
      start_period: 20s
      interval: 30s
      retries: 5
      timeout: 5s
    volumes:
      - ./database:/var/lib/postgresql/data
    environment:
      POSTGRES_PASSWORD: \${PG_PASS}
      POSTGRES_USER: authentik
      POSTGRES_DB: authentik
  redis:
    image: ${AUTHENTIK_REDIS}
    container_name: authentik-redis
    command: --save 60 1 --loglevel warning
    restart: unless-stopped
    healthcheck:
      test: ["CMD-SHELL", "redis-cli ping | grep PONG"]
      start_period: 20s
      interval: 30s
      retries: 5
      timeout: 3s
    volumes:
      - ./redis:/data
  server:
    image: ghcr.io/goauthentik/server:${AUTHENTIK_VERSION}
    container_name: authentik-server
    restart: unless-stopped
    command: server
    environment:
      <<: *authentik-env
      AUTHENTIK_BOOTSTRAP_PASSWORD: \${AUTHENTIK_BOOTSTRAP_PASSWORD}
      AUTHENTIK_BOOTSTRAP_TOKEN: \${AUTHENTIK_BOOTSTRAP_TOKEN}
      AUTHENTIK_BOOTSTRAP_EMAIL: \${AUTHENTIK_BOOTSTRAP_EMAIL}
    volumes:
      - ./media:/media
      - ./custom-templates:/templates
    ports:
      - "${AUTHENTIK_PORT}:9000"
    depends_on:
      postgresql:
        condition: service_healthy
      redis:
        condition: service_healthy
  worker:
    image: ghcr.io/goauthentik/server:${AUTHENTIK_VERSION}
    container_name: authentik-worker
    restart: unless-stopped
    command: worker
    user: root
    environment:
      <<: *authentik-env
    volumes:
      - ./media:/media
      - ./certs:/certs
      - ./custom-templates:/templates
    depends_on:
      postgresql:
        condition: service_healthy
      redis:
        condition: service_healthy
`

export const AUTHENTIK_RECIPE: CatalogueRecipe = {
  id: 'authentik',
  detect: DETECT['authentik'],
  name: 'Authentik',
  summary: 'A full identity provider: single sign-on over OpenID Connect, SAML, LDAP and forward-auth, with flows, groups and policies. The heavy option; LLDAP or Authelia are lighter.',
  keywords: ['sso', 'single sign-on', 'login', 'oidc', 'openid', 'saml', 'ldap', 'idp', 'identity provider', 'oauth', 'mfa', 'identity'],
  category: 'identity',
  satisfies: { kind: 'plugin', id: 'authentik', setting: 'url' },
  ssoApp: 'authentik',
  port: AUTHENTIK_PORT,
  healthPath: '/-/health/ready/',
  expectStatus: [200, 204],
  needsDocker: true,
  publishable: true,
  // Heavy: a server, a worker, PostgreSQL and Redis. Below 2 GB it is killed for memory; 4 GB is comfortable.
  defaults: { cores: 2, memoryMb: 4096, diskGb: 10, swapMb: 1024 },
  minimum: { cores: 2, memoryMb: 2048, diskGb: 10 },
  firstRun: {
    kind: 'env-admin', passwordEnv: 'AUTHENTIK_BOOTSTRAP_PASSWORD', user: 'akadmin',
    secrets: [
      { env: 'AUTHENTIK_SECRET_KEY', vaultKey: 'secret_key' }, { env: 'PG_PASS', vaultKey: 'db_password' },
      { env: 'AUTHENTIK_BOOTSTRAP_TOKEN', vaultKey: 'bootstrap_token' },
    ],
  },
  wizard: false,
  firstLogin: 'Sign in as akadmin. The password is generated, kept in the vault and shown once after the install. The first start sets up its database, which takes a few minutes.',
  notes: [
    'Needs at least 2 cores, 2 GB of RAM and 10 GB of disk; 4 GB of RAM is recommended. It runs four containers (server, worker, PostgreSQL, Redis). A node without that much free RAM is refused.',
    `Pinned: Authentik ${AUTHENTIK_VERSION} with ${AUTHENTIK_POSTGRES.split('/').pop()} and ${AUTHENTIK_REDIS.split('/').pop()}, in /opt/app/docker-compose.yml. Its data is in /opt/app/database, media and redis.`,
    'The secret key, the database password, the akadmin password and an API token are generated and kept in the vault, and written only to a private .env in the install folder (root only). The token is HyperProx\'s own: the Authentik plug-in is connected with it. It stays in the .env because Authentik reads it at every start.',
    'The first start is slow (database migrations): HyperProx waits up to ten minutes for it to answer.',
    'Once it is up, the Authentik plug-in (Plug-ins, Authentik) is connected for you; "Use as HyperProx\'s sign-in" on the finished install opens that page.',
    SSO_BREAK_GLASS,
  ],
  options: AUTHENTIK_OPTIONS,
  setup: 'ssoapp',
  install: { kind: 'compose', dir: '/opt/app', compose: AUTHENTIK_COMPOSE },
}

export const SSO_APP_RECIPES = [LLDAP_RECIPE, AUTHELIA_RECIPE, AUTHENTIK_RECIPE]
