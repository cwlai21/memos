-- Run once in the Supabase SQL Editor (Project → SQL Editor → New query).
-- Creates the memos table and an attachments bucket, both locked down so
-- each signed-in user can only see and change their own rows/files.

create table if not exists memos (
  id          bigserial primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  content     text not null default '',
  tags        text[] not null default '{}',
  attachments jsonb not null default '[]',   -- [{path, name, type}]
  pinned      boolean not null default false,
  archived    boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists memos_user_created_idx on memos (user_id, archived, pinned desc, created_at desc);
create index if not exists memos_tags_idx on memos using gin (tags);

alter table memos enable row level security;

drop policy if exists "own memos" on memos;
create policy "own memos" on memos
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Keep updated_at current on edits (content/attachments only, so pinning,
-- archiving or a reminder being sent doesn't show the memo as "edited").
create or replace function memos_touch() returns trigger language plpgsql as $$
begin
  if (new.content, new.attachments) is distinct from (old.content, old.attachments) then
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists memos_touch on memos;
create trigger memos_touch before update on memos
  for each row execute function memos_touch();

-- Private bucket for images/files. Files live under <user_id>/...
insert into storage.buckets (id, name, public, file_size_limit)
values ('memo-attachments', 'memo-attachments', false, 10485760)
on conflict (id) do nothing;

drop policy if exists "own attachments" on storage.objects;
create policy "own attachments" on storage.objects
  for all to authenticated
  using (bucket_id = 'memo-attachments' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'memo-attachments' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------
-- Shared recaps (added later; safe to re-run this whole file).
-- A recap is a frozen snapshot of stats + the memos you chose to share.
-- Only you can create/list/delete them; anyone with the link can view
-- one through get_shared_recap(), but nobody can list them.
-- ---------------------------------------------------------------
create table if not exists recaps (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title      text not null default '',
  data       jsonb not null default '{}',
  created_at timestamptz not null default now()
);

alter table recaps enable row level security;

drop policy if exists "own recaps" on recaps;
create policy "own recaps" on recaps
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create or replace function get_shared_recap(recap_id uuid)
returns table (title text, data jsonb, created_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select r.title, r.data, r.created_at from recaps r where r.id = recap_id;
$$;

grant execute on function get_shared_recap(uuid) to anon, authenticated;

-- ---------------------------------------------------------------
-- Reminders (added later; safe to re-run this whole file).
-- remind_at: when the reminder is for; remind_lead: minutes before it to
-- email you; reminded_at: set by the reminder job once the email is sent.
-- ---------------------------------------------------------------
alter table memos add column if not exists remind_at   timestamptz;
alter table memos add column if not exists remind_lead integer not null default 60;
alter table memos add column if not exists reminded_at timestamptz;
create index if not exists memos_remind_idx on memos (user_id, remind_at) where remind_at is not null and reminded_at is null;

-- ---------------------------------------------------------------
-- Reliable scheduling (added later; safe to re-run this whole file).
-- GitHub's own cron runs hours late on small repos, so Supabase's pg_cron
-- decides *when* and asks GitHub to run the email job immediately
-- (workflow_dispatch). Needs a GitHub fine-grained token stored once in Vault:
--   select vault.create_secret('github_pat_…', 'github_dispatch_token');
-- (to replace it later: select vault.update_secret(id, 'github_pat_…') using the id
--  from vault.secrets where name = 'github_dispatch_token')
-- ---------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Per-user job bookkeeping written by the Action (e.g. when the last recap went out).
create table if not exists job_state (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key     text not null,
  value   timestamptz,
  primary key (user_id, key)
);
alter table job_state enable row level security;
drop policy if exists "own job_state" on job_state;
create policy "own job_state" on job_state
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Internal throttle state for the scheduler (no policies: only the functions below touch it).
create table if not exists cron_state (key text primary key, value timestamptz);
alter table cron_state enable row level security;

-- POST to GitHub's workflow_dispatch API with the token from Vault.
create or replace function dispatch_github_workflow(workflow text, inputs jsonb default '{}')
returns void language plpgsql security definer set search_path = public, extensions
as $$
declare tok text;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'github_dispatch_token';
  if tok is null then
    raise warning 'memos: github_dispatch_token missing in vault';
    return;
  end if;
  perform net.http_post(
    url     := 'https://api.github.com/repos/cwlai21/memos/actions/workflows/' || workflow || '/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || tok,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'memos-lite-pg-cron'),
    body    := jsonb_build_object('ref', 'main', 'inputs', inputs));
end $$;

-- Every minute: if any reminder is due and unsent, run the reminder job now
-- (at most once per 5 minutes while it's still pending).
create or replace function check_due_reminders()
returns void language plpgsql security definer set search_path = public, extensions
as $$
begin
  if exists (
       select 1 from memos
       where remind_at is not null and reminded_at is null and not archived
         and remind_at - make_interval(mins => remind_lead) <= now()
         and remind_at > now() - interval '12 hours')
     and not exists (
       select 1 from cron_state where key = 'reminders_dispatched' and value > now() - interval '5 minutes')
  then
    perform dispatch_github_workflow('reminders.yml');
    insert into cron_state (key, value) values ('reminders_dispatched', now())
      on conflict (key) do update set value = excluded.value;
  end if;
end $$;

-- These run only from pg_cron, never through the public API.
revoke all on function dispatch_github_workflow(text, jsonb) from public, anon, authenticated;
revoke all on function check_due_reminders() from public, anon, authenticated;

select cron.schedule('memos-reminders', '* * * * *', 'select public.check_due_reminders()');
-- Sundays 12:00 UTC = 20:00 Taipei; the job itself only sends every other week.
select cron.schedule('memos-recap', '0 12 * * 0',
  $$select public.dispatch_github_workflow('recap-email.yml', '{"force": "false"}')$$);

-- Keep the scheduler's logs small: the every-minute job adds a run record each time.
select cron.schedule('memos-cleanup', '30 3 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '3 days';
$$);
