// Trimtab: ad accounts, the daily check, changes that wait for your yes, changes it makes
// by itself inside your limits, undo, the daily note, and the dashboard's routes (shared by
// the server and the in-browser demo).
import { newSecret, sealer } from './crypto.js';
import { InputError } from './store.js';
import { propose, checkRules, totalBudget, totalAfter } from './rules.js';
import * as meta from './platforms/meta.js';
import * as googleads from './platforms/googleads.js';
import * as google from './google.js';
import { request } from './http.js';

export const PLATFORMS = { meta, google: googleads };
const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD', 'INR', 'JPY'];
const WAIT_HOURS = 36;
const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (v, cur = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: v % 1 === 0 ? 0 : 2 }).format(v);
const close = (a, b) => Math.abs(a - b) < 0.51;

export class Trimtab {
  constructor({ store, fetch: f = globalThis.fetch, now = () => Date.now(), log = () => {}, publicUrl = '' }) {
    Object.assign(this, { store, fetch: f, now, logger: log, publicUrl: publicUrl.replace(/\/$/, '') });
    this.busy = new Set();
  }
  static async create(opts) { const t = new Trimtab(opts); t.box = await sealer(opts.secret); return t; }
  get settings() { return this.store.settings; }
  log(level, account, text) { this.store.log(level, account, text); this.logger(level, text); }
  async secret(sealed) { return sealed ? (await this.box.open(sealed)).v : null; }
  today(tz = this.settings.schedule.tz) { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(this.now())); }

  /* ------------------------------------------------------------ settings and connections */
  async saveSettings(b) {
    const s = this.settings;
    if (b.schedule) {
      const hour = Number(b.schedule.hour);
      if (!(hour >= 0 && hour <= 23)) throw new InputError('Pick an hour from 0 to 23.');
      const tz = clean(b.schedule.tz, 60) || 'UTC';
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw new InputError(`"${tz}" isn't a time zone. Use one like America/Toronto.`); }
      s.schedule = { hour, tz };
    }
    if (b.notify) {
      const w = clean(b.notify.webhook, 500);
      if (w && !/^https:\/\/[^\s/]+\.[^\s/]+\//.test(w)) throw new InputError('Paste the https address of a Slack (or compatible) incoming webhook.');
      s.notify = { webhook: w ? await this.box.seal({ v: w }) : null };
    }
    if (b.google) {
      const g = b.google;
      s.google = { ...s.google, clientId: clean(g.clientId ?? s.google.clientId, 200), loginCustomerId: String(g.loginCustomerId ?? s.google.loginCustomerId ?? '').replace(/[^\d]/g, '').slice(0, 10) };
      if (g.clientSecret) s.google.clientSecret = await this.box.seal({ v: String(g.clientSecret).trim() });
      if (g.developerToken) s.google.developerToken = await this.box.seal({ v: String(g.developerToken).trim() });
    }
    this.store.save();
  }
  async googleConfig() { const g = this.settings.google; return { clientId: g.clientId, clientSecret: await this.secret(g.clientSecret) }; }
  async googleStart(redirectUri) {
    const state = newSecret(18);
    this.store.data.connections.googleState = { state, at: this.now() };
    this.store.save();
    return google.authorizeUrl(await this.googleConfig(), { state, redirectUri });
  }
  async googleFinish({ code, state, redirectUri }) {
    const st = this.store.data.connections.googleState;
    if (!st || st.state !== state || this.now() - st.at > 15 * 60e3) throw new InputError('That Google sign-in had run out or didn\'t start here. Try again.');
    delete this.store.data.connections.googleState;
    const t = await google.exchange(await this.googleConfig(), { code, redirectUri }, this.fetch, this.now());
    this.store.data.connections.google = { email: t.email, sealed: await this.box.seal(t), connectedAt: this.store.iso() };
    this.store.save();
    this.log('ok', null, `connected Google${t.email ? ` as ${t.email}` : ''}`);
  }
  async connectMeta(token) {
    token = String(token ?? '').trim();
    if (token.length < 20) throw new InputError('Paste a Meta access token. A system user\'s token lasts longest.');
    const me = await request(this.fetch, `https://graph.facebook.com/${meta.VERSION}/me?${new URLSearchParams({ fields: 'id,name', access_token: token })}`, { label: 'Meta', tries: 2 }).catch((e) => { throw new InputError(`Meta didn't accept that token: ${e.message.replace(/^.*?said: /, '')}`); });
    this.store.data.connections.meta = { name: me?.name ?? 'Meta', sealed: await this.box.seal({ token }), connectedAt: this.store.iso() };
    this.store.save();
    this.log('ok', null, `connected Meta as ${me?.name ?? 'a Meta user'}`);
  }
  disconnect(which) { if (!['google', 'meta'].includes(which)) throw new InputError('Disconnect what?'); delete this.store.data.connections[which]; this.store.save(); }

  async context() {
    const c = this.store.data.connections, s = this.settings;
    const ctx = { fetch: this.fetch, now: this.now };
    const dev = await this.secret(s.google.developerToken);
    if (c.google) {
      const secrets = await this.box.open(c.google.sealed);
      ctx.google = { token: google.tokens(await this.googleConfig(), secrets, { f: this.fetch, now: this.now, save: async (x) => { c.google.sealed = await this.box.seal(x); this.store.save(); } }), developerToken: dev, loginCustomerId: s.google.loginCustomerId };
    } else ctx.google = { developerToken: dev, token: async () => { throw new InputError('Connect Google first.', 409); } };
    if (c.meta) ctx.meta = { token: (await this.box.open(c.meta.sealed)).token };
    return ctx;
  }

  /* ------------------------------------------------------------ accounts */
  addAccount(b) {
    const platform = String(b.platform ?? '');
    if (!PLATFORMS[platform]) throw new InputError('Pick Meta ads or Google Ads.');
    let account;
    try { account = PLATFORMS[platform].cleanAccount(b.account); } catch (e) { throw new InputError(e.message); }
    if (this.store.accounts.some((a) => a.platform === platform && a.account === account)) throw new InputError('That ad account is here already.');
    const currency = String(b.currency ?? 'USD').toUpperCase();
    if (!CURRENCIES.includes(currency)) throw new InputError(`Pick the account's currency: ${CURRENCIES.join(', ')}.`);
    let rules;
    try { rules = checkRules(b.rules ?? {}); } catch (e) { throw new InputError(e.message); }
    const a = this.store.addAccount({ platform, account, currency, name: clean(b.name, 60) || account, rules });
    this.log('ok', a.id, `added ${a.name}`);
    return a;
  }
  updateAccount(id, b) {
    const a = this.store.account(id);
    if (b.name !== undefined) a.name = clean(b.name, 60) || a.account;
    if (b.rules) { try { a.rules = checkRules({ ...a.rules, ...b.rules }); } catch (e) { throw new InputError(e.message); } }
    if (b.paused !== undefined) { a.paused = Boolean(b.paused); this.log('ok', a.id, a.paused ? 'stopped making changes by itself; every change now waits for you' : 'can make small changes by itself again'); }
    this.store.save();
    return a;
  }
  removeAccount(id) { const a = this.store.account(id); this.store.removeAccount(id); this.log('ok', null, `removed ${a.name}`); }

  /* ------------------------------------------------------------ the daily check */
  async check(id, { by = 'you' } = {}) {
    const a = this.store.account(id);
    if (this.busy.has(id)) throw new InputError('Trimtab is checking this account already.', 409);
    this.busy.add(id);
    try {
      const ctx = await this.context();
      let seen;
      try { seen = await PLATFORMS[a.platform].read(a, ctx); } catch (e) {
        a.lastCheck = { at: this.store.iso(), date: this.today(), error: e.message };
        this.log('error', a.id, `couldn't read the account: ${e.message}`);
        this.store.save();
        return { error: e.message };
      }
      a.units = seen.units; a.ads = seen.ads;
      // Yesterday's unanswered changes are out of date now.
      for (const c of this.store.data.changes.filter((x) => x.account === a.id && x.status === 'waiting')) this.store.updateChange(c.id, { status: 'expired', note: 'A newer check replaced it.' });
      const { changes, notes } = propose(seen, a.rules, { currency: a.currency });
      if (seen.skipped?.length) notes.push({ kind: 'shared', text: `Left alone: ${seen.skipped.join(', ')}, which share a budget with other campaigns.` });
      const made = [];
      for (const ch of changes) {
        const auto = !ch.needsYes && !a.paused;
        const rec = this.store.addChange({ account: a.id, platform: a.platform, kind: ch.kind, title: ch.title, reason: ch.reason, detail: ch, adds: ch.adds, status: 'waiting', auto, by });
        if (auto) { try { await this.apply(rec.id, { auto: true }); } catch { /* recorded as failed, and logged */ } }
        made.push(this.store.change(rec.id));
      }
      a.lastCheck = { at: this.store.iso(), date: this.today(), error: null, total: totalBudget(seen.units) };
      const note = this.note(a, made, notes);
      this.store.save();
      this.log('ok', a.id, `checked: ${made.filter((c) => c.status === 'done').length} changes made, ${made.filter((c) => c.status === 'waiting').length} waiting for you`);
      await this.notify(note);
      return { changes: made, notes, note };
    } finally { this.busy.delete(id); }
  }

  /** The day's note: what changed, what waits for you, and what was fine. */
  note(a, made, notes) {
    const done = made.filter((c) => c.status === 'done'), waiting = made.filter((c) => c.status === 'waiting'), failed = made.filter((c) => c.status === 'failed');
    const head = !made.length ? 'No changes today.' : `${done.length ? `${done.length} change${done.length === 1 ? '' : 's'}` : 'No changes made'}${waiting.length ? `, ${waiting.length} waiting for you` : ''}.`;
    const lines = [...done.map((c) => `${c.detail.did ?? c.title}. ${c.reason}`), ...waiting.map((c) => `Waiting for you: ${c.title.replace(/^./, (x) => x.toLowerCase())}? ${c.reason}`), ...failed.map((c) => `Couldn't ${c.title.replace(/^./, (x) => x.toLowerCase())}: ${c.error}`), ...notes.map((n) => n.text)];
    return this.store.addNote({ account: a.id, date: this.today(), at: this.store.iso(), head, lines });
  }

  async notify(note) {
    const hook = await this.secret(this.settings.notify.webhook).catch(() => null);
    if (!hook) return;
    const a = this.store.account(note.account);
    const text = `*${a.name}*: ${note.head}\n${note.lines.map((l) => `• ${l}`).join('\n')}${this.publicUrl ? `\n${this.publicUrl}/app/` : ''}`;
    try { await request(this.fetch, hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), label: 'The webhook', tries: 2 }); } catch (e) { this.log('warn', a.id, `couldn't post the daily note: ${e.message}`); }
  }

  /* ------------------------------------------------------------ making changes */
  /** The writes a change needs: [{ thing, from, to }]. Reversed for an undo. */
  steps(c, reverse = false) {
    const d = c.detail;
    const s = d.kind === 'shift' ? [{ thing: d.from, from: d.from.budget, to: d.from.to }, { thing: d.to, from: d.to.budget, to: d.to.to }]
      : d.kind === 'budget' ? [{ thing: d.unit, from: d.unit.budget, to: d.unit.to }]
        : [{ thing: { ...d.ad, kind: 'ad' }, from: d.ad.from, to: d.ad.to }];
    // Lower budgets go first, so the total never goes over the cap halfway through.
    const out = reverse ? s.map((x) => ({ thing: x.thing, from: x.to, to: x.from })) : s;
    return out.sort((x, y) => (typeof x.to === 'number' ? x.to - x.from : 0) - (typeof y.to === 'number' ? y.to - y.from : 0));
  }

  async apply(id, { auto = false, reverse = false } = {}) {
    const c = this.store.change(id);
    const a = this.store.account(c.account);
    const P = PLATFORMS[a.platform];
    const ctx = await this.context();
    const steps = this.steps(c, reverse);
    const m = (v) => money(v, a.currency);
    const fail = (why) => { this.store.updateChange(id, reverse ? { undoError: why } : { status: 'failed', error: why }); this.log('error', a.id, `couldn't ${reverse ? 'undo' : 'make'} "${c.title}": ${why}`); throw new InputError(why, 409); };
    // Look again: if someone changed it since the check, don't overwrite their change.
    for (const st of steps) {
      let now;
      try { now = await P.current(a, st.thing, ctx); } catch (e) { return fail(e.message); }
      const same = typeof st.from === 'number' ? close(now, st.from) : now === st.from;
      if (!same) return fail(`"${st.thing.name}" was changed since Trimtab looked (it's ${typeof now === 'number' ? m(now) : now.toLowerCase()} now), so Trimtab left it alone.`);
    }
    // Never past the cap, whoever asked.
    const units = (a.units ?? []).map((u) => ({ ...u }));
    if (c.detail.kind !== 'pause') {
      const before = totalBudget(units);
      let total = before;
      for (const st of steps) { const u = units.find((x) => x.key === st.thing.key); if (u) { total += st.to - u.budget; u.budget = st.to; } }
      if (total > a.rules.cap + 0.01 && total > before + 0.01) return fail(`It would take your daily budgets to ${m(total)}, past your ${m(a.rules.cap)} cap.`);
    }
    const done = [];
    for (const st of steps) {
      try { await P.write(a, st.thing, st.to, ctx); done.push(st); } catch (e) {
        for (const back of done.reverse()) { try { await P.write(a, back.thing, back.from, ctx); } catch { this.log('error', a.id, `couldn't put "${back.thing.name}" back to ${typeof back.from === 'number' ? m(back.from) : back.from}; check it in the ad account`); } }
        return fail(e.message);
      }
    }
    for (const st of steps) { const u = (a.units ?? []).find((x) => x.key === st.thing.key); if (u && typeof st.to === 'number') u.budget = st.to; const ad = (a.ads ?? []).find((x) => x.id === st.thing.id && st.thing.kind === 'ad'); if (ad) ad.status = st.to; }
    this.store.save();
    if (reverse) { this.log('ok', a.id, `undid "${c.title}"`); return this.store.updateChange(id, { status: 'undone', undoneAt: this.store.iso(), undoError: null }); }
    this.log('ok', a.id, `${auto ? 'made' : 'made, with your yes,'} "${c.title}"`);
    return this.store.updateChange(id, { status: 'done', doneAt: this.store.iso(), auto });
  }

  async approve(id) {
    const c = this.store.change(id);
    if (c.status !== 'waiting') throw new InputError(c.status === 'expired' ? 'That suggestion is out of date: a newer check replaced it.' : 'That change isn\'t waiting for you.', 409);
    if (this.now() - Date.parse(c.at) > WAIT_HOURS * 3600e3) { this.store.updateChange(id, { status: 'expired', note: 'It waited too long.' }); throw new InputError('That suggestion is more than a day old, so Trimtab won\'t make it. It\'ll look again at the next check.', 409); }
    return this.apply(id);
  }
  decline(id) {
    const c = this.store.change(id);
    if (c.status !== 'waiting') throw new InputError('That change isn\'t waiting for you.', 409);
    this.log('ok', c.account, `you declined "${c.title}"`);
    return this.store.updateChange(id, { status: 'declined', declinedAt: this.store.iso() });
  }
  async undo(id) {
    const c = this.store.change(id);
    if (c.status !== 'done') throw new InputError('Only changes Trimtab made can be undone.', 409);
    return this.apply(id, { reverse: true });
  }

  /** Runs the schedule: once a day, at the hour set, checks every account. */
  async tick() {
    const s = this.settings.schedule;
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: s.tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(this.now())));
    const today = this.today();
    let checked = 0;
    if (hour < s.hour) return { checked };
    for (const a of this.store.accounts) {
      if (a.lastCheck?.date === today) continue;
      try { await this.check(a.id, { by: 'schedule' }); checked++; } catch (e) { this.log('error', a.id, e.message); }
    }
    return { checked };
  }

  /* ------------------------------------------------------------ the dashboard */
  state() {
    const s = this.settings, c = this.store.data.connections;
    return {
      schedule: s.schedule, webhookSet: Boolean(s.notify.webhook), publicUrl: this.publicUrl || null, today: this.today(),
      google: { clientId: s.google.clientId, clientSecretSet: Boolean(s.google.clientSecret), developerTokenSet: Boolean(s.google.developerToken), loginCustomerId: s.google.loginCustomerId, connected: c.google ? { email: c.google.email, at: c.google.connectedAt } : null },
      meta: { connected: c.meta ? { name: c.meta.name, at: c.meta.connectedAt } : null },
      accounts: this.store.accounts.map((a) => ({ id: a.id, platform: a.platform, account: a.account, name: a.name, currency: a.currency, rules: a.rules, paused: a.paused, lastCheck: a.lastCheck, units: a.units ?? [], ads: a.ads ?? [], total: totalBudget(a.units ?? []) })),
      changes: this.store.data.changes.slice(0, 300).map((x) => ({ id: x.id, account: x.account, at: x.at, kind: x.kind, title: x.title, reason: x.reason, status: x.status, auto: x.auto, adds: x.adds, error: x.error ?? null, undoError: x.undoError ?? null, note: x.note ?? null, doneAt: x.doneAt ?? null, undoneAt: x.undoneAt ?? null })),
      notes: this.store.data.notes.slice(0, 60),
      logs: this.store.data.logs.slice(0, 200),
    };
  }
}

/** The dashboard's routes. Returns { status, data } or null. */
export async function dashboard(t, method, path, body = {}) {
  let m;
  const ok = (data, status = 200) => ({ status, data });
  const st = (extra = {}) => ok({ ...t.state(), ...extra });
  try {
    if (path === '/api/state' && method === 'GET') return st();
    if (path === '/api/settings' && method === 'POST') { await t.saveSettings(body); return st({ message: 'Saved.' }); }
    if (path === '/api/meta' && method === 'POST') { await t.connectMeta(body.token); return st({ message: 'Meta is connected.' }); }
    if ((m = path.match(/^\/api\/connections\/(google|meta)$/)) && method === 'DELETE') { t.disconnect(m[1]); return st({ message: 'Disconnected.' }); }
    if (path === '/api/accounts' && method === 'POST') { const a = t.addAccount(body); return st({ account: a.id, message: `Added ${a.name}. Check it to see what Trimtab would change.` }); }
    if ((m = path.match(/^\/api\/accounts\/(ac_[a-z0-9]+)$/))) {
      if (method === 'POST') { t.updateAccount(m[1], body); return st({ message: 'Saved.' }); }
      if (method === 'DELETE') { t.removeAccount(m[1]); return st({ message: 'Removed. Trimtab no longer looks at it.' }); }
    }
    if ((m = path.match(/^\/api\/accounts\/(ac_[a-z0-9]+)\/check$/)) && method === 'POST') {
      const r = await t.check(m[1]);
      if (r.error) return { status: 502, data: { ...t.state(), error: r.error } };
      return st({ message: r.note.head });
    }
    if ((m = path.match(/^\/api\/changes\/(ch_[a-z0-9]+)\/(approve|decline|undo)$/)) && method === 'POST') {
      if (m[2] === 'approve') { await t.approve(m[1]); return st({ message: 'Done. It\'s in the change log, and you can undo it.' }); }
      if (m[2] === 'decline') { t.decline(m[1]); return st({ message: 'Declined. Nothing changed.' }); }
      await t.undo(m[1]); return st({ message: 'Undone.' });
    }
    if (path === '/api/tick' && method === 'POST') { const r = await t.tick(); return st({ message: `Checked ${r.checked} accounts.` }); }
    return null;
  } catch (e) {
    if (e instanceof InputError || e.code === 'SETUP' || e.code === 'AUTH') return { status: e.status ?? 400, data: { error: e.message } };
    throw e;
  }
}
