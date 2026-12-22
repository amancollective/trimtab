import { Store } from '../src/store.js';
import { Trimtab } from '../src/core.js';
import * as sim from '../src/sim.js';

export const NOW = Date.parse('2026-12-16T12:05:00Z'); // 7:05 in Toronto

export async function demo(opts = {}) {
  const writes = [], calls = [], posted = [];
  const clock = { t: opts.now ?? NOW };
  const plat = sim.platforms({ writes, calls, failWrites: opts.failWrites });
  const f = async (url, o) => { if (String(url).startsWith('https://hooks.example/')) { posted.push(JSON.parse(o.body)); return new Response('ok'); } return (opts.fetch ?? plat)(url, o); };
  const t = await Trimtab.create({ store: new Store({ now: () => clock.t }), now: () => clock.t, secret: 'test', fetch: f, publicUrl: 'https://trimtab.example' });
  const a = opts.empty ? null : await sim.demoSetup(t);
  return { t, a, writes, calls, posted, clock, world: plat.world, plat };
}
