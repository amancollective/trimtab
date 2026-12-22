import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import * as sim from '../src/sim.js';
import { NOW } from './helpers.js';

async function start(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trimtab-'));
  const writes = [];
  const server = await createServer({ env: { TRIMTAB_PASSWORD: 'correct horse', TRIMTAB_PUBLIC_URL: 'https://trimtab.example', ...env }, dataDir: dir, log: () => {}, now: () => NOW, fetch: sim.platforms({ writes }) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, { method, redirect: 'manual', headers: { 'X-Trimtab': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = text; try { data = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, data, headers: res.headers };
  };
  return { server, call, writes, dir, stop: async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('sign-in, connecting Meta and Google, and checking an account', async () => {
  const s = await start();
  assert.equal((await s.call('GET', '/api/state')).status, 401);
  assert.equal((await s.call('POST', '/api/login', { password: 'nope' })).status, 401);
  assert.equal((await s.call('POST', '/api/login', { password: 'correct horse' })).status, 200);
  assert.equal((await s.call('POST', '/api/meta', { token: sim.DEMO_META_TOKEN }, { 'X-Trimtab': '' })).status, 403, 'changes only from the dashboard');
  assert.equal((await s.call('POST', '/api/meta', { token: sim.DEMO_META_TOKEN })).data.meta.connected.name, 'Northbeam Coffee (system user)');
  await s.call('POST', '/api/settings', { google: { clientId: 'abc.apps.googleusercontent.com', clientSecret: 'shh', developerToken: 'dev' } });
  const go = await s.call('GET', '/auth/google');
  const to = new URL(go.headers.get('location'));
  assert.equal(to.host, 'accounts.google.com');
  assert.equal(to.searchParams.get('scope'), 'https://www.googleapis.com/auth/adwords openid email');
  const back = await s.call('GET', `/auth/google/callback?code=abc&state=${to.searchParams.get('state')}`);
  assert.equal(back.headers.get('location'), '/app/#/connections?google=connected');
  const acct = (await s.call('POST', '/api/accounts', { platform: 'meta', account: 'act_12345678901', name: 'Northbeam', rules: { target: 24, cap: 520, mode: 'ask' } })).data.account;
  const chk = await s.call('POST', `/api/accounts/${acct}/check`, {});
  assert.equal(chk.status, 200);
  assert.match(chk.data.message, /waiting for you/);
  assert.equal(s.writes.length, 0, 'in ask mode nothing changes by itself');
  const w = chk.data.changes.find((c) => /Move \$42/.test(c.title));
  const ok = await s.call('POST', `/api/changes/${w.id}/approve`, {});
  assert.match(ok.data.message, /you can undo it/);
  assert.equal(s.writes.length, 2);
  s.server.store.flush();
  const saved = fs.readFileSync(path.join(s.dir, 'trimtab.json'), 'utf8');
  assert.equal(saved.includes(sim.DEMO_META_TOKEN) || saved.includes('shh'), false, 'tokens are kept sealed');
  assert.equal((await s.call('GET', '/health')).status, 200);
  assert.equal((await s.call('GET', '/app/../server.mjs')).status, 404);
  await s.stop();
});
