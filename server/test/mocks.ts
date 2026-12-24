/**
 * Local mock servers emulating the parts of Newznab, Torznab, SABnzbd, qBittorrent and Plex APIs that
 * Popularr uses. Used by integration tests and by `npm run mocks` for manual UI testing.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const KEYS = { newznab: 'nzb-secret-key-123', torznab: 'tor-secret-key-456', sab: 'sab-secret-key-789', plex: 'plex-token-abc', qbitUser: 'admin', qbitPass: 'qbit-pass-xyz' };

export interface MockRelease { id: string; title: string; size: number; seeders?: number; categories?: number[] }

export const USENET: MockRelease[] = [
  { id: 'u1', title: 'Bobby_Helms-Jingle_Bell_Rock-SINGLE-WEB-FLAC-2016', size: 30_000_000 },
  { id: 'u2', title: 'Bobby Helms - Jingle Bell Rock (Karaoke Version) MP3', size: 8_000_000 },
  { id: 'u3', title: 'Bobby Helms - Jingle Bell Rock MP3 320', size: 9_000_000 },
  { id: 'u4', title: 'Various Artists - Christmas Hits Collection Jingle Bell Rock Bobby Helms', size: 900_000_000 },
];
/** Extra Newznab items tests can add (ids must start with "u"). Empty by default. */
export const EXTRA_USENET: MockRelease[] = [];
export const TORRENT: MockRelease[] = [
  { id: 't1', title: 'Brenda Lee - Rockin Around The Christmas Tree (Single) [FLAC]', size: 25_000_000, seeders: 40 },
  { id: 't2', title: 'Brenda Lee - Rockin Around The Christmas Tree [MP3 128kbps]', size: 3_000_000, seeders: 2 },
  { id: 't3', title: 'Bobby Helms - Jingle Bell Rock [MP3 320]', size: 9_000_000, seeders: 0 },
];

function words(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}

function rss(base: string, items: MockRelease[], torznab: boolean): string {
  const ns = torznab ? 'torznab' : 'newznab';
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:${ns}="http://${ns}.com/schemas/2015/feed"><channel><title>mock</title>
${items.map((r) => `<item><title>${r.title.replace(/&/g, '&amp;')}</title><guid>${r.id}</guid>
<link>${base}/dl/${r.id}?apikey=${torznab ? KEYS.torznab : KEYS.newznab}</link><pubDate>Mon, 21 Dec 2026 10:00:00 +0000</pubDate>
<enclosure url="${base}/dl/${r.id}?apikey=${torznab ? KEYS.torznab : KEYS.newznab}" length="${r.size}" type="${torznab ? 'application/x-bittorrent' : 'application/x-nzb'}"/>
${(r.categories ?? [3000]).map((c) => `<${ns}:attr name="category" value="${c}"/>`).join('')}<${ns}:attr name="size" value="${r.size}"/>
${torznab ? `<torznab:attr name="seeders" value="${r.seeders ?? 0}"/><torznab:attr name="peers" value="${(r.seeders ?? 0) + 3}"/>` : ''}
</item>`).join('\n')}
</channel></rss>`;
}

export interface MockState {
  url: string;
  calls: string[];
  sabAdded: Array<{ name: string; cat: string | null; body: string }>;
  qbitAdded: Array<{ body: string }>;
  /** Paths reported for completed downloads (set by tests to exercise importing). */
  paths: { sabStorage?: string; qbitContent: Record<string, string> };
  close: () => Promise<void>;
}

export async function startMocks(port = 0): Promise<MockState> {
  const state = { calls: [] as string[], sabAdded: [] as MockState['sabAdded'], qbitAdded: [] as MockState['qbitAdded'], paths: { qbitContent: {} } as MockState['paths'] };
  const sabQueue: string[] = [];
  const qbitTags: string[] = [];
  let base = '';
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    state.calls.push(`${req.method} ${u.pathname}`);
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const send = (code: number, data: string, type = 'text/plain') => {
        res.writeHead(code, { 'Content-Type': type });
        res.end(data);
      };
      const json = (data: unknown) => send(200, JSON.stringify(data), 'application/json');
      const p = u.pathname;

      // ---- Newznab / Torznab
      if (p === '/newznab/api' || p === '/torznab/api') {
        const torznab = p.startsWith('/torznab');
        if (u.searchParams.get('apikey') !== (torznab ? KEYS.torznab : KEYS.newznab)) {
          return send(200, '<?xml version="1.0"?><error code="100" description="Incorrect user credentials"/>', 'application/xml');
        }
        if (u.searchParams.get('t') === 'caps') {
          return send(200, `<?xml version="1.0"?><caps><server title="Mock ${torznab ? 'Torznab' : 'Newznab'}"/><searching><search available="yes"/></searching></caps>`, 'application/xml');
        }
        const q = words(u.searchParams.get('q') ?? '');
        const items = (torznab ? TORRENT : [...USENET, ...EXTRA_USENET]).filter((r) => q.every((w) => words(r.title).includes(w)));
        return send(200, rss(base, items, torznab), 'application/rss+xml');
      }
      if (p.startsWith('/dl/')) {
        const id = p.slice(4);
        if (id.startsWith('u')) return send(200, `<?xml version="1.0"?><nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file subject="${id}"/></nzb>`, 'application/x-nzb');
        if (id === 't2') { res.writeHead(302, { Location: 'magnet:?xt=urn:btih:abcdef' }); return res.end(); }
        return send(200, `d8:announce14:http://tracker4:infod4:name${id.length}:${id}ee`, 'application/x-bittorrent');
      }

      // ---- SABnzbd
      if (p === '/sab/api') {
        if (u.searchParams.get('mode') === 'version') return json({ version: '4.4.0' });
        if (u.searchParams.get('apikey') !== KEYS.sab) return json({ status: false, error: 'API Key Incorrect' });
        const mode = u.searchParams.get('mode');
        if (mode === 'addfile') {
          const id = `SABnzbd_nzo_${sabQueue.length + 1}`;
          sabQueue.push(id);
          state.sabAdded.push({ name: u.searchParams.get('nzbname') ?? '', cat: u.searchParams.get('cat'), body });
          return json({ status: true, nzo_ids: [id] });
        }
        if (mode === 'queue') return json({ queue: { slots: sabQueue.slice(1).map((id) => ({ nzo_id: id, percentage: '42', status: 'Downloading' })) } });
        if (mode === 'history') return json({ history: { slots: sabQueue.slice(0, 1).map((id) => ({ nzo_id: id, status: 'Completed', storage: state.paths.sabStorage })) } });
        return json({ status: false, error: 'unknown mode' });
      }

      // ---- qBittorrent
      if (p === '/qbit/api/v2/auth/login') {
        const params = new URLSearchParams(body);
        if (params.get('username') === KEYS.qbitUser && params.get('password') === KEYS.qbitPass) {
          res.writeHead(200, { 'Set-Cookie': 'SID=mock-session; HttpOnly; path=/' });
          return res.end('Ok.');
        }
        return send(200, 'Fails.');
      }
      if (p.startsWith('/qbit/api/v2/')) {
        if (!(req.headers.cookie ?? '').includes('SID=mock-session')) return send(403, 'Forbidden');
        if (p.endsWith('/app/version')) return send(200, 'v5.0.3');
        if (p.endsWith('/torrents/add')) {
          state.qbitAdded.push({ body });
          const tag = body.match(/popularr,(popularr-\d+)/)?.[1];
          if (tag) qbitTags.push(tag);
          return send(200, 'Ok.');
        }
        if (p.endsWith('/torrents/info')) {
          return json(qbitTags.map((t, i) => ({ tags: `popularr, ${t}`, progress: i === 0 ? 0.5 : 1, state: i === 0 ? 'downloading' : 'uploading', content_path: state.paths.qbitContent[t] })));
        }
      }

      // ---- Plex
      if (p.startsWith('/plex/')) {
        if (req.headers['x-plex-token'] !== KEYS.plex) return send(401, 'Unauthorized');
        if (p === '/plex/library/sections') {
          return json({ MediaContainer: { Directory: [{ key: '1', title: 'Music', type: 'artist' }, { key: '2', title: 'Movies', type: 'movie' }] } });
        }
        if (p === '/plex/library/sections/1/all') {
          return json({ MediaContainer: { totalSize: 2, Metadata: [
            { ratingKey: '101', title: 'Last Christmas', grandparentTitle: 'Wham!', parentTitle: 'Last Christmas' },
            { ratingKey: '102', title: 'Feliz Navidad', grandparentTitle: 'José Feliciano', parentTitle: 'Feliz Navidad' },
          ] } });
        }
      }
      send(404, 'not found');
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: base, ...state, close: () => new Promise((r) => server.close(() => r())) };
}

// `tsx test/mocks.ts` starts the mocks on a fixed port for manual testing.
if (process.argv[1] && process.argv[1].endsWith('mocks.ts')) {
  startMocks(Number(process.env.MOCK_PORT ?? 9999)).then((m) => console.log(`Mock servers on ${m.url}`));
}
