// The daily check: what Trimtab would change in an ad account, and why. Plain rules, not a
// black box, so every change comes with a reason you can read and argue with.
//
// A "unit" is whatever holds a daily budget: a Meta ad set (or a campaign, when the campaign
// holds the budget) or a Google Ads campaign. Numbers are for the last 7 days.

export const DEFAULTS = {
  target: 25,          // the cost per result you want
  cap: 300,            // the most all daily budgets may add up to
  askOver: 50,         // changes bigger than this, per day, wait for your yes
  mode: 'ask',         // 'ask': every change waits for you. 'auto': small ones happen by themselves
  autoPause: false,    // in 'auto', pause tired ads without asking
  result: 'purchase',  // what a result is: purchase or lead
};

const money = (v, cur = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: v % 1 === 0 ? 0 : 2 }).format(v);
const pct = (a, b) => Math.round(Math.abs(1 - a / b) * 100);
export const cpr = (u) => (u.results7 > 0 ? u.spend7 / u.results7 : null);
const round = (v) => Math.max(1, Math.round(v));

/** Checks an account's settings, filling in defaults. */
export function checkRules(r = {}) {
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
export const totalBudget = (units) => units.filter((u) => u.status === 'ACTIVE').reduce((s, u) => s + u.budget, 0);

/**
 * Works out the day's changes. Returns { changes, notes }: changes are proposals with a
 * reason; notes are things worth saying that change nothing.
 */
export function propose({ units, ads = [] }, rules, { currency = 'USD' } = {}) {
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
export function needsYes(c, R) {
  if (c.adds > 0) return true;
  if (R.mode !== 'auto') return true;
  if (c.kind === 'pause') return !R.autoPause;
  return c.amount > R.askOver;
}

/** The total daily budget after a change, given the units as they are now. */
export function totalAfter(units, c) {
  const next = units.map((u) => ({ ...u }));
  const set = (k, v) => { const u = next.find((x) => x.key === k); if (u) u.budget = v; };
  if (c.kind === 'shift') { set(c.from.key, c.from.to); set(c.to.key, c.to.to); }
  if (c.kind === 'budget') set(c.unit.key, c.unit.to);
  return totalBudget(next);
}
