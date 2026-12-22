// Pretend ad platforms, for the demo and the tests. They answer the same requests as Meta's
// Marketing API and the Google Ads API, keep the budgets you change, and make up a few weeks
// of results.

const day = (t, n) => new Date(t - n * 86400e3).toISOString().slice(0, 10);
const dates = (since, until) => { const out = []; for (let d = new Date(`${since}T00:00:00Z`); d <= new Date(`${until}T00:00:00Z`); d = new Date(d.getTime() + 86400e3)) out.push(d.toISOString().slice(0, 10)); return out; };
const wobble = (s, i) => 1 + (((s.length * 7 + i * 13) % 9) - 4) / 100;

/** The made-up accounts. use: how much of the budget it spends a day; cpr: cost per result. */
export function world() {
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
export const DEMO_META_TOKEN = TOKEN;

/** A fetch that answers like Meta and Google Ads. writes records every change made. */
export function platforms({ w = world(), writes = [], calls = [], failWrites = false } = {}) {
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
export async function demoSetup(t) {
  await t.saveSettings({ schedule: { hour: 7, tz: 'America/Toronto' }, google: { clientId: 'demo.apps.googleusercontent.com', clientSecret: 'demo', developerToken: 'demo-developer-token' } });
  t.store.data.connections.google = { email: 'ads@northbeam.example', sealed: await t.box.seal({ accessToken: '', refreshToken: '1//demo', expiresAt: 0 }), connectedAt: t.store.iso() };
  await t.connectMeta(TOKEN);
  const m = t.addAccount({ platform: 'meta', account: 'act_12345678901', name: 'Northbeam Coffee · Meta', currency: 'USD', rules: { target: 24, cap: 520, askOver: 50, mode: 'auto', autoPause: true, result: 'purchase' } });
  const g = t.addAccount({ platform: 'google', account: '123-456-7890', name: 'Northbeam Coffee · Google', currency: 'USD', rules: { target: 24, cap: 300, askOver: 50, mode: 'ask', result: 'purchase' } });
  await t.check(m.id, { by: 'schedule' });
  await t.check(g.id, { by: 'schedule' });
  return { meta: m, google: g };
}
