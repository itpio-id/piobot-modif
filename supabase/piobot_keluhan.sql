-- Keluhan pelanggan lewat PioBot (spec .scratch/tiketing-keluhan, Revisi 2026-12-03 R3 + R4).
-- Jalankan setelah piobot_customers.sql. Semua tabel hanya untuk service_role (server web), tidak untuk browser.
begin;

-- R3: member itpio.id (login Google di itpio.id) dibuat otomatis sebagai pelanggan, tanpa nomor WhatsApp dulu.
alter table public.piobot_customers alter column whatsapp drop not null;
alter table public.piobot_customers add column if not exists itpio_user_id text;
create unique index if not exists piobot_customers_itpio_user_key on public.piobot_customers (itpio_user_id);

-- Data kebijakan resmi yang boleh disebut PioBot ke pelanggan. Topik tanpa baris di sini = dialihkan ke Admin.
create table if not exists public.piobot_policies (
  topic text primary key check (char_length(topic) between 2 and 60),
  content text not null check (char_length(content) between 1 and 4000),
  valid_from date not null default current_date,
  updated_by text not null default 'owner',
  updated_at timestamptz not null default now()
);

-- Satu percakapan keluhan = satu tiket bernomor (KLH-YYMM-XXXX).
-- status: bot (PioBot menjawab) → menunggu_admin (dialihkan, PioBot diam) → selesai.
create table if not exists public.piobot_complaints (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^KLH-[0-9]{4}-[A-Z0-9]{4}$'),
  customer_username text references public.piobot_customers (username) on delete set null,
  visitor_key text check (visitor_key is null or char_length(visitor_key) = 64),
  name text check (name is null or char_length(name) <= 100),
  whatsapp text check (whatsapp is null or whatsapp ~ '^62[0-9]{8,13}$'),
  service text check (service is null or char_length(service) <= 80),
  status text not null default 'bot' check (status in ('bot', 'menunggu_admin', 'selesai')),
  escalation_reason text check (escalation_reason is null or char_length(escalation_reason) <= 200),
  escalated_at timestamptz,
  bot_failures integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists piobot_complaints_status_idx on public.piobot_complaints (status, updated_at desc);
create index if not exists piobot_complaints_customer_idx on public.piobot_complaints (customer_username);
create index if not exists piobot_complaints_visitor_idx on public.piobot_complaints (visitor_key);

create table if not exists public.piobot_complaint_messages (
  id bigint generated always as identity primary key,
  complaint_id uuid not null references public.piobot_complaints (id) on delete cascade,
  role text not null check (role in ('pelanggan', 'piobot', 'admin')),
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists piobot_complaint_messages_idx on public.piobot_complaint_messages (complaint_id, id);

alter table public.piobot_policies enable row level security;
alter table public.piobot_complaints enable row level security;
alter table public.piobot_complaint_messages enable row level security;
revoke all on public.piobot_policies, public.piobot_complaints, public.piobot_complaint_messages from public, anon, authenticated;
grant select, insert, update, delete on public.piobot_policies to service_role;
grant select, insert, update on public.piobot_complaints, public.piobot_complaint_messages to service_role;

commit;
notify pgrst, 'reload schema';
