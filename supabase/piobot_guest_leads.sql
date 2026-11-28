begin;
-- Tamu PioAssist: data kontak wajib sebelum chat dengan PioBot.
create table if not exists public.piobot_guest_leads (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 60),
  email text not null check (email = lower(email) and char_length(email) <= 254),
  whatsapp text not null check (whatsapp ~ '^62[0-9]{8,13}$'),
  service text not null check (char_length(service) between 2 and 60),
  complaint text not null default '',
  source text not null default 'pioassist' check (source in ('pioassist','itpio.id','google')),
  created_at timestamptz not null default now()
);
alter table public.piobot_guest_leads drop constraint if exists piobot_guest_leads_complaint_check;
alter table public.piobot_guest_leads add constraint piobot_guest_leads_complaint_check check (char_length(complaint) <= 2000);
create index if not exists piobot_guest_leads_created_idx on public.piobot_guest_leads (created_at desc);
alter table public.piobot_guest_leads enable row level security;
revoke all on public.piobot_guest_leads from public, anon, authenticated;
grant select, insert on public.piobot_guest_leads to service_role;
commit;
