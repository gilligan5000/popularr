# Popularr

**Manage your local music library against live popular-track charts.**

Popularr works like the *arr apps you already know, but it is organised around **charts** instead of artists. Add the Billboard Hot 100 (or any other chart), and Popularr shows every song with its rank, artwork and status, so you can see right away what is already in your library and what is missing. Missing songs can be searched on your Usenet/torrent indexers and sent to SABnzbd or qBittorrent, one at a time or all at once.

![Popularr – Billboard Hot 100](docs/screenshot.png)

> The look and flow are inspired by [Lidarr](https://github.com/Lidarr/Lidarr). Popularr is an independent project with its own code and logo, and is not affiliated with Lidarr.

## Features

- **Chart sources, each managed on its own**
  - **Billboard**: the Hot 100 and 100+ song charts from the [top charts / genre pages](https://www.billboard.com/charts/genre/top-charts/), plus any chart slug you enter yourself.
  - **Apple Music Top Songs** for many countries.
  - A small provider interface (`server/src/charts/types.ts`) makes it easy to add more list sources.
- **Visual chart pages**
  - A card grid showing rank, artwork, artist, title, movement (▲ / ▼ / NEW), peak and weeks on chart.
  - **On Disk** songs are green. **Missing** songs get a red outline and muted artwork. Grabbed and downloading songs are blue/purple.
  - Songs that **fell off the chart** move to a grayed-out section at the bottom.
- **Chart history**: every refresh is stored as a snapshot, so "fell off" and "re-entered" are tracked correctly across refreshes. Charts refresh on a schedule (every 12 h by default, adjustable per chart).
- **Library matching** from two sources:
  - a **read-only folder scan** that reads audio tags (MP3, FLAC, M4A, OGG, Opus, …) and falls back to `Artist - Title` file names;
  - **Plex** music libraries (read-only, through the Plex API).
  - Matching is robust: it normalises `feat.`/`ft.`/`&`/`x`/`with`, accents, punctuation, `(Remastered 2019)`, `- Radio Edit` and similar. Live, karaoke, instrumental, remix and other versions are not treated as the original.
- **Search**
  - **Automatic search** grabs the best-scoring release.
  - **Interactive search** lists every result with its score and rejection reasons, and you pick one.
  - **Search all missing**, either for one chart or for all monitored charts. It is rate-limited (configurable delay between songs), skips songs that are already on disk, grabbed or downloading, shows live progress in the sidebar, and can be cancelled.
- **Integrations** (Settings, each with a *Test* button):
  - Indexers: **Newznab** (Usenet) and **Torznab** (torrents), for example through Prowlarr or Jackett.
  - Download clients: **SABnzbd** and **qBittorrent**.
  - Media server: **Plex** (read-only).
- **Activity**: tracks the downloads Popularr handed off, polling the clients for progress and completion.

## Read-only by design

Popularr **only reads** your music. It never writes, tags, moves, renames or deletes anything in your library folders, and it does **no post-processing or importing**. It only connects indexers to download clients. Point your download client's "completed" folder wherever you like (another tool can import from there). Songs show up as *On Disk* after the next library scan or Plex sync.

How this is enforced:

1. The compose file mounts your music read-only (`read_only: true`), so the kernel refuses writes. It never creates the folder on the host.
2. The scanner only uses `opendir`/`stat` and read-only file opens. A unit test (`server/test/readonly.test.ts`) fails the build if file-mutating `fs` calls appear in the library code. The end-to-end test hashes the library folder before and after a scan.
3. **Library → Library folders** shows whether each folder is readable and warns if a mount is writable.

The only place Popularr writes is its own `/config` directory (SQLite database).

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
| `POPULARR_MUSIC_PATH` | **yes** | – | **Full path on the host** to your music folder. It is mounted read-only at `/music`. The folder must already exist: it is never created. |
| `PORT` | no | `8787` | Host port for the web UI. Inside the container the app always listens on 8787. |
| `PUID` / `PGID` | no | `1000` / `1000` | User and group the app runs as. They must be able to **read** your music. |
| `TZ` | no | `UTC` | Time zone, for example `America/New_York` |
| `POPULARR_SECURE_COOKIES` | no | `false` | Set to `true` behind an HTTPS reverse proxy. |

The paths inside the container are fixed: music is at `/music` and the database at `/config`. A stack variable such as `POPULARR_LIBRARY_PATHS` is **ignored** by the compose file, so you can delete it. To add more music folders, mount them yourself and add their container paths under **Settings → General**.

The database lives in the named volume `popularr-config`. `/config` in the image is world-writable (mode 1777), so any `PUID`/`PGID` can create the database on a fresh volume. The tradeoff: other users *inside the container* could also write there, but the container runs only Popularr.

### Portainer (Git stack)

1. **Stacks → Add stack → Repository.** Use repository URL `https://github.com/gilligan5000/popularr`, reference `refs/heads/main` and compose path `docker-compose.yml`.
2. Under **Environment variables**, add `POPULARR_MUSIC_PATH` and optionally `PORT`, `PUID`, `PGID` and `TZ` (see the table above).
3. Deploy. Portainer builds the image from the repository.

`POPULARR_MUSIC_PATH` must be the **full host path** as the Docker host sees it. On TrueNAS SCALE, pools are normally mounted under `/mnt/<pool>`, so a dataset `YottaPool96TB/Media/Music` is `/mnt/YottaPool96TB/Media/Music`. If the path is missing, deploy fails with *"Set POPULARR_MUSIC_PATH …"*. If the path is wrong, it fails with a "bind source path does not exist" error instead of creating a folder.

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

## How search works

For each song Popularr queries all enabled indexers, using the primary artist plus the title, and also the title without bracketed extras such as `(Merry Christmas To You)`. Each result is then scored:

- **Rejected** when:
  - the title or artist doesn't match;
  - it is an unwanted version (karaoke, live, instrumental, cover, remix, … unless the chart song itself is that version);
  - it is a large compilation or discography;
  - it is too big (configurable);
  - a torrent has no seeders.
- **Scored** on:
  - title and artist match quality;
  - single vs. album;
  - the preferred format (FLAC or MP3);
  - size, seeders and age.

Automatic search only grabs a release whose score reaches the configured minimum. The same song is never grabbed twice while a grab is pending. A song can be grabbed again after *N* days (configurable) if it never shows up in the library. Usenet releases go to SABnzbd and torrents go to qBittorrent, by priority.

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
