-- Batas permintaan yang tahan restart server (chat per akun, percobaan login per IP).
-- Jalankan sekali di Supabase SQL Editor. Tanpa migrasi ini server memakai batas di memori.
begin;

create table if not exists public.piobot_rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);

alter table public.piobot_rate_limits enable row level security;
revoke all on public.piobot_rate_limits from anon, authenticated;

-- Tambah satu hit untuk key di jendela waktu sekarang, kembalikan jumlah hit di jendela itu.
create or replace function public.piobot_rate_hit(p_key text, p_window_seconds integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into public.piobot_rate_limits (key, window_start, hits)
  values (p_key, v_window, 1)
  on conflict (key, window_start) do update set hits = public.piobot_rate_limits.hits + 1
  returning hits into v_hits;

  -- Bersihkan jendela lama sesekali agar tabel tidak membengkak.
  if random() < 0.02 then
    delete from public.piobot_rate_limits where window_start < now() - interval '1 day';
  end if;

  return v_hits;
end;
$$;

revoke all on function public.piobot_rate_hit(text, integer) from public, anon, authenticated;
grant execute on function public.piobot_rate_hit(text, integer) to service_role;

commit;
