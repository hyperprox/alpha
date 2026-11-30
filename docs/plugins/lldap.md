# LLDAP

The LLDAP plug-in looks after your lightweight directory of people and groups. Open **Plug-ins, LLDAP**. The page is
admin only; the card on the Plug-ins page shows only counts (people, groups, whether HyperProx sign-in uses it).

**Connecting.** Add LLDAP's address and an administrator's user name and password in the plug-in's settings. The password
is kept in the vault, used only to sign in to LLDAP, and never shown again. Using LLDAP as the HyperProx sign-in also needs
its LDAP address and base DN (such as `dc=example,dc=com`); an installation from the Catalogue fills these in.

**What it shows.** People as tiles with their group chips and email, and groups as bars by member count.

**What you can do.** Add a person (optionally into a group), delete one, put someone in or out of a group, make a group,
add a missing email, and email a password-reset link. Each is confirmed first, in words that say what will happen, written
to the audit log before it runs, and read back afterwards. API tokens cannot do any of it.

LLDAP has no "disabled" state, so removing access means deleting the person (a stronger confirmation says so). LLDAP's API
cannot set a password: a new person gets a reset link by email when LLDAP can send mail, and otherwise the page says how to
give them a password. HyperProx never holds a password for them.

**Problems, each with its fix.** The administrator password is a well-known default (email a reset link); there are no groups
of your own (make the three HyperProx groups); a person has no email (add one); HyperProx sign-in is not connected
(**Use as HyperProx's sign-in**).

**Use as HyperProx's sign-in.** Makes the groups `hyperprox-admins`, `hyperprox-operators` and `hyperprox-viewers`, and fills
in the directory settings: `ldaps://` (or StartTLS; plain LDAP only if you tick the lab option), `ou=people,<base DN>`, and the
account HyperProx searches with. Use a read-only account (a person in `lldap_strict_readonly`) rather than the administrator.
Only the owner can do this, with the master password; a single sign-on session never can.
