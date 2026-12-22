// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods["crypto"] = (function () {
// Random ids, hashes, and sealing the Meta access tokens, with WebCrypto, so the same
// code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (Google, Meta and mail passwords) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`trimtab-tokens:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This token is in a format Trimtab doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Trimtab couldn\'t open a saved token. Was TRIMTAB_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, sealer };
})();
mods["http"] = (function () {
// JSON over HTTP for the ad and analytics platforms: waits and tries again when a platform
// says to slow down, and turns errors into plain words.

class SourceError extends Error {
  constructor(message, { status = 502, code = 'SOURCE', retryable = false } = {}) { super(message); this.status = status; this.code = code; this.retryable = retryable; }
}

async function request(f, url, { method = 'GET', headers = {}, body, label = 'The platform', tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), explain = () => '' } = {}) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await f(url, { method, headers, body }); } catch (e) {
      if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
      throw new SourceError(`Couldn't reach ${label}: ${e.message}`, { code: 'NETWORK', retryable: true });
    }
    if ((res.status === 429 || res.status === 503) && i < tries - 1) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) || 2 ** i * 2, 60) * 1000);
      continue;
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return data;
    const err = Array.isArray(data) ? data[0]?.error : data?.error;
    const msg = (typeof err === 'string' ? err : err?.message) ?? data?.error_description ?? '';
    const own = explain(res.status, data, msg);
    if (own) throw new SourceError(own, { status: res.status === 401 ? 401 : 502, code: res.status === 401 ? 'AUTH' : 'SOURCE' });
    if (res.status === 401) throw new SourceError(`${label} didn't accept the sign-in. Connect it again under Connections.`, { status: 401, code: 'AUTH' });
    throw new SourceError(`${label} said: ${res.status}${msg ? ` ${msg}` : ''}`, { retryable: res.status >= 500 });
  }
}

return { SourceError, request };
})();
mods["store"] = (function () {
// Ad accounts, changes, daily notes and logs, kept in one JSON file (or in memory, for the demo).
const { newId } = mods["crypto"];

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX = { logs: 500, changes: 3000, notes: 400 };

const DEFAULT_SETTINGS = {
  schedule: { hour: 7, tz: 'UTC' },
  notify: { webhook: null },
  google: { clientId: '', clientSecret: null, developerToken: null, loginCustomerId: '' },
};

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), connections: {}, accounts: [], changes: [], notes: [], logs: [], ...(saved ?? {}) };
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) this.data.settings[k] = { ...v, ...(this.data.settings[k] ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso() { return new Date(this.now()).toISOString(); }
  get settings() { return this.data.settings; }

  get accounts() { return this.data.accounts; }
  account(id) { const a = this.data.accounts.find((x) => x.id === id); if (!a) throw new InputError('That ad account isn\'t here any more.', 404); return a; }
  addAccount(a) { const acct = { id: newId('ac_'), createdAt: this.iso(), paused: false, lastCheck: null, ...a }; this.data.accounts.push(acct); this.save(); return acct; }
  removeAccount(id) { this.account(id); this.data.accounts = this.data.accounts.filter((x) => x.id !== id); this.data.changes = this.data.changes.filter((c) => c.account !== id); this.data.notes = this.data.notes.filter((n) => n.account !== id); this.save(); }

  change(id) { const c = this.data.changes.find((x) => x.id === id); if (!c) throw new InputError('That change isn\'t here any more.', 404); return c; }
  addChange(c) { const ch = { id: newId('ch_'), at: this.iso(), ...c }; this.data.changes.unshift(ch); if (this.data.changes.length > MAX.changes) this.data.changes.length = MAX.changes; this.save(); return ch; }
  updateChange(id, patch) { Object.assign(this.change(id), patch); this.save(); return this.change(id); }

  addNote(n) { this.data.notes = [n, ...this.data.notes.filter((x) => !(x.account === n.account && x.date === n.date))]; if (this.data.notes.length > MAX.notes) this.data.notes.length = MAX.notes; this.save(); return n; }

  log(level, account, text) {
    this.data.logs.unshift({ at: this.iso(), level, account, text: String(text).slice(0, 500) });
    if (this.data.logs.length > MAX.logs) this.data.logs.length = MAX.logs;
    this.save();
  }
}

/** Keeps the store in trimtab.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'trimtab.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, DEFAULT_SETTINGS, Store, fileStore };
})();
mods["rules"] = (function () {
// The daily check: what Trimtab would change in an ad account, and why. Plain rules, not a
// black box, so every change comes with a reason you can read and argue with.
//
// A "unit" is whatever holds a daily budget: a Meta ad set (or a campaign, when the campaign
// holds the budget) or a Google Ads campaign. Numbers are for the last 7 days.

const DEFAULTS = {
  target: 25,          // the cost per result you want
  cap: 300,            // the most all daily budgets may add up to
  askOver: 50,         // changes bigger than this, per day, wait for your yes
  mode: 'ask',         // 'ask': every change waits for you. 'auto': small ones happen by themselves
  autoPause: false,    // in 'auto', pause tired ads without asking
  result: 'purchase',  // what a result is: purchase or lead
};

const money = (v, cur = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: v % 1 === 0 ? 0 : 2 }).format(v);
const pct = (a, b) => Math.round(Math.abs(1 - a / b) * 100);
const cpr = (u) => (u.results7 > 0 ? u.spend7 / u.results7 : null);
const round = (v) => Math.max(1, Math.round(v));

/** Checks an account's settings, filling in defaults. */
function checkRules(r = {}) {
  const out = { ...DEFAULTS, ...r };
  for (const k of ['target', 'cap', 'askOver']) {
    out[k] = Number(out[k]);
    if (!(out[k] > 0)) throw new Error({ target: 'Set a target cost per result above 0.', cap: 'Set a daily spend cap above 0.', askOver: 'Set the size of change that needs your yes, above 0.' }[k]);
  }
  if (!['ask', 'auto'].includes(out.mode)) throw new Error('Pick whether Trimtab asks for every change, or makes small ones itself.');
  if (!['purchase', 'lead'].includes(out.result)) throw new Error('Pick purchases or leads.');
  out.autoPause = Boolean(out.autoPause);
  return out;
}

/** The total of the daily budgets of active units. */
const totalBudget = (units) => units.filter((u) => u.status === 'ACTIVE').reduce((s, u) => s + u.budget, 0);

/**
 * Works out the day's changes. Returns { changes, notes }: changes are proposals with a
 * reason; notes are things worth saying that change nothing.
 */
function propose({ units, ads = [] }, rules, { currency = 'USD' } = {}) {
  const R = checkRules(rules);
  const word = R.result === 'lead' ? 'lead' : 'purchase';
  const m = (v) => money(v, currency);
  const active = units.filter((u) => u.status === 'ACTIVE' && u.budget > 0);
    // Awareness and video campaigns aren't meant to bring purchases, so they aren't judged on them.
  const judged = active.filter((u) => !u.notForResults && (u.spend7 >= R.target * 2 || u.results7 >= 3));
  const changes = [], notes = [];
  for (const u of active.filter((x) => x.notForResults)) notes.push({ kind: 'skip', text: `"${u.name}" is for reach or views, so Trimtab doesn't judge it on ${R.result === 'lead' ? 'leads' : 'purchases'}.` });
  const used = new Set();
  let total = totalBudget(units);

  if (total > R.cap) notes.push({ kind: 'over_cap', text: `Your daily budgets add up to ${m(total)}, over your ${m(R.cap)} cap. Trimtab won't add spend until they're under it.` });

  // 1. Move budget from what costs too much to what's cheap and held back by its budget.
  // The one wasting most (spend beyond what its results are worth at your target) goes first.
  const waste = (u) => u.spend7 - u.results7 * R.target;
  const losers = judged.filter((u) => (cpr(u) === null ? u.spend7 >= R.target * 2 : cpr(u) > R.target * 1.25)).sort((a, b) => waste(b) - waste(a));
  const winners = judged.filter((u) => u.results7 >= 3 && cpr(u) <= R.target * 0.85 && u.limitedDays >= 2).sort((a, b) => cpr(a) - cpr(b));
  for (const lo of losers) {
    const wi = winners.find((w) => !used.has(w.key) && w.key !== lo.key);
    // One budget move a day: big swings make results harder to read.
    if (!wi || changes.length >= 1) break;
    const amount = round(Math.min(lo.budget * 0.2, wi.budget * 0.5));
    if (lo.budget - amount < 1) continue;
    used.add(lo.key); used.add(wi.key);
    const why = cpr(lo) === null ? `"${lo.name}" spent ${m(lo.spend7)} in 7 days with no ${word}s` : `Cost per ${word} is ${pct(cpr(wi), cpr(lo))}% lower there over 7 days (${m(cpr(wi))} against ${m(cpr(lo))})`;
    changes.push({ kind: 'shift', from: { ...ref(lo), budget: lo.budget, to: lo.budget - amount }, to: { ...ref(wi), budget: wi.budget, to: wi.budget + amount }, amount, adds: 0,
      title: `Move ${m(amount)}/day from "${lo.name}" to "${wi.name}"`, reason: `${why}, and "${wi.name}" spent its whole budget on ${wi.limitedDays} of the last 3 days.` });
  }

  // 2. Raise the budget of something cheap that keeps running out, if the cap allows.
  for (const u of judged.filter((x) => !used.has(x.key) && x.limitedDays >= 3 && x.results7 >= 3 && cpr(x) <= R.target)) {
    const amount = round(u.budget * 0.25);
    if (total + amount > R.cap) { notes.push({ kind: 'cap', text: `"${u.name}" keeps spending its whole budget at ${m(cpr(u))} per ${word}, but raising it would go past your ${m(R.cap)} cap.` }); continue; }
    used.add(u.key);
    total += amount;
    changes.push({ kind: 'budget', unit: { ...ref(u), budget: u.budget, to: u.budget + amount }, amount, adds: amount, title: `Raise the daily budget of "${u.name}" from ${m(u.budget)} to ${m(u.budget + amount)}`, reason: `It spent its whole budget 3 days running, at ${m(cpr(u))} per ${word}, under your ${m(R.target)} target.` });
  }

  // 3. Cut what's spending with nothing to show for it.
  for (const u of judged.filter((x) => !used.has(x.key) && x.results7 === 0 && x.spend7 >= R.target * 3)) {
    const to = round(u.budget / 2);
    if (to >= u.budget) continue;
    used.add(u.key);
    changes.push({ kind: 'budget', unit: { ...ref(u), budget: u.budget, to }, amount: u.budget - to, adds: to - u.budget, title: `Halve the daily budget of "${u.name}", to ${m(to)}`, reason: `It spent ${m(u.spend7)} in 7 days with no ${word}s.` });
  }

  // 4. Pause tired ads: seen too often, and clicked much less than before.
  const byUnit = new Map();
  for (const a of ads.filter((x) => x.status === 'ACTIVE')) { if (!byUnit.has(a.unit)) byUnit.set(a.unit, []); byUnit.get(a.unit).push(a); }
  for (const [unit, list] of byUnit) {
    const tired = list.filter((a) => a.frequency >= 4 && a.ctrBefore > 0 && a.ctr7 <= a.ctrBefore * 0.7);
    const owner = units.find((u) => u.key === unit);
    tired.slice(0, Math.max(0, list.length - 1)).forEach((a) => {
      changes.push({ kind: 'pause', ad: { platform: a.platform, id: a.id, name: a.name, unit, from: 'ACTIVE', to: 'PAUSED' }, amount: 0, adds: 0, title: `Pause the ad "${a.name}"`, reason: `People have seen it ${a.frequency.toFixed(1)} times on average, and clicks are down ${pct(a.ctr7, a.ctrBefore)}% from its earlier weeks.` });
    });
    if (tired.length && tired.length >= list.length / 2) notes.push({ kind: 'creative', text: `"${owner?.name ?? 'An ad set'}" needs fresh creative: ${tired.length} of its ${list.length} ads ${tired.length === 1 ? "is" : "are"} tired${tired.length === list.length ? ', and Trimtab keeps one running' : ''}.` });
  }

  // 5. Say what's fine, so you know it was checked.
  for (const u of judged.filter((x) => !used.has(x.key) && cpr(x) !== null && Math.abs(cpr(x) / R.target - 1) <= 0.15)) notes.push({ kind: 'ok', text: `No changes to "${u.name}": ${m(cpr(u))} per ${word}, on target.` });
  if (!judged.length) notes.push({ kind: 'thin', text: `Not enough results yet to judge. Trimtab waits for ${m(R.target * 2)} of spend or 3 ${word}s in a week.` });

  const past = { Move: 'Moved', Raise: 'Raised', Halve: 'Halved', Pause: 'Paused' };
  return { changes: changes.map((c) => ({ ...c, did: c.title.replace(/^(\w+)/, (w) => past[w] ?? w), needsYes: needsYes(c, R) })), notes };
}

const ref = (u) => ({ platform: u.platform, level: u.level, id: u.id, name: u.name, key: u.key, ...(u.budgetName ? { budgetName: u.budgetName } : {}) });

/** Whether a change waits for your yes. Anything that adds spend always does. */
function needsYes(c, R) {
  if (c.adds > 0) return true;
  if (R.mode !== 'auto') return true;
  if (c.kind === 'pause') return !R.autoPause;
  return c.amount > R.askOver;
}

/** The total daily budget after a change, given the units as they are now. */
function totalAfter(units, c) {
  const next = units.map((u) => ({ ...u }));
  const set = (k, v) => { const u = next.find((x) => x.key === k); if (u) u.budget = v; };
  if (c.kind === 'shift') { set(c.from.key, c.from.to); set(c.to.key, c.to.to); }
  if (c.kind === 'budget') set(c.unit.key, c.unit.to);
  return totalBudget(next);
}

return { DEFAULTS, cpr, checkRules, totalBudget, propose, needsYes, totalAfter };
})();
mods["platforms/meta"] = (function () {
// Meta ads, through the Marketing API: reads ad sets, campaigns and ads with the last few
// weeks of results, and makes the changes you approve (a daily budget, or pausing an ad).
// The token needs ads_read to read and ads_management to make changes.
const { request, SourceError } = mods["http"];

const VERSION = 'v25.0';
const label = 'Meta ads';
const RESULTS = { purchase: ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase'], lead: ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'] };
// Currencies Meta counts in whole units; the rest are in cents.
const WHOLE = ['JPY', 'KRW', 'CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'PYG', 'TWD', 'VND'];
const offset = (cur) => (WHOLE.includes(cur) ? 1 : 100);
// Campaign objectives that aren't about purchases or leads.
const REACH = ['OUTCOME_AWARENESS', 'OUTCOME_ENGAGEMENT', 'BRAND_AWARENESS', 'REACH', 'VIDEO_VIEWS', 'POST_ENGAGEMENT', 'PAGE_LIKES'];

function cleanAccount(id) {
  const d = String(id ?? '').replace(/^act_/i, '').replace(/[^\d]/g, '');
  if (d.length < 5) throw new Error('A Meta ad account id is a long number, such as act_1234567890. It\'s in Ads Manager, in the account menu.');
  return `act_${d}`;
}

const explain = (status, data) => {
  const e = data?.error;
  if (!e) return '';
  if (e.code === 190) return 'Meta didn\'t accept the access token. It may have run out; connect Meta again.';
  if (e.code === 200 || e.code === 10 || e.code === 294) return /ads_management/.test(e.message ?? '') && !/ads_read/.test(e.message ?? '') ? 'The Meta token can read this ad account but not change it. Give it the ads_management permission.' : 'The Meta token can\'t use this ad account. Give the system user access to it.';
  if (e.code === 17 || e.code === 80004) return 'Meta says the account has asked for too much in a short time. Trimtab will try again later.';
  if (e.code === 100 && e.error_subcode === 1885272) return 'Meta says that budget is below the smallest it allows.';
  return e.error_user_msg || '';
};

const pick = (list, wanted) => { for (const w of wanted) { const a = (list ?? []).find((x) => x.action_type === w); if (a) return Number(a.value) || 0; } return 0; };

async function all(f, url) {
  const out = [];
  for (let page = 0; url && page < 30; page++) { const d = await request(f, url, { label, explain }); out.push(...(d?.data ?? [])); url = d?.paging?.next ?? null; }
  return out;
}

const day = (t, n) => new Date(t - n * 86400e3).toISOString().slice(0, 10);

/** Reads the units (what holds a budget) and ads of an account, with their recent results. */
async function read(acct, ctx) {
  const token = ctx.meta?.token;
  if (!token) throw new SourceError('Connect Meta first.', { status: 409, code: 'SETUP' });
  const id = cleanAccount(acct.account);
  const base = `https://graph.facebook.com/${ctx.meta.version || VERSION}/${id}`;
  const q = (o) => new URLSearchParams({ ...o, access_token: token, limit: '200' });
  const off = offset(acct.currency);
  const wanted = RESULTS[acct.rules.result] ?? RESULTS.purchase;
  const now = ctx.now();
  const [sets, daily, adStatus, ads7, adsBefore] = await Promise.all([
    all(ctx.fetch, `${base}/adsets?${q({ fields: 'id,name,effective_status,daily_budget,campaign{id,name,daily_budget,effective_status,objective}' })}`),
    all(ctx.fetch, `${base}/insights?${q({ level: 'adset', fields: 'adset_id,campaign_id,spend,actions', time_range: JSON.stringify({ since: day(now, 7), until: day(now, 1) }), time_increment: '1' })}`),
    all(ctx.fetch, `${base}/ads?${q({ fields: 'id,name,adset_id,effective_status' })}`),
    all(ctx.fetch, `${base}/insights?${q({ level: 'ad', fields: 'ad_id,adset_id,campaign_id,frequency,ctr,impressions', time_range: JSON.stringify({ since: day(now, 7), until: day(now, 1) }) })}`),
    all(ctx.fetch, `${base}/insights?${q({ level: 'ad', fields: 'ad_id,ctr,impressions', time_range: JSON.stringify({ since: day(now, 28), until: day(now, 8) }) })}`),
  ]);
  const units = new Map();
  const unitOf = new Map(); // ad set id -> unit key
  for (const s of sets) {
    const cbo = !s.daily_budget && s.campaign?.daily_budget;
    const level = cbo ? 'campaign' : 'adset';
    const uid = cbo ? s.campaign.id : s.id;
    const key = `meta:${level}:${uid}`;
    unitOf.set(s.id, key);
    if (!units.has(key)) {
      const budget = Number(cbo ? s.campaign.daily_budget : s.daily_budget ?? 0) / off;
      const status = (cbo ? s.campaign.effective_status : s.effective_status) === 'ACTIVE' ? 'ACTIVE' : 'PAUSED';
      units.set(key, { platform: 'meta', account: acct.id, level, id: uid, key, name: cbo ? s.campaign.name : s.name, status, budget, spend7: 0, results7: 0, days: {}, limitedDays: 0, noBudget: !budget, notForResults: REACH.includes(s.campaign?.objective) });
    }
  }
  for (const r of daily) {
    const u = units.get(unitOf.get(r.adset_id));
    if (!u) continue;
    const spend = Number(r.spend ?? 0);
    u.spend7 += spend; u.results7 += pick(r.actions, wanted);
    u.days[r.date_start] = (u.days[r.date_start] ?? 0) + spend;
  }
  for (const u of units.values()) {
    u.limitedDays = [1, 2, 3].map((n) => u.days[day(now, n)] ?? 0).filter((s) => u.budget > 0 && s >= u.budget * 0.95).length;
    u.spend7 = Math.round(u.spend7 * 100) / 100;
    delete u.days;
  }
  const before = new Map(adsBefore.map((r) => [r.ad_id, Number(r.ctr ?? 0) / 100]));
  const stats = new Map(ads7.map((r) => [r.ad_id, r]));
  const ads = adStatus.map((a) => { const s = stats.get(a.id) ?? {}; return { platform: 'meta', id: a.id, name: a.name, unit: unitOf.get(a.adset_id), status: a.effective_status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED', frequency: Number(s.frequency ?? 0), ctr7: Number(s.ctr ?? 0) / 100, ctrBefore: before.get(a.id) ?? 0, impressions7: Number(s.impressions ?? 0) }; }).filter((a) => a.unit);
  return { units: [...units.values()].filter((u) => !u.noBudget), ads };
}

/** What a unit's budget, or an ad's status, is right now. */
async function current(acct, thing, ctx) {
  const off = offset(acct.currency);
  const d = await request(ctx.fetch, `https://graph.facebook.com/${ctx.meta.version || VERSION}/${thing.id}?${new URLSearchParams({ fields: thing.kind === 'ad' ? 'effective_status' : 'daily_budget', access_token: ctx.meta.token })}`, { label, explain });
  return thing.kind === 'ad' ? (d.effective_status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED') : Number(d.daily_budget ?? 0) / off;
}

/** Sets a unit's daily budget, or an ad's status. */
async function write(acct, thing, value, ctx) {
  const body = new URLSearchParams({ access_token: ctx.meta.token });
  if (thing.kind === 'ad') body.set('status', value);
  else body.set('daily_budget', String(Math.round(value * offset(acct.currency))));
  await request(ctx.fetch, `https://graph.facebook.com/${ctx.meta.version || VERSION}/${thing.id}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), label, explain, tries: 1 });
}

return { VERSION, label, offset, cleanAccount, read, current, write };
})();
mods["platforms/googleads"] = (function () {
// Google Ads, through the Google Ads API (REST): reads campaigns and their budgets with the
// last week of results, and changes a campaign's daily budget when you approve it. Shared
// budgets are left alone, because one change would move several campaigns.
const { request, SourceError } = mods["http"];

const VERSION = 'v26';
const label = 'Google Ads';

function cleanAccount(id) {
  const d = String(id ?? '').replace(/[^\d]/g, '');
  if (d.length !== 10) throw new Error('A Google Ads customer id has 10 digits, such as 123-456-7890.');
  return d;
}

const explain = (status, data) => {
  const errs = (Array.isArray(data) ? data[0] : data)?.error?.details?.flatMap((d) => d.errors ?? []) ?? [];
  const codes = errs.map((e) => Object.values(e.errorCode ?? {})[0]).filter(Boolean);
  if (codes.includes('DEVELOPER_TOKEN_NOT_APPROVED')) return 'Google hasn\'t approved your developer token for real accounts yet. Until it does, it only works with test accounts. Apply for Basic access in your manager account\'s API Center.';
  if (codes.includes('USER_PERMISSION_DENIED')) return 'The Google account you connected can\'t use this Google Ads account. Add it as a user with Standard access, or set your manager account id.';
  if (codes.some((c) => /AMOUNT_TOO_SMALL|NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT/.test(c))) return 'Google Ads didn\'t accept that budget amount.';
  if (status === 403) return `Google Ads turned the request down: ${errs[0]?.message ?? 'no reason given'}.`;
  return '';
};

function headers(ctx, token) {
  const g = ctx.google;
  const h = { Authorization: `Bearer ${token}`, 'developer-token': g.developerToken, 'Content-Type': 'application/json' };
  if (g.loginCustomerId) h['login-customer-id'] = String(g.loginCustomerId).replace(/[^\d]/g, '');
  return h;
}
const base = (ctx, id) => `https://googleads.googleapis.com/${ctx.google.version || VERSION}/customers/${id}`;
const day = (t, n) => new Date(t - n * 86400e3).toISOString().slice(0, 10);

async function search(ctx, id, query) {
  const g = ctx.google;
  if (!g?.developerToken) throw new SourceError('Add your Google Ads developer token first.', { status: 409, code: 'SETUP' });
  const data = await request(ctx.fetch, `${base(ctx, id)}/googleAds:searchStream`, { method: 'POST', headers: headers(ctx, await g.token()), body: JSON.stringify({ query }), label, explain });
  return (data ?? []).flatMap((b) => b.results ?? []);
}

/** Reads the enabled campaigns with their own daily budgets, and the last 7 days. */
async function read(acct, ctx) {
  const id = cleanAccount(acct.account);
  const now = ctx.now();
  const rows = await search(ctx, id, `SELECT campaign.id, campaign.name, campaign.status, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared, segments.date, metrics.cost_micros, metrics.conversions FROM campaign WHERE segments.date BETWEEN '${day(now, 7)}' AND '${day(now, 1)}' AND campaign.status = 'ENABLED'`);
  const units = new Map();
  const shared = new Set();
  for (const r of rows) {
    if (r.campaignBudget?.explicitlyShared) { shared.add(r.campaign?.name); continue; }
    const key = `google:campaign:${r.campaign.id}`;
    if (!units.has(key)) units.set(key, { platform: 'google', account: acct.id, level: 'campaign', id: String(r.campaign.id), budgetName: r.campaignBudget.resourceName, key, name: r.campaign.name, status: 'ACTIVE', budget: Number(r.campaignBudget.amountMicros ?? 0) / 1e6, spend7: 0, results7: 0, days: {} });
    const u = units.get(key);
    const spend = Number(r.metrics?.costMicros ?? 0) / 1e6;
    u.spend7 += spend; u.results7 += Number(r.metrics?.conversions ?? 0);
    u.days[r.segments.date] = (u.days[r.segments.date] ?? 0) + spend;
  }
  for (const u of units.values()) {
    u.limitedDays = [1, 2, 3].map((n) => u.days[day(now, n)] ?? 0).filter((s) => s >= u.budget * 0.95).length;
    u.spend7 = Math.round(u.spend7 * 100) / 100;
    u.results7 = Math.round(u.results7 * 10) / 10;
    delete u.days;
  }
  return { units: [...units.values()], ads: [], skipped: [...shared].filter(Boolean) };
}

async function current(acct, thing, ctx) {
  const id = cleanAccount(acct.account);
  const rows = await search(ctx, id, `SELECT campaign_budget.amount_micros FROM campaign_budget WHERE campaign_budget.resource_name = '${thing.budgetName}'`);
  return Number(rows[0]?.campaignBudget?.amountMicros ?? 0) / 1e6;
}

/** Sets a campaign's daily budget. Google wants amounts in steps of 10,000 micros (a cent). */
async function write(acct, thing, value, ctx) {
  if (thing.kind === 'ad') throw new SourceError('Trimtab doesn\'t pause Google ads yet.');
  const id = cleanAccount(acct.account);
  const body = { operations: [{ update: { resourceName: thing.budgetName, amountMicros: String(Math.round(value * 100) * 10000) }, updateMask: 'amount_micros' }] };
  await request(ctx.fetch, `${base(ctx, id)}/campaignBudgets:mutate`, { method: 'POST', headers: headers(ctx, await ctx.google.token()), body: JSON.stringify(body), label, explain, tries: 1 });
}

return { VERSION, label, cleanAccount, read, current, write };
})();
mods["google"] = (function () {
// Signing in with Google (OAuth 2.0), for Google Ads, and keeping the
// access token fresh. You make your own OAuth client in Google Cloud; see the README.
const { request, SourceError } = mods["http"];

const SCOPES = ['https://www.googleapis.com/auth/adwords', 'openid', 'email'];
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';

function authorizeUrl(cfg, { state, redirectUri }) {
  if (!cfg?.clientId) throw new SourceError('Add your Google OAuth client id and secret under Connections first. The README says how to make them.', { status: 409, code: 'SETUP' });
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '), state, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' });
  return `${AUTH}?${q}`;
}

async function tokenCall(cfg, params, f) {
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret ?? '', ...params }).toString();
  try {
    const t = await request(f, TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, label: 'Google', tries: 2 });
    if (!t?.access_token) throw new SourceError('Google didn\'t send an access token.');
    return t;
  } catch (e) {
    if (e.status === 401 || /400|invalid_grant|invalid_client/.test(e.message)) throw new SourceError(`Google turned down the sign-in. ${/invalid_grant/.test(e.message) ? 'Access was removed or has run out, so connect Google again.' : 'Check the client id and secret.'}`, { status: 401, code: 'AUTH' });
    throw e;
  }
}

/** Swaps the code from Google's redirect for tokens, and reads which account signed in. */
async function exchange(cfg, { code, redirectUri }, f = globalThis.fetch, now = Date.now()) {
  const t = await tokenCall(cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f);
  if (!t.refresh_token) throw new SourceError('Google didn\'t send a refresh token, so Trimtab couldn\'t stay connected. Remove Trimtab from your Google account\'s third-party access and connect again.', { status: 401, code: 'AUTH' });
  let email = '';
  try { email = JSON.parse(Buffer.from(String(t.id_token ?? '').split('.')[1] ?? '', 'base64url').toString()).email ?? ''; } catch { email = ''; }
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + (Number(t.expires_in) || 3600) * 1000, email };
}

/** A token getter that refreshes a minute before the token runs out. */
function tokens(cfg, secrets, { f = globalThis.fetch, now = () => Date.now(), save } = {}) {
  let inflight = null;
  return async () => {
    if (secrets.accessToken && secrets.expiresAt > now() + 60e3) return secrets.accessToken;
    inflight ??= (async () => {
      const t = await tokenCall(cfg, { grant_type: 'refresh_token', refresh_token: secrets.refreshToken }, f);
      secrets.accessToken = t.access_token;
      secrets.expiresAt = now() + (Number(t.expires_in) || 3600) * 1000;
      await save?.(secrets);
      return secrets.accessToken;
    })().finally(() => { inflight = null; });
    return inflight;
  };
}

return { SCOPES, authorizeUrl, exchange, tokens };
})();
mods["core"] = (function () {
// Trimtab: ad accounts, the daily check, changes that wait for your yes, changes it makes
// by itself inside your limits, undo, the daily note, and the dashboard's routes (shared by
// the server and the in-browser demo).
const { newSecret, sealer } = mods["crypto"];
const { InputError } = mods["store"];
const { propose, checkRules, totalBudget, totalAfter } = mods["rules"];
const meta = mods["platforms/meta"];
const googleads = mods["platforms/googleads"];
const google = mods["google"];
const { request } = mods["http"];

const PLATFORMS = { meta, google: googleads };
const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD', 'INR', 'JPY'];
const WAIT_HOURS = 36;
const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (v, cur = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: v % 1 === 0 ? 0 : 2 }).format(v);
const close = (a, b) => Math.abs(a - b) < 0.51;

class Trimtab {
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
async function dashboard(t, method, path, body = {}) {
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

return { PLATFORMS, Trimtab, dashboard };
})();
mods["sim"] = (function () {
// Pretend ad platforms, for the demo and the tests. They answer the same requests as Meta's
// Marketing API and the Google Ads API, keep the budgets you change, and make up a few weeks
// of results.

const day = (t, n) => new Date(t - n * 86400e3).toISOString().slice(0, 10);
const dates = (since, until) => { const out = []; for (let d = new Date(`${since}T00:00:00Z`); d <= new Date(`${until}T00:00:00Z`); d = new Date(d.getTime() + 86400e3)) out.push(d.toISOString().slice(0, 10)); return out; };
const wobble = (s, i) => 1 + (((s.length * 7 + i * 13) % 9) - 4) / 100;

/** The made-up accounts. use: how much of the budget it spends a day; cpr: cost per result. */
function world() {
  return {
    meta: {
      act_12345678901: {
        adsets: [
          { id: '6001', name: 'Winter sale · broad', budget: 21000, use: 0.97, cpr: 32.4, status: 'ACTIVE', campaign: { id: '5001', name: 'Winter sale' } },
          { id: '6002', name: 'Lookalike 2% · purchasers', budget: 12000, use: 0.99, cpr: 16.6, status: 'ACTIVE', campaign: { id: '5002', name: 'Prospecting' } },
          { id: '6003', name: 'Retargeting · 30 days', budget: 9000, use: 0.99, cpr: 19.2, status: 'ACTIVE', campaign: { id: '5003', name: 'Retargeting' } },
          { id: '6004', name: 'Interests · coffee lovers', budget: 4000, use: 0.9, cpr: 0, status: 'ACTIVE', campaign: { id: '5002', name: 'Prospecting' } },
          { id: '6005', name: 'Brand video views', budget: 0, use: 0, cpr: 0, status: 'ACTIVE', campaign: { id: '5004', name: 'Awareness', daily_budget: 3000, objective: 'OUTCOME_AWARENESS' } },
        ],
        ads: [
          { id: '7001', name: 'UGC video 3', adset: '6001', status: 'ACTIVE', frequency: 5.1, ctr: 0.61, ctrBefore: 0.99 },
          { id: '7002', name: 'Static · gift box', adset: '6001', status: 'ACTIVE', frequency: 2.4, ctr: 1.12, ctrBefore: 1.18 },
          { id: '7003', name: 'Carousel · gift guide', adset: '6001', status: 'ACTIVE', frequency: 2.9, ctr: 0.95, ctrBefore: 1.02 },
          { id: '7004', name: 'Founder story', adset: '6002', status: 'ACTIVE', frequency: 1.8, ctr: 1.41, ctrBefore: 1.37 },
          { id: '7005', name: 'Before and after', adset: '6003', status: 'ACTIVE', frequency: 3.2, ctr: 2.1, ctrBefore: 2.2 },
          { id: '7006', name: 'Brand film 30s', adset: '6005', status: 'ACTIVE', frequency: 1.4, ctr: 0.4, ctrBefore: 0.42 },
        ],
      },
    },
    google: {
      1234567890: [
        { id: '9001', name: 'Search · brand terms', budget: 80, use: 0.8, cpr: 24.4, budgetName: 'customers/1234567890/campaignBudgets/8001' },
        { id: '9002', name: 'Search · generic', budget: 100, use: 0.96, cpr: 38.5, budgetName: 'customers/1234567890/campaignBudgets/8002' },
        { id: '9003', name: 'Shopping · beans', budget: 70, use: 0.99, cpr: 15.1, budgetName: 'customers/1234567890/campaignBudgets/8003' },
        { id: '9004', name: 'Display · remarketing', budget: 40, use: 0.7, cpr: 22, shared: true, budgetName: 'customers/1234567890/campaignBudgets/8004' },
      ],
    },
  };
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const TOKEN = 'EAAdemo-trimtab-token-1234567890';
const DEMO_META_TOKEN = TOKEN;

/** A fetch that answers like Meta and Google Ads. writes records every change made. */
function platforms({ w = world(), writes = [], calls = [], failWrites = false } = {}) {
  const adset = (id) => Object.values(w.meta).flatMap((a) => a.adsets).find((x) => x.id === id);
  const campaignOf = (id) => Object.values(w.meta).flatMap((a) => a.adsets).find((x) => x.campaign.id === id)?.campaign;
  const ad = (id) => Object.values(w.meta).flatMap((a) => a.ads).find((x) => x.id === id);
  const metaSpend = (s) => (s.campaign.daily_budget ? 0 : s.budget / 100) * s.use;
  async function fakeFetch(url, opts = {}) {
    const u = new URL(url);
    const method = opts.method ?? 'GET';
    calls.push({ host: u.host, path: u.pathname, method });
    if (u.host === 'oauth2.googleapis.com') return json({ access_token: 'ya29.demo', refresh_token: '1//demo', expires_in: 3599 });
    if (u.host === 'graph.facebook.com') {
      const params = method === 'POST' ? new URLSearchParams(opts.body) : u.searchParams;
      if (params.get('access_token') !== TOKEN) return json({ error: { message: 'Invalid OAuth access token', type: 'OAuthException', code: 190 } }, 400);
      const parts = u.pathname.split('/').filter(Boolean).slice(1);
      if (parts[0] === 'me') return json({ id: '100', name: 'Northbeam Coffee (system user)' });
      if (method === 'POST') {
        if (failWrites) return json({ error: { message: '(#200) Requires ads_management permission', type: 'OAuthException', code: 200 } }, 400);
        const id = parts[0];
        const thing = adset(id) ?? campaignOf(id) ?? ad(id);
        if (!thing) return json({ error: { message: 'Unsupported post request', code: 100 } }, 400);
        if (params.get('daily_budget')) { const v = Number(params.get('daily_budget')); if (thing.campaign || thing.adset === undefined && 'budget' in thing) thing.budget = v; else thing.daily_budget = v; }
        if (params.get('status')) thing.status = params.get('status');
        writes.push({ platform: 'meta', id, ...Object.fromEntries(params) , access_token: undefined });
        return json({ success: true });
      }
      if (parts.length === 1) {
        const t = adset(parts[0]) ?? campaignOf(parts[0]) ?? ad(parts[0]);
        if (!t) return json({ error: { message: 'Object does not exist', code: 100 } }, 400);
        return json({ id: parts[0], daily_budget: String(t.campaign ? t.budget : t.daily_budget ?? t.budget ?? ''), effective_status: t.status ?? 'ACTIVE' });
      }
      const acct = w.meta[parts[0]];
      if (!acct) return json({ error: { message: '(#200) Ad account owner has NOT grant ads_management or ads_read permission', type: 'OAuthException', code: 200 } }, 400);
      if (parts[1] === 'adsets') return json({ data: acct.adsets.map((s) => ({ id: s.id, name: s.name, effective_status: s.status, ...(s.campaign.daily_budget ? {} : { daily_budget: String(s.budget) }), campaign: { id: s.campaign.id, name: s.campaign.name, effective_status: 'ACTIVE', objective: s.campaign.objective ?? 'OUTCOME_SALES', ...(s.campaign.daily_budget ? { daily_budget: String(s.campaign.daily_budget) } : {}) } })), paging: {} });
      if (parts[1] === 'ads') return json({ data: acct.ads.map((a) => ({ id: a.id, name: a.name, adset_id: a.adset, effective_status: a.status })), paging: {} });
      if (parts[1] === 'insights') {
        const range = JSON.parse(u.searchParams.get('time_range'));
        const ds = dates(range.since, range.until);
        if (u.searchParams.get('level') === 'adset') {
          const rows = [];
          for (const s of acct.adsets) ds.forEach((d, i) => { const spend = s.campaign.daily_budget ? (s.campaign.daily_budget / 100) * 0.92 : metaSpend(s) * wobble(s.name, i); const p = s.cpr ? spend / s.cpr : 0; rows.push({ adset_id: s.id, campaign_id: s.campaign.id, date_start: d, spend: spend.toFixed(2), actions: p ? [{ action_type: 'link_click', value: '40' }, { action_type: 'offsite_conversion.fb_pixel_purchase', value: p.toFixed(2) }] : [{ action_type: 'link_click', value: '30' }] }); });
          return json({ data: rows, paging: {} });
        }
        const before = ds.length > 10;
        return json({ data: acct.ads.map((a) => ({ ad_id: a.id, adset_id: a.adset, frequency: String(before ? a.frequency / 2 : a.frequency), ctr: String(before ? a.ctrBefore : a.ctr), impressions: '12000' })), paging: {} });
      }
      return json({ error: { message: 'Unknown path', code: 100 } }, 400);
    }
    if (u.host === 'googleads.googleapis.com') {
      const id = u.pathname.split('/')[3];
      const acct = w.google[id];
      if (!acct) return json([{ error: { code: 403, message: 'The caller does not have permission', details: [{ errors: [{ errorCode: { authorizationError: 'USER_PERMISSION_DENIED' } }] }] } }], 403);
      const body = JSON.parse(opts.body ?? '{}');
      if (u.pathname.endsWith(':mutate')) {
        if (failWrites) return json([{ error: { code: 403, message: 'no', details: [{ errors: [{ errorCode: { authorizationError: 'DEVELOPER_TOKEN_NOT_APPROVED' } }] }] } }], 403);
        for (const op of body.operations) { const c = acct.find((x) => x.budgetName === op.update.resourceName); c.budget = Number(op.update.amountMicros) / 1e6; writes.push({ platform: 'google', budget: op.update.resourceName, amountMicros: op.update.amountMicros }); }
        return json({ results: body.operations.map((op) => ({ resourceName: op.update.resourceName })) });
      }
      const q = body.query;
      if (/FROM campaign_budget/.test(q)) { const name = /resource_name = '([^']+)'/.exec(q)[1]; const c = acct.find((x) => x.budgetName === name); return json([{ results: [{ campaignBudget: { resourceName: name, amountMicros: String(Math.round(c.budget * 1e6)) } }] }]); }
      const [, since, until] = /BETWEEN '([\d-]+)' AND '([\d-]+)'/.exec(q);
      const results = [];
      for (const c of acct) dates(since, until).forEach((d, i) => { const spend = c.budget * c.use * wobble(c.name, i); results.push({ campaign: { id: c.id, name: c.name, status: 'ENABLED' }, campaignBudget: { resourceName: c.budgetName, amountMicros: String(Math.round(c.budget * 1e6)), explicitlyShared: Boolean(c.shared) }, segments: { date: d }, metrics: { costMicros: String(Math.round(spend * 1e6)), conversions: c.cpr ? spend / c.cpr : 0 } }); });
      return json([{ results }]);
    }
    return json({ error: 'not here' }, 404);
  }
  fakeFetch.world = w;
  return fakeFetch;
}

/** Sets up the demo: a made-up coffee brand with a Meta and a Google Ads account. */
async function demoSetup(t) {
  await t.saveSettings({ schedule: { hour: 7, tz: 'America/Toronto' }, google: { clientId: 'demo.apps.googleusercontent.com', clientSecret: 'demo', developerToken: 'demo-developer-token' } });
  t.store.data.connections.google = { email: 'ads@northbeam.example', sealed: await t.box.seal({ accessToken: '', refreshToken: '1//demo', expiresAt: 0 }), connectedAt: t.store.iso() };
  await t.connectMeta(TOKEN);
  const m = t.addAccount({ platform: 'meta', account: 'act_12345678901', name: 'Northbeam Coffee · Meta', currency: 'USD', rules: { target: 24, cap: 520, askOver: 50, mode: 'auto', autoPause: true, result: 'purchase' } });
  const g = t.addAccount({ platform: 'google', account: '123-456-7890', name: 'Northbeam Coffee · Google', currency: 'USD', rules: { target: 24, cap: 300, askOver: 50, mode: 'ask', result: 'purchase' } });
  await t.check(m.id, { by: 'schedule' });
  await t.check(g.id, { by: 'schedule' });
  return { meta: m, google: g };
}

return { world, DEMO_META_TOKEN, platforms, demoSetup };
})();
window.TrimtabEngine = mods;
})();
