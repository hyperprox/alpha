# Arr Stack plug-in

**Arr Stack page.** The Arr Stack page is made to be read on a phone. A compact header stays at the top while you scroll:
the name, one sentence of summary, whether the page is live, **Pause** and **Refresh**, and six tabs: **Needs you**,
**Downloading**, **Requests**, **Coming up**, **Live TV** and **Advanced**. It opens on **Needs you**. The page updates
by itself, like the Plex page: the queue about every 4 seconds and the rest of the page every 30 seconds. Both stop
while the browser tab is hidden and catch up when you come back. **Pause** turns it off, and **Refresh** is a small
extra for when you want a reading right away. Behind the page, HyperProx reads the queue once and shares that reading
with every open page for 3 seconds after it finishes (a slow reading is shared while it runs, and given up after 45
seconds), so extra tabs do not cost Sonarr and Radarr extra requests. The page remembers the tab you last used.

**What it can do**
- Find another copy of a stuck or failed download: blocklist the release and search again.
- Retry a blocked import, and match files by name when they carry no season or episode.
- Swap single episodes for a season pack.
- Fix every stalled download at once.
- Clear a finished download from the list, or clear all the finished ones.
- Move a download to the top of the queue.
- Remove a download and say why: try a different copy, stop looking for it, or just remove the download.
- Remove downloads in qBittorrent that none of your apps own.
- Find a better or faster copy, or download a release anyway when it was refused.
- Approve or decline Seerr requests.
- Sort new requests, and your existing library, into your own folders, with a preview and an undo.
- Search weekly for missing TV, films and music, and give up after a number of weeks you choose.
- Refresh the Live TV guide, or restart a failed channel stream.
- Put the VPN's forwarded port into qBittorrent, reconnect the VPN, or restart qBittorrent.
- Show how far each VPN server is and switch the VPN to another server or provider, putting the old one back if the new one does not work.
- Alert you when the VPN has been down, or its port wrong, for ten minutes, and again when it is fixed.

- **One summary, in plain words.** For example: "56 shows · 3 films · 15 downloading now · 9.2 MB/s · 1 stuck". It counts
  shows, films and (with Lidarr) artists, never episodes, queue rows or torrents: a season pack, or twenty single
  episodes of one show, is one show. "Downloading now" is the shows, films and artists that are moving right now, the
  speed is qBittorrent's, and "stuck" is the downloads that are stuck, failed or blocked, plus failed requests and
  faults in Seerr's links to Radarr, Sonarr and your media server. The page header, the Needs you tab and the Arr Stack
  tile on the plug-ins page all take this sentence and these numbers from the same reading, so they agree. (A finished
  download the library cannot file, found by the page on its own, is added to the page's count but not to the tile's.)
  The line under the Downloading heading says what is counted, and the **Advanced** tab lists the raw counts (queue
  rows, downloads, the download client's torrents) each with its unit.
- **Needs you.** The first tab. Each thing that waits on a person is one card with a plain sentence and one **Fix** button
  (admins; everyone else is told to ask one): a stuck, failed or blocked download, a request that failed (**Fix: try
  again**), a problem with Seerr's links (its own reconnect buttons), and a finished download that cannot be filed
  (**Fix: map by filename**). A show with several stuck downloads is one card. **Fix** on a download gets another
  copy (removes it, blocklists the release and searches again for exactly what it covered); on a blocked import it
  first offers **Try the import again** as well, and **Map by filename** when the files have been read. With two or more
  stuck downloads, **Fix all stuck** does them together. When nothing needs you the tab says **All good ✓**.
- **Downloading.** One line per show, film or artist, with its place in the queue on the left, in the order the downloads
  really run: qBittorrent's own queue order, where requests, the reserved slots and everything else have already been
  sorted. (Without qBittorrent saved in the plug-in's settings HyperProx cannot know that order, so shows come first,
  problems and the soonest to finish at the top, then films, then artists.) The status is plain: **downloading · 3.9 h**
  (the client's time left, shown only when it is under two days; longer than that it just says downloading),
  **waiting · 4th in line** (a place among the ones waiting, never a time: something that has not started gets no ETA),
  stuck, paused, or finished and ready to clear. Tap a row to see its seasons (or albums); tap a season to see its
  files. A file shows how much is left of its size, its progress, the plain reason Sonarr or Radarr gave if something is
  wrong, and **Why this download**. The release name, quality, protocol, download client, indexer and the client's own
  state are only under that file's **Technical details**.
- **One ⋯ menu per row** (admins): **Fix** (only when something is wrong), **Find better copy** (for a single download:
  the release search described further down), **Move to top** (torrents, when the qBittorrent address is saved) and
  **Remove…** (on every row; it opens a short sheet of three choices, described below). A finished download also gets
  **Clear from queue**. On a show or an artist the menu works on all of its downloads at once. Every "Needs you" card has
  **Remove…** beside **Fix**, and the little button that clears a result message says **Hide**: it only hides the message.

- **Every download, not 200 rows.** HyperProx reads every page of the Sonarr and Radarr queues. Sonarr
  lists a queue row for each episode, so a 23-episode season pack arrives as 23 rows. HyperProx folds the
  rows that share a download ID into one download, then groups them **show, then season, then download**.
  A pack that spans several seasons gets its own group, such as S03–S04. Movies are a flat list.
- **What each download shows.** A progress bar and percentage, how much is left of the total size, its status in plain
  words, and for a show the episode count and range, such as "E01–E23". The size is the pack's size, counted once.
  Its quality, protocol (torrent or usenet), download client and indexer are under **Technical details**.
- **Problems are named, not coloured only.** A download is marked failed, can't be added to the library, stuck (Sonarr or
  Radarr say it is stalled) or has a warning, and the message Sonarr or Radarr gave is printed under it. Every one of them
  is a card on **Needs you**; the Downloading list keeps them in their place in the queue.
- **Done is not a problem.** A download that is at 100% and import-blocked (or import-pending) is shown as **Done:
  nothing left to import**, in a calm colour, when every message Sonarr or Radarr gave is "already imported", "Not an
  upgrade for existing ...", "Not a quality revision upgrade for existing ...", "Not a Custom Format upgrade for
  existing ..." or the top-line "One or more episodes expected in this release were not imported or
  missing", **and** every episode (or the film) it covers now has a file in the library. It means everything the
  download covers is already in your library (imported, or kept as a better copy). If any other message is there (no files eligible, a wrong match, permissions, a sample, a missing file), or the
  download is not at 100%, it stays a real problem. Done downloads are not counted as needs-you, stalled or warnings;
  they read "finished, ready to clear", and they never turn a season or a show red. The raw messages stay under a
  collapsed **Details**.
- **Sample clip.** When the only thing Sonarr or Radarr said about a download is "Sample", it took the file for a
  preview clip, not the episode or film. That is a real problem (red, counted under needs you), never done. It says,
  for example: "Sonarr thinks this is a preview clip, not the episode: episodes of this show run about 11 min, and this
  download is only 64 MB." (If the queue gives no runtime, it says how small the download is.) The Fix is
  **Get another copy**. There is no "import anyway", and retrying the import is not offered.
- **Incomplete pack.** Sometimes a release is named as a whole season, so Sonarr queues every episode of it, but the
  torrent held only a few files. Every message then says "already imported", yet many of the episodes it claims still
  have no file, and Sonarr never searches for episodes that sit in the queue. That is a real problem, shown in red as
  **Incomplete pack** (and counted under needs you), never as done. It says, for example: "This release claims S02
  (E01–E58) but only contained E01–E10; 40 episodes are still missing and won't be searched while it sits here." The
  Fix is **Get another copy**: it blocklists the release and searches the season again. If HyperProx cannot look
  the episodes up, it cannot vouch for a download, so a finished import-blocked download stays an ordinary blocked
  import rather than being called done.
- **Why this download.** Each download carries one line saying why it exists and what it will do. For a show,
  HyperProx looks at each episode the download covers and the file you have for it now: no file means it **fills**
  the episode, a lower-quality file means it **upgrades** it (a new resolution, such as 720p to 1080p) or **may
  replace** it (the same resolution from a better source, such as WEB-DL to Bluray; Sonarr makes the final call),
  and the same or better file means you **already have** it and it will be skipped. HyperProx reads the show's (or
  film's, or artist's) own quality profile, because Sonarr, Radarr and Lidarr only upgrade a file that is below the
  profile's cutoff, and only to something that ranks higher in the profile's own order, with upgrades switched on.
  So a file at or above the cutoff reads "already have ... (meets your quality target, will be skipped)", even when
  the new release is a nicer source. Profiles are kept for five minutes. Only if the profile cannot be read does it
  fall back to a general ranking: Remux, Bluray, WEB-DL, WEBRip, HDTV at the same resolution, and a higher resolution
  beats any source. Consecutive episodes are grouped
  ("Fills E01 · upgrades E02 (720p → 1080p) · may replace E03–E10 (WEB-DL → Bluray)"). For a film it is one line:
  missing film, "Upgrades 1080p WEB-DL → 2160p Bluray", or already have it. For a done download the line tells the
  outcome from the files you have now: "Imported 9 · kept 4 better copies; nothing left to import." Episodes that stay because they already meet your quality target are counted apart:
  "Imported 1 · kept 21 (already at your quality target); nothing left to import." (HyperProx cannot
  tell afterwards whether an imported episode was new or an upgrade, so it says imported.) This costs a few
  batched requests inside the shared reading, never one per queue row, and the lookups of file qualities are kept
  for 60 seconds. If Sonarr or Radarr cannot answer them, the line is simply left out.
**What you can do about a problem.** Admins get the Fix buttons on Needs you and the ⋯ menu on the Downloading tab; viewers and operators see none.
They act on queue downloads only. They never delete anything in your library. Before anything is removed, the
page shows a confirm step that lists exactly which downloads will go (the server reads the queue fresh and says
what it found), and you click to confirm. There is no extra confirmation step, because nothing permanent is lost.
Every action is written to the audit log (who, which downloads, whether it was blocklisted) before it runs; if the
log cannot be written, nothing happens. Actions are limited to 30 requests a minute per person. API tokens cannot
use them. The result shows right under the buttons, and the queue refreshes itself straight away.

- **Fix** and **Get another copy** (a stuck, failed, incomplete or sample download). Removes it from the download client and
  the queue, blocklists the release, then asks Sonarr or Radarr to search again for exactly what it covered: the episode
  (or the few episodes named in the release), the whole season when it was a season pack, or the movie. For a show it
  does this for each of its downloads that still has a problem; the server reads the queue fresh and checks each one
  first, so one that has cleared up or finished since is left alone and named. A download Sonarr or Radarr never matched
  to an episode or movie is skipped, because there is nothing to search for; use Remove.
- **Remove…** (every download, on Needs you, in the ⋯ menu and on every row). Opens a small sheet with three plain choices;
  each one shows a confirm message first and lists exactly which downloads it found:
  - **Try a different copy.** Removes the download, blocks that release and lets Sonarr, Radarr or Lidarr search again.
  - **Remove and stop looking** (you changed your mind). Removes the download, blocks the release and sets the episode,
    film or album to not monitored, so the app stops wanting it. HyperProx reads it back to check it shows as not
    monitored. For a season pack that is every episode the pack covered. Files already in your library are **not** deleted.
  - **Just remove the download.** Removes it from the download client only, without blocking it, so it may be grabbed again.

  It works on a show or an artist (all its downloads, at most 50 at a time) as well as on one download, and the
  server checks each one is still in the queue before it acts. Afterwards it reads the queue and qBittorrent back and
  says whether the download is really gone. Admin only, no API tokens, audited with the choice that was made.
  Under **Downloading**, a folded list **Other downloads in qBittorrent** shows torrents that no app owns (and only when
  every app answered, so nothing is listed by mistake). Each has a **Remove…** that removes the download from qBittorrent;
  the server checks again that no app's queue lists it, nothing is blocked, and the files it downloaded stay on disk.
- **Try the import again** (on a blocked or failed import, as part of Fix). Asks Sonarr or Radarr to check its downloads
  again and shows the import messages. If a message looks like a permissions problem, HyperProx adds a line of advice and
  nothing more: it does not change permissions. A wrong match just shows the message.
- **Move to top** (torrents, and only when the qBittorrent address is saved in the plug-in's settings; the entry is
  hidden otherwise). Moves the torrent, or all of a show's torrents, to the top of qBittorrent's queue. qBittorrent has
  to have queueing switched on for the order to matter.
- **Find better copy** (on a download that is on its own, not on a whole show). The release search described below.
- **Swap singles for a season pack** (under a season with two or more single-episode downloads still going).
  Removes those singles without blocklisting them, so they can come back, then searches for the season. About
  20 seconds later it looks at the queue and says either which season pack was grabbed, or "no season pack
  found; singles will be re-grabbed". Finished downloads waiting to import are left alone.
- **Fix all stuck** (on Needs you, when two or more downloads are stalled). Get another copy for every stalled download.
  The confirm lists each one; any that stopped being stalled before you confirmed are skipped and named.
- **Clear from queue** (on a done download; it sits beside Remove…).
  Removes it from the queue and the download client without blocklisting it and without searching: the same
  Remove, with the same confirm, admin-only rule and audit entry.
- **Clear all done (N)** (at the top of Downloading). The same, for every done download at once. The confirm lists them.
  The server reads the queue fresh and checks each one is still done before it removes it; any that is not (or has
  left the queue) is skipped and named, and if none is still done nothing is changed. Never blocklisted.

The page sends only a download's ID, never a queue row number; the server re-reads the whole queue and picks the
rows itself, and checks every one belongs to that download before it removes anything (a 23-episode pack is
removed as all 23 of its rows, and nothing else).

The queue uses the keys already saved in the plug-in's settings, which stay on the server; the page never receives a key, an address or the download folder. Messages are passed on as Sonarr and Radarr wrote them, except that any folder path in one is replaced with "the download folder". If a reading fails the page waits longer before asking again (up to 30 seconds), and goes back to every 4 seconds after one works.
If Sonarr or Radarr does not answer, its half is greyed with the reason and the other still shows.

**Music (Lidarr).** Lidarr is optional and is treated like Sonarr and Radarr everywhere on the Arr Stack page. Its API
is version 1 (`/api/v1/...`) where Sonarr's and Radarr's is version 3, and HyperProx only ever asks it for that. With
no Lidarr saved, the page shows nothing about music: no tab, no button, no count. The only trace is a hint under the
Lidarr address in the plug-in's settings, which says to leave it blank if you do not run Lidarr.

- **Settings.** The plug-in's settings have an optional **Lidarr address** and **Lidarr API key**. The key is kept in
  the vault like the Sonarr and Radarr keys and is never sent back to the browser (the form only says it is set). Like
  the others, moving the address to another host needs the key entered again in the same save. Once an address and key
  are saved, a **Test Lidarr** button appears in the settings. It reads Lidarr's system status with the
  saved key, so it only ever tests what is saved, and answers with Lidarr's version or a plain reason ("Lidarr refused
  the API key", "could not be reached at the saved address", "did not answer in time"). If you install Lidarr from the
  Catalogue's Arr Stack recipe, the address and key are filled in for you (step 12 of the Arr Stack recipe in the [Catalogue](../catalogue.md)); **Scan for services** also
  finds a Lidarr on port 8686 and fills in the address.
- **Overview.** Lidarr is listed with the other apps, so it greys out when it does not answer and its health warnings
  sit with theirs. A **Music** panel shows artists, albums and tracks with files, how much disk they use, and how many
  monitored albums are still missing. The artist list is a big reading, so these numbers are kept for two minutes.
- **Queue.** Lidarr's queue is read page by page, like the others, and grouped **artist, then
  album, then download**. Lidarr lists one queue row per album, so a discography release arrives as several rows;
  HyperProx folds the rows that share a download ID into one download, sized once, and shows "3 albums" and the track
  count. The summary counts artists as well as downloads. Failed, Import blocked, Stalled and Warning work as for TV,
  and **Problems** cuts the list down to artists, albums and downloads that really have one.
- **Done and incomplete, in Lidarr's words.** A finished, import-blocked download is **Done: nothing left to import**
  when every message is "Track file already imported", "Not an upgrade for existing track file(s)" or the top line
  "One or more albums expected in this release were not imported or missing", **and** every album it covers now has
  all its tracks on disk. If the messages say so but some tracks of the album still have no file, it is an
  **Incomplete pack** in red, with "This release claims "Example Album" (12 tracks) but only 8 have files; 4 tracks are
  still missing and won't be searched while it sits here." Any other message keeps it an ordinary problem.
- **Why this download.** One line from the album's track count and its track files: "Fills 4 of 12 tracks · upgrades MP3 320 → FLAC".
  Any lossless format (FLAC, ALAC, WAV and so on) beats any lossy one, then a higher bitrate wins (MP3 VBR V0 counts
  as about 245 kbit/s). A release no better than what you have reads "Already have FLAC (will be skipped)", and a
  done download reads "Kept your better copy (FLAC); nothing left to import." The albums and their track files are
  read in batches inside the shared reading, never one request per row, and the file qualities are kept for 60 seconds
  (and read again as soon as the album's file count or size on disk changes). If Lidarr cannot answer, the line is left out.
- **Actions.** The same buttons with the same rules: admin only, API tokens refused, no extra confirmation step, written to
  the audit log before they run, 30 a minute, a confirm step, and the queue read fresh by the server. **Fix** (get another copy)
  removes the download, blocklists the release (without letting Lidarr start its own search) and then asks Lidarr to
  run an album search for exactly the albums it covered; **Remove**, **Try the import again**, **Move to top** (qBittorrent, torrents
  only), **Clear from queue** (done downloads only, never blocklisted, rechecked on a fresh reading) and **Fix all
  stuck** work as they do for TV. Swapping singles for a season pack is a TV idea, so it is not offered for music.
- **Upcoming.** A **Music** button joins TV and Films. It lists albums with a release date in the range you pick, from
  Lidarr's calendar, with the cover, artist and kind (Album, EP, Single): **Have it** when every track is on disk,
  **Downloading** with its progress when it is in the queue, **Waiting** on the day it comes out when tracks are
  still missing, and **Scheduled** before that. An album's release is a calendar date and is shown as written, not
  shifted by your time zone. **Missing, searching** gains a Music column of monitored albums already out with no
  files. The cover is fetched by HyperProx with the stored key, like the TV posters.

**Live TV (Tunarr).** Tunarr is optional. With no address saved the tab says so and nothing else changes. Tunarr has no API key,
so the plug-in's settings have just one optional field, **Tunarr address** (a Tunarr that is protected with its own
basic-auth login is not supported yet and shows as not answering). The **Live TV** tab is read from Tunarr every 20 seconds
while you look at it, and everyone who can open the Arr Stack page can see it.

- **Channels.** A compact guide, grouped (Tunarr's own channel groups, or bands of ten by number) with a search box and
  filters. Each channel is one short row: number and icon (a letter when Tunarr has no icon), what is on now as the show
  and episode name with a progress bar, and what is next. Who is watching (address and player) is shown to admins only;
  everyone else, and API tokens, see counts. A long list opens only its first group and the ones that need a look.
- **Guide length.** The top of the tab says how many hours of guide are published; a channel shows its own number only
  when it is shorter or differs from the rest. A short guide raises a warning, because players that look a day ahead
  then show gaps.
- **Missing programmes.** Tunarr marks each programme as present or missing. The tab counts how many of each channel's next
  48 hours are marked missing and warns about them, because those programmes may not play. A library that Tunarr no longer
  rescans is only mentioned as a note, since its programmes still play. It is what Tunarr reports, not a play test. The warning is said once, in the list of problems, and not repeated under the ring.
- **Health.** Tunarr's version against the newest release, its ffmpeg version (the number, such as 7.1), whether each media source answers, and
  Tunarr's own health warnings. A channel that cannot stream says why: it has no programming, nothing is scheduled on it
  right now, or its stream session has failed. A media source that does not answer is a warning of its own, because
  Tunarr does not say which channels play from it.
- **Fix buttons (admin).** **Refresh guide** runs Tunarr's own guide task, which rebuilds the guide and the XMLTV file in the
  background; the answer says Tunarr accepted it and how long the shortest guide is right now, not that it has finished.
  **Restart stream** appears on a channel whose stream session has failed and ends that channel's sessions (anyone
  watching is cut off until their player reconnects). Both ask first, are written to the audit log before they run, and
  are refused to API tokens. Nothing else about Tunarr is changed from here: its API offers nothing else this page uses,
  so channels, programming and settings stay in Tunarr itself.
- **Updates.** When Tunarr runs as a Docker container in a guest HyperProx can look inside, the Updates page lists it with
  its version and the newest release. The update itself is the guest's ordinary Docker update (pull the image, recreate
  the stack); if the stack pins an exact tag, the Updates page says to edit the tag first.

**Weekly search and give up.** Under **Missing, searching** on the Coming up tab, for TV, films and music separately.

- **Weekly search.** On the day and hour you pick (Monday at 08:00 unless you change it; every time on the panel is the
  server's, and says so),
  HyperProx asks Sonarr, Radarr or Lidarr to search for everything that is still missing, with the app's own "search
  all missing" command. It is off until you turn it on, never runs while HyperProx is locked, runs at most once a
  week (if HyperProx was down at the time, it runs once when it is back that week), is written to the audit log, and
  the panel shows the last one: "Last weekly search: Sunday 08:00 — 68 films searched (completed)". If you already run
  another backfill job, that is fine: every search counts, whoever started it. Searching for everything at once sends
  many requests to your indexers, so switching it on asks you to confirm, saying how many items it will ask for at once
  and whether the first search runs now (this week's time has passed) or when it next runs. Only monitored items are
  searched. With more than one HyperProx process, the week is claimed in the database, so only one search runs.

Sonarr, Radarr and Lidarr keep no
count of how often they have looked for something, so HyperProx counts for them: every few hours it reads each
missing item's last search time, and each time that moves on while the item still has no file is one try (a
search while it is downloading does not count). It also reads each app's history, so it can say why an item
keeps failing: grabbed but the download failed, grabbed but never finished, downloaded but could not be
imported, or nothing usable found.

- **The rule**, for TV, films and music separately: "give up after N weeks of weekly searches with nothing found",
  with N anything from 1 to 104 (8 unless you change it). Something is given up only when it has been missing at least
  N weeks **and** was searched in at least N different weeks, so nothing new is dropped early. Missing is counted from
  the later of when it aired or was released and when HyperProx first saw it missing, so an old film added last week has
  been missing one week. A film counts as released by its own minimum availability in Radarr (digital release first,
  then physical, then cinema; the cinema date for "in cinemas" and "announced"). Several searches in one week count as
  one, and a search from before HyperProx was watching (such as the one made when it was added) does not count. The try
  count stays visible on every item. Then either **stop searching** (the item is unmonitored and everything is kept) or, for films and
  albums only, **remove from library**: the film or album leaves Radarr or Lidarr with no file deleted (there are none,
  and HyperProx checks again first), and an import-list exclusion stops your lists adding it back. It is off until you
  turn it on.
- **Preview first.** Turning a rule on shows exactly what it would give up on today, "This would give up on 12 TV
  episodes (3 series), 4 films", with the list and the reasons, and you confirm that preview. Then it runs once each
  calendar day (UTC); a run that stops part-way keeps what it already did and is not repeated that day.
  A whole old season with every episode missing is shown as one line, "Season 2 (10 episodes)", though each episode
  is still counted on its own.
- **Never touched**: anything with a file, anything downloading, quality profiles (a show on a deliberately strict
  profile is never moved to a lower one to find something), and files. Every candidate is read again just before the
  change, and every change is read back. At most 250 items per app a day. Each run is in the audit log, and one short
  notification says what was given up.
- **Given up** lists each item with its tries, how long it has been missing, the reason and what was done.
  **Try again** (admin, confirmed, audited) monitors it again and asks for a search, or adds a removed film or album
  back with the profile and folder it had. It is then counted from zero.
- **See what's available** (admin) on any missing or given-up item runs one interactive search for that item (or
  that season) and lists every release found, best first: quality and resolution, source, codec, size, seeders and
  peers (torrents) or age and grabs (usenet), indexer, language, the app's own pick, and in plain English why it was
  turned down ("Below your quality profile (DVD)", "Too few seeders", "Custom format score too low"). One item is
  searched at most once every ten minutes; in between you see the last answer. **Download this** grabs that exact
  release even if it was turned down, without changing the quality profile; the confirm says when it is below the
  profile and that the app will keep looking for a better copy. HyperProx then watches the queue for about 20
  seconds to say whether it landed.
- **Never offered**: AV1, 3D and 48 fps releases are hidden (with a count), torrents with no seeders are hidden unless
  you ask to see them, and a release with a program file (.exe, .scr, .bat, .msi, .lnk, .js and the like) in its name
  cannot be downloaded. Indexers do not list a torrent's files before it is downloaded, so after a download starts
  HyperProx reads its file list from qBittorrent, and again after 1, 3 and 10 minutes while qBittorrent does not have
  it yet, and removes and blocklists the download if a program file is in it. When no check is possible (a usenet
  download, no qBittorrent connection, or no file list in time) the result says plainly that its files were not checked.

**Find a better copy.** On the Coming up tab (admin), for anything already in your library: type a film, show or album
name, pick the film, album, a whole season or one episode, and HyperProx runs one release search for it. Items marked
**Have it** in the schedule have the same button.

- **The list** shows each release's quality, size, seeders, indexer and codec, and whether your quality profile accepts
  it. A line at the top counts them, for example "230 found: 0 accepted, 222 only refused because something is already
  downloading, 4 refused for a size, seeder, subtitle or custom format reason, 1 refused for other reasons, 3 never
  offered". What the profile accepts comes first, together with what is only refused because something for it is
  already downloading; then what is refused for a mild reason (the size limit, too few seeders, a custom format,
  burned-in subtitles); then everything else that is refused. Inside each group, the better quality comes first, then
  more seeders. A torrent with three seeders or fewer is marked **Slow**.
- **Never offered.** AV1, 3D, 48 fps, torrents with no seeders and anything with a program file in its name are left
  out, and the list says how many. Raw disc copies (BR-DISK, ISO and the like, which most players can't play) are
  listed last as **Not offered**, with that reason and no button. Nothing on this list can be downloaded from here.
- **Get this one** asks you to confirm, naming the release, then downloads it and moves it to the top of
  qBittorrent's queue. What you have now stays
  until Sonarr, Radarr or Lidarr imports the new copy, the normal upgrade; HyperProx never deletes a file in your
  library. The program-file check after a download starts is the same as for See what's available.
- **What the profile refuses** is marked **Refused**, with its reasons in plain words ("Something as good is already
  downloading", "Smaller than your size limit", "Tagged low quality by your custom formats", "Has burned-in
  (hardcoded) subtitles"). **Details** shows Sonarr's, Radarr's or Lidarr's own words.
- **Download anyway.** An admin can still download a refused release on purpose. The confirmation names the release
  and the app's reasons ("Radarr refuses this because: smaller than your size limit; tagged low quality by your custom
  formats. Download it anyway?"), and the choice is written to the audit log, with those reasons, before anything is
  downloaded. API tokens cannot do it. HyperProx does not change your quality profile to get around a refusal.
- **This download is too slow: Find better copy.** In the ⋯ menu of a download on the Downloading tab, **Find better copy** (it replaces the older "Find a faster copy" and "Find another" buttons: **Fix** is the automatic one, this is the one where you choose). It
  searches for what that download is for (the film, the album, the episode or the season), from a fresh read of the
  queue. When you pick a release, it is downloaded and moved to the top first; once it shows in the queue, the slow
  download is removed from qBittorrent and blocklisted, without starting another search. Only that download's own
  queue rows are removed, each checked against the film, episodes or album it is for. If the new one does not show up,
  the slow one is left alone. When the only objection to a release is that the slow download is still queued, you can
  choose **Grab anyway**; the swap is what clears that objection. For any other objection, **Download anyway** works
  here too, and the swap happens the same way: the new one first, then the slow one removed and blocklisted.
- A search is limited to one per item every ten minutes (you see the last answer in between), and six a minute per
  person. A second click while a search is still running waits for that same search. Every search and download is written to the audit log first; if the entry cannot be written, nothing runs.
  API tokens cannot use it.

**VPN panel.** When your Arr Stack was installed with the VPN option (Gluetun, with qBittorrent behind it), the
**Advanced** tab has a VPN panel: whether the tunnel is up, where it comes out, the forwarded port beside the port
qBittorrent listens on, download and upload speed, and how long the tunnel has been up. The tunnel's public address is
shown to admins only; everyone else sees that it is hidden. Without Gluetun, the panel does not appear.

- **How it reads.** HyperProx runs a short read-only script inside the stack's container, the same way its other
  plug-ins reach a container. It finds the container by the qBittorrent address in the plug-in's settings, or the one
  container the Catalogue installed the Arr Stack in. If two running containers have that address, it does not guess:
  the panel says so and no fix runs. It reads Docker's view of both containers, the forwarded port from
  Gluetun's own status file, and Gluetun's control server inside the container. Gluetun 3.41 still answers those reads
  without a key; if a later version asks for one, the panel falls back to the status file and Gluetun's health check.
  Your VPN login is never read: Gluetun's settings are filtered inside the container to the provider, VPN type, port
  forwarding and the region you chose.
- **Problems, each with a fix** (admin, confirmed, written to the audit log first):
  - the forwarded port and qBittorrent's port differ: **Put the forwarded port into qBittorrent**, the same thing
    Gluetun does by itself when it gets a new port. It goes to the qBittorrent inside the VPN's network, in the same
    container the port came from. The qBittorrent address in the plug-in's settings is used only when it is that
    container's own address; otherwise HyperProx says it cannot prove they are the same and leaves it alone;
  - the tunnel is down, no port has been handed out, or qBittorrent says it is firewalled: **Reconnect the tunnel**.
    HyperProx asks Gluetun to stop and start the tunnel, which keeps qBittorrent connected to it. If Gluetun refuses
    the request, HyperProx restarts the VPN container and then qBittorrent instead (qBittorrent shares the VPN's
    network and loses it when the VPN restarts). Downloads pause for about a minute either way;
  - qBittorrent was left on a network that no longer exists after the VPN restarted, or it stopped: **Restart
    qBittorrent**;
  - qBittorrent is not using the VPN's network at all: the panel says so; this one is fixed in the stack's compose
    file, not from HyperProx.
- **Choosing the server.** Under the tunnel the panel lists the places your VPN provider offers with port
  forwarding, nearest first, each with its measured round-trip time (three pings from the Arr Stack, the median) and the
  one in use marked. It also shows the live tunnel's own time (a small fetch through it) and a short download test.
  The list is Gluetun's own `servers.json`, so the names are exactly the ones Gluetun accepts. Results are kept for ten
  minutes; **Re-measure** (admin) runs them again. The time is the distance to the server, not its speed: a nearby
  server can still be slow. When the place in use is at least twice as far as the best one, a tip offers the better one.
  **Switch** (admin, confirmed: "Downloads pause for about a minute") changes **only the one setting the place comes
  from** in the stack's settings file, keeps a dated copy of the file next to it, recreates Gluetun and what shares its
  network, waits for the tunnel and the forwarded port, puts the port into qBittorrent and reads it back. If that does
  not hold within about two minutes, HyperProx puts the copy back and says so. The switch runs in the background and the
  panel shows how it is going. It works when the compose file takes the place from a setting (the Catalogue's Arr Stack
  does); if the place is written straight into the compose file, the panel says so and offers nothing. Your VPN login is
  never read, shown or logged: the one place setting is the only line of the file that is touched.
- **Choosing the provider.** The **Providers** tab lists every provider Gluetun knows. For the ones HyperProx has
  checked against Gluetun's documentation (Private Internet Access, ProtonVPN, Perfect Privacy, PrivateVPN, Mullvad) it
  shows the protocols (OpenVPN, WireGuard) and whether Gluetun can forward a port. **Only the first four can**; a provider
  without one carries the warning "Slower torrents: no open port." The others are listed as "Switch not available yet".
  To switch, an admin fills a short form for the provider's login (a username and password, or a WireGuard private key
  and address). The login goes into the HyperProx vault and is never shown again; only the settings that provider needs
  are written to the stack's settings file, with a dated copy kept first. The same checks and the same automatic
  put-back apply (tunnel up, port forwarded and given to qBittorrent, within about three minutes). It needs a stack whose
  compose file takes the provider, the login and the place from settings (the Catalogue's Arr Stack does; a hand-written
  one that names its provider directly cannot be switched, and the panel says why). The protocol cannot change: a stack
  set up for OpenVPN stays on OpenVPN. ProtonVPN over WireGuard with port forwarding is often the fastest choice (turn
  on NAT-PMP when you create the WireGuard file at Proton); it is offered as an option, not pushed.
- **An alert** goes out through your notification channels when the tunnel has been down, or the port has been wrong,
  for more than ten minutes, and one more when it is fixed. HyperProx checks every two minutes while it is unlocked,
  and remembers what it has announced across a restart, so it neither repeats an alert nor forgets the all-clear.
- Viewers see the panel without the public address, and a plain sentence instead of the details when it cannot be
  read; admins see why.

**Requests.** When Seerr (formerly Jellyseerr and Overseerr) is connected, the Arr Stack page has a **Requests** tab
next to Queue: what people have asked for, as cards with a poster, in groups with counts (waiting, approved,
downloading, available, failed, declined), and where each one is now. Built for a phone: the cards wrap to one column.

- **Who asked.** Admins see the name Seerr shows for the person. Viewers, and API tokens, see "a family member".
- **Where it is now.** Waiting for approval, approved and looking for a copy, downloading with a progress bar,
  available, or failed. When the folder sorter moved the title, the card says which folder it was sorted into.
- **Approve, Decline, Try again.** For admins only. Approve and Decline work on a request waiting for approval (Seerr
  keeps no reason for a decline, so none is asked for). Try again sends a failed request to Seerr to hand to Radarr or
  Sonarr again. Seerr does that in the background, so the answer is "Sent to Seerr. It will show as downloading once
  Radarr or Sonarr accept it", and a request that still reads failed says so. Each asks first (the server asks for the
  confirmation, a page's own flag is not enough), is written to the audit log before anything is sent, and is read back
  from Seerr afterwards. API tokens cannot use any of them.
- **When Seerr itself is the problem.** Above the cards, HyperProx checks that Seerr can reach Radarr, Sonarr and your
  media server, using reads that really ask them (never a library sync), and shares one reading for a minute between open
  pages. A link it cannot use shows a plain sentence and a **Reconnect** button. For Radarr and Sonarr it tests the key
  HyperProx has saved first and writes it into Seerr only if that works, and only for Seerr's entry for that app; for the
  media server it writes the saved address and sign-in into Seerr first, then tests it, and says so when Seerr still
  cannot use it. When Seerr still points at a quality profile or library folder
  (for Sonarr, also the anime ones) that Radarr or Sonarr no longer has, which is the usual reason requests fail,
  **Fix Seerr's settings** names the server and each change, old to new, before you confirm. It proposes the profile or
  folder with the same name; where nothing has the same name it guesses nothing and gives you a menu of what the arr has.
  If anything changed between your looking and your confirming, nothing is changed. Only Seerr's own settings change;
  nothing in Radarr or Sonarr is touched.
- Seerr's address and key are never on the page: posters come through HyperProx, one checked file name at a time.

**Sort requests into folders.** Request apps such as Seerr send every film to one folder and every show to another,
and the person asking cannot choose. On the Arr Stack's **Advanced** tab (under **Folder sorting**), HyperProx can move each new request into the
folder it belongs in, about a minute after it is added and usually before it downloads.

- **Your folders, your order.** For films and for shows there is a list of rules, each a kind of item and the folder it
  goes to, picked from Radarr's or Sonarr's own folders. You can switch each rule on or off, point it at another
  folder and move it up or down; the first rule that fits wins. The suggested rules are matched to your folders by
  their names. The folder requests arrive in is read from Seerr (formerly Jellyseerr and Overseerr) when you add its address and
  API key to the plug-in's settings, which an Arr Stack installed with Seerr does for you; otherwise it is the folder
  most new items went to. Either way you can change it.
- **Films**: hand-picked (a folder nothing is ever sorted into), documentaries, Christmas and holiday films,
  horror, Marvel and DC, family cartoons, live-action family films, and everything else. **Shows**: animated or
  anime, ended, and still running.
- **How it decides.** Only from what Radarr and Sonarr already know: TMDB genres and keywords, the age rating, the
  studio and collection, the title and summary; for shows, the genres, the series type and whether it has ended.
  Christmas films are found by their keywords, holiday words in the title, and, for TV films, family films and
  comedies, the summary; an action film or thriller that only happens at Christmas is left alone. Marvel and DC films
  are found by studio, by TMDB's Marvel and DC keywords, or by a character's name when TMDB calls the film a comic one.
  A remake drawn to look like live action is not a cartoon; TMDB marks most of them, and you can add any it misses
  by its TMDB number.
- **What it touches.** Only something that landed in the folder requests arrive in, was added after you switched
  sorting on and within the last day, and was not moved back by you. Nothing already in your library moves, and
  neither does anything you placed yourself, and nothing is ever sorted into a hand-picked folder (a rule pointing at
  one is refused). Something Radarr or Sonarr is importing right now waits for the next minute. Each move is written
  to the audit log first (no audit row, no move), made through Radarr or Sonarr with the files, read back, and marked
  with the tag "hpx-routed" so it is done once. HyperProx follows the app's own file move: until it finishes the move
  shows as "Files moving", and if it fails it says so. At most 20 moves a minute per app, and nothing while HyperProx
  is locked.
- **Cheap to run.** Each minute HyperProx asks only for the few items after the newest one it has seen; it reads the
  whole library at most every 15 minutes, in case it missed one.
- **Test on my library** (admin) runs the rules over everything you already have, without moving anything, and shows
  how many items are already where the rules would put them, each folder now and with the rules, and the biggest
  disagreements with examples, so you can tune the rules first. Items in a hand-picked folder are left out of the
  score. Sorting is off until you switch it on from a test of exactly those rules, and the switch asks you to confirm.
- **Recently sorted** lists every move with why ("Horror → your horror folder") and what in the data matched. **Move
  to…** (admin, confirmed, audited) moves one item to another folder, undo included, and the sorter never touches it
  again.
- **Sort my library** (admin) applies your saved rules to what you already have. **Preview** reads the whole library
  without moving anything and lists every item that is not where your rules would put it, in groups such as "Horror in
  your main folder → your horror folder (63)", each with the rule's reason. Nothing is ever proposed out of a
  hand-picked folder or into one; nothing you moved back through HyperProx (with Move to or an undo); no show that was
  graduated once; and nothing out of a folder that no rule fills: such a folder counts as kept by hand and is listed
  as "Left alone", so forgetting to mark a folder hand-picked can never empty it. Every group starts unticked: tick
  whole groups, or open one and untick single titles (shows list "x of y episodes"). The preview lasts 15 minutes,
  works once, and only for you.
- **Move** asks you to confirm, saying how many items in which groups. Each item is checked again just before it
  moves (still where it was, your rules still pick the same folder) and moved the same way as a new request. All
  moves for one app share 20 a minute (new requests, graduations and library sorts together), and a library sort looks
  at no more than 60 items a minute, skips included. An item whose move goes wrong three times is marked failed and
  the sort goes on. The page shows the progress as a ring ("142 of 300 moved, 3 failed"); the sort carries on after a
  restart. **Stop** (confirmed) takes effect before the next move; what has moved stays moved.
- **Undo this sort** (admin, confirmed, audited) moves every item the last sort moved back where it was, the same way
  and at the same pace, but only items still where the sort put it; the sorter then leaves those items alone.
- When a sort ends, and once none of its file moves is still running (or after 30 minutes, which it then says), a
  connected Plex server is asked to rescan its film or TV libraries once.
- **Recently sorted** keeps the last 100 moves for new requests, graduations and moves by hand, and separately the
  last 100 library-sort moves, so a big library sort never pushes the others out.
- **Graduate finished shows** (shows, off by default): a show in the running-shows folder that has ended, with every
  aired episode on disk, moves to the ended-shows folder. It needs the "Ended" and "Still running" rules on, each with
  its own folder. You see the list first; confirming it moves those shows, 20 a minute, and keeps graduating shows that
  finish later (checked every six hours) for as long as those two rules name the same folders. A show graduated once
  is never graduated again, so one you move back stays where you put it.

## Updates

The page has an **Updates** card for Sonarr, Radarr, Prowlarr, Lidarr, qBittorrent, gluetun, Seerr and FlareSolverr: installed version, newest version, the changelog (breaking changes highlighted) and an **Update** button per service. A service is updated alone: its new image is pulled first, the old image and the compose file are kept, then only that service is recreated and checked. gluetun's update also recreates what shares its connection (qBittorrent). **Update all** goes one service at a time and stops at the first failure. The Needs you section shows "N updates available". See [Updates inside every plug-in](../updates.md#updates-inside-every-plug-in).
