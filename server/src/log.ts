/**
 * Small logger that redacts secrets (API keys, tokens, passwords) from every message.
 * Keeps an in-memory ring buffer so the System > Logs page can show recent entries.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogEntry {
  time: string;
  level: Level;
  message: string;
}

const SECRET_PARAM =
  /([?&](?:apikey|api_key|apiKey|token|X-Plex-Token|password|pass|passkey|key|r)=)[^&\s"']+/gi;
const SECRET_JSON = /("(?:apiKey|apikey|token|password|passkey|secret)"\s*:\s*")[^"]*(")/gi;
const extraSecrets = new Set<string>();

/** Register a concrete secret value so it is scrubbed even when it appears outside URLs. */
export function registerSecret(value: string | undefined | null): void {
  if (value && value.length >= 4) extraSecrets.add(value);
}

export function redact(input: string): string {
  let out = input.replace(SECRET_PARAM, '$1<redacted>').replace(SECRET_JSON, '$1<redacted>$2');
  for (const s of extraSecrets) {
    if (out.includes(s)) out = out.split(s).join('<redacted>');
  }
  return out;
}

const buffer: LogEntry[] = [];
let minLevel: Level = (process.env.LOG_LEVEL as Level) || 'info';

export function setLogLevel(level: Level): void {
  minLevel = level;
}

function fmt(arg: unknown): string {
  if (arg instanceof Error) return arg.stack ?? arg.message;
  if (typeof arg === 'string') return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

function write(level: Level, args: unknown[]): void {
  if (order[level] < order[minLevel]) return;
  const message = redact(args.map(fmt).join(' '));
  const entry = { time: new Date().toISOString(), level, message };
  buffer.push(entry);
  if (buffer.length > 1000) buffer.shift();
  const line = `${entry.time} [${level.toUpperCase()}] ${message}`;
  if (level === 'error' || level === 'warn') console.error(line);
  else if (process.env.NODE_ENV !== 'test') console.log(line);
}

export const log = {
  debug: (...a: unknown[]) => write('debug', a),
  info: (...a: unknown[]) => write('info', a),
  warn: (...a: unknown[]) => write('warn', a),
  error: (...a: unknown[]) => write('error', a),
  recent: (limit = 200): LogEntry[] => buffer.slice(-limit).reverse(),
};
