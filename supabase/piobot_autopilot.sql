-- PioBot Autopilot: PioStudio dan PioLearn membuat materi sendiri, PioBot memberi kabar ke Owner/PioCheck.
-- Jalankan SETELAH pioassist_phase1.sql dan piobot_unified_workspace.sql. Aman diulang, hanya menambah.
--
--   1. Jenis tiket baru `plmateri` (materi kelas PioLearn), agennya `piolearn`.
--   2. RPC piobot_agent_create memetakan jenis pl* ke agen piolearn.
--   3. RPC piobot_agent_autopilot: membuat tiket otomatis (request.auto = true) HANYA bila tiket otomatis
--      jenis yang sama yang masih terbuka kurang dari 2, supaya antrean ACC tidak menumpuk saat Owner sibuk.
--   4. piobot_push_subscriptions.role: 'owner' (kalender + kabar tiket) atau 'piocheck' (kabar tiket saja).

begin;

alter table public.piobot_tickets drop constraint if exists piobot_tickets_kind_check;
alter table public.piobot_tickets add constraint piobot_tickets_kind_check
  check (kind in ('help', 'psdraft', 'psmedia', 'pspost', 'plmateri'));

create or replace function public.piobot_agent_create(p_kind text, p_title text, p_request jsonb default '{}'::jsonb)
returns public.piobot_tickets
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
  new_row public.piobot_tickets;
begin
  insert into public.piobot_tickets (agent, kind, title, request, created_by)
  values (
    case when p_kind = 'help' then 'piobot' when p_kind like 'pl%' then 'piolearn' else 'piostudio' end,
    p_kind, left(p_title, 200), coalesce(p_request, '{}'::jsonb), agent_name)
  returning * into new_row;
  insert into public.piobot_ticket_events (ticket_id, actor, action) values (new_row.id, agent_name, 'create');
  return new_row;
end $$;

create or replace function public.piobot_agent_autopilot(p_kind text, p_title text, p_request jsonb default '{}'::jsonb)
returns setof public.piobot_tickets
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
  open_count int;
  new_row public.piobot_tickets;
begin
  if p_kind not in ('psdraft', 'plmateri') then
    raise exception 'autopilot kind % not allowed', p_kind using errcode = '22023';
  end if;
  -- Kunci per jenis supaya dua pemicu bersamaan tidak sama-sama lolos cek di bawah.
  perform pg_advisory_xact_lock(hashtext('piobot_autopilot:' || p_kind));
  select count(*) into open_count
    from public.piobot_tickets t
   where t.kind = p_kind
     and coalesce(t.request ->> 'auto', '') = 'true'
     and t.status not in ('done', 'rejected', 'failed');
  if open_count >= 2 then
    return;
  end if;
  insert into public.piobot_tickets (agent, kind, title, request, created_by)
  values (
    case when p_kind like 'pl%' then 'piolearn' else 'piostudio' end,
    p_kind, left(p_title, 200), coalesce(p_request, '{}'::jsonb) || '{"auto": true}'::jsonb, 'autopilot')
  returning * into new_row;
  insert into public.piobot_ticket_events (ticket_id, actor, action, note)
  values (new_row.id, agent_name, 'create', 'Dibuat otomatis oleh jadwal Autopilot PioBot.');
  return next new_row;
end $$;

revoke all on function public.piobot_agent_create(text, text, jsonb) from public;
revoke all on function public.piobot_agent_autopilot(text, text, jsonb) from public;
grant execute on function public.piobot_agent_create(text, text, jsonb) to anon, service_role;
grant execute on function public.piobot_agent_autopilot(text, text, jsonb) to anon, service_role;

alter table public.piobot_push_subscriptions add column if not exists role text not null default 'owner';
alter table public.piobot_push_subscriptions drop constraint if exists piobot_push_subscriptions_role_check;
alter table public.piobot_push_subscriptions add constraint piobot_push_subscriptions_role_check
  check (role in ('owner', 'piocheck'));

commit;

-- PostgREST perlu tahu fungsi & kolom baru.
notify pgrst, 'reload schema';
