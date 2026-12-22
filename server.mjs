// Runs Trimtab.
//   /app/                   the dashboard: today's note, changes waiting for you, the change log, accounts
//   /auth/google            connects Google, for Google Ads
// Settings:
//   PORT, HOST              where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   TRIMTAB_PASSWORD        your dashboard password (needed when not on your own computer)
//   TRIMTAB_SECRET          seals tokens and passwords, and signs sign-ins. Keep it safe.
//   TRIMTAB_PUBLIC_URL      the https address of this server, for Google's sign-in and the daily note's link
//   TRIMTAB_DATA_DIR        where everything is kept (default ./data)
//   TRIMTAB_TRUST_PROXY     set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Trimtab, dashboard } from './src/core.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch } = {}) {
  const dir = dataDir ?? env.TRIMTAB_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.TRIMTAB_PASSWORD || '';
  const trustProxy = env.TRIMTAB_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const publicUrl = String(env.TRIMTAB_PUBLIC_URL || '').replace(/\/$/, '');
  const trimtab = await Trimtab.create({ store, secret: secret.toString('base64'), fetch: f, now, log: (level, text) => { if (level !== 'ok') log(text); }, publicUrl });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readRaw(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req, max = 200000) => { const t = (await readRaw(req, max)).toString('utf8'); try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); } };

  const redirectUri = () => `${publicUrl}/auth/google/callback`;
  const html = (res, status, body, extra = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", ...extra }); res.end(body); };
  const page = (title, inner, css) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title.replace(/</g, '&lt;')}</title><link rel="stylesheet" href="/docs.css"></head><body>${inner}</body></html>`;

  async function googleAuth(req, res, url) {
    if (!signedIn(req)) return html(res, 401, page('Sign in first', '<main class="card"><h1>Sign in to Trimtab first</h1><p>Open the dashboard, sign in, then connect Google again.</p></main>'));
    if (!publicUrl) return html(res, 409, page('Set TRIMTAB_PUBLIC_URL', '<main class="card"><h1>Set TRIMTAB_PUBLIC_URL first</h1><p>Google sends you back to this address after you sign in, so Trimtab needs to know it.</p></main>'));
    if (url.pathname === '/auth/google') {
      try { res.writeHead(302, { Location: await trimtab.googleStart(redirectUri()) }); return res.end(); } catch (e) { res.writeHead(302, { Location: `/app/#/connections?error=${encodeURIComponent(e.message)}` }); return res.end(); }
    }
    const q = url.searchParams;
    let msg = 'connected';
    try {
      if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'You didn\'t allow access, so Google isn\'t connected.' : `Google said: ${q.get('error')}`);
      await trimtab.googleFinish({ code: q.get('code') ?? '', state: q.get('state') ?? '', redirectUri: redirectUri() });
    } catch (e) { msg = e.message; }
    res.writeHead(302, { Location: msg === 'connected' ? '/app/#/connections?google=connected' : `/app/#/connections?error=${encodeURIComponent(msg)}` });
    return res.end();
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-trimtab'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set TRIMTAB_PASSWORD to sign in from another device.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-trimtab'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' ? {} : await readJson(req);
    const r = await dashboard(trimtab, method, route, body);
    if (r) return send(res, r.status, { passwordSet: Boolean(password), ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let m;
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/auth/google' || url.pathname === '/auth/google/callback') return await googleAuth(req, res, url);
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, trimtab, password });
  const timer = setInterval(() => trimtab.tick().catch((e) => log(e)), 5 * 60e3);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Trimtab is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No TRIMTAB_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.TRIMTAB_PUBLIC_URL) console.log('  No TRIMTAB_PUBLIC_URL set, so Google can\'t be connected.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
