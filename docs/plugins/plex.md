# Plex plug-in

**Plex** needs only your Plex server. There are two ways to add it, both in the plug-in's settings.

**What it can do**
- Find titles nobody watches, with keep rules for classics and new arrivals.
- Remove a title after a preview, through Sonarr or Radarr when they manage it, and never while someone is watching.
- Tell you when something new is added to the library.
- Sign in with a short code at plex.tv/link.

- **Sign in with Plex** (the easy way). HyperProx shows a 4-character code: go to plex.tv/link on any
  device signed in to Plex and type it in. On a computer you can instead use **Or sign in to Plex in a
  new tab**. HyperProx waits for Plex to confirm, then lists the servers your Plex account owns, with
  their version and addresses. It picks the one on your own network, or the one **Scan for services**
  already found. Choose **Use this server**: HyperProx checks it answers at that address (and, if not,
  at the server's other addresses plex.tv lists, except plain http over the internet, which would send
  the token unencrypted: that is used only if you pick it yourself), then saves the address and the
  server's own token in the vault. It needs the admin role and a confirmation, like any
  settings change, and an API token cannot do it. Your Plex account sign-in itself is never stored or
  logged and never reaches your browser: HyperProx uses it only to read your server list, then drops it.
  The server's token is held in memory only while you choose, and is forgotten when the sign-in ends,
  runs out or HyperProx locks. The audit log says who signed in to Plex and which server was chosen. If
  the code runs out, if the account owns no server, or if the server does not answer at any of its
  addresses (each one tried is listed), the page says so and you can try again.
- **By hand**: enter the server's address and token. The token goes into the vault and is only ever sent
  to that address. To find the token, open any item in Plex Web, choose Get Info, then View XML: it is
  the `X-Plex-Token` at the end of the address. **Scan for services** finds a Plex server on your cluster
  and fills in the address for you. Use https if Plex is on another network.

- From Plex itself: who is watching what, on which player, whether it plays directly, streams directly
  or transcodes, local and remote bandwidth, and how far through it they are. Also plays from Plex's own
  history (who watches most, what is watched most, recently watched) and how big each library is.
- Plex keeps no watch time, so "who watches most" counts plays. **Add Tautulli for richer stats
  (optional)**: with its address and API key, the page shows hours watched instead, and Tautulli's
  wording for stream quality. Everything else still comes from Plex.
- An install set up before this, with only Tautulli, keeps working and shows everything it showed
  before. Its page says **Needs attention: add your Plex server for live data** until a Plex address and
  token are saved, with a **Sign in with Plex** button. Nothing has to be entered again.
- **Tell me when something new is added** is a switch in the settings, off by default. When it is on,
  HyperProx checks Plex's recently added list every 5 minutes and sends one message per batch, with each
  title and year, to the notification channels that take **Plex: new in the library** at the
  "Everything" level. Nothing is ever announced twice, and turning it on does not announce what is
  already there. Covers are not attached: they would need a public picture address, and HyperProx's
  covers need a sign-in. If Tautulli already sends you these, you will get them twice.

**Plex.tv identity** checks that plex.tv still lists your server as a server. plex.tv keeps one record per
server, and anything else that signs in to plex.tv with the server's own identifier overwrites it. Home
Assistant's built-in Plex integration did that once: plex.tv then listed the server as a Home Assistant
remote, the Plex website stopped showing it and its home screen said "Your home screen is empty", while apps
that remembered the server's address kept working, so nobody noticed for days.

- HyperProx reads plex.tv's device list with the token saved in this plug-in and finds the entry with your
  server's machine id (what the server itself reports). It is a problem when the entry is missing, does not
  provide a server, is not Plex Media Server, comes from a client platform such as Home Assistant, or says the
  server is offline while it is running. The Plex page says it in plain words, for example "Plex.tv thinks your
  server is a Home Assistant remote, so the Plex website can't see it", and shows what plex.tv holds.
- **Re-register with Plex.tv** restarts the Plex service so it writes its own record again, then checks the
  record after about a minute (and twice more, 30 seconds apart, if it is still wrong). The dialog first says
  who is watching right now and offers **Restart now** or **Restart when nobody is watching**. The second looks
  every 30 seconds, restarts at the first moment nobody is watching, and gives up after 6 hours without
  restarting anything; you can cancel it. Plex is never restarted without that choice. It needs the operator
  role, an API token cannot do it, and the audit log records who asked, the restart and how it ended. It
  restarts only when the record is wrong, and only when Plex runs as the `plexmediaserver` service in a
  container HyperProx may enter; otherwise it says so and you restart Plex yourself and press **Check again**.
- HyperProx looks every 5 minutes. After two bad looks in a row it sends one warning to the notification
  channels that take the Media family (`plex.identity`), and one message when the record is right again. A
  look that could not be made (plex.tv or Plex did not answer) is neither.

**Plex Clear-out** shows what nobody watches. It reads your Plex server itself, because Plex's own play
history covers every account. That history only goes back as far as Plex's records, so the page says "history since"
that date. Plays count by title as well as by Plex's item number, so a film you downloaded again still
has its old plays. A show counts every episode's plays.

The history misses anything watched before it starts, and anything someone **marked as watched**. So
Clear-out also counts what Plex itself has as watched, for every account on the server:

- **The owner** (the server token): read with the library.
- **Everyone the server is shared with**, friends and Plex Home users alike. plex.tv lists them, each with
  their own key for this server, when asked with the owner's Plex account token (what **Sign in with Plex**
  saves). HyperProx then reads each person's watched marks with their own key. Those keys are kept in
  memory only: never saved, logged or shown, and forgotten when HyperProx locks. If plex.tv does not accept
  the token in the settings as the owner's account token, only the owner's marks count. The page says so,
  and so does every Clear-out removal preview.
- This reading takes a while on a big server (each person times each library), so it runs in the
  background, at most every 10 minutes, and the page shows its progress. Until the first one is done,
  nothing can be removed from Clear-out.

Something counts as watched when anyone has a play in the history, has it marked as watched, has watched
any episode of a show, or has a last-watched date for it.

- **Never watched**: nobody has watched it in any of those ways, and it has been in Plex longer than 6
  months. **Idle**: watched before, but not in 6 months. "Last watched" is the latest date from the history
  or any account. Both numbers are settings.
- Each row shows the size, plays, how many people watched it, when it was last watched and when it was
  added, with its cover. Operators and admins also see who watched it; viewers see only how many. A
  **marked watched** badge shows when someone has it as watched with no play in the history. Tick rows to
  see roughly how much space they would free. Movies and TV have their own tabs, with filters for the list,
  the library and a title search.
- Sizes come from Plex. If the Arr Stack plug-in is set up, they come from Sonarr and Radarr instead,
  which also add genres, the folder and whether a show is anime.
- **Keep rules** take things off the lists, and **Kept off this list** counts what each rule held back.
  By default it keeps anything released before 2000, anime, anything in a folder whose path contains
  "complete series", the Science Fiction genre, and anything added in the last 90 days. You can also list
  folders to keep and names to keep, each as a comma list. A name keeps every title that starts with it, so
  "Night Desk" keeps every Night Desk show. Case and punctuation do not matter: "K*O*B*A" and "KOBA" are the
  same, and "Bench & Gavel" keeps "Bench & Gavel: NSU". A name of three letters or fewer must match the whole
  title, so "OR" never keeps "Oriel Lane". A name that starts with "The" keeps only titles that start with it
  too, so "The Spire" keeps "The Spire" and not "Spire in the Mist" (before, the "The" was ignored, so a name
  written as "The X" also kept titles starting with just "X"; write "X" to keep both). A kept folder keeps
  everything under it.
  Kept items are left off the lists entirely and counted in **Kept off this list**. Change the rules in the
  plug-in's settings. Leave a setting blank for the default, or write "none" to turn that rule off.
- In a library that is mostly films, most films are watched once. So the Movies tab says what share of
  your films nobody has watched, and lists the largest files first.
- **Removing** works the same way here and in the Library (below).

**Plex Library** lists every show and film with its cover, size, plays, how many people watched it and
when it was last watched, with search, a library filter, and sorting by size, date added or last watched.
Open a show to see its seasons and episodes. Each episode shows its size, quality, plays, who watched it,
whether it has been watched, and whether it is partly watched. Like Clear-out, "watched" and "next up"
count every account's watched marks as well as the play history. You can remove a whole show, one season, the
episodes you tick, or a film. Quick picks tick a season's watched episodes, or everything before the
next unwatched one.

How removing works, in the Library and in Clear-out:

- **Which way.** If Sonarr or Radarr manages the item (matched by its tvdb or tmdb id, never by its
  title), the removal goes through them. That way it is not downloaded again. An episode is only removed
  through Sonarr when Sonarr's file for it has the same name (and size) as Plex's, so shows numbered
  differently (anime in absolute order, DVD order, specials) never lose the wrong file; an episode that
  does not match is left alone:
  - a show or film is deleted with its files and added to the import-list exclusions;
  - episodes or a season have their files deleted, and those episodes (and the season) are set to
    unmonitored. In the preview you can tick **Keep monitored so a better copy downloads** instead,
    which is handy for replacing a bad file.

  Plex itself removes an item only when no Sonarr (for TV) or Radarr (for films) is set up, or when it
  answered and does not have the item. If it did not answer, or has something with the same title but
  other ids, or Plex has no id to check, nothing is removed and the page says why. The preview then says: "Removed from disk by Plex. If
  something else downloads your media, it may come back." Plex only allows this with **Allow media
  deletion** on (Plex: Settings → Server → Library). If it is off, the page says so and how to turn it
  on. HyperProx does not change that setting. When an episode or film has more than one version, you can
  remove just one of them, through Plex. Just before Plex deletes something, HyperProx checks it is still
  the same item, and that a season has not gained episodes since the preview.
- **The preview** comes first, and lists each item, which way it goes, exactly which files go, and the
  total size. It warns when an episode is someone's next one (they watched the episode before it in the
  last 14 days and not this one) or is partly watched. A **kept by rule** badge shows when a keep rule
  would normally keep it; keep rules do not stop a removal you choose yourself.
- **Never while someone is watching.** Anything being played right now is left alone, checked again at
  the moment of removing.
- **Guards.** Removing needs the operator role or higher and a confirmation. A preview
  can be used once, only by the person who made it, only on the page that made it, within 10 minutes.
  API tokens can never remove anything. With Sonarr, episodes are unmonitored before their files are
  deleted. If the audit log cannot be written, the removal stops and says what was already done.
- **Afterwards** HyperProx reads each item back and reports it as removed only once it is really gone.
  It then asks Plex to rescan just that folder, so it leaves Plex straight away. Every item is written to
  the audit log before and after it is removed.

The Plex page updates itself. What is streaming and the bandwidth gauges refresh about every 5 seconds,
and the rest of the page, Clear-out included, about every minute, or straight away when someone starts
or stops watching. Updates pause while the tab is hidden and start again as soon as you come back. The
dot at the top says **live**; if updates stop it turns grey and says when the page last updated.
**Pause** stops the updates, and **Refresh** is still there to read everything at once.

Covers on the Plex page come through HyperProx. The browser only ever gets a HyperProx address, and the
API fetches the picture from Plex with the token from the vault, so the token never reaches the browser.
It only fetches Plex's own cover pictures, at a fixed size, and keeps them for a short while. If a cover
cannot be loaded, the page shows the title card instead.

## Updates

The **Updates** card shows the installed Plex Media Server version, the newest public one and what changed. **Update** installs that exact version of the Plex package (from the Plex repository, or the vendor package checked against its published checksum). If people are watching you are told how many and can update anyway or choose **Update when idle**. HyperProx never touches the NVIDIA driver: it refuses if the package manager would change anything but Plex, and checks the guest's NVIDIA packages are unchanged afterwards.
