# K3s

**Plug-ins, K3s** shows each K3s cluster HyperProx looks after. A cluster installed from the Catalogue is connected
by itself. So is a K3s server HyperProx finds on your guests: the service scan sees a Kubernetes API answering on
port 6443, HyperProx looks inside that guest once, read-only, for K3s's admin login, and connects it the same way
(never a guest tagged `hyperprox-ignore` or on Remote access's "never look inside" list). Note that connecting means
HyperProx creates its two service accounts and three admission policies in every K3s it finds this way; tag a guest
`hyperprox-ignore` if you do not want that. Only when it finds an API
but no K3s login it can read (another Kubernetes, or a cluster outside your Proxmox) does the page ask: **Connect a
cluster** takes that cluster's kubeconfig, and the join token if you want the Catalogue to add agents to it.

**What it can do**
- Restart a workload or scale it, and restart or delete a crashing pod.
- Roll a bad image back to the previous version.
- Cordon, uncordon or drain a node, after a preview of what will move.
- Read a pod's last log lines.
- Connect a cluster with its kubeconfig, or remove one from HyperProx.

The page opens with the cluster's nodes ready, pods running, pods in trouble and the version, then:

- **Pods in trouble**, each as a card that says what is wrong in words: a crash loop with its exit code, an image that
  cannot be pulled and why, pending and what the scheduler said (not enough CPU, say), or restarting. Admins also see
  its last log lines. Each card has the buttons that can actually help: **Roll back to the previous version** for a bad
  image, **Restart** or **Delete pod** for a crash, **Uncordon**, **Scale down** or **Add a node** for a pod that cannot
  be placed, and **Show logs**.
- **Nodes**, each with CPU and memory rings, Ready or the reason it is not, cordoned or not, its version and address,
  with **Cordon**, **Uncordon** and **Drain**. A drain first shows what will move to other nodes, what stays
  (DaemonSet pods) and anything that would be deleted for good (a pod nothing would start again), which you must
  tick to go ahead.
- **Workloads** (Deployments, StatefulSets, DaemonSets) with ready against desired, and **Restart** and **Scale**.
- **Warning events** of the last hour, **Network** (ingresses with a link to open, services with their addresses),
  **Namespaces**, and a note when a newer stable K3s is out.

Every action is for admins, asks you to confirm, says what it will do before it
runs, is checked against the cluster at that moment (a button never acts on something that has gone), is written to
the audit log, and is sent with the separate `hyperprox-operator` account, which the admission policies (see K3s in the [Catalogue](../catalogue.md)) keep from
changing what a workload runs or a node beyond cordoning; a roll back is sent with the admin login, after you confirm it. API tokens cannot act on a cluster.
Below admin, the page leaves out addresses (nodes, ingresses, services) and the text of events and logs. Logs are for
admins too, as they hold whatever an app printed. **Remove** (under Details) deletes HyperProx's two accounts and three
admission policies from the cluster and its logins from the vault; the cluster keeps running, and auto-connect does not add it
back by itself.
