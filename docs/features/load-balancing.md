# Load balancing

**Load balancing** shows how evenly your cluster's load is spread, and evens it out when you ask. Proxmox
already moves HA guests when a node gets busy (if its scheduler's auto-rebalance is on); HyperProx does
not compete with it. Open it from the rail, or go to `/balance` (old `/placement` links still work).

- **The balance first.** Every node as a column with CPU and RAM bars and a sparkline of the last three
  days. The bars show the 95th percentile, not one reading, as a share of that node's own capacity, so a
  small node at 80% counts as busier than a big one at 40%. Backup windows are left out. The **balance
  score** is 100 minus the gap, in points, between the busiest and the least busy node. The headline says
  "Balanced", or for example "Uneven: node1 carries 62% of the memory in use and runs at 85% of its own".
  You choose what to balance: RAM, CPU, or both.
- **A balancing plan.** HyperProx works out the fewest moves for the most gain, up to 5 by default, from
  each guest's own measured usage over the same window. It shows the score after the plan. Each move is
  drawn as the guest travelling between nodes, with both nodes' bars before and after, and shows the
  downtime (a running container restarts), the data to copy and the network cost. A plan:
  - only moves guests the checks below say can move;
  - never leaves the node a guest goes to above its **room to land** ceiling: 75% RAM and 70% CPU by
    default (the 95th percentile, counting memory you say the node keeps for itself). A move that ends
    within 10 points of a ceiling must gain twice the smallest gain, because a small gain is not worth the
    headroom. The ceilings are in Settings → Load balancing;
  - respects your pins and node roles (below);
  - never pushes a node over the busy line (80% CPU or 90% memory by default);
  - never leaves the node a guest goes to busier than the one it left;
  - skips moves that gain fewer points than you set (3 by default), because a tiny gain is not worth a
    restart.

  For an HA guest held by its own preferred-node rule, the plan suggests changing the rule instead. When
  Proxmox's auto-rebalance is on, HA guests are left to it and the page says so. Moves that finished
  recently are counted on their new node, so the page shows the cluster as it is now.
- **Pins and node roles.** Under a guest on the page, **Placement pin** lets you choose **Keep on this
  node**, **Never move**, **Avoid these nodes** or **Prefer these nodes**. The plan respects it and says
  "staying put: pinned by you". In Settings → Load balancing each node can be **Normal**, **Infrastructure**
  (keep extra headroom: its ceilings are 15 points lower) or **Don't fill** (never a destination), and can
  keep some memory for itself (the host, a share reserved for a graphics chip), which counts as in use.
  Pins and roles only narrow what a plan may do.
- **Moves not suggested.** Under the plan, HyperProx lists the moves it looked at and did not suggest, and
  the limit that stopped each one, for example "would push node1 RAM to 82% (limit 75%)", "a gain of 4
  points is too small for the headroom it uses", or "pinned by you". If nothing can usefully move, this is
  where to find out why.
- **Run the plan** now, in a quiet window, or schedule it for the next one. You enter your master
  password once for the whole plan. The moves run one at a time, each through the same safe path as a
  single move, and each is recorded in the audit log. Before every move HyperProx checks again that the
  cluster has not changed: quorum, every node that was online, Ceph (a warning that was not there when you
  approved stops the plan, and degraded or unavailable placement groups, a down OSD or monitor, or
  HEALTH_ERR always stop it), and where the guest is. It also checks that the move still evens out the
  load. If Ceph is in use but HyperProx cannot read its health, nothing is approved.
  A failed move or any change stops the plan, and the page shows its progress. You can stop a plan at any
  time; the move under way finishes first, because a migration is never cut off.
- **Automatic balancing, off by default.** When you turn it on, it checks every hour. If the cluster has
  been uneven for 6 hours in a row, outside your busy hours and backups, it sends a notification with the
  plan. **Apply automatically** also runs the moves:
  - turning it on is confirmed on the page, and records who approved it, with the limits and settings
    then: changing them later can only make it stricter;
  - the approval lasts 30 days, and Ceph warnings accepted when you approved are good for 7. After that
    it only notifies, and asks you to save it again;
  - one move at a time, at most 2 a day and at least 6 hours apart by default, only in quiet windows;
  - only guests HA does not manage. For HA guests it suggests a move or a rule change, and you decide;
  - never a guest with disks to copy over the network;
  - always under the bandwidth limit when moves share the cluster heartbeat's network;
  - never a guest whose measured load would push the other node over the busy line. Moving a busy guest
    onto a small node can starve the cluster heartbeat (corosync) and drop its links.

  If the approver's role is lowered, applying turns itself off. **Emergency stop** turns applying off at
  once, cancels every scheduled plan and scheduled single move, and stops running plans after the move
  under way. A check, or a plan's move, that was being checked when you pressed it gives up before it
  moves anything. A scheduled move that had already started is named, so you can watch it. If HyperProx
  cannot read where each guest ran, automatic balancing only notifies.
- **Guests with thin history are left alone.** A guest is moved only when both its CPU and memory history
  cover most of the window; a gap counts as the guest's 95th-percentile load, never as idle. A guest that
  changed node with no move recorded (an HA recovery after a failure) waits until fresh history covers it.
- **Why each guest is where it is**, HA or not, and for every other node whether it could go there: a GPU
  or other device, a folder mounted from the node, a disk on the node's own storage, an HA rule, more CPUs
  than the smaller nodes have, a CPU type the other node cannot run live, a backup running now. Anything
  HyperProx could not check (a folder on a node it has no login for) says "not checked", never a guess.
  A node that has been busy for hours shows which guest would relieve it.
- **A single safe move**, when you ask: the server checks it again, and the confirmation shows the
  downtime, the data to copy and the network cost. You confirm it there. HA guests move
  through HA. HyperProx waits for the move to finish and checks the guest really runs on the new node. One
  move runs at a time. A move that Proxmox is still working on after the wait shows as "still running",
  never as failed: HyperProx keeps watching and starts nothing else until it ends. A guest HyperProx could
  not fully read (its configuration, or the task log) is never moved.
- **Quiet windows.** Moves keep out of backup jobs (read from your backup schedules) and the busy hours you
  set in Settings → Load balancing. The whole move, or the whole plan, has to fit in the quiet window. If
  HyperProx cannot read a backup schedule, no window counts as quiet. Outside a quiet window you can move
  a single guest anyway, or let HyperProx move it in the next window. A scheduled move or plan is checked
  again before it runs, under the stricter of the settings it was approved with and today's. It runs only
  if the person who approved it is still an admin, and it expires after 7 days. Saving these settings asks
  you to confirm.
- **Network cost.** When moves share the network corosync (the cluster heartbeat) uses, HyperProx says so
  and limits the move's bandwidth (an HA move only follows the cluster's own migration limit).
- **History.** Every plan and every move, HyperProx's and the ones Proxmox did, with what corosync did
  around each move when a node login lets HyperProx read the node's log.

Reading the page needs only a sign-in. Moving, running a plan and turning on automatic balancing are for
admins, are confirmed on the page first, and are refused to API tokens. Stopping a plan, and the emergency
stop, need the admin role but no password.

The AI assistant answers "is the cluster balanced?", "where should this run?" and "why is it on that
node?" from the same checks. It never moves anything.
