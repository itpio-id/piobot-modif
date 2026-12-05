-- Tiket keluhan v2: prioritas Urgent/Hard/Medium/Low (spec .scratch/tiketing-keluhan/spec-v2-prioritas-apk.md).
-- Jalankan setelah piobot_keluhan.sql. Aman dijalankan ulang.
begin;

alter table public.piobot_complaints add column if not exists priority text not null default 'low';
alter table public.piobot_complaints drop constraint if exists piobot_complaints_priority_check;
alter table public.piobot_complaints add constraint piobot_complaints_priority_check check (priority in ('low', 'medium', 'hard', 'urgent'));
alter table public.piobot_complaints add column if not exists priority_reason text check (priority_reason is null or char_length(priority_reason) <= 200);
-- Kapan Owner/PioCheck pertama kali membalas, kapan dikabarkan, kapan dikabarkan ulang, kapan dibuka Owner.
alter table public.piobot_complaints add column if not exists first_response_at timestamptz;
alter table public.piobot_complaints add column if not exists notified_at timestamptz;
alter table public.piobot_complaints add column if not exists renotified_at timestamptz;
alter table public.piobot_complaints add column if not exists seen_at timestamptz;
-- Ditandai "perlu dicek" (mis. Urgent ke-4 dari pengunjung yang sama dalam sehari, atau pesan yang mencoba mengubah aturan).
alter table public.piobot_complaints add column if not exists flagged boolean not null default false;

create index if not exists piobot_complaints_priority_idx on public.piobot_complaints (priority, status, updated_at desc);
create index if not exists piobot_complaints_notify_idx on public.piobot_complaints (notified_at) where notified_at is null;

-- Catatan siapa melakukan apa pada tiket (balas, selesai, kembalikan, ubah prioritas).
create table if not exists public.piobot_complaint_actions (
  id bigint generated always as identity primary key,
  complaint_id uuid not null references public.piobot_complaints (id) on delete cascade,
  actor text not null check (char_length(actor) between 1 and 120),
  action text not null check (action in ('balas', 'selesai', 'kembalikan', 'prioritas')),
  detail text check (detail is null or char_length(detail) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists piobot_complaint_actions_idx on public.piobot_complaint_actions (complaint_id, id);
alter table public.piobot_complaint_actions enable row level security;
revoke all on public.piobot_complaint_actions from public, anon, authenticated;
grant select, insert on public.piobot_complaint_actions to service_role;

commit;
notify pgrst, 'reload schema';
