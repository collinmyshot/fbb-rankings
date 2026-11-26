// Settings for both ways of running the app.
//
// index.html (the live site) talks to Supabase: supabaseUrl and supabaseKey
// come from Supabase > Project Settings > API Keys. The publishable ("anon")
// key is meant to sit in public code; the secret / service_role key never goes
// here. A username logs in as username@emailDomain, an address nobody types.
//
// local.html (testing on this computer) keeps logins and lists in the browser.
// Changing ranksReset wipes every saved list there once, so each pool goes back
// to ADP order. On the live site, sql/reset_ranks.sql does the same.
window.TR_CONFIG = {
  dataUrl: 'data/players.json',
  supabaseUrl: '',
  supabaseKey: '',
  emailDomain: 'example.com',
  ranksReset: '2026-11-25 test run 2'
};
