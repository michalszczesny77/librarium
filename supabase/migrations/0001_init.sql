-- 0001_init.sql
-- Librarium: cloud sync foundation.
-- Contents:
--   1. Table public.librarium_state (JSONB, one row per Google account) + RLS.
--   2. updated_at trigger.
--   3. Private Storage bucket "librarium" + RLS policies on storage.objects.
--
-- Run: Supabase Dashboard -> SQL Editor -> New query -> paste this file -> Run.
-- The file is idempotent and can be executed again without errors.
--
-- Security: RLS is the only access gate. The client uses only the public
-- publishable (or legacy anon) key. Keep privileged keys out of the frontend,
-- repository, and environment files.

-- ---------------------------------------------------------------------------
-- 1. Library state table
-- ---------------------------------------------------------------------------
create table if not exists public.librarium_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

comment on table public.librarium_state is
  'Librarium: full user state (JSONB), one row per auth.users account.';
comment on column public.librarium_state.state is
  'JSON: { schemaVersion, updatedAt, books, notes, settings }.';
comment on column public.librarium_state.updated_at is
  'Set by default on INSERT and by trigger on every UPDATE.';

-- RLS: each user can read and change only their own row (auth.uid() = user_id).
alter table public.librarium_state enable row level security;

-- Table privileges: authenticated gets CRUD limited by RLS.
grant usage on schema public to authenticated;
revoke all on table public.librarium_state from anon;
revoke all on table public.librarium_state from authenticated;
grant select, insert, update, delete on table public.librarium_state to authenticated;

drop policy if exists "librarium_state_select_own" on public.librarium_state;
create policy "librarium_state_select_own"
  on public.librarium_state
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "librarium_state_insert_own" on public.librarium_state;
create policy "librarium_state_insert_own"
  on public.librarium_state
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "librarium_state_update_own" on public.librarium_state;
create policy "librarium_state_update_own"
  on public.librarium_state
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "librarium_state_delete_own" on public.librarium_state;
create policy "librarium_state_delete_own"
  on public.librarium_state
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- 2. updated_at trigger
-- ---------------------------------------------------------------------------
create or replace function public.librarium_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists librarium_state_set_updated_at on public.librarium_state;
create trigger librarium_state_set_updated_at
  before update on public.librarium_state
  for each row
  execute function public.librarium_set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Storage: private bucket for note attachments and custom covers
-- ---------------------------------------------------------------------------
-- Object paths:
--   {user_id}/note-attachments/{book_id}/{attachment_id}.{ext}
--   {user_id}/covers/{book_id}/{file_id}.{ext}
--
-- The bucket is private (public = false). Limits: 20 MB per file (PDF up to
-- 20 MB; images up to 8 MB validated by the app) and only JPEG/PNG/WebP/GIF/PDF.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'librarium',
  'librarium',
  false,
  20971520,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']
)
on conflict (id) do nothing;

-- RLS on storage.objects is enabled by default in Supabase.
-- Policies require the first path segment to equal auth.uid() (the user folder).
-- select is needed for listing, downloading, and createSignedUrl;
-- insert for upload; update for upsert; delete for removal.

drop policy if exists "librarium_storage_select_own" on storage.objects;
create policy "librarium_storage_select_own"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'librarium'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "librarium_storage_insert_own" on storage.objects;
create policy "librarium_storage_insert_own"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'librarium'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "librarium_storage_update_own" on storage.objects;
create policy "librarium_storage_update_own"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'librarium'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'librarium'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "librarium_storage_delete_own" on storage.objects;
create policy "librarium_storage_delete_own"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'librarium'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
