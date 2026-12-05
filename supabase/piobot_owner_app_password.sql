-- Login email aplikasi PioBotAssist (cadangan bila login Google di HP tidak bisa).
-- Owner membuat "sandi aplikasi" sendiri di PioAssist web (Kelola PioChecker → Sandi aplikasi HP).
-- Yang disimpan hanya hash PBKDF2 (sama dengan sandi PioChecker), tidak pernah sandinya.
-- Jalankan sekali di Supabase SQL Editor. Aman dijalankan ulang.
alter table public.piobot_owners
  add column if not exists app_password_hash text,
  add column if not exists app_password_updated_at timestamptz;

grant select, update (app_password_hash, app_password_updated_at) on public.piobot_owners to service_role;
