import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Popularr } from './core.js';
import { createApp } from './app.js';
import { startScheduler } from './scheduler.js';
import { seedAdminFromEnv } from './auth.js';
import { getApiKey } from './settings.js';
import { log, setLogLevel } from './log.js';
import { VERSION } from './version.js';

const config = loadConfig();
setLogLevel(config.logLevel);
const db = openDb(path.join(config.dataDir, 'popularr.db'));
seedAdminFromEnv(db);
getApiKey(db);
const core = new Popularr(db, config);
const app = createApp(core);
const stop = startScheduler(core);

const server = app.listen(config.port, config.host, () => {
  log.info(`Popularr ${VERSION} listening on http://${config.host}:${config.port}`);
  log.info(`Library folders: ${core.libraryRoots().join(', ') || '(none configured)'}${config.musicReadOnly ? ' (read-only mode)' : ''}`);
  if (config.authDisabled) log.warn('Authentication is DISABLED (POPULARR_AUTH_DISABLED=true). Only do this behind an authenticating proxy.');
});

function shutdown() {
  log.info('Shutting down');
  stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
