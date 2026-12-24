import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Popularr } from './core.js';
import { apiRouter, HttpStatusError } from './routes/api.js';
import { log } from './log.js';

export function createApp(core: Popularr) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    );
    next();
  });

  app.use('/api', express.json({ limit: '256kb' }), apiRouter(core));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Single-page frontend.
  const webDir = core.config.webDir;
  if (fs.existsSync(path.join(webDir, 'index.html'))) {
    app.use(express.static(webDir, { index: false, maxAge: '1h' }));
    // Missing files (anything with an extension, e.g. /favicon.ico) get a real 404 instead of the HTML page,
    // which browsers would otherwise show as a broken image.
    app.get(/.*/, (req, res) => {
      if (/\.[a-z0-9]{2,5}$/i.test(req.path)) return res.status(404).type('text').send('Not found');
      res.sendFile(path.join(webDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => res.type('text').send('Popularr API is running. Frontend build not found.'));
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error & { status?: number; type?: string }, req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpStatusError ? err.status : err.type === 'entity.parse.failed' ? 400 : err.status && err.status < 500 ? err.status : 400;
    if (status >= 500) log.error(err);
    else if ((err as NodeJS.ErrnoException).code === 'EACCES') log.warn(`Cannot read ${req.path}: ${err.message}`);
    else log.debug(`${req.method} ${req.path}: ${err.message}`);
    res.status(status).json({ error: err.message });
  });
  return app;
}
