# Jellyfin plug-in

**Jellyfin** needs your Jellyfin server's address and an API key. If you installed Jellyfin from the Catalogue, both are filled in for you.

**What it can do**
- Show who is watching right now, what, and whether each stream is direct play, direct stream or a transcode (and why), with bandwidth and progress.
- Show your libraries and how big each is, and an activity history.
- Find titles nobody watches and extra copies of a film, and remove them after a preview, through Radarr or Sonarr, never through Jellyfin's own delete and never while someone is watching.
- Raise problem cards with a fix button: a stuck library scan (stop it and rescan), transcoding failing (shows the reason from Jellyfin's log and links to GPU sharing), Jellyfin not answering (restart it), and an update available (one click, with the changelog).

## Connecting it

- **From the Catalogue.** Installing Jellyfin from the Catalogue finishes Jellyfin's first-run setup for you, makes an API key called HyperProx, stores it in the vault and connects the plug-in. Nothing to enter.
- **By hand.** Enter the server's address (like `http://jellyfin.local:8096`) and an API key made in Jellyfin under Dashboard, then API Keys. The key goes into the vault and is only ever sent to that address.

## Now playing

Each stream is a card: who, what, the player, **direct play**, **direct stream** or **transcode**, its bitrate and how far through it they are. A transcode says why ("the video codec is not supported") and whether the graphics card is doing the work.

## Library

Read as the Jellyfin administrator. **Never watched** lists films and shows nobody has played that have been in Jellyfin longer than six months (change it with "Never watched only after … months"). **Duplicate copies** lists a film that appears twice.

Removing is always previewed first, shows exactly which files go and how large they are, and then asks you to confirm:

- A film or show that Radarr or Sonarr manages (matched by its TMDb or TVDB id, never by title) is removed through them. They delete the files and keep it from being downloaded again.
- An extra copy of a film nothing manages is removed by its file on the server that holds the media. This needs the settings **Server that holds the media** and **Media folders** (like `/media/movies=/mnt/storage/movies`), an administrator, and a different copy to keep. The server re-checks every rule: one plain file, inside a listed folder, not a link, not hard-linked.
- Nothing playing right now is removed.
- HyperProx never uses Jellyfin's own delete.

## Problems and fixes

| Card | What the button does |
|---|---|
| The library scan has not moved for half an hour | Stops that scan and starts a new one. |
| Transcoding is failing | Shows the last real error from Jellyfin's transcode log, and links to GPU sharing. |
| Jellyfin does not answer | Restarts Jellyfin in its container. Needs the setting **Where it runs** (a Catalogue install fills it in). |
| An update is available | Opens Updates for Jellyfin with the changelog. The update changes the version tag, pulls the image, restarts only Jellyfin, checks it answers on the new version and keeps the old compose file as the way back. |

Every fix and every removal needs the operator role and an in-page confirmation, is refused for an API token, and is written to the audit log.

## Installing from the Catalogue

The Jellyfin recipe ends with a working library. See [Catalogue](../catalogue.md): pick your media folders, and each is mounted into the container (read-only if you choose), Jellyfin's first-run setup is finished with an administrator whose password is in the vault, one library is created per folder by type, and the first scan starts.
