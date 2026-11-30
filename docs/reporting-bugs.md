# Reporting a bug

Bug reports are what make the beta better. The fastest way to get one fixed is to make it easy to reproduce.

## Where

Open an issue on GitHub: <https://github.com/hyperprox/hyperprox/issues/new/choose>. The form asks for what is below.
The same instructions are at <https://hyperprox.dev/report-a-bug.html>.

A security problem is different: do not open a public issue. Use the repository's private security advisory
(Security tab, "Report a vulnerability"). See [security.md](security.md).

## What to include

1. **HyperProx version.** Settings, or the sidebar footer (for example `v0.9.0-beta (1a2b3c4)`). `/health` shows it too.
2. **Proxmox VE version.** `pveversion` on a node.
3. **Steps to reproduce**, what you expected and what happened.
4. **Logs.** On the HyperProx guest: `journalctl -u hyperprox-api -n 100 --no-pager`. The diagnostics script in
   [install.md](install.md) (Troubleshooting) collects the usual evidence in one go.
5. **A screenshot** if it is a visual problem.

## Redact first

Replace host names, IP addresses, domains, e-mail addresses, tokens and passwords with placeholders such as
`node1`, `192.0.2.10` and `example.com` in the text, the logs and the screenshots. HyperProx never needs your
secrets to understand a bug. If you posted one by accident, rotate it.

## Contributing

Pull requests are welcome. Open an issue first for anything large. Every push runs the checks in `.gitlab-ci.yml`
(type checks, the API, web app and setup tests, and `next build`); see [deploy.md](deploy.md) for how builds and
releases work, and [../RELEASING.md](../RELEASING.md) for how a version is cut. Keep user-facing text in plain
English and add an entry to [../CHANGELOG.md](../CHANGELOG.md).
