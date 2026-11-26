// Hosted backend: Supabase (logins, saved lists, live updates). Same calls as
// store-local.js, so app.js doesn't know which one it is talking to.
//
// Supabase logins need an email, so a username maps to a made-up address
// (username@TR_CONFIG.emailDomain) that nobody ever types. Tables and access
// rules: sql/schema.sql. Any logged-in user reads every list; only the owner
// writes theirs.
(function () {
  'use strict';
  const CFG = window.TR_CONFIG || {};
  const sb = CFG.supabaseUrl && CFG.supabaseKey && window.supabase
    ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey)
    : null;
  const domain = CFG.emailDomain || 'example.com';
  const toEmail = (u) => String(u || '').trim().toLowerCase() + '@' + domain;
  const sameTime = (a, b) => a != null && b != null && Date.parse(a) === Date.parse(b);

  let me = null;                 // {id, username}
  let byName = {}, byId = {};    // usernames <-> login ids
  let channel = null;
  const listeners = new Set();
  const lastSaved = {};          // pool -> the updated_at we wrote, to skip our own echo

  function need() { if (!sb) throw new Error('Logins are not set up yet.'); }

  async function loadProfiles() {
    const { data, error } = await sb.from('profiles').select('id, username').order('username');
    if (error) throw new Error(error.message);
    byName = {}; byId = {};
    data.forEach((p) => { byName[p.username] = p.id; byId[p.id] = p.username; });
    return data;
  }

  function subscribe() {
    if (channel) return;
    channel = sb.channel('ranks-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ranks' }, async (msg) => {
        const row = (msg.new && msg.new.user_id) ? msg.new : msg.old;
        if (!row || !row.user_id || !row.pool) return;
        if (me && row.user_id === me.id && msg.new && sameTime(lastSaved[row.pool], msg.new.updated_at)) return;
        let who = byId[row.user_id];
        if (!who) { try { await loadProfiles(); } catch (e) { return; } who = byId[row.user_id]; }
        if (who) listeners.forEach((fn) => fn(who, row.pool));
      })
      .subscribe();
  }

  async function start(session) {
    const user = session && session.user;
    if (!user) { me = null; return null; }
    me = { id: user.id, username: String(user.email || '').split('@')[0] };
    try { await loadProfiles(); if (byId[user.id]) me.username = byId[user.id]; } catch (e) { /* listUsers retries */ }
    subscribe();
    return { username: me.username };
  }

  window.TRStore = {
    kind: 'supabase',
    ready: !!sb,
    async login(username, password) {
      need();
      const { data, error } = await sb.auth.signInWithPassword({ email: toEmail(username), password: password });
      if (error) throw new Error(/invalid/i.test(error.message) ? 'Wrong username or password.' : error.message);
      return start(data.session);
    },
    async logout() {
      if (!sb) return;
      if (channel) { sb.removeChannel(channel); channel = null; }
      me = null;
      await sb.auth.signOut();
    },
    async currentUser() {
      if (!sb) return null;
      if (me) return { username: me.username };
      const { data } = await sb.auth.getSession();
      return start(data && data.session);
    },
    async listUsers() {
      need();
      return (await loadProfiles()).map((p) => ({ username: p.username }));
    },
    async loadRanks(username, pool) {
      need();
      if (!byName[username]) await loadProfiles();
      const id = byName[username];
      if (!id) return null;
      const { data, error } = await sb.from('ranks').select('order_ids, updated_at')
        .eq('user_id', id).eq('pool', pool).maybeSingle();
      if (error) throw new Error(error.message);
      return data ? { order: data.order_ids, updated: data.updated_at } : null;
    },
    async saveRanks(pool, order) {
      need();
      if (!me) throw new Error('Logged out.');
      const updated = new Date().toISOString();
      lastSaved[pool] = updated;
      const { error } = await sb.from('ranks')
        .upsert({ user_id: me.id, pool: pool, order_ids: order, updated_at: updated }, { onConflict: 'user_id,pool' });
      if (error) throw new Error(error.message);
      return { order: order, updated: updated };
    },
    onRanksChanged(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
})();
