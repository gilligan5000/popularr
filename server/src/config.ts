import path from 'node:path';

function bool(v: string | undefined, def = false): boolean {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  /** Library folders (read-only). Can be extended from the Settings UI. */
  libraryPaths: string[];
  /** Disable built-in authentication (only when protected by a reverse proxy / SSO). */
  authDisabled: boolean;
  /** Mark session cookie as Secure (enable when served over HTTPS). */
  secureCookies: boolean;
  webDir: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.POPULARR_DATA_DIR ?? './data'),
    libraryPaths: (env.POPULARR_LIBRARY_PATHS ?? '')
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean),
    authDisabled: bool(env.POPULARR_AUTH_DISABLED),
    secureCookies: bool(env.POPULARR_SECURE_COOKIES),
    webDir: path.resolve(env.POPULARR_WEB_DIR ?? path.join(process.cwd(), '..', 'web', 'dist')),
    logLevel: (env.LOG_LEVEL as AppConfig['logLevel']) ?? 'info',
  };
}
