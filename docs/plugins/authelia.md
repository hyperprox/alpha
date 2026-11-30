# Authelia

The Authelia plug-in looks after your sign-in portal. Open **Plug-ins, Authelia**. The page is admin only; the card on the
Plug-ins page shows only counts.

**Connecting.** Add the address people sign in at. Authelia has no admin API, so HyperProx reads it through the machine it
runs in: if the address is a reverse proxy, also give the machine's own address. The settings name how it runs (Docker or a
system service), its name, and the folder that holds `configuration.yml` and `users_database.yml` (by default
`/opt/authelia/config`).

**What it shows.** People as tiles (a dashed ring marks a disabled one) with email and groups; a bar of the last 24 hours of
sign-ins that worked and failed; and the configuration in words: whether Authelia's own check passes, the default policy, the
storage, whether OpenID Connect is set up, and whether secrets sit in the file in plain text. It never shows a password hash or
a secret.

**What you can do.** Disable or enable a person, add a person to a group, and restart Authelia. Each is confirmed first,
audited before it runs, and read back. A change to the users file is backed up beside the file, refused if the file changed
since HyperProx read it, and put back if it does not read back as intended. API tokens cannot do any of it.

**Problems, each with its fix.** Authelia is not answering (restart); many failed sign-ins for one name (disable them); the
configuration is not valid, the default policy is bypass or one factor, plain http, or secrets in the file (explained; these
are edits you make yourself); HyperProx sign-in is not connected.

**Use as HyperProx's sign-in.** Adds an OpenID client called `hyperprox` to Authelia's configuration, with a secret Authelia
generates (only its hash is written to the file; the secret goes to the vault). Authelia checks the new file, restarts, and
the backup is put back if the check or the restart fails. Authelia needs an `identity_providers: oidc:` section first. Only the
owner can do this, with the master password; a single sign-on session never can.
