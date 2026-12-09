// Безопасные исходящие HTTP-запросы: нельзя достучаться до внутренней сети сервера (SSRF),
// в том числе через подмену DNS и редиректы.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export function isPrivateIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
    );
  }
  if (kind === 6) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    if (mapped) return isPrivateIp(mapped[1]);
    const first = parseInt(l.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  return true;
}

function friendlyNetError(e: any, host: string): Error {
  const code = e?.code as string | undefined;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error(`Не удалось найти сайт «${host}». Проверьте адрес в настройках ноды`);
  if (code === 'ECONNREFUSED') return new Error(`Сайт «${host}» отказал в соединении`);
  if (code === 'ECONNRESET') return new Error(`Соединение с «${host}» оборвалось`);
  if (code && /CERT|SSL|TLS/.test(code)) return new Error(`Проблема с сертификатом сайта «${host}»`);
  return e instanceof Error ? e : new Error(String(e));
}

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  allowPrivate?: boolean;
  maxRedirects?: number;
}
export interface FetchResult { status: number; headers: Record<string, string>; body: string }

export async function fetchSafe(rawUrl: string, opts: FetchOptions = {}): Promise<FetchResult> {
  const { method = 'GET', headers = {}, body, timeoutMs = 15000, maxBytes = 1_000_000, allowPrivate = false } = opts;
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error(`Некорректный адрес: ${rawUrl}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Разрешены только http и https');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && net.isIP(host) && isPrivateIp(host)) throw new Error('Запрещён доступ к внутренним адресам');

  const lookup = ((hostname: string, options: any, cb: any) => {
    dns.lookup(hostname, { all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!allowPrivate && addrs.some(a => isPrivateIp(a.address))) return cb(new Error('Запрещён доступ к внутренним адресам'));
      if (options && options.all) cb(null, addrs);
      else cb(null, addrs[0].address, addrs[0].family);
    });
  }) as any;

  const lib = url.protocol === 'https:' ? https : http;
  const res = await new Promise<FetchResult & { location?: string }>((resolve, reject) => {
    const req = lib.request(url, { method, headers, lookup, timeout: timeoutMs }, r => {
      const chunks: Buffer[] = [];
      let size = 0;
      r.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error('Ответ слишком большой (больше 1 МБ)')); return; }
        chunks.push(c);
      });
      r.on('end', () => {
        const h: Record<string, string> = {};
        for (const [k, v] of Object.entries(r.headers)) h[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
        resolve({ status: r.statusCode || 0, headers: h, body: Buffer.concat(chunks).toString('utf8'), location: h.location });
      });
      r.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Превышено время ожидания ответа')));
    req.on('error', e => reject(friendlyNetError(e, url.hostname)));
    if (body && method !== 'GET' && method !== 'HEAD') req.write(body);
    req.end();
  });

  if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
    const left = opts.maxRedirects ?? 3;
    if (left <= 0) throw new Error('Слишком много перенаправлений');
    const next = new URL(res.location, url).toString();
    const redirectToGet = res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST');
    return fetchSafe(next, { ...opts, method: redirectToGet ? 'GET' : method, body: redirectToGet ? undefined : body, maxRedirects: left - 1 });
  }
  return { status: res.status, headers: res.headers, body: res.body };
}
