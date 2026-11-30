# Authentik

The Authentik plug-in looks after your identity provider. Open **Plug-ins, Authentik**. The page is admin only; the card on
the Plug-ins page shows only counts.

**Connecting.** Add Authentik's address and an administrator's API token (Directory, Tokens and App passwords). The token is
kept in the vault and never shown again. Do not deactivate the account that owns the token from this page: HyperProx refuses.

**What it shows.** People as tiles (active or not, last sign-in, groups); the last 24 hours of sign-ins and failures by name;
applications with their providers; outposts with a pulse (reporting, last seen, version differs from the server); groups as
bars.

**What you can do.** Add a person (optionally into a group), deactivate or reactivate one, add to a group, make a group, and
make a recovery link. A new person has no password: the link lets them choose one. It is shown once and is not kept or
audited; give it only to them. Each action is confirmed first, audited before it runs, and read back. API tokens cannot do any
of it.

**Problems, each with its fix.** Many failed sign-ins for one name (deactivate them); the HyperProx groups are missing
(make them); HyperProx sign-in is not connected. An outpost that does not report, one on another version, or an application
with no provider is explained: those are fixed in Authentik.

**Use as HyperProx's sign-in.** Makes an OAuth2/OpenID provider and the application `hyperprox` (the strict return address,
the standard openid, email and profile scopes, the first signing key), the three `hyperprox-*` groups, and reads each back. The
client secret goes to the vault. Running it again changes nothing. Only the owner can do this, with the master password; a
single sign-on session never can.
