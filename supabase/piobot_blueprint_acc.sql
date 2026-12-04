-- ACC Gate sesuai blueprint: quotation PioSales, nomor versi draf, putusan Owner (usulan perubahan dan
-- arahan bertentangan), daftar penerima PioLearn, dan hasil kantor 3D yang diajukan sebagai tiket.
-- Jalankan di SQL Editor Supabase SETELAH pioassist_phase1.sql dan piobot_autopilot.sql, SEBELUM web baru dipasang.
-- Aman dijalankan ulang; hanya menambah.

begin;

alter table public.piobot_tickets drop constraint if exists piobot_tickets_kind_check;
alter table public.piobot_tickets add constraint piobot_tickets_kind_check
  check (kind in ('help', 'psdraft', 'psmedia', 'pspost', 'plmateri', 'pgquo'));

-- ditahan_owner = usulan perubahan PioCheck atau arahan bertentangan; agen tidak mengambilnya sampai Owner memutuskan.
alter table public.piobot_tickets drop constraint if exists piobot_tickets_status_check;
alter table public.piobot_tickets add constraint piobot_tickets_status_check
  check (status in ('new', 'processing', 'awaiting_acc', 'revision', 'approved', 'finalizing', 'done', 'rejected', 'failed', 'ditahan_owner'));

alter table public.piobot_tickets add column if not exists version int not null default 0;
alter table public.piobot_tickets add column if not exists revision_by text;
alter table public.piobot_tickets add column if not exists acc jsonb not null default '{}'::jsonb;
alter table public.piobot_tickets add column if not exists recipients jsonb not null default '[]'::jsonb;
alter table public.piobot_tickets add column if not exists hold jsonb;

-- Draf yang sudah ada sebelum penomoran = versi 1.
update public.piobot_tickets
   set version = 1, result = result || '{"version": 1}'::jsonb
 where version = 0 and result ? 'content';

-- Sama dengan versi pioassist_phase1.sql, ditambah: nomor versi tiap draf, isi versi disimpan di riwayat,
-- ACC lama gugur saat ada draf baru, dan isi quotation versi 1 disimpan sebagai pembanding barang/harga.
create or replace function public.piobot_agent_report(p_ticket_id uuid, p_status text, p_result jsonb default null, p_note text default null)
returns public.piobot_tickets
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
  current_row public.piobot_tickets;
  new_version int;
  merged jsonb;
begin
  select * into current_row from public.piobot_tickets where id = p_ticket_id for update;
  if current_row.id is null then
    raise exception 'ticket not found' using errcode = 'P0002';
  end if;
  if not (
    (current_row.status = 'processing' and p_status in ('awaiting_acc', 'failed')) or
    (current_row.status = 'finalizing' and p_status in ('done', 'failed'))
  ) then
    raise exception 'transition % -> % not allowed', current_row.status, p_status using errcode = '22023';
  end if;
  new_version := current_row.version;
  merged := case when p_result is null then current_row.result else coalesce(current_row.result, '{}'::jsonb) || p_result end;
  if p_status = 'awaiting_acc' then
    new_version := current_row.version + 1;
    merged := coalesce(merged, '{}'::jsonb) || jsonb_build_object('version', new_version);
    if current_row.kind = 'pgquo' and new_version = 1 then
      merged := merged || jsonb_build_object('baseline', merged ->> 'content');
    end if;
  end if;
  update public.piobot_tickets
     set status = p_status,
         result = merged,
         version = new_version,
         acc = case when p_status = 'awaiting_acc' then '{}'::jsonb else acc end,
         claimed_at = null,
         attempts = case when p_status = 'failed' then attempts else 0 end,
         updated_at = now()
   where id = p_ticket_id
  returning * into current_row;
  insert into public.piobot_ticket_events (ticket_id, actor, action, note, data)
  values (p_ticket_id, agent_name, 'report:' || p_status, left(p_note, 2000),
    case when p_status = 'awaiting_acc'
      then jsonb_build_object('version', new_version, 'content', merged ->> 'content')
      else jsonb_build_object('version', new_version) end);
  return current_row;
end $$;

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
    case when p_kind = 'help' then 'piobot' when p_kind like 'pl%' then 'piolearn' when p_kind like 'pg%' then 'piosales' else 'piostudio' end,
    p_kind, left(p_title, 200), coalesce(p_request, '{}'::jsonb), agent_name)
  returning * into new_row;
  insert into public.piobot_ticket_events (ticket_id, actor, action) values (new_row.id, agent_name, 'create');
  return new_row;
end $$;

-- Hasil yang dikerjakan di obrolan kantor 3D diajukan sebagai tiket yang langsung menunggu ACC.
create or replace function public.piobot_agent_submit(p_kind text, p_title text, p_content text, p_request jsonb default '{}'::jsonb)
returns public.piobot_tickets
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
  v_body text := left(btrim(coalesce(p_content, '')), 40000);
  v_title text := left(btrim(coalesce(p_title, '')), 200);
  new_row public.piobot_tickets;
  result_json jsonb;
begin
  if p_kind not in ('psdraft', 'psmedia', 'pspost', 'plmateri', 'pgquo') then
    raise exception 'submit kind % not allowed', p_kind using errcode = '22023';
  end if;
  if v_title = '' or v_body = '' then
    raise exception 'title and content required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('piobot_submit'));
  -- Pengajuan ulang yang sama persis mengembalikan tiket lama.
  select * into new_row from public.piobot_tickets t
   where t.kind = p_kind and t.title = v_title and t.result ->> 'content' = v_body
     and t.status not in ('done', 'rejected', 'failed')
   limit 1;
  if new_row.id is not null then
    return new_row;
  end if;
  if (select count(*) from public.piobot_tickets t where t.created_by = 'kantor-3d' and t.status in ('awaiting_acc', 'ditahan_owner')) >= 20 then
    raise exception 'antrean ACC dari kantor 3D penuh (20)' using errcode = '54000';
  end if;
  result_json := jsonb_build_object('content', v_body, 'engine', 'kantor-3d', 'version', 1, 'generated_at', now());
  if p_kind = 'pgquo' then
    result_json := result_json || jsonb_build_object('baseline', v_body);
  end if;
  insert into public.piobot_tickets (agent, kind, title, request, status, result, version, created_by)
  values (
    case when p_kind like 'pl%' then 'piolearn' when p_kind like 'pg%' then 'piosales' else 'piostudio' end,
    p_kind, v_title, coalesce(p_request, '{}'::jsonb), 'awaiting_acc', result_json, 1, 'kantor-3d')
  returning * into new_row;
  insert into public.piobot_ticket_events (ticket_id, actor, action, note, data)
  values (new_row.id, agent_name, 'create', 'Diajukan dari obrolan kantor 3D.', null),
         (new_row.id, agent_name, 'report:awaiting_acc', 'Hasil kantor 3D; menunggu ACC.', jsonb_build_object('version', 1, 'content', v_body));
  return new_row;
end $$;

revoke all on function public.piobot_agent_report(uuid, text, jsonb, text) from public;
revoke all on function public.piobot_agent_create(text, text, jsonb) from public;
revoke all on function public.piobot_agent_submit(text, text, text, jsonb) from public;
grant execute on function public.piobot_agent_report(uuid, text, jsonb, text) to anon, service_role;
grant execute on function public.piobot_agent_create(text, text, jsonb) to anon, service_role;
grant execute on function public.piobot_agent_submit(text, text, text, jsonb) to anon, service_role;

commit;

-- PostgREST perlu tahu fungsi & kolom baru.
notify pgrst, 'reload schema';
