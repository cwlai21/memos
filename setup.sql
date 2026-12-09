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
