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

1. Mount your music with `:ro` (see the compose file), so the kernel refuses writes.
2. The scanner only uses `opendir`/`stat` and read-only file opens. A unit test (`server/test/readonly.test.ts`) fails the build if file-mutating `fs` calls appear in the library code. The end-to-end test hashes the library folder before and after a scan.
3. **Library → Library folders** shows whether each folder is readable and warns if a mount is writable.

The only place Popularr writes is its own `/config` directory (SQLite database).

## Quick start (docker compose)

```yaml
services:
  popularr:
    build: .                     # or an image you publish yourself
    container_name: popularr
    restart: unless-stopped
    user: "1000:1000"
    ports:
      - "8787:8787"
    environment:
      - TZ=America/New_York
      - POPULARR_LIBRARY_PATHS=/music
    volumes:
      - ./config:/config
      - /path/to/your/music:/music:ro
    read_only: true
    tmpfs: [/tmp]
    security_opt: [no-new-privileges:true]
    cap_drop: [ALL]
```

```bash
git clone https://github.com/gilligan5000/popularr.git
cd popularr
# edit docker-compose.yml: set the music path (keep :ro) and the user id
mkdir -p config && sudo chown 1000:1000 config
docker compose up -d --build
```

Open `http://<host>:8787`, then:

1. Create the admin account (first visit only).
2. Go to **Settings → Indexers** and add your Prowlarr/Jackett Newznab or Torznab feeds.
3. Go to **Settings → Download Clients** and add SABnzbd and/or qBittorrent.
4. Optional: go to **Settings → Connect** and add Plex.
5. Go to **Library** and click **Rescan Library**.
6. Go to **Charts → Add New Chart** and pick *Billboard Hot 100*.

### Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `POPULARR_DATA_DIR` | `/config` (image) | Database location |
| `POPULARR_LIBRARY_PATHS` | `/music` (image) | Library folders inside the container, separated by `,` or `;`. More can be added in Settings → General. |
| `POPULARR_ADMIN_USER` / `POPULARR_ADMIN_PASSWORD` | – | Create the admin account on first start, so the setup page is skipped. |
| `POPULARR_SECURE_COOKIES` | `false` | Set to `true` when served over HTTPS, so the session cookie is marked `Secure`. |
| `POPULARR_AUTH_DISABLED` | `false` | Turns off the built-in login. Only use this behind a reverse proxy that does its own authentication. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |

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

The GitHub Actions workflow is stored at `ci/ci.yml`. It runs typecheck, tests and build, then builds the Docker image. To enable it, move it into place with `mkdir -p .github/workflows && git mv ci/ci.yml .github/workflows/ci.yml`, then commit and push. The automated upload could not create files under `.github/workflows` because it lacked GitHub's `workflows` permission.

## Notes

- Billboard has no official API, so Popularr reads the public chart pages. If Billboard changes its markup, parsing can break. A refresh that returns far fewer songs than before is refused rather than marking half the chart as "fell off".
- Artwork is loaded directly from the chart provider's CDN.

## License

No license file is included yet. The repository owner still has to choose one (MIT is a common choice for a project like this). Until a license is added, default copyright applies.
