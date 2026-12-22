// Google Ads, through the Google Ads API (REST): reads campaigns and their budgets with the
// last week of results, and changes a campaign's daily budget when you approve it. Shared
// budgets are left alone, because one change would move several campaigns.
import { request, SourceError } from '../http.js';

export const VERSION = 'v26';
export const label = 'Google Ads';

export function cleanAccount(id) {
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
export async function read(acct, ctx) {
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

export async function current(acct, thing, ctx) {
  const id = cleanAccount(acct.account);
  const rows = await search(ctx, id, `SELECT campaign_budget.amount_micros FROM campaign_budget WHERE campaign_budget.resource_name = '${thing.budgetName}'`);
  return Number(rows[0]?.campaignBudget?.amountMicros ?? 0) / 1e6;
}

/** Sets a campaign's daily budget. Google wants amounts in steps of 10,000 micros (a cent). */
export async function write(acct, thing, value, ctx) {
  if (thing.kind === 'ad') throw new SourceError('Trimtab doesn\'t pause Google ads yet.');
  const id = cleanAccount(acct.account);
  const body = { operations: [{ update: { resourceName: thing.budgetName, amountMicros: String(Math.round(value * 100) * 10000) }, updateMask: 'amount_micros' }] };
  await request(ctx.fetch, `${base(ctx, id)}/campaignBudgets:mutate`, { method: 'POST', headers: headers(ctx, await ctx.google.token()), body: JSON.stringify(body), label, explain, tries: 1 });
}
