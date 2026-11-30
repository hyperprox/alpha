# Verifying a release

HyperProx release tags are signed with an SSH key, so you can check that a tag really came from the HyperProx maintainer and was not changed on the way to you.

**Release signing key fingerprint:**

```
SHA256:hhNb1MygPBG8cUMB0tfqdnebz+EsXz2w+OXvwAHwQtk
```

Tags are made as `HyperProx <info.hyperprox@gmail.com>`, the address on the HyperProx GitHub account, so GitHub shows them as Verified. Commits use dev@hyperprox.dev; both addresses are listed for the same key.

The public key is in [.github/allowed_signers](../.github/allowed_signers) in this repository.

## Check a tag

```bash
git clone https://github.com/hyperprox/hyperprox.git && cd hyperprox
git config gpg.ssh.allowedSignersFile .github/allowed_signers
git fetch --tags
git tag -v v0.9.0-beta
```

A good tag prints `Good "git" signature for info.hyperprox@gmail.com` and the fingerprint above. If it says the signature is bad, or the fingerprint is different, do not install that tag; report it through [GitHub Issues](https://github.com/hyperprox/hyperprox/issues).

Compare the fingerprint with the one on [hyperprox.dev](https://hyperprox.dev) too: the key file and this page live in the same repository, so a second place to read it is the safer check.

HyperProx's own updater can also require signed releases (Settings, Updates, **Require signed releases**) using the same file.
