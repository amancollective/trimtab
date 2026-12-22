import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, NOW } from './helpers.js';
import { dashboard } from '../src/core.js';

const find = (t, re) => t.store.data.changes.find((c) => re.test(c.title));

test('the daily check makes small changes and asks about the rest', async () => {
  const { t, a, writes } = await demo();
  const shift = find(t, /Move \$42\/day from "Winter sale/);
  assert.equal(shift.status, 'done');
  assert.equal(shift.auto, true);
  assert.deepEqual(writes.slice(0, 2).map((w) => [w.id, w.daily_budget]), [['6001', '16800'], ['6002', '16200']], 'the lower budget goes first, in cents');
  assert.equal(find(t, /Pause the ad "UGC video 3"/).status, 'done');
  assert.equal(find(t, /Halve the daily budget of "Interests/).status, 'done');
  const raise = find(t, /Raise the daily budget of "Retargeting/);
  assert.equal(raise.status, 'waiting', 'adding spend waits for you');
  assert.equal(find(t, /Search · generic/).status, 'waiting', 'the Google account asks for everything');
  assert.equal(t.state().accounts.find((x) => x.id === a.meta.id).total, 470);
  assert.equal(writes.some((w) => w.id === '5004'), false, 'the awareness campaign is left alone');
  assert.equal(writes.some((w) => w.platform === 'google'), false);
});

test('approving, declining, undoing, and the cap', async () => {
  const { t, writes, world } = await demo();
  const raise = find(t, /Raise the daily budget of "Retargeting/);
  await t.approve(raise.id);
  assert.equal(t.store.change(raise.id).status, 'done');
  assert.equal(writes.at(-1).daily_budget, '11300');
  await assert.rejects(t.approve(raise.id), /isn't waiting/);
  const shift = find(t, /Move \$42\/day/);
  await t.undo(shift.id);
  assert.equal(t.store.change(shift.id).status, 'undone');
  assert.deepEqual(writes.slice(-2).map((w) => [w.id, w.daily_budget]), [['6002', '12000'], ['6001', '21000']]);
  const g = find(t, /Search · generic/);
  t.decline(g.id);
  assert.equal(t.store.change(g.id).status, 'declined');
  assert.equal(world.google[1234567890][1].budget, 100, 'nothing changed');
  // A change someone made in Ads Manager since the check isn't overwritten.
  const { t: t2, world: w2, writes: wr2 } = await demo();
  w2.meta.act_12345678901.adsets[2].budget = 15000;
  const r2 = find(t2, /Raise the daily budget of "Retargeting/);
  await assert.rejects(t2.approve(r2.id), /was changed since Trimtab looked \(it's \$150 now\)/);
  assert.equal(t2.store.change(r2.id).status, 'failed');
  assert.equal(wr2.filter((w) => w.id === '6003').length, 0);
  // Lower the cap, and the raise can't happen.
  const { t: t3 } = await demo();
  t3.updateAccount(t3.store.accounts[0].id, { rules: { cap: 475 } });
  await assert.rejects(t3.approve(find(t3, /Raise the daily budget/).id), /past your \$475 cap/);
});

test('Google Ads budgets, in micros', async () => {
  const { t, writes } = await demo();
  await t.approve(find(t, /Search · generic/).id);
  assert.deepEqual(writes.filter((w) => w.platform === 'google').map((w) => [w.budget.split('/').pop(), w.amountMicros]), [['8002', '80000000'], ['8003', '90000000']]);
});

test('a write that fails puts back what was already changed', async () => {
  let n = 0;
  const { plat, writes } = await demo({ empty: true });
  const flaky = async (url, o) => { if (o?.method === 'POST' && String(url).includes('graph.facebook.com/v25.0/6002')) { n++; return new Response(JSON.stringify({ error: { message: '(#200) Requires ads_management permission', code: 200 } }), { status: 400 }); } return plat(url, o); };
  const { t } = await demo({ fetch: flaky });
  const shift = find(t, /Move \$42\/day/);
  assert.equal(shift.status, 'failed');
  assert.match(shift.error, /can read this ad account but not change it/);
  assert.ok(n >= 1);
  assert.deepEqual(writes.filter((w) => w.id === '6001').map((w) => w.daily_budget), ['16800', '21000'], 'Winter sale went back to $210');
});

test('a paused account only suggests; yesterday\'s suggestions expire', async () => {
  const { t, a, clock, writes } = await demo();
  t.updateAccount(a.meta.id, { paused: true });
  const before = writes.length;
  clock.t = NOW + 86400e3;
  await t.check(a.meta.id);
  assert.equal(writes.length, before, 'no changes made by itself');
  const old = t.store.data.changes.filter((c) => c.account === a.meta.id && Date.parse(c.at) === NOW && c.status === 'expired');
  assert.ok(old.length >= 1, 'the old raise expired');
  const waiting = t.store.data.changes.filter((c) => c.account === a.meta.id && c.status === 'waiting');
  assert.ok(waiting.length >= 1);
  clock.t = NOW + 3 * 86400e3;
  await assert.rejects(t.approve(waiting[0].id), /more than a day old/);
});

test('the schedule checks once a day, and the note goes to the webhook', async () => {
  const { t, clock, posted } = await demo();
  await t.saveSettings({ notify: { webhook: 'https://hooks.example/T000/B000/xyz' } });
  clock.t = Date.parse('2026-12-17T11:00:00Z'); // 6 AM in Toronto
  assert.deepEqual(await t.tick(), { checked: 0 });
  clock.t = Date.parse('2026-12-17T12:10:00Z');
  assert.deepEqual(await t.tick(), { checked: 2 });
  assert.deepEqual(await t.tick(), { checked: 0 });
  assert.equal(posted.length, 2);
  assert.match(posted[0].text, /^\*Northbeam Coffee · Meta\*: /);
  assert.match(posted[0].text, /https:\/\/trimtab\.example\/app\//);
  assert.equal(JSON.stringify(t.state()).includes('hooks.example'), false, 'the webhook address stays sealed');
});

test('the dashboard\'s routes, and an account Trimtab can\'t read', async () => {
  const { t } = await demo();
  const add = await dashboard(t, 'POST', '/api/accounts', { platform: 'meta', account: 'act_99999999999', name: 'Old account' });
  assert.equal(add.status, 200);
  const chk = await dashboard(t, 'POST', `/api/accounts/${add.data.account}/check`, {});
  assert.equal(chk.status, 502);
  assert.match(chk.data.error, /can't use this ad account/);
  assert.equal((await dashboard(t, 'POST', '/api/accounts', { platform: 'google', account: '12' })).data.error, 'A Google Ads customer id has 10 digits, such as 123-456-7890.');
  const st = (await dashboard(t, 'GET', '/api/state')).data;
  assert.equal(st.accounts.length, 3);
  assert.equal(JSON.stringify(st).includes('demo-developer-token'), false);
  const w = st.changes.find((c) => c.status === 'waiting');
  assert.equal((await dashboard(t, 'POST', `/api/changes/${w.id}/decline`, {})).data.message, 'Declined. Nothing changed.');
});
