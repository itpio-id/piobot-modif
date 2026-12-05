-- Aplikasi Android PioBot (spec-v2-prioritas-apk.md bagian 6, tahap 3).
-- HP yang login, notifikasi FCM beserta tanda terimanya, dan catatan tindakan dari HP.
-- Jalankan di SQL Editor Supabase SETELAH piobot_keluhan_v2.sql dan piobot_blueprint_acc.sql.
-- Aman dijalankan ulang; hanya menambah. Hanya server (service role) yang membaca/menulis tabel ini.

begin;

-- Satu baris = satu HP yang login. Token sesi tidak disimpan, hanya hash SHA-256-nya.
create table if not exists public.piobot_app_devices (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  role text not null check (role in ('owner', 'piocheck')),
  email text,
  username text,
  credential_updated_at text,
  name text not null default 'HP Android',
  app_version text,
  fcm_token text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  foreground_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by text
);
create index if not exists piobot_app_devices_active_idx on public.piobot_app_devices (role) where revoked_at is null;
-- Penanda HP (hash ANDROID_ID): satu HP satu sesi aktif.
alter table public.piobot_app_devices add column if not exists install_id text;
create index if not exists piobot_app_devices_install_idx on public.piobot_app_devices (install_id) where revoked_at is null;

-- Notifikasi yang dikirim ke HP. received_at diisi aplikasi ("notif diterima").
-- Urgent/Hard yang belum diterima 10 menit dikirim ulang oleh /api/cron/reminders.
create table if not exists public.piobot_app_deliveries (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.piobot_app_devices(id) on delete cascade,
  dedupe_key text not null,
  priority text not null,
  payload jsonb not null default '{}'::jsonb,
  attempts int not null default 0,
  sent_at timestamptz,
  received_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  unique (device_id, dedupe_key)
);
create index if not exists piobot_app_deliveries_pending_idx on public.piobot_app_deliveries (sent_at) where received_at is null;

-- Tiap tindakan dari aplikasi (dan pencabutan HP dari web): siapa, apa, kapan, dari HP mana.
create table if not exists public.piobot_app_actions (
  id bigint generated always as identity primary key,
  device_id uuid references public.piobot_app_devices(id) on delete set null,
  actor text not null,
  route text not null,
  action text,
  target text,
  status int,
  created_at timestamptz not null default now()
);
create index if not exists piobot_app_actions_created_idx on public.piobot_app_actions (created_at desc);

alter table public.piobot_app_devices enable row level security;
alter table public.piobot_app_deliveries enable row level security;
alter table public.piobot_app_actions enable row level security;
revoke all on public.piobot_app_devices, public.piobot_app_deliveries, public.piobot_app_actions from anon, authenticated;

commit;
