import { test } from 'node:test';
import assert from 'node:assert/strict';
import { propose, checkRules, needsYes, totalAfter } from '../src/rules.js';

const u = (id, name, budget, spend7, results7, limitedDays = 0, extra = {}) => ({ platform: 'meta', level: 'adset', id, key: `k${id}`, name, status: 'ACTIVE', budget, spend7, results7, limitedDays, ...extra });
const rules = { target: 24, cap: 600, askOver: 50, mode: 'auto' };

test('moves budget from the most wasteful unit to a cheap one held back by its budget', () => {
  const { changes } = propose({ units: [u(1, 'Broad', 210, 1470, 45, 1), u(2, 'Lookalike', 120, 840, 51, 3), u(3, 'Brand', 80, 560, 23)] }, rules);
  const s = changes.find((c) => c.kind === 'shift');
  assert.equal(s.from.name, 'Broad');
  assert.equal(s.to.name, 'Lookalike');
  assert.equal(s.amount, 42, '20% of the expensive one\'s budget');
  assert.equal(s.adds, 0);
  assert.equal(s.needsYes, false, 'small enough to make by itself in auto mode');
  assert.match(s.reason, /Cost per purchase is 50% lower there over 7 days \(\$16\.47 against \$32\.67\)/);
  assert.equal(totalAfter([u(1, 'Broad', 210, 0, 0), u(2, 'L', 120, 0, 0)].map((x, i) => ({ ...x, key: `k${i + 1}` })), s), 330);
  assert.equal(changes.filter((c) => c.kind === 'shift').length, 1, 'one budget move a day');
});

test('adding spend always waits for your yes, and never goes past the cap', () => {
  const units = [u(1, 'Retargeting', 90, 630, 33, 3), u(2, 'Other', 100, 700, 29)];
  const r = propose({ units }, rules).changes.find((c) => c.kind === 'budget');
  assert.equal(r.unit.to, 113);
  assert.equal(r.adds, 23);
  assert.equal(r.needsYes, true);
  const capped = propose({ units }, { ...rules, cap: 200 });
  assert.equal(capped.changes.length, 0);
  assert.match(capped.notes.find((n) => n.kind === 'cap').text, /past your \$200 cap/);
  const over = propose({ units }, { ...rules, cap: 150 });
  assert.match(over.notes[0].text, /add up to \$190, over your \$150 cap/);
});

test('halves what spends with nothing to show, and pauses tired ads but keeps one running', () => {
  const units = [u(1, 'Interests', 40, 253, 0), u(2, 'Broad', 100, 700, 29)];
  const ads = [
    { platform: 'meta', id: 'a', name: 'UGC 3', unit: 'k2', status: 'ACTIVE', frequency: 5.1, ctr7: 0.006, ctrBefore: 0.01 },
    { platform: 'meta', id: 'b', name: 'UGC 4', unit: 'k2', status: 'ACTIVE', frequency: 4.5, ctr7: 0.005, ctrBefore: 0.01 },
  ];
  const { changes, notes } = propose({ units, ads }, rules);
  const cut = changes.find((c) => c.kind === 'budget');
  assert.equal(cut.unit.to, 20);
  assert.equal(cut.adds, -20);
  const pauses = changes.filter((c) => c.kind === 'pause');
  assert.equal(pauses.length, 1, 'the last ad of an ad set stays on');
  assert.equal(pauses[0].needsYes, true, 'pausing waits unless you allow it');
  assert.match(notes.find((n) => n.kind === 'creative').text, /needs fresh creative: 2 of its 2 ads are tired, and Trimtab keeps one running/);
  assert.equal(propose({ units, ads }, { ...rules, autoPause: true }).changes.find((c) => c.kind === 'pause').needsYes, false);
});

test('in ask mode everything waits; awareness and thin data are left alone', () => {
  const { changes } = propose({ units: [u(1, 'Broad', 210, 1470, 45, 1), u(2, 'Lookalike', 120, 840, 51, 3)] }, { ...rules, mode: 'ask' });
  assert.ok(changes.length && changes.every((c) => c.needsYes));
  const aw = propose({ units: [u(1, 'Video views', 50, 350, 0, 0, { notForResults: true })] }, rules);
  assert.equal(aw.changes.length, 0);
  assert.match(aw.notes[0].text, /is for reach or views/);
  assert.match(propose({ units: [u(1, 'New', 20, 15, 0)] }, rules).notes[0].text, /Not enough results yet/);
  assert.equal(needsYes({ kind: 'shift', amount: 60, adds: 0 }, checkRules(rules)), true, 'bigger than "ask me over"');
  assert.throws(() => checkRules({ cap: 0 }), /daily spend cap/);
  assert.throws(() => checkRules({ mode: 'yolo' }), /asks for every change/);
});
