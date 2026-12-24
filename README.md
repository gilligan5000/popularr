# Popularr

**Manage your local music library against live popular-track charts.**

Popularr works like the *arr apps you already know, but it is organised around **charts** instead of artists. Add the Billboard Hot 100 (or any other chart), and Popularr shows every song with its rank, artwork and status, so you can see right away what is already in your library and what is missing. Missing songs can be searched on your Usenet/torrent indexers and sent to SABnzbd or qBittorrent, one at a time or all at once.

![Popularr – Billboard Hot 100](docs/screenshot.png)

> The look and flow are inspired by [Lidarr](https://github.com/Lidarr/Lidarr). Popularr is an independent project with its own code and logo, and is not affiliated with Lidarr.

## Features

- **Chart sources, each managed on its own**
  - **Billboard**: the Hot 100 and 100+ song charts from the [top charts / genre pages](https://www.billboard.com/charts/genre/top-charts/), plus any chart slug you enter yourself.
  - **Apple Music Top Songs** for many countries.
  - **Rolling Stone**: 500 Greatest Songs of All Time, Best Songs of the 21st Century and the yearly best-songs lists.
  - **Pitchfork**: Best New Tracks (unranked, page order) and the yearly and 2020s best-songs lists.
  - **GRAMMY Awards**: the latest song nominees and winners, plus each song, record and performance category (unranked, page order). Album-only categories are left out.
  - Fixed and yearly lists are labelled as such and refresh rarely (weekly or monthly). Official Charts Company and Genius are not offered because they block server-side requests.
  - A small provider interface (`server/src/charts/types.ts`) makes it easy to add more list sources.
- **Visual chart pages**
  - A card grid showing rank, artwork, artist, title, movement (▲ / ▼ / NEW), peak and weeks on chart, or a compact **list view** (rank, movement, artwork, title, artist, peak/weeks, status, file format, actions). The toggle is remembered per browser.
  - **On Disk** songs are green. **Missing** songs get a red outline and muted artwork. Grabbed and downloading songs are blue/purple.
  - Songs that **fell off the chart** move to a grayed-out section at the bottom.
- **Chart history**: every refresh is stored as a snapshot, so "fell off" and "re-entered" are tracked correctly across refreshes. 
- **Per-chart schedules**: every N hours/days/weeks, or a weekday and time repeated every N weeks (for example *every 2 weeks on Sunday at 02:00*). A run refreshes the chart, rescans the library and can optionally search for missing songs. The library scan can have its own schedule.
- **Library matching** from two sources:
  - a **folder scan** (read-only) that reads audio tags (MP3, FLAC, M4A, OGG, Opus, …) and falls back to `Artist - Title` file names;
  - **Plex** music libraries (through the Plex API; Popularr only reads them and, optionally, asks Plex to rescan after imports).
  - Matching is robust: it normalises `feat.`/`ft.`/`&`/`x`/`with`, accents, punctuation, `(Remastered 2019)`, `- Radio Edit` and similar. Live, karaoke, instrumental, remix and other versions are not treated as the original.
- **Search**
  - **Automatic search** grabs the best-scoring release.
  - **Interactive search** lists every result with its score and rejection reasons, and you pick one.
  - **Audio only** (Settings > General, on by default): music videos and other video releases are skipped, so only audio is grabbed.
  - **Search all missing**, either for one chart or for all monitored charts. It is rate-limited (configurable delay between songs), skips songs that are already on disk, grabbed or downloading, shows live progress in the sidebar, and can be cancelled.
- **Integrations** (Settings, each with a *Test* button):
  - Indexers: **Newznab** (Usenet) and **Torznab** (torrents), for example through Prowlarr or Jackett.
  - Download clients: **SABnzbd** and **qBittorrent**.
  - Media server: **Plex** (library listing, optional rescan after imports).
- **Activity**: tracks the downloads Popularr handed off, polling the clients for progress and completion.
- **File management like Lidarr** (can be switched off): finished downloads are imported with clean names (`{Artist Name}/Singles/{Artist Name} - {Track Title}` by default), and an **Organize** preview renames/moves files already in your library, with Undo.

## File management

Popularr can keep your singles tidy, Lidarr-style. Configure it under **Settings → Media Management**.

- **Naming**: rename on/off, track format (default `{Artist Name} - {Track Title}`) and folder format (default `{Artist Name}/Singles`), with clickable tokens and a live example. `{Artist Name}` is the main artist (featured artists dropped, so all songs of an artist share one folder); `{Artist Credit}` keeps the full credit. Names come from the matched chart entry first, then the file's tags, then the cleaned file name. Bloat (track numbers, site/release-group tags, bitrate, "Official Video", "Remastered") is removed; Live / Remix / Acoustic / Edit versions are kept. Illegal characters are replaced, colons handled as you choose.
- **Import of completed downloads** that Popularr grabbed: only the audio file matching the wanted song is imported (plus a matching `.lrc`); everything else in the download is left alone. SABnzbd downloads are **moved**; torrents are **hardlinked** (falls back to copy) so seeding keeps working. If an import is blocked (path not visible, folder not writable, no matching file), **Activity** shows why and offers *Retry import*.
- **Organize** (chart toolbar or **Library → Organize Library**): files already in your library are **never touched automatically**. Organize shows *current path → new path* with checkboxes; nothing happens until you apply. Files that look like part of an album (album tag / other tracks of it in the same folder) are unselected by default. Every run is listed under **Library → File history** and can be undone.
- After files change, the index is updated and Plex is asked to rescan (optional).

Safety rules (enforced in code and tests):

1. Files are never overwritten and never deleted. Tags and audio content are never changed.
2. Writes stay inside your library folders (and the downloads folder for SABnzbd moves); `../` tricks and symlinks that lead outside them are refused.
3. Moves across filesystems are copied, verified with SHA-256, and only then is the source removed.
4. The server recomputes every Organize plan when you apply it; paths sent by the browser are never used.
5. All file writes live in one module (`server/src/files/fileops.ts`). A unit test (`server/test/readonly.test.ts`) fails the build if any other code calls file-mutating `fs` functions, and the scanner stays strictly read-only.

**Read-only mode:** set `POPULARR_MUSIC_READONLY=true`. The music folder is mounted read-only again and Popularr only scans (imports and Organize are disabled, with a message in the UI).

### Downloads, hardlinks and remote path mappings

Popularr must see the files your download client finished. Either:

- keep the client's completed folder **inside** your music folder, or
- set `POPULARR_DOWNLOADS_PATH` to the client's completed folder on the host; it is mounted at `/downloads`.

Hardlinks only work when the download and the music folder are on the **same filesystem and inside the same container mount**. With two separate mounts (`/music` and `/downloads`), Popularr copies torrent files instead (the seed is kept). If the client reports a path Popularr can't see (for example `/data/complete` inside the qBittorrent container), add a **remote path mapping** in Media Management: `/data/complete` → `/downloads`.

## Quick start (docker compose)

The included `docker-compose.yml` is configured **only through environment variables**, so you don't need to edit it. Put the variables in a `.env` file next to it, or in a Portainer stack (see below).

```bash
git clone https://github.com/gilligan5000/popularr.git
cd popularr
cat > .env <<'ENV'
POPULARR_MUSIC_PATH=/path/on/host/to/Music
PORT=8787
ENV
docker compose up -d --build
```

Open `http://<host>:<PORT>`, then:

1. Create the admin account (first visit only).
2. Go to **Settings → Indexers** and add your Prowlarr/Jackett Newznab or Torznab feeds.
3. Go to **Settings → Download Clients** and add SABnzbd and/or qBittorrent.
4. Optional: go to **Settings → Connect** and add Plex.
5. Go to **Library** and click **Rescan Library**.
6. Go to **Charts → Add New Chart** and pick *Billboard Hot 100*.

### Compose / stack variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `POPULARR_MUSIC_PATH` | **yes** | – | **Full path on the host** to your music folder, mounted at `/music`. The folder must already exist: it is never created. |
| `PORT` | no | `8787` | Host port for the web UI. Inside the container the app always listens on 8787. |
| `PUID` / `PGID` | no | `1000` / `1000` | User and group the app runs as. They must be able to **read and write** your music folder (for imports and Organize). If they can't, the UI says so and file management is paused. |
| `TZ` | no | `UTC` | Time zone used by schedules, for example `America/New_York`. With the default, "02:00" means 02:00 UTC. Daylight saving is handled. |
| `POPULARR_DOWNLOADS_PATH` | no | – | Host path of your download client's completed folder, mounted at `/downloads`. Make sure it exists (Docker creates missing folders for this optional mount). |
| `POPULARR_MUSIC_READONLY` | no | `false` | `true` mounts the music read-only and turns off renaming, moving and importing. |
| `POPULARR_SECURE_COOKIES` | no | `false` | Set to `true` behind an HTTPS reverse proxy. |

The paths inside the container are fixed: music is at `/music` and the database at `/config`. A stack variable such as `POPULARR_LIBRARY_PATHS` is **ignored** by the compose file, so you can delete it. To add more music folders, mount them yourself and add their container paths under **Settings → General**.

The database lives in the named volume `popularr-config`. `/config` in the image is world-writable (mode 1777), so any `PUID`/`PGID` can create the database on a fresh volume. The tradeoff: other users *inside the container* could also write there, but the container runs only Popularr.

### Portainer (Git stack)

1. **Stacks → Add stack → Repository.** Use repository URL `https://github.com/gilligan5000/popularr`, reference `refs/heads/main` and compose path `docker-compose.yml`.
2. Under **Environment variables**, add `POPULARR_MUSIC_PATH` and optionally `PORT`, `PUID`, `PGID`, `TZ`, `POPULARR_DOWNLOADS_PATH` and `POPULARR_MUSIC_READONLY` (see the table above).
3. Deploy. Portainer builds the image from the repository.

`POPULARR_MUSIC_PATH` must be the **full host path** as the Docker host sees it. On TrueNAS SCALE, pools are normally mounted under `/mnt/<pool>`, so a dataset `YottaPool96TB/Media/Music` is `/mnt/YottaPool96TB/Media/Music`. If the path is missing, deploy fails with *"Set POPULARR_MUSIC_PATH …"*. If the path is wrong, it fails with a "bind source path does not exist" error instead of creating a folder.

### Updating

In Portainer open **Stacks → popularr → Pull and redeploy** (Git stacks) so the image is rebuilt from `main`. The database upgrades itself on start; charts, settings and credentials are kept. Existing charts keep their refresh interval until you give them a schedule (chart → **Edit → Schedule**).

### Upgrading from the old `./config` bind mount

Earlier versions of the compose file stored the database in a `./config` folder. If you already have data there, keep using it: in your own copy of the compose file, replace the `popularr-config` volume entry with `- ./config:/config` (or an absolute host path). Otherwise Popularr starts with an empty database in the new named volume.

### Advanced environment variables (container)

These are read by the app itself. When you use the included compose file, add them under `environment:`.

| Variable | Default | Description |
| --- | --- | --- |
| `POPULARR_ADMIN_USER` / `POPULARR_ADMIN_PASSWORD` | – | Create the admin account on first start, so the setup page is skipped. |
| `POPULARR_AUTH_DISABLED` | `false` | Turns off the built-in login. Only use this behind a reverse proxy that does its own authentication. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `PORT`, `POPULARR_DATA_DIR`, `POPULARR_LIBRARY_PATHS` | `8787`, `/config`, `/music` | Fixed by the compose file. Only relevant when running without it. |

## Security

Popularr controls your download clients and can see your indexer keys, so it always protects itself:

- **Login is always required** unless you explicitly set `POPULARR_AUTH_DISABLED=true`.
  - On first start you create an admin account, or it is seeded from the environment.
  - Passwords are stored as salted **scrypt** hashes.
- **Sessions**
  - The browser gets an `HttpOnly`, `SameSite=Strict` cookie; enable `POPULARR_SECURE_COOKIES` behind HTTPS.
  - Session tokens are stored only as SHA-256 hashes.
  - Changing your password signs out all other sessions.
- **CSRF**: requests that change data and are authenticated by cookie must carry an `X-Requested-With: popularr` header. Other sites cannot set this header cross-origin.
- **Brute force**: after 10 failed logins from one IP in 15 minutes, login is blocked for that IP.
- **API key** for scripts: send it in the `X-Api-Key` header. In **Settings → Security** you only see a hint (`abcd…wxyz`). The full key is shown **once**, right after you regenerate it.
- **Secrets never reach the browser in full**
  - Indexer, SABnzbd, qBittorrent and Plex credentials come back from the API as `********`. Saving the form with `********` keeps the stored value.
  - Release download links, which usually contain your indexer API key, stay on the server. The UI only sees an opaque result id.
- **Secrets are never logged**: the logger redacts `apikey=`, `token=`, `password=` and similar patterns, as well as every configured secret value.
- **Security headers**: a strict Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff` and `no-referrer`.
- Recommendations:
  - Do not expose port 8787 directly to the internet. Use a VPN or a reverse proxy with HTTPS.
  - Keep the compose hardening options (`read_only`, `cap_drop`, `no-new-privileges`, non-root user).
- **Files**: the container filesystem is read-only; Popularr can write only to `/config`, your music folder and (for SABnzbd moves) `/downloads`. It never deletes or overwrites files, and `POPULARR_MUSIC_READONLY=true` takes away write access to music entirely. See [File management](#file-management).

## How search works

For each song Popularr queries all enabled indexers, using the primary artist plus the title, and also the title without bracketed extras such as `(Merry Christmas To You)`. Each result is then scored:

- **Rejected** when:
  - the title or artist doesn't match;
  - it is an unwanted version (karaoke, live, instrumental, cover, remix, … unless the chart song itself is that version);
  - it is a large compilation or discography;
  - it is too big (configurable);
  - a torrent has no seeders;
  - *Audio only* is on and it looks like a video: category 3020 (Audio/Video), 2000–2999 (Movies) or 5000–5999 (TV); a name with `mkv`, `mp4`, `avi`, `m2ts`, `webm`, `x264`/`x265`, `h.264`/`h.265`, `hevc`, `xvid`, `480p`–`2160p`, `WEB-DL`, `WEBRip`, `BluRay`, `BDRip`, `HDTV`, `DVDRip`, `MVID` or `music video` (even next to `FLAC`); or `Official Video`/`Lyric Video`/`Video Clip` without an audio format such as MP3 or FLAC. Words in the song's own artist or title ("Video Games", "Video Killed the Radio Star") never count, and plain `WEB`, `video`, `DVD` or a year are fine.
- **Scored** on:
  - title and artist match quality;
  - single vs. album;
  - the preferred format (FLAC or MP3);
  - size, seeders and age.

Automatic search only grabs a release whose score reaches the configured minimum. The same song is never grabbed twice while a grab is pending. A song can be grabbed again after *N* days (configurable) if it never shows up in the library. Usenet releases go to SABnzbd and torrents go to qBittorrent, by priority.

Interactive search still shows rejected video releases with the reason, and you can grab one anyway. Indexer categories are sent exactly as configured; the default `3000,3010,3040` keeps the parent Audio category because many indexers tag music only with 3000, and video results in it are rejected by the rules above. A release can only be judged by its name and category, so a video with a neutral name (for example `Artist - Title`) can still be downloaded. If a finished download contains only video files, it is not imported, Activity says *Video only*, the files are left alone, and automatic search will not pick that release again for the song (it keeps looking for another one).

## Adding a chart provider

Implement `ChartProvider` (`server/src/charts/types.ts`):

```ts
export interface ChartProvider {
  id: string; name: string; description: string;
  allowCustomKey: boolean;
  listCharts(): Promise<ChartDefinition[]>;          // catalog shown on "Add New Chart"
  fetchChart(key: string): Promise<ChartData>;      // { name, chartDate, entries: [{ rank, artist, title, imageUrl? }] }
}
```

Then register it in `server/src/charts/registry.ts`. Snapshots, fallen-off tracking, matching and searching work automatically.

## Development

Requirements: Node.js 22+.

```bash
npm install
npm run dev:server        # API on http://localhost:8787 (data in ./server/data)
npm run dev:web           # UI on http://localhost:5173 (proxies /api)
npm run typecheck
npm test                  # server unit + end-to-end tests (mock services), web unit tests
npm run build             # web/dist + server/dist; then `npm start`
```

Project layout:

```
server/  Express 5 + TypeScript + better-sqlite3
  src/charts/        chart providers (Billboard, Apple Music), snapshots and history
  src/library/       read-only folder scanner + match index (folder + Plex)
  src/files/         naming, imports, organize; fileops.ts is the only module that writes files
  src/schedule.ts    schedule maths (container TZ, DST)
  src/integrations/  Newznab/Torznab, SABnzbd, qBittorrent, Plex
  src/search/        release scoring
  test/              unit tests, mock services, end-to-end test
web/     React 19 + TypeScript + Vite
```

The integration tests run against **local mock servers** (`server/test/mocks.ts`) that imitate the Newznab/Torznab, SABnzbd, qBittorrent and Plex APIs. You can start them on their own with `MOCK_PORT=9999 npx tsx server/test/mocks.ts`.

## Continuous integration

The GitHub Actions workflow (`.github/workflows/ci.yml`) runs typecheck, tests and the production build, then builds the Docker image. It does not push the image or start a container.

## Notes

- Billboard has no official API, so Popularr reads the public chart pages. If Billboard changes its markup, parsing can break. A refresh that returns far fewer songs than before is refused rather than marking half the chart as "fell off".
- Artwork is loaded directly from the chart provider's CDN.

## License

No license file is included yet. The repository owner still has to choose one (MIT is a common choice for a project like this). Until a license is added, default copyright applies.
