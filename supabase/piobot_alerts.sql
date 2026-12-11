-- Alert error aplikasi (tiket migrasi 12). Jalankan sekali di Supabase SQL Editor; aman diulang.
-- Sumber: workflow n8n yang gagal (lewat RPC piobot_agent_alert dengan secret agen) dan error chat/API yang
-- berulang (server web, service role). Cron pengingat tiap menit mengirim tiap alert sekali ke HP Owner.
-- Isi alert sudah dibersihkan dari kunci, token, email, dan nomor telepon sebelum disimpan.

create table if not exists public.piobot_system_alerts (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique,
  source text not null check (source in ('n8n', 'chat', 'api')),
  title text not null,
  detail text,
  hits integer not null default 1,
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  notified_at timestamptz
);

create index if not exists piobot_system_alerts_pending on public.piobot_system_alerts (created_at) where notified_at is null;

alter table public.piobot_system_alerts enable row level security;
revoke all on public.piobot_system_alerts from public, anon, authenticated;
grant all on public.piobot_system_alerts to service_role;

-- Dipanggil workflow error n8n (pbErrorAlert0001). Kunci dedupe = workflow + jam, jadi workflow yang gagal tiap
-- menit menghasilkan satu alert per jam; kegagalan berikutnya hanya menambah hitungan.
create or replace function public.piobot_agent_alert(p_source text, p_title text, p_detail text, p_key text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
begin
  if coalesce(p_source, '') not in ('n8n', 'chat', 'api') or char_length(btrim(coalesce(p_key, ''))) < 3 then
    raise exception 'alert tidak valid' using errcode = '22023';
  end if;
  insert into public.piobot_system_alerts (dedupe_key, source, title, detail)
  values (left(p_key, 300), p_source, left(btrim(coalesce(nullif(p_title, ''), 'Error aplikasi')), 200), left(p_detail, 600))
  on conflict (dedupe_key) do update set hits = piobot_system_alerts.hits + 1, last_at = now();
  return true;
end $$;

revoke all on function public.piobot_agent_alert(text, text, text, text) from public;
grant execute on function public.piobot_agent_alert(text, text, text, text) to anon, service_role;
