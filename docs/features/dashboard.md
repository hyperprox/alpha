# Dashboard

The dashboard is for a quick look. It opens with a status header: guests running on the outer ring and
memory on the inner, a verdict in words (quorum, or nodes online when HA status cannot be read), and the
numbers people look for first (nodes online, CPU, memory, storage, and power or HA). The verdict reads
"All systems normal" or says how many things need attention, and names them (a node offline, no quorum,
a Ceph error, storage at 85% or more, HA guests not started). With more than one cluster, every cluster
sits beside it (see [Command center](command-center.md)).

Under the header are each Proxmox storage as a bar and what is happening now (firing alerts, offline
nodes, Ceph checks, HA guests not started, services not answering). Then a row of **plug-in chips**, one
for each plug-in: **Active**, **Needs attention** with the reason, or **Not set up** when it has nothing to talk to yet. Each
chip opens that plug-in. Then a **Websites** row: how many sites, how many are up, **people today** across
all of them, with bots and unconfirmed visitors counted apart in smaller type, and a pill for each
certificate under 14 days and each site alert. Each site, its chart and the scanner detail stay on the
[Websites](websites.md#websites) page.

Everything else is folded under **More detail** and opens when you ask: the capacity dials and trend
lines, GPU use and VRAM, connected services, bandwidth, network throughput, Ceph capacity and OSDs, and HA
quorum, fencing and resources. If a plug-in reports bandwidth (MikroTik does), WAN and LAN dials show it,
scaled to your plan speed when you set one in the plug-in's settings. The node tiles (CPU and memory rings,
threads, disk, uptime, GPU, power and guests) are on **Infrastructure** now, and so is the full list of
guests.
