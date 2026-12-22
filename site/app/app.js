/* Trimtab's dashboard: today's note and the changes waiting for you, the change log with
   undo, accounts and their rules, and connections. On GitHub Pages (or with #demo) it runs
   a demo: the same code, with pretend Meta and Google Ads accounts. No real ads change. */
(function () {
  'use strict';
  var E = window.TrimtabEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('trimtab-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('trimtab-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null;
  var ui = { busy: false, open: null };
  var PLAT = { meta: 'Meta ads', google: 'Google Ads' };
  var STATUS = { waiting: 'Waiting for you', done: 'Made', declined: 'Declined', undone: 'Undone', failed: 'Couldn\'t make it', expired: 'Out of date' };
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function ago(iso) { if (!iso) return 'never'; var s = Math.round((Date.now() - Date.parse(iso)) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  function money(v, cur) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: v % 1 === 0 ? 0 : 2 }).format(v); }
  function acctOf(id) { return S.accounts.filter(function (a) { return a.id === id; })[0] || null; }
  function badge(c) { return el('span', { class: 'status ' + c.status, text: c.status === 'done' ? (c.auto ? 'Made by Trimtab' : 'Made, with your yes') : STATUS[c.status] || c.status }); }

  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.core.dashboard(D, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Trimtab': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.data.accounts) S = r.data;
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); var msg = typeof done === 'function' ? done(r) : done || r.message; if (msg) toast(msg); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }

  async function demoSetup() {
    var store = new E.store.Store();
    D = await E.core.Trimtab.create({ store: store, secret: 'demo-secret', fetch: E.sim.platforms(), publicUrl: '' });
    await E.sim.demoSetup(D);
    S = D.state();
  }

  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    var v = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'today').split('/');
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === v[0]); });
    var main = $('main');
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    main.appendChild(v[0] === 'log' ? logPage() : v[0] === 'accounts' ? accountsPage() : v[0] === 'connections' ? connectionsPage() : v[0] === 'logs' ? logsPage() : todayPage());
    if (keep && $(keep)) $(keep).focus();
  }

  function changeRow(c, withAccount) {
    var a = acctOf(c.account);
    return el('div', { class: 'change' }, [
      el('div', {}, [el('div', { class: 'what', text: c.title }), el('div', { class: 'meta', text: (withAccount && a ? a.name + ' · ' : '') + ago(c.at) })]),
      el('div', { class: 'acts' }, [badge(c), c.status === 'waiting' ? el('button', { class: 'btn small primary', type: 'button', text: 'Approve', onclick: function () { act('POST', '/api/changes/' + c.id + '/approve', {}); } }) : null, c.status === 'waiting' ? el('button', { class: 'btn small', type: 'button', text: 'Decline', onclick: function () { act('POST', '/api/changes/' + c.id + '/decline', {}); } }) : null, c.status === 'done' ? el('button', { class: 'btn small', type: 'button', text: 'Undo', onclick: function () { act('POST', '/api/changes/' + c.id + '/undo', {}); } }) : null]),
      el('div', { class: 'why' }, [c.reason, c.error ? el('div', { class: 'bad-text', text: c.error }) : null, c.undoError ? el('div', { class: 'bad-text', text: 'Undo didn\'t work: ' + c.undoError }) : null, c.status === 'waiting' && c.adds > 0 ? el('div', { class: 'meta', text: 'This adds ' + money(c.adds, a && a.currency) + ' a day to your spend.' }) : null]),
    ]);
  }

  function cpr(u) { return u.results7 > 0 ? u.spend7 / u.results7 : null; }
  function todayPage() {
    var waiting = S.changes.filter(function (c) { return c.status === 'waiting'; });
    var kids = [head('Today', [el('span', { class: 'meta', text: 'Trimtab checks every account daily at ' + S.schedule.hour + ':00 (' + S.schedule.tz + ').' })])];
    if (!S.accounts.length) kids.push(el('div', { class: 'card' }, [el('p', {}, ['No ad accounts yet. ', el('a', { href: '#/connections', text: 'Connect Meta or Google' }), ', then ', el('a', { href: '#/accounts', text: 'add an account' }), '.'])]));
    if (waiting.length) kids.push(el('div', { class: 'card ask' }, [el('h2', { text: waiting.length + ' change' + (waiting.length === 1 ? '' : 's') + ' waiting for you' })].concat(waiting.map(function (c) { return changeRow(c, true); }))));
    S.accounts.forEach(function (a) {
      var note = S.notes.filter(function (n) { return n.account === a.id; })[0];
      var spent = a.units.reduce(function (s, u) { return s + u.spend7; }, 0), res = a.units.reduce(function (s, u) { return s + u.results7; }, 0);
      var word = a.rules.result === 'lead' ? 'lead' : 'purchase';
      var c7 = res > 0 ? spent / res : null;
      kids.push(el('div', { class: 'card' }, [
        el('div', { class: 'row' }, [el('div', {}, [el('h2', { text: a.name }), el('div', { class: 'meta', text: PLAT[a.platform] + ' · checked ' + ago(a.lastCheck && a.lastCheck.at) + (a.paused ? ' · makes no changes by itself' : a.rules.mode === 'auto' ? ' · makes small changes by itself' : ' · asks before every change') })]), el('button', { class: 'btn', type: 'button', text: 'Check now', onclick: function () { act('POST', '/api/accounts/' + a.id + '/check', {}); } })]),
        a.lastCheck && a.lastCheck.error ? el('div', { class: 'error-box', text: a.lastCheck.error }) : null,
        el('div', { class: 'figures' }, [
          el('div', {}, [el('b', { class: c7 !== null && c7 > a.rules.target ? 'over' : 'cheap', text: c7 === null ? '–' : money(Math.round(c7 * 100) / 100, a.currency) }), el('span', { text: 'Cost per ' + word + ', 7 days' })]),
          el('div', {}, [el('b', { text: money(a.rules.target, a.currency) }), el('span', { text: 'Your target' })]),
          el('div', {}, [el('b', { class: a.total > a.rules.cap ? 'over' : '', text: money(a.total, a.currency) }), el('span', { text: 'Daily budgets, of a ' + money(a.rules.cap, a.currency) + ' cap' })]),
          el('div', {}, [el('b', { text: money(Math.round(spent), a.currency) }), el('span', { text: 'Spent, 7 days' })]),
        ]),
        note ? el('div', {}, [el('h3', { text: 'Today\'s note: ' + note.head }), el('ul', { class: 'note-lines' }, note.lines.map(function (l) { return el('li', { text: l }); }))]) : el('p', { class: 'meta', text: 'No check yet. Press Check now to see what Trimtab would change.' }),
      ]));
    });
    return el('div', {}, kids);
  }

  function logPage() {
    var list = S.changes.filter(function (c) { return c.status !== 'waiting'; });
    return el('div', {}, [head('Change log'), el('p', { class: 'meta', text: 'Every change Trimtab made or suggested, with its reason. Anything it made can be undone.' }), el('div', { class: 'card' }, list.length ? list.map(function (c) { return changeRow(c, true); }) : [el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  function accountsPage() {
    var plat = el('select', {}, [el('option', { value: 'meta', text: 'Meta ads' }), el('option', { value: 'google', text: 'Google Ads' })]);
    var id = el('input', { id: 'new-account', placeholder: 'act_1234567890, or 123-456-7890' });
    var name = el('input', { placeholder: 'A name you\'ll know it by' });
    var cur = el('select', {}, ['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD', 'INR', 'JPY'].map(function (k) { return el('option', { value: k, text: k }); }));
    var kids = [head('Accounts and rules')];
    S.accounts.forEach(function (a) { kids.push(accountCard(a)); });
    kids.push(el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/accounts', { platform: plat.value, account: id.value, name: name.value, currency: cur.value }); } }, [
      el('h2', { text: 'Add an ad account' }),
      el('div', { class: 'inline' }, [plat, id, name, cur]),
      el('p', { class: 'meta', text: 'New accounts ask before every change, with a $25 target and a $300 daily cap. Set your own rules after you add it.' }),
      el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Add' })]),
    ]));
    return el('div', {}, kids);
  }

  function accountCard(a) {
    var r = a.rules;
    var f = { target: el('input', { value: String(r.target), class: 'w100', inputmode: 'decimal' }), cap: el('input', { value: String(r.cap), class: 'w100', inputmode: 'decimal' }), askOver: el('input', { value: String(r.askOver), class: 'w100', inputmode: 'decimal' }),
      mode: el('select', {}, [el('option', { value: 'ask', selected: r.mode === 'ask', text: 'Ask me before every change' }), el('option', { value: 'auto', selected: r.mode === 'auto', text: 'Make small changes by itself' })]),
      result: el('select', {}, [el('option', { value: 'purchase', selected: r.result === 'purchase', text: 'Purchases' }), el('option', { value: 'lead', selected: r.result === 'lead', text: 'Leads' })]),
      autoPause: el('input', { type: 'checkbox', checked: r.autoPause }) };
    var word = r.result === 'lead' ? 'lead' : 'purchase';
    return el('div', { class: 'card' }, [
      el('div', { class: 'row' }, [el('div', {}, [el('h2', { text: a.name }), el('div', { class: 'meta', text: PLAT[a.platform] + ' · ' + a.account + ' · ' + a.currency })]), el('div', { class: 'acts' }, [el('button', { class: 'btn' + (a.paused ? ' primary' : ''), type: 'button', text: a.paused ? 'Let it make small changes again' : 'Stop changes by itself', onclick: function () { act('POST', '/api/accounts/' + a.id, { paused: !a.paused }); } })])]),
      el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/accounts/' + a.id, { rules: { target: f.target.value, cap: f.cap.value, askOver: f.askOver.value, mode: f.mode.value, result: f.result.value, autoPause: f.autoPause.checked } }); } }, [
        el('div', { class: 'inline' }, [field('A result is', f.result), field('Target cost per result', f.target), field('Daily spend cap', f.cap, 'All budgets together'), field('Ask me about changes over', f.askOver, 'Per day')]),
        field('Changes', f.mode, 'Anything that adds spend always waits for you, whichever you pick.'),
        el('label', { class: 'check' }, [f.autoPause, 'Pause tired ads without asking (in "small changes" mode)']),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save the rules' })]),
      ]),
      a.units.length ? el('div', { class: 'table-wrap' }, [el('table', {}, [
        el('thead', {}, [el('tr', {}, ['What holds the budget', 'Daily budget', 'Spent, 7 days', word[0].toUpperCase() + word.slice(1) + 's', 'Cost per ' + word, 'Days at budget'].map(function (h, i) { return el('th', { class: i ? 'num' : '', text: h }); }))]),
        el('tbody', {}, a.units.map(function (u) { var c = cpr(u); return el('tr', {}, [el('td', { text: u.name }), el('td', { class: 'num', text: money(u.budget, a.currency) }), el('td', { class: 'num', text: money(Math.round(u.spend7), a.currency) }), el('td', { class: 'num', text: String(Math.round(u.results7)) }), el('td', { class: 'num ' + (c === null ? '' : c > r.target ? 'over' : 'cheap'), text: c === null ? '–' : money(Math.round(c * 100) / 100, a.currency) }), el('td', { class: 'num', text: u.limitedDays + ' of 3' })]); })),
      ])]) : el('p', { class: 'meta', text: 'Check the account to see its campaigns.' }),
      el('div', { class: 'acts' }, [el('button', { class: 'btn small danger', type: 'button', text: 'Remove this account', onclick: function () { if (window.confirm('Stop watching ' + a.name + '? This changes nothing in the ad account.')) act('DELETE', '/api/accounts/' + a.id); } })]),
    ]);
  }

  function connectionsPage() {
    var g = S.google, q = new URLSearchParams((location.hash.split('?')[1] || ''));
    var gf = { clientId: el('input', { value: g.clientId, placeholder: '…apps.googleusercontent.com' }), clientSecret: el('input', { type: 'password', autocomplete: 'off', placeholder: g.clientSecretSet ? 'Saved. Paste a new one to change it.' : 'Client secret' }), developerToken: el('input', { type: 'password', autocomplete: 'off', placeholder: g.developerTokenSet ? 'Saved. Paste a new one to change it.' : 'Developer token' }), login: el('input', { value: g.loginCustomerId || '', placeholder: '123-456-7890', class: 'w140' }) };
    var metaToken = el('input', { type: 'password', autocomplete: 'off', placeholder: 'Access token' });
    var hook = el('input', { placeholder: S.webhookSet ? 'Saved. Paste a new one to change it.' : 'https://hooks.slack.com/services/…' });
    var hour = el('input', { value: String(S.schedule.hour), class: 'w90', inputmode: 'numeric' }), tz = el('input', { value: S.schedule.tz });
    return el('div', {}, [
      head('Connections'),
      q.get('error') ? el('div', { class: 'card error-box', text: q.get('error') }) : q.get('google') === 'connected' ? el('div', { class: 'card', text: 'Google is connected.' }) : null,
      el('div', { class: 'card stack' }, [
        el('div', { class: 'row' }, [el('h2', { text: 'Meta ads' }), S.meta.connected ? el('span', { class: 'status done', text: 'Connected as ' + S.meta.connected.name }) : el('span', { class: 'status expired', text: 'Not connected' })]),
        el('p', { class: 'meta', text: 'In Meta Business Settings, make a system user, give it your ad accounts, and make a token with the ads_read and ads_management permissions. Paste it here.' }),
        el('form', { class: 'inline', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/meta', { token: metaToken.value }, function () { metaToken.value = ''; return 'Meta is connected.'; }); } }, [metaToken, el('button', { class: 'btn primary', type: 'submit', text: 'Connect Meta' }), S.meta.connected ? el('button', { class: 'btn danger', type: 'button', text: 'Disconnect', onclick: function () { act('DELETE', '/api/connections/meta'); } }) : null]),
      ]),
      el('div', { class: 'card stack' }, [
        el('div', { class: 'row' }, [el('h2', { text: 'Google Ads' }), g.connected ? el('span', { class: 'status done', text: 'Connected' + (g.connected.email ? ' as ' + g.connected.email : '') }) : el('span', { class: 'status expired', text: 'Not connected' })]),
        el('p', { class: 'meta', text: 'Make an OAuth client in Google Cloud (a web application) with ' + (S.publicUrl || 'your Trimtab address') + '/auth/google/callback as its redirect address, and get a developer token from your manager account\'s API Center. Google has to approve the token (Basic access) before it works on real accounts.' }),
        el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { google: { clientId: gf.clientId.value, clientSecret: gf.clientSecret.value || undefined, developerToken: gf.developerToken.value || undefined, loginCustomerId: gf.login.value } }); } }, [
          el('div', { class: 'two-col' }, [field('Client id', gf.clientId), field('Client secret', gf.clientSecret)]),
          el('div', { class: 'two-col' }, [field('Developer token', gf.developerToken), field('Manager account id (optional)', gf.login)]),
          el('div', { class: 'acts' }, [el('button', { class: 'btn', type: 'submit', text: 'Save' }), el('button', { class: 'btn primary', type: 'button', text: g.connected ? 'Connect again' : 'Connect Google', onclick: function () { if (DEMO) { toast('In the demo, Google is connected already.'); return; } location.href = '/auth/google'; } }), g.connected ? el('button', { class: 'btn danger', type: 'button', text: 'Disconnect', onclick: function () { act('DELETE', '/api/connections/google'); } }) : null]),
        ]),
      ]),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { schedule: { hour: hour.value, tz: tz.value }, notify: hook.value ? { webhook: hook.value } : undefined }); } }, [
        el('h2', { text: 'The daily check and note' }),
        el('div', { class: 'inline' }, [field('Check every day at hour', hour, '0 to 23'), field('Time zone', tz)]),
        field('Post the daily note to (optional)', hook, DEMO ? 'The demo doesn\'t post anywhere.' : 'A Slack incoming webhook, or anything that takes the same JSON.'),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      ]),
    ]);
  }

  function logsPage() {
    return el('div', {}, [head('Logs'), el('div', { class: 'card table-wrap' }, [S.logs.length ? el('table', {}, [el('tbody', {}, S.logs.map(function (l) { var a = l.account ? acctOf(l.account) : null; return el('tr', {}, [el('td', { class: 'meta', text: ago(l.at) }), el('td', {}, [el('span', { class: 'badge ' + (l.level === 'ok' ? 'ok' : l.level === 'error' ? 'bad' : 'wait'), text: l.level })]), el('td', { text: (a ? a.name + ': ' : '') + l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  function showLogin() { $('shell').hidden = true; $('login').hidden = false; $('login-password').focus(); }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Trimtab': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { render(); $('main').focus(); });
  async function start() {
    try { if (DEMO) await demoSetup(); else await call('GET', '/api/state'); render(); } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
