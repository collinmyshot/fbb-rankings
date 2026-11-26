-- Start every login over: deletes every saved list, so each pool goes back to
-- ADP order the next time anyone opens it. Logins and usernames are kept.
-- Paste into Supabase > SQL Editor and press Run.
delete from public.ranks;
