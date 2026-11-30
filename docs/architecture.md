# Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS 443| N[nginx]
  subgraph Host[HyperProx container]
    N --> F[Frontend<br/>Next.js :3000]
    N --> A[API<br/>Fastify :3002]
    N --> S[Setup wizard :3001]
    N --> G[Grafana :3003]
    A --> V[Vaultwarden :8222]
    A --> K[keyholder<br/>unix socket]
    A --> D[(PostgreSQL)]
    A --> R[(Redis)]
    A --> P[Prometheus :9090]
    G --> P
  end
  A -->|API token| PVE[Proxmox VE API]
  A -->|node login, pct exec| NODES[Proxmox nodes]
  A --> EXT[NPM, GoDaddy, Cloudflare, ACME, plug-in devices]
  P --> NE[node_exporter and GPU exporters]
```

The API, frontend and keyholder run as systemd services; the setup wizard runs only until first-run
setup is finished. Everything else runs from the
single `docker-compose.yml`; `COMPOSE_PROFILES` in `.env` picks the optional parts.

| Container | Purpose | Listens on |
|---|---|---|
| `hyperprox-nginx` | TLS front door and routing (host network) | 80, 443 |
| `hyperprox-vault` | Vaultwarden: sign-in and secret store | 127.0.0.1:8222 |
| `hyperprox-postgres` | Configuration and state | 127.0.0.1:5432 |
| `hyperprox-redis` | Key-value store the API connects to at start-up | 127.0.0.1:6379 |
| `hyperprox-prometheus` | Metrics (profile `monitoring`, host network) | 127.0.0.1:9090 |
| `hyperprox-grafana` | Dashboards, served at `/grafana/` (profile `monitoring`, host network) | 127.0.0.1:3003 |
| `hyperprox-pve-exporter` | Proxmox metrics bridge (profile `monitoring`) | 127.0.0.1:9221 |
| `hyperprox-ollama` | Optional local AI (profile `ai`) | 127.0.0.1:11434 |

| Layer | Technology |
|---|---|
| Frontend | Next.js 14, React 18, Tailwind CSS, Radix UI, xterm.js |
| API | Node.js 20, Fastify 4, WebSockets, ssh2 |
| Data | PostgreSQL 16 with Prisma, Redis 7 |
| Secrets | Vaultwarden 1.37.4 and the Bitwarden protocol |
| Monitoring | Prometheus, Grafana, prometheus-pve-exporter |
