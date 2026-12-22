// Ad accounts, changes, daily notes and logs, kept in one JSON file (or in memory, for the demo).
import { newId } from './crypto.js';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX = { logs: 500, changes: 3000, notes: 400 };

export const DEFAULT_SETTINGS = {
  schedule: { hour: 7, tz: 'UTC' },
  notify: { webhook: null },
  google: { clientId: '', clientSecret: null, developerToken: null, loginCustomerId: '' },
};

export class Store {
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
export async function fileStore(dir, opts = {}) {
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
