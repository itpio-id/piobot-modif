-- Login email aplikasi PioBotAssist (cadangan bila login Google di HP tidak bisa).
-- Owner membuat "sandi aplikasi" sendiri di PioAssist web (Kelola PioChecker → Sandi aplikasi HP).
-- Yang disimpan hanya hash PBKDF2 (sama dengan sandi PioChecker), tidak pernah sandinya.
-- Jalankan sekali di Supabase SQL Editor. Aman dijalankan ulang.
alter table public.piobot_owners
  add column if not exists app_password_hash text,
  add column if not exists app_password_updated_at timestamptz;

grant select, update (app_password_hash, app_password_updated_at) on public.piobot_owners to service_role;

-- PioBotAssist 1.3.1: satu HP satu sesi. Aplikasi mengirim penanda HP (hash ANDROID_ID, bukan ANDROID_ID-nya);
-- login baru di HP yang sama mencabut sesi lama HP itu, jadi "HP terdaftar" tidak menampilkan HP yang sama dua kali.
alter table public.piobot_app_devices add column if not exists install_id text;
create index if not exists piobot_app_devices_install_idx on public.piobot_app_devices (install_id) where revoked_at is null;
