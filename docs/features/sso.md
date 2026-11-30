# Single sign-on

Let people sign in to HyperProx with an account you already have somewhere else, and choose what each group can do.
Turn it on at **Settings → Single sign-on**. It is off until you do.

## Two ways in

- **Sign in with a provider (OIDC).** Works with Authentik, Authelia, Pocket ID, Keycloak, Google and any other
  OpenID Connect provider. People press **Sign in with …** and come back signed in.
- **Sign in with a directory (LDAP).** Works with LLDAP, Active Directory and OpenLDAP. People type their directory
  user name and password into a form on the sign-in page.

Both can be on at once. The vault sign-in (email, master password and 2FA code) stays on the page and always works.

## What a group can do

You write which directory group gets which role. Someone in several groups gets the highest role any of them gives.

| Role | Can |
|---|---|
| Viewer | Look at everything that is not secret |
| Operator | Viewer, plus start, stop and reboot guests and use terminals |
| Admin | Everything except the vault and who can sign in |

Someone in none of the groups is refused (you can choose to give them viewer instead). A directory can never
give the **owner** role: that is the vault account only.

## The rule that does not bend

**Single sign-on never unlocks HyperProx, and never opens the vault.**

- While HyperProx is locked, only the vault sign-in works. The single sign-on buttons say so, and nothing is asked of
  your provider.
- A single-sign-on session can look and act within its role, like any signed-in person. It cannot reveal a secret,
  open Secrets, Users or API tokens, change the sign-in settings, or save anything into the vault. Those are
  refused with a plain message, and need the vault sign-in.
- The owner's vault sign-in is your break-glass way in: it works if your provider is down or set up wrong.
- Activity by single-sign-on people keeps HyperProx from locking itself for being idle, as any signed-in person's does.

## Turning it on

1. Open **Settings → Single sign-on** as the owner. Enter the address people use to reach HyperProx.
2. For a provider: give the provider the **return address** shown on the page, then enter the provider's address
   (issuer), client ID and client secret. The secret goes into the vault.
3. For a directory: enter its address (`ldaps://…`), the search account and where users are.
4. Write the group names for each role. Press **Test** on each, then **Save** (it asks for your master password).

Saving signs out everyone who used single sign-on, so the new rules apply to them at once.

If you installed LLDAP, Authelia or Authentik from the Catalogue, their plug-in page has **Use as HyperProx's
sign-in**, which prepares the provider side (a client, the groups) and fills these settings for you, with the same
master-password step. See [plug-ins](../plugins/overview.md) and [Catalogue](../catalogue.md).

## What is checked

- OIDC uses the authorization-code flow with PKCE, a state and a nonce. HyperProx checks the ID token's signature
  against the provider's own keys, its issuer, that it was made for HyperProx (the audience), and its expiry. A
  sign-in that was not started in your browser is refused.
- The issuer must be `https://` unless you tick the lab option, which warns you.
- LDAP must be encrypted (`ldaps://`, or StartTLS) and the certificate is checked, unless you tick the options that
  say otherwise, each with a warning. An empty password is refused. What a person types is escaped before it is used in a
  search.
- Sign-ins are limited per address and per user name, and every sign-in, refusal and settings change is in the audit
  log (never a password or secret).
