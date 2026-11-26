// Tier Ranks: drag to rank players in nine position pools, with tier breaks,
// one saved list per login per pool, and a view-only side-by-side of anyone
// else's list with a live gap column.
//
// A saved list is an ordered array of ids: player ids ("h19755", "p19755") and
// tier breaks ("tier:abc123"). Rank = place among the players; tier = how many
// breaks sit above. Players in the pool but not in your list are Unranked.
//
// Side by side, both lists sit in one scroll area with fixed row heights, and a
// tier break in one list leaves a blank band in the other, so rank k is always
// level with rank k.
(function () {
  'use strict';
  const S = window.TRStore;
  const CFG = window.TR_CONFIG || {};
  const $app = document.getElementById('app');
  const $sheet = document.getElementById('sheet');
  const WIDE = window.matchMedia ? window.matchMedia('(min-width: 900px)') : { matches: true, addEventListener() {} };

  const pref = {
    get(k, d) { try { const v = localStorage.getItem('tr.pref.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('tr.pref.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isTier = (id) => typeof id === 'string' && id.startsWith('tier:');
  const newTierId = () => 'tier:' + Math.random().toString(36).slice(2, 10);
  const fmtNum = (v, d) => (v == null ? '–' : Number(v).toFixed(d));
  const money = (v) => (v == null ? '–' : (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(1));
  const fmtZ = (v) => (v == null ? '–' : Number(v).toFixed(2).replace('-', '−'));
  const fmtAvg = (v) => (v == null ? '–' : Number(v).toFixed(3).replace(/^0/, ''));

  // ── Columns ───────────────────────────────────────────────────────────────
  // ADP and $ always; the Stats and Z-scores views add the projected line or the
  // Draft Lab's z-scores. `first` is the direction of a column's first sort.
  const col = (key, label, w, first, get, fmt, title) => ({ key, label, w, first, get, fmt, title });
  const st = (k) => (p) => (p.stats || {})[k];
  const sc = (k, label, d, first, w) =>
    col('s:' + k, label, w || 46, first || -1, st(k), d === 'avg' ? fmtAvg : (v) => fmtNum(v, d));
  const zc = (k, label, w) =>
    col('s:' + k, label, w || 52, -1, st(k), fmtZ, 'Draft Lab z-score: per ' + (/^z_(w|k|era|whip)$/.test(k) ? 'IP' : 'PA') + ', against the rosterable pool');
  const BASE = [
    col('adp', 'ADP', 52, 1, (p) => p.adp, (v) => fmtNum(v, 1)),
    col('value', '$', 58, -1, (p) => p.value, null, 'Draft Lab value')
  ];
  const VIEWS = {
    basic: { h: [], p: [] },
    stats: {
      h: [sc('pa', 'PA', 0), sc('r', 'R', 0, -1, 42), sc('hr', 'HR', 0, -1, 42), sc('rbi', 'RBI', 0), sc('sb', 'SB', 0, -1, 42), sc('avg', 'AVG', 'avg', -1, 52)],
      p: [sc('ip', 'IP', 0), sc('w', 'W', 0, -1, 42), sc('k', 'K', 0), sc('sv', 'SV', 0, -1, 42), sc('era', 'ERA', 2, 1, 50), sc('whip', 'WHIP', 2, 1, 54)]
    },
    z: {
      h: [zc('z_r', 'Z-R'), zc('z_hr', 'Z-HR'), zc('z_rbi', 'Z-RBI', 56), zc('z_sb', 'Z-SB'), zc('z_avg', 'Z-AVG', 56),
          col('s:z_total', 'Z-Sum', 58, -1, st('z_total'), fmtZ, 'Draft Lab Z-Sum: the weighted z-scores plus playing time')],
      p: [zc('z_w', 'Z-W'), zc('z_k', 'Z-K'), zc('z_era', 'Z-ERA', 56), zc('z_whip', 'Z-WHIP', 60),
          col('s:z_total', 'Z-Sum', 58, -1, st('z_total'), fmtZ, 'Draft Lab Z-Sum: the weighted z-scores plus innings')]
    }
  };
  const VIEW_NAMES = [['basic', 'ADP & $'], ['stats', 'Stats'], ['z', 'Z-scores']];
  const ALL_COLS = BASE.concat(VIEWS.stats.h, VIEWS.stats.p, VIEWS.z.h, VIEWS.z.p);
  const colByKey = (key) => ALL_COLS.find((c) => c.key === key);

  const state = {
    meta: null, pools: [], players: {}, poolPlayers: {},
    me: null, users: [],
    pool: null, compare: null, view: 'basic',
    mine: {},        // pool -> {order, updated} | null (never saved)
    theirs: {},      // user -> pool -> {order, updated} | null
    loaded: {},      // "user|pool" -> true
    sort: { key: 'rank', dir: 1 },
    hl: null, confirmReplace: false, saveMsg: ''
  };
  const saveTimers = {};
  let sortables = [];
  let dragging = false, renderAfterDrag = false;

  const side = () => (state.pool === 'SP' || state.pool === 'RP' ? 'p' : 'h');
  // Side by side on a phone there is room for rank, name and the gap only.
  const compact = () => !!state.compare && !WIDE.matches;
  const mineCols = () => (compact() ? [] : BASE.concat(VIEWS[state.view][side()]));
  const theirCols = () => (compact() ? [] : BASE);

  // ── Data ──────────────────────────────────────────────────────────────────
  async function boot() {
    try {
      const res = await fetch(CFG.dataUrl || 'data/players.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      state.meta = d.meta; state.pools = d.pools;
      d.players.forEach((p) => { state.players[p.id] = p; });
      d.pools.forEach((pool) => { state.poolPlayers[pool] = d.players.filter((p) => p.pools.indexOf(pool) >= 0); });
    } catch (e) {
      $app.innerHTML = '<p class="fatal">Could not load the player data (' + esc(e.message) + ').</p>';
      return;
    }
    state.pool = pref.get('pool', state.pools[0]);
    if (state.pools.indexOf(state.pool) < 0) state.pool = state.pools[0];
    S.onRanksChanged(onRemoteChange);
    WIDE.addEventListener('change', () => { if (state.me) renderShell(); });
    window.addEventListener('resize', setScrollWidth);
    if (S.ready === false) { renderLogin('Logins aren’t set up yet.'); return; }
    try { state.me = await S.currentUser(); } catch (e) { state.me = null; }
    if (state.me) await enter(); else renderLogin();
  }

  async function enter() {
    state.users = (await S.listUsers()).map((u) => u.username);
    const c = pref.get('compare.' + state.me.username, null);
    state.compare = c && c !== state.me.username && state.users.indexOf(c) >= 0 ? c : null;
    const v = pref.get('view.' + state.me.username, 'basic');
    state.view = VIEWS[v] ? v : 'basic';
    await ensureLoaded();
    renderShell();
  }

  async function ensureLoaded() {
    const pool = state.pool, jobs = [];
    const km = state.me.username + '|' + pool;
    if (!state.loaded[km]) {
      jobs.push(S.loadRanks(state.me.username, pool).then((r) => { state.mine[pool] = r; state.loaded[km] = true; }));
    }
    if (state.compare) {
      const who = state.compare, kt = who + '|' + pool;
      if (!state.loaded[kt]) {
        jobs.push(S.loadRanks(who, pool).then((r) => { (state.theirs[who] = state.theirs[who] || {})[pool] = r; state.loaded[kt] = true; }));
      }
    }
    await Promise.all(jobs);
  }

  function inPool(id, pool) {
    const p = state.players[id];
    return !!p && p.pools.indexOf(pool) >= 0;
  }

  // A new list starts in ADP order; players with no ADP start Unranked.
  function seedOrder(pool) {
    return state.poolPlayers[pool].filter((p) => p.adp != null)
      .sort((a, b) => a.adp - b.adp || (b.value || 0) - (a.value || 0))
      .map((p) => p.id);
  }

  function listFor(rec, pool) {
    const order = rec && Array.isArray(rec.order) ? rec.order : seedOrder(pool);
    const shown = order.filter((id) => isTier(id) || inPool(id, pool));
    const rank = {}, tier = {}, ids = [];
    let t = 1;
    shown.forEach((id) => { if (isTier(id)) t++; else { ids.push(id); rank[id] = ids.length; tier[id] = t; } });
    const unranked = state.poolPlayers[pool].filter((p) => rank[p.id] == null)
      .sort((a, b) => (b.value == null ? -1e9 : b.value) - (a.value == null ? -1e9 : a.value));
    return { order, shown, ids, rank, tier, count: ids.length, unranked, seeded: !rec, updated: rec && rec.updated };
  }

  // Tier breaks between ranks: gaps[k] = the breaks just above rank k
  // (gaps[count + 1] holds any after the last player).
  function gapsOf(L) {
    const g = [[], []];
    let k = 1;
    L.shown.forEach((id) => { if (isTier(id)) g[k].push(id); else { k++; g[k] = []; } });
    return g;
  }

  // No break at the very top, no two breaks in a row.
  function normalize(order) {
    const out = [];
    order.forEach((id) => {
      if (isTier(id) && (!out.length || isTier(out[out.length - 1]))) return;
      out.push(id);
    });
    return out;
  }

  function setMine(order) {
    const pool = state.pool;
    state.mine[pool] = { order: normalize(order), updated: new Date().toISOString() };
    setSave('Saving…');
    clearTimeout(saveTimers[pool]);
    saveTimers[pool] = setTimeout(async () => {
      try { await S.saveRanks(pool, state.mine[pool].order); setSave('Saved'); }
      catch (e) { setSave('Not saved: ' + e.message, true); }
      saveTimers[pool] = null;
    }, 350);
    renderLists();
  }

  function setSave(msg, bad) {
    state.saveMsg = msg;
    const el = document.getElementById('saveMsg');
    if (el) { el.textContent = msg; el.classList.toggle('bad', !!bad); }
  }

  async function onRemoteChange(user, pool) {
    if (!state.me) return;
    if (user === state.me.username) {
      if (saveTimers[pool]) return;                    // our own pending save wins
      state.mine[pool] = await S.loadRanks(user, pool);
    } else if (user === state.compare) {
      (state.theirs[user] = state.theirs[user] || {})[pool] = await S.loadRanks(user, pool);
    } else return;
    if (pool !== state.pool) return;
    if (dragging) renderAfterDrag = true; else renderLists();
  }

  // ── Edits ─────────────────────────────────────────────────────────────────
  function current() { return listFor(state.mine[state.pool], state.pool); }

  function moveTo(id, k) {
    const order = current().order.filter((x) => x !== id);
    let r = 0, idx = order.length;
    for (let i = 0; i < order.length; i++) {
      const x = order[i];
      if (isTier(x) || !inPool(x, state.pool)) continue;
      if (++r === k) { idx = i; break; }
    }
    order.splice(idx, 0, id);
    setMine(order);
  }
  function tierAt(id) {
    const order = current().order.slice();
    const i = order.indexOf(id);
    if (i > 0) { order.splice(i, 0, newTierId()); setMine(order); }
  }
  function unrank(id) { setMine(current().order.filter((x) => x !== id)); }
  function removeTier(id) { setMine(current().order.filter((x) => x !== id)); }

  // "+ Tier break" drops a break at the top of what you are looking at, so on a
  // phone it lands where you are instead of at the bottom of a long list.
  function addTierBreak() {
    const head = document.querySelector('.col.mine .colhead');
    const rows = Array.prototype.slice.call(document.querySelectorAll('#ranked > .row'));
    if (!rows.length || !head) return;
    const top = head.getBoundingClientRect().bottom;
    let target = rows.find((el) => el.getBoundingClientRect().bottom > top + 8) || rows[0];
    if (target === rows[0] && rows[1]) target = rows[1];
    tierAt(target.dataset.id);
  }

  function commitFromDom() {
    const el = document.getElementById('ranked');
    if (!el) return;
    const ids = Array.prototype.map.call(el.children, (li) => li.dataset.id).filter(Boolean);
    const kept = current().order.filter((id) => !isTier(id) && !inPool(id, state.pool)); // not in today's data
    setMine(ids.concat(kept));
  }

  function sortVal(p, L, T) {
    const k = state.sort.key;
    if (k === 'name') return p.name;
    if (k === 'delta') return T && L.rank[p.id] != null && T.rank[p.id] != null ? T.rank[p.id] - L.rank[p.id] : null;
    const c = colByKey(k);
    return c ? c.get(p) : null;
  }

  function sortedPlayers(L, T) {
    const dir = state.sort.dir;
    return state.poolPlayers[state.pool].slice().map((p) => ({ p: p, v: sortVal(p, L, T) })).sort((a, b) => {
      const va = a.v, vb = b.v;
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
    });
  }

  function adoptSortedOrder() {
    const L = current(), T = theirList();
    const order = sortedPlayers(L, T).filter((x) => x.v != null).map((x) => x.p.id);
    state.sort = { key: 'rank', dir: 1 };
    state.confirmReplace = false;
    setMine(order);
  }

  function setSort(key) {
    const first = { rank: 1, name: 1, delta: -1 };
    if (key === 'rank') state.sort = { key: 'rank', dir: 1 };
    else if (state.sort.key === key) state.sort.dir *= -1;
    else state.sort = { key: key, dir: first[key] || (colByKey(key) || {}).first || -1 };
    state.confirmReplace = false;
    renderLists();
  }

  function theirList() {
    if (!state.compare) return null;
    return listFor((state.theirs[state.compare] || {})[state.pool], state.pool);
  }

  function closeCompare() {
    state.compare = null;
    pref.set('compare.' + state.me.username, null);
    state.hl = null;
    renderShell();
  }

  // ── Rendering ─────────────────────────────────────────────────────────────
  function renderLogin(msg) {
    closeSheet();
    $app.innerHTML =
      '<form class="login" id="loginForm" autocomplete="on">' +
        '<h1>Tier Ranks</h1>' +
        '<label>Username<input name="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>' +
        '<label>Password<input name="p" type="password" autocomplete="current-password" required></label>' +
        '<button class="btn primary" type="submit">Log in</button>' +
        '<p class="err" role="alert">' + (msg ? esc(msg) : '') + '</p>' +
        '<p class="hint">Accounts are invite-only.</p>' +
      '</form>';
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        state.me = await S.login(f.u.value, f.p.value);
        state.loaded = {}; state.mine = {}; state.theirs = {}; state.hl = null;
        await enter();
      } catch (err) { renderLogin(err.message); }
    });
  }

  function dataLine() {
    const m = state.meta || {}, s = m.settings || {};
    const when = m.built_at ? new Date(m.built_at.slice(0, 10) + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
    const adp = s.adp_used ? 'ADP last ' + s.adp_used.days + ' days' : '';
    return ['Draft Lab ' + when, s.systems_hitters, s.teams ? s.teams + ' teams' : '', adp].filter(Boolean).join(' · ');
  }

  function renderShell() {
    const others = state.users.filter((u) => u !== state.me.username);
    $app.innerHTML =
      '<header class="top">' +
        '<div class="brand">Tier Ranks</div>' +
        '<button class="meta-btn" data-act="about" title="About this data">' + esc(dataLine()) + '</button>' +
        '<div class="me"><span>' + esc(state.me.username) + '</span><button class="link" data-act="logout">Log out</button></div>' +
      '</header>' +
      '<nav class="pools" role="tablist">' + state.pools.map((p) =>
        '<button class="chip' + (p === state.pool ? ' on' : '') + '" data-pool="' + p + '" role="tab" aria-selected="' + (p === state.pool) + '">' + p + '</button>').join('') +
      '</nav>' +
      '<div class="toolbar">' +
        '<label class="cmp">Compare <select data-act="compare"><option value="">Off</option>' +
          others.map((u) => '<option value="' + esc(u) + '"' + (u === state.compare ? ' selected' : '') + '>' + esc(u) + '</option>').join('') +
        '</select></label>' +
        '<button class="btn" data-act="addTier">+ Tier break</button>' +
        (compact() ? '' : '<div class="seg" role="group" aria-label="Columns">' + VIEW_NAMES.map((v) =>
          '<button class="' + (state.view === v[0] ? 'on' : '') + '" data-view="' + v[0] + '" aria-pressed="' + (state.view === v[0]) + '">' + v[1] + '</button>').join('') + '</div>') +
        '<span class="save" id="saveMsg" aria-live="polite">' + esc(state.saveMsg) + '</span>' +
      '</div>' +
      '<div id="sortbar"></div>' +
      '<main class="panes" id="panes"></main>';
    const on = $app.querySelector('.chip.on');
    if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
    renderLists();
  }

  function sortBtn(key, label, cls, title) {
    const on = state.sort.key === key;
    const arrow = on && key !== 'rank' ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : '';
    return '<button class="sort ' + (cls || '') + (on ? ' on' : '') + '" data-sort="' + key + '"' +
      (title ? ' title="' + esc(title) + '"' : '') + '>' + label + arrow + '</button>';
  }

  function cell(c, p) {
    if (c.key === 'value') {
      return '<span class="c-num">' + (p.value_basis === 'adp'
        ? '<i title="Estimated from ADP, as in the Draft Lab">' + money(p.value) + '</i>' : money(p.value)) + '</span>';
    }
    return '<span class="c-num">' + c.fmt(c.get(p)) + '</span>';
  }

  function deltaCell(L, T, id) {
    if (!T) return '';
    const a = L.rank[id], b = T.rank[id];
    if (a == null || b == null) return '<span class="c-num c-delta na" title="Not ranked in both lists">–</span>';
    const d = b - a;
    const txt = d > 0 ? '+' + d : d < 0 ? '−' + (-d) : '0';
    return '<span class="c-num c-delta" title="' + esc(state.compare) + ' has this player at #' + b + '">' + txt + '</span>';
  }

  const band = (tier) => (tier ? (tier % 2 ? 't-odd' : 't-even') : 't-none');
  const nameCell = (p, cls) => '<span class="c-name' + (cls || '') + '" data-act="hl"><b>' + esc(p.name) + '</b><small>' +
    esc([p.team, p.pos].filter(Boolean).join(' · ')) + '</small></span>';

  function mineRow(p, rank, tier, drag, cols, delta) {
    return '<li class="row ' + band(tier) + '" data-id="' + p.id + '">' +
      (drag ? '<span class="handle sl0" aria-label="Drag to move">⠿</span>' : '<span class="handle off sl0"></span>') +
      '<button class="c-rank sl1" data-act="move" title="Move, or see the stat line">' + (rank == null ? '–' : rank) + '</button>' +
      nameCell(p, ' sl2') + cols.map((c) => cell(c, p)).join('') + (delta || '') +
    '</li>';
  }

  function theirRow(p, rank, tier, cols) {
    return '<li class="row ro ' + band(tier) + '" data-id="' + p.id + '">' +
      '<button class="c-rank" data-act="move" title="See the stat line, or move this player in your list">' + (rank == null ? '–' : rank) + '</button>' +
      nameCell(p) + cols.map((c) => cell(c, p)).join('') +
    '</li>';
  }

  const tierRow = (id, t) => '<li class="tier" data-id="' + id + '"><div class="tier-in">' +
    '<span class="handle" aria-label="Drag tier break">⠿</span><span class="tier-label">Tier ' + t + '</span>' +
    '<button class="x" data-act="rmTier" aria-label="Remove this tier break">×</button></div></li>';
  const tierRowRO = (id, t) => '<li class="tier ro"><div class="tier-in"><span class="tier-label">Tier ' + t + '</span></div></li>';
  const SPACER = '<li class="tier spacer" aria-hidden="true"></li>';
  const tierTop = '<div class="tier-top"><span class="tier-in">Tier 1</span></div>';

  // One list's ranked rows, with blank bands wherever the other list has a tier
  // break this one does not, so the two stay level.
  function rankedItems(L, O, rowFn, tierFn) {
    const g = gapsOf(L), go = O ? gapsOf(O) : null;
    const out = [];
    let t = 1;
    for (let k = 1; k <= L.count + 1; k++) {
      const own = g[k] || [];
      own.forEach((id) => { t++; out.push(tierFn(id, t)); });
      if (k > L.count) break;
      const want = go && k <= O.count ? (go[k] || []).length : 0;
      for (let i = own.length; i < want; i++) out.push(SPACER);
      out.push(rowFn(L.ids[k - 1], k, t));
    }
    return out.join('');
  }

  function grid(tracks, l1, l2) {
    return ' style="--grid:' + tracks.join(' ') + ';--l1:' + l1 + 'px;--l2:' + l2 + 'px"';
  }

  function titleBar(name, sub, close) {
    return '<div class="pane-title"><div class="pt-text"><b>' + esc(name) + '</b><small>' + esc(sub) + '</small></div>' +
      (close ? '<button class="pt-x" data-act="closeCompare" aria-label="Close ' + esc(name) + '’s list" title="Close">×</button>' : '') +
    '</div>';
  }

  function mineCol(L, T, sorted, cols) {
    const pool = state.pool, c = compact();
    const hw = c ? 28 : 36, rw = c ? 32 : 40;
    const tracks = [hw + 'px', rw + 'px', c ? 'minmax(0, 1fr)' : 'minmax(140px, 1fr)']
      .concat(cols.map((x) => x.w + 'px'), T ? [(c ? 38 : 46) + 'px'] : []);
    const head = '<div class="colhead">' +
      '<span class="handle off sl0"></span>' +
      sortBtn('rank', '#', 'c-rank sl1', 'Your order') +
      sortBtn('name', 'Player', 'c-name sl2') +
      cols.map((x) => sortBtn(x.key, x.label, 'c-num', x.title)).join('') +
      (T ? sortBtn('delta', 'Δ', 'c-num', 'Spots higher (+) or lower (−) you rank a player than ' + state.compare) : '') +
    '</div>';
    let body = '';
    if (!sorted) {
      const rows = rankedItems(L, T, (id, k, t) => mineRow(state.players[id], k, t, true, cols, deltaCell(L, T, id)), tierRow);
      if (L.seeded && !T) body += '<p class="note">Your ' + pool + ' list starts in ADP order. Drag it into your own order; it saves as you go.</p>';
      body += tierTop + '<ul class="list" id="ranked">' + rows + '</ul>' +
        '<div class="unranked-head"><span class="uh-in">Unranked <span class="n">' + L.unranked.length + '</span>' +
          (L.unranked.length ? ' <small>drag up, or tap the dash, to rank</small>' : '') + '</span></div>' +
        '<ul class="list unranked" id="unranked">' +
          L.unranked.map((p) => mineRow(p, null, 0, true, cols, deltaCell(L, T, p.id))).join('') + '</ul>';
    } else {
      body = '<ul class="list" id="ranked">' + sortedPlayers(L, T).map((x) =>
        mineRow(x.p, L.rank[x.p.id], L.tier[x.p.id] || 0, false, cols, deltaCell(L, T, x.p.id))).join('') + '</ul>';
    }
    if (pool === 'RP' && !c) body += '<p class="note">RP $ in <i>italics</i> is estimated from ADP, as in the Draft Lab.</p>';
    if (state.view === 'z' && !c) body += '<p class="note">Z-scores are the Draft Lab’s: each category per ' +
      (side() === 'p' ? 'inning' : 'plate appearance') + ', against the rosterable pool, so a big total can still read low. Z-Sum adds playing time.' +
      (pool === 'RP' ? ' Relievers are priced at ADP $, so they have none.' : '') + '</p>';
    const sub = 'your ' + pool + ' ranks' + (L.seeded && T ? ' · ADP order so far' : '');
    return '<section class="col mine"' + grid(tracks, hw, hw + rw) + '>' + titleBar(state.me.username, sub, false) + head + body + '</section>';
  }

  function theirCol(L, T, sorted, cols) {
    const who = state.compare, c = compact();
    const rw = c ? 32 : 40;
    const tracks = [rw + 'px', c ? 'minmax(0, 1fr)' : 'minmax(140px, 1fr)'].concat(cols.map((x) => x.w + 'px'));
    const head = '<div class="colhead"><span class="c-rank">#</span><span class="c-name">Player</span>' +
      cols.map((x) => '<span class="c-num">' + x.label + '</span>').join('') + '</div>';
    let body;
    if (!sorted) {
      body = tierTop + '<ul class="list">' + rankedItems(T, L, (id, k, t) => theirRow(state.players[id], k, t, cols), tierRowRO) + '</ul>' +
        (T.unranked.length ? '<div class="unranked-head"><span class="uh-in">Unranked <span class="n">' + T.unranked.length + '</span></span></div>' : '');
    } else {
      // Sorted, both sides follow your sort, so each row is the same player.
      body = '<ul class="list">' + sortedPlayers(L, T).map((x) => theirRow(x.p, T.rank[x.p.id], T.tier[x.p.id] || 0, cols)).join('') + '</ul>';
    }
    const sub = T.seeded ? 'not edited yet: ADP order' : 'updated ' + when(T.updated) + ' · view only';
    return '<section class="col theirs"' + grid(tracks, 0, rw) + '>' + titleBar(who, sub, true) + head + body + '</section>';
  }

  function when(iso) {
    if (!iso) return '';
    const d = new Date(iso), mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + ' min ago';
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function sortLabel(key) {
    if (key === 'name') return 'name';
    if (key === 'delta') return 'Δ';
    const c = colByKey(key);
    return c ? c.label : key;
  }

  function renderSortbar() {
    const bar = document.getElementById('sortbar');
    if (!bar) return;
    if (state.sort.key === 'rank') { bar.className = ''; bar.innerHTML = ''; return; }
    const canAdopt = state.sort.key !== 'name' && state.sort.key !== 'delta';
    bar.className = 'sortbar';
    bar.innerHTML = state.confirmReplace
      ? '<span>Replace your ' + state.pool + ' ranks and tier breaks with this order?</span>' +
        '<button class="btn danger" data-act="adoptYes">Replace</button><button class="btn" data-act="adoptNo">Cancel</button>'
      : '<span>Sorted by ' + esc(sortLabel(state.sort.key)) + '. Dragging is off.</span>' +
        '<button class="btn" data-act="backToMine">My order</button>' +
        (canAdopt ? '<button class="btn" data-act="adoptOrder">Use this order</button>' : '');
  }

  function setScrollWidth() {
    const sc = document.querySelector('#panes > .scroll');
    if (sc) sc.style.setProperty('--sw', sc.clientWidth + 'px');
  }

  function renderLists() {
    const panes = document.getElementById('panes');
    if (!panes) return;
    const old = panes.querySelector('.scroll');
    const keep = old ? [old.scrollTop, old.scrollLeft] : null;
    const L = current(), T = theirList();
    const cols = mineCols();
    const k = state.sort.key;
    const visible = k === 'rank' || k === 'name' || (k === 'delta' && T) || cols.some((x) => x.key === k);
    if (!visible) state.sort = { key: 'rank', dir: 1 };
    const sorted = state.sort.key !== 'rank';
    panes.className = 'panes' + (T ? ' comparing' : '') + (compact() ? ' compact' : '');
    panes.innerHTML = '<div class="scroll"><div class="cols">' + mineCol(L, T, sorted, cols) +
      (T ? theirCol(L, T, sorted, theirCols()) : '') + '</div></div>';
    const sc = panes.querySelector('.scroll');
    if (keep) { sc.scrollTop = keep[0]; sc.scrollLeft = keep[1]; }
    setScrollWidth();
    renderSortbar();
    const add = document.querySelector('[data-act="addTier"]');
    if (add) add.disabled = sorted;
    wireSortable(sorted);
    applyHighlight(null);
  }

  function wireSortable(sorted) {
    sortables.forEach((s) => s.destroy());
    sortables = [];
    if (sorted || typeof Sortable === 'undefined') return;
    const opts = {
      group: 'ranks', handle: '.handle', draggable: '.row, .tier:not(.spacer)', animation: 120,
      ghostClass: 'ghost', chosenClass: 'chosen',
      scroll: true, scrollSensitivity: 90, scrollSpeed: 18, bubbleScroll: true,
      onStart: () => { dragging = true; },
      onEnd: () => { dragging = false; renderAfterDrag = false; commitFromDom(); }
    };
    const r = document.getElementById('ranked'), u = document.getElementById('unranked');
    if (r) sortables.push(Sortable.create(r, opts));
    if (u) sortables.push(Sortable.create(u, Object.assign({}, opts, { sort: false })));
  }

  // Tap a name: that player lights up in both lists, and the view moves to
  // them in the other list.
  function applyHighlight(fromCol) {
    Array.prototype.forEach.call(document.querySelectorAll('.row.hl'), (el) => el.classList.remove('hl'));
    if (!state.hl) return;
    const sel = '.row[data-id="' + state.hl + '"]';
    Array.prototype.forEach.call(document.querySelectorAll(sel), (el) => el.classList.add('hl'));
    if (fromCol) {
      const other = document.querySelector((fromCol === 'mine' ? '.col.theirs ' : '.col.mine ') + sel);
      if (other) other.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  // ── Sheets (a player's line and moves, about the data) ────────────────────
  function statBlock(p) {
    const h = p.side === 'h', s = p.stats || {};
    const cats = h ? [['r', 'R'], ['hr', 'HR'], ['rbi', 'RBI'], ['sb', 'SB'], ['avg', 'AVG']]
                   : [['w', 'W'], ['k', 'K'], ['sv', 'SV'], ['era', 'ERA'], ['whip', 'WHIP']];
    const fmt = (k, v) => (k === 'avg' ? fmtAvg(v) : k === 'era' || k === 'whip' ? fmtNum(v, 2) : fmtNum(v, 0));
    const hasZ = s.z_total != null;
    const line = [h ? 'PA ' + fmtNum(s.pa, 0) : 'IP ' + fmtNum(s.ip, 0), 'ADP ' + fmtNum(p.adp, 1),
      '$ ' + money(p.value).replace('$', ''), hasZ ? 'Z-Sum ' + fmtZ(s.z_total) : ''].filter(Boolean).join(' · ');
    return '<table class="statline"><thead><tr><th></th>' + cats.map((c) => '<th>' + c[1] + '</th>').join('') + '</tr></thead><tbody>' +
      '<tr><th>Proj</th>' + cats.map((c) => '<td>' + fmt(c[0], s[c[0]]) + '</td>').join('') + '</tr>' +
      (hasZ ? '<tr><th>Z</th>' + cats.map((c) => '<td>' + (c[0] === 'sv' ? '' : fmtZ(s['z_' + c[0]])) + '</td>').join('') + '</tr>' : '') +
      '</tbody></table><p class="sheet-line">' + esc(line) + (p.value_basis === 'adp' ? ' (from ADP; relievers have no z-scores)' : '') + '</p>';
  }

  function openMoveSheet(id) {
    const p = state.players[id], L = current(), T = theirList();
    const r = L.rank[id], n = L.count;
    const where = [r ? 'your #' + r : 'unranked by you', T ? state.compare + ' ' + (T.rank[id] ? '#' + T.rank[id] : 'unranked') : '']
      .filter(Boolean).join(' · ');
    $sheet.innerHTML =
      '<div class="sheet-card" role="dialog" aria-modal="true" aria-label="' + esc(p.name) + '">' +
        '<div class="sheet-title"><b>' + esc(p.name) + '</b><small>' + esc([p.team, p.pos].filter(Boolean).join(' · ')) +
          ' · ' + esc(where) + '</small></div>' +
        statBlock(p) +
        '<form class="sheet-move" data-id="' + id + '">' +
          '<label>' + (r ? 'Move to rank' : 'Add at rank') +
            ' <input name="to" type="number" inputmode="numeric" min="1" max="' + (r ? n : n + 1) + '" value="' + (r || n + 1) + '"></label>' +
          '<button class="btn primary" type="submit">' + (r ? 'Move' : 'Add') + '</button>' +
        '</form>' +
        (r && r > 1 ? '<button class="btn wide" data-sheet="tier">Start a new tier at this player</button>' : '') +
        (r ? '<button class="btn wide" data-sheet="unrank">Move to Unranked</button>' : '') +
        '<button class="btn wide quiet" data-sheet="close">Close</button>' +
      '</div>';
    $sheet.dataset.id = id;
    $sheet.classList.add('open');
  }

  function openAbout() {
    const m = state.meta || {}, s = m.settings || {}, c = m.counts || {};
    const item = (k, v) => (v == null || v === '' ? '' : '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>');
    const pools = c.pools ? state.pools.map((p) => p + ' ' + c.pools[p]).join(', ') : '';
    $sheet.innerHTML =
      '<div class="sheet-card about" role="dialog" aria-modal="true" aria-label="About this data">' +
        '<div class="sheet-title"><b>About this data</b><small>One run of the Draft Lab, ' + esc(m.built_at || '') + '</small></div>' +
        '<dl>' +
          item('League', s.league) +
          item('Projections', s.projections) +
          item('Blend', s.blend) +
          item('ADP rule', s.adp_rule) +
          item('ADP used', s.adp_used && s.adp_used.receipt + ' (' + s.adp_used.drafts + ' drafts)') +
          item('First try', s.adp_first_try && s.adp_first_try.receipt + ' (' + s.adp_first_try.drafts + ' drafts)') +
          item('Z-scores', m.z_scores) +
          item('Players per pool', pools) +
        '</dl>' +
        '<button class="btn wide quiet" data-sheet="close">Close</button>' +
      '</div>';
    $sheet.classList.add('open');
  }

  function closeSheet() { $sheet.classList.remove('open'); $sheet.innerHTML = ''; }

  // ── Events ────────────────────────────────────────────────────────────────
  $app.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act],[data-pool],[data-sort],[data-view]');
    if (!el || !$app.contains(el)) return;
    if (el.dataset.pool) {
      if (el.dataset.pool === state.pool) return;
      state.pool = el.dataset.pool; pref.set('pool', state.pool);
      state.sort = { key: 'rank', dir: 1 }; state.hl = null; state.confirmReplace = false;
      await ensureLoaded(); renderShell();
      return;
    }
    if (el.dataset.sort) { setSort(el.dataset.sort); return; }
    if (el.dataset.view) {
      state.view = el.dataset.view; pref.set('view.' + state.me.username, state.view);
      renderShell();
      return;
    }
    const li = el.closest('li');
    switch (el.dataset.act) {
      case 'logout': await S.logout(); state.me = null; renderLogin(); break;
      case 'about': openAbout(); break;
      case 'addTier': addTierBreak(); break;
      case 'closeCompare': closeCompare(); break;
      case 'rmTier': removeTier(li.dataset.id); break;
      case 'move': openMoveSheet(li.dataset.id); break;
      case 'hl':
        state.hl = state.hl === li.dataset.id ? null : li.dataset.id;
        applyHighlight(el.closest('.col.theirs') ? 'theirs' : 'mine');
        break;
      case 'backToMine': setSort('rank'); break;
      case 'adoptOrder': state.confirmReplace = true; renderSortbar(); break;
      case 'adoptNo': state.confirmReplace = false; renderSortbar(); break;
      case 'adoptYes': adoptSortedOrder(); break;
    }
  });

  $app.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-act="compare"]')) return;
    state.compare = e.target.value || null;
    pref.set('compare.' + state.me.username, state.compare);
    state.hl = null;
    await ensureLoaded();
    renderShell();
  });

  $sheet.addEventListener('click', (e) => {
    if (e.target === $sheet) { closeSheet(); return; }
    const b = e.target.closest('[data-sheet]');
    if (!b) return;
    const id = $sheet.dataset.id;
    if (b.dataset.sheet === 'tier') tierAt(id);
    if (b.dataset.sheet === 'unrank') unrank(id);
    closeSheet();
  });
  $sheet.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target, id = f.dataset.id;
    const k = parseInt(f.to.value, 10);
    if (!Number.isFinite(k) || k < 1) return;
    moveTo(id, k);
    closeSheet();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

  boot();
})();
