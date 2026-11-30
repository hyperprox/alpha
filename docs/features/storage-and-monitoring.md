# Storage and Monitoring

**Storage** shows every storage on every node, including shared NFS and CIFS, Ceph health, OSDs (with
latency) and pools, and the disks of each guest. **Monitoring** shows node health, active Prometheus
alerts (node down, CPU, memory, disk, Ceph, GPU and hardware rules) and the embedded Grafana dashboards. If the
PVE exporter has no read-only token yet (an install from before this release), an admin can make one
from the Grafana tab with **Set up Proxmox metrics**, or with `hyperprox pve-exporter`.
Prometheus keeps 90 days or 40 GB, whichever comes first (`PROMETHEUS_RETENTION` and
`PROMETHEUS_RETENTION_SIZE` in `.env`).

**Alerts reach you as notifications.** Once a minute HyperProx asks Prometheus which alerts are firing.
When one starts, your notification channels get one message (the **Cluster health** family): what is
wrong in plain words, on which server (with the cluster's name for a server in another cluster), and
since when. When it clears, one more message says so. Nothing is repeated while an alert lasts, and a
restart of HyperProx does not send again what it already sent. If Prometheus does not answer for 5
minutes you get one "Monitoring is down" warning, and one message when it answers again (an install
without Prometheus never gets this one). This works while HyperProx is locked; channels whose secret
is in the vault get their messages after the next sign-in, as usual.

Alerts named in `ALERTS_NOT_FORWARDED` in `.env` (comma-separated) stay on the Monitoring page and are
never sent. If it is not set, that is `CephHealthWarning`, because a Ceph cluster can stay in
HEALTH_WARN on purpose (a pool kept at one copy, for example). Set it empty to send everything.

The hardware rules read each server's sensors through node_exporter:

| Alert | When | Severity |
|---|---|---|
| GPUNotResponding | an AMD or nouveau graphics card reads above 150 °C for 1 minute: no card runs that hot, so it has hung | critical |
| GPUHot | an AMD graphics card above 90 °C for 5 minutes | warning |
| CPUHot | a processor above 90 °C for 5 minutes | warning |
| FanStuckAtMax | a fan at full speed for 15 minutes | warning |
| MonitoringTargetDown | Prometheus cannot read a source (Proxmox, Ceph, GPU exporters) for 5 minutes; a node that stops answering is NodeDown | warning |

Intel's GPU exporter reports no temperature; a built-in Intel GPU shares the processor's sensor, so
CPUHot covers it. The plug-in metrics source is left out of MonitoringTargetDown: HyperProx refuses it
while locked, so it would alert on every lock.

## Space: where it went and where it is going

The **Space** tab on Storage explains the figures. Every block shows when it was read, and a source that is missing
(no node login, no Prometheus, the Arr Stack plug-in locked) is named on its own block without blanking the rest.

- **Space being freed.** CephFS gives a deleted file's space back later, from the metadata server's purge queue, so
  the pool's used figure falls over minutes after a big delete. HyperProx reads the queue, estimates what is still to be
  released (what the data pool holds minus what the file system contains), and takes the rate and the finish time from the
  pool's history. Deleted RBD images that still sit in Ceph's trash are listed too.
- **Recycle bins.** The path, the size, the item count, the oldest item and each app's automatic clean-up come from the
  media-management settings of Sonarr, Radarr and Lidarr. **Empty now** (admin, confirmed on the page, never an API token)
  shows what is inside first, deletes only those entries, never follows a link, never leaves the bin's folder, and refuses a
  bin it cannot match safely to a CephFS folder on a node. It is audited before and after. If the bin changed since you
  looked, nothing is deleted and you review again.
- **Pools against Ceph's limits.** Used and room left per pool, the fullest disk of the class the pool lives on against
  the nearfull, backfillfull and full ratios read from the cluster, and a projection from the last 14 days of history: the typical day (a median, so one big import does not skew it) with the middle half of days as a range.
  A pool kept at one copy on purpose is marked accepted; it is not a problem card.
- **What is using it.** The biggest CephFS folders (read from Ceph's own recursive size, so nothing is scanned) and the
  biggest disk images.
- **Activity.** Read and write per pool, the busiest guests by disk traffic, and rebalancing or repair progress.
- **Problem cards** sit above all the tabs: a disk close to or past the nearfull level, a pool that fills within 30 days,
  a recycle bin over 50 GB, a purge that has not moved for 10 minutes.

The reading is taken over the node login Updates uses (read-only commands, audited at most every 10 minutes). It covers
the home cluster for now.

## Templates and ISOs

The **Templates & ISOs** tab on Storage (admin) shows, for each storage that holds them, the downloaded container templates and ISO images, how much space they use and how much of the storage that is.

- **Delete** removes a file. It is refused for an ISO a guest still uses, and when some guest could not be read. A container template cannot be traced to the containers made from it, so deleting one only removes the file; containers made from it keep working.
- **Download an image** takes a web address and the checksum the publisher lists. Proxmox downloads it and checks the checksum itself, and throws the file away if it does not match. Downloading without a checksum needs a tick-box and is refused over plain `http`. Addresses that point at the node itself (loopback, link-local) are refused. Uploading from the browser is not offered; use a web address.
- Every change is confirmed, refused to API tokens and audited.

Browsing and installing templates is in the [Catalogue](catalogue-templates.md). The old Templates page's address redirects there, and `?tab=iso` lands on this tab.
