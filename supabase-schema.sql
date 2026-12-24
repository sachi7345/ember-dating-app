-- Ember Dating App — Supabase Schema & Storage Setup
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> Run.
-- Uses Row Level Security (RLS) so ONLY your server's SUPABASE_SERVICE_ROLE_KEY can read/write data.

create table if not exists public.ember_meta (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.ember_users (
  id text primary key,
  email text unique not null,
  gender text not null check (gender in ('man', 'woman')),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_ember_users_gender on public.ember_users(gender);
create index if not exists idx_ember_users_email on public.ember_users(email);

create table if not exists public.ember_reports (
  id text primary key,
  status text not null default 'open',
  ts bigint not null,
  data jsonb not null
);

create table if not exists public.ember_upi_payments (
  id text primary key,
  status text not null default 'pending',
  ts bigint not null,
  data jsonb not null
);

create table if not exists public.ember_verifications (
  id text primary key,
  user_id text not null,
  status text not null default 'pending',
  ts bigint not null,
  data jsonb not null
);
create index if not exists idx_ember_verifications_user on public.ember_verifications(user_id);

-- Lock down all tables from public anon access (backend uses service_role key which bypasses RLS)
alter table public.ember_meta enable row level security;
alter table public.ember_users enable row level security;
alter table public.ember_reports enable row level security;
alter table public.ember_upi_payments enable row level security;
alter table public.ember_verifications enable row level security;

-- Create Storage buckets:
-- 1. ember-uploads (public read for profile photos, chat photos, voice notes)
-- 2. ember-kyc-private (PRIVATE — only backend service_role can read/write/delete)
insert into storage.buckets (id, name, public)
values ('ember-uploads', 'ember-uploads', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('ember-kyc-private', 'ember-kyc-private', false)
on conflict (id) do nothing;
