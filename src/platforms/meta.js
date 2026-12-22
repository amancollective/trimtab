// Meta ads, through the Marketing API: reads ad sets, campaigns and ads with the last few
// weeks of results, and makes the changes you approve (a daily budget, or pausing an ad).
// The token needs ads_read to read and ads_management to make changes.
import { request, SourceError } from '../http.js';

export const VERSION = 'v25.0';
export const label = 'Meta ads';
const RESULTS = { purchase: ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase'], lead: ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'] };
// Currencies Meta counts in whole units; the rest are in cents.
const WHOLE = ['JPY', 'KRW', 'CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'PYG', 'TWD', 'VND'];
export const offset = (cur) => (WHOLE.includes(cur) ? 1 : 100);
// Campaign objectives that aren't about purchases or leads.
const REACH = ['OUTCOME_AWARENESS', 'OUTCOME_ENGAGEMENT', 'BRAND_AWARENESS', 'REACH', 'VIDEO_VIEWS', 'POST_ENGAGEMENT', 'PAGE_LIKES'];

export function cleanAccount(id) {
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
export async function read(acct, ctx) {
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
export async function current(acct, thing, ctx) {
  const off = offset(acct.currency);
  const d = await request(ctx.fetch, `https://graph.facebook.com/${ctx.meta.version || VERSION}/${thing.id}?${new URLSearchParams({ fields: thing.kind === 'ad' ? 'effective_status' : 'daily_budget', access_token: ctx.meta.token })}`, { label, explain });
  return thing.kind === 'ad' ? (d.effective_status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED') : Number(d.daily_budget ?? 0) / off;
}

/** Sets a unit's daily budget, or an ad's status. */
export async function write(acct, thing, value, ctx) {
  const body = new URLSearchParams({ access_token: ctx.meta.token });
  if (thing.kind === 'ad') body.set('status', value);
  else body.set('daily_budget', String(Math.round(value * offset(acct.currency))));
  await request(ctx.fetch, `https://graph.facebook.com/${ctx.meta.version || VERSION}/${thing.id}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), label, explain, tries: 1 });
}
