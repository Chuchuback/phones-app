// Supabase → Project Settings → API.
// anon (public) ключ можно хранить здесь: без входа оператора RLS не отдаёт ни одной строки.
// service_role ключ сюда НЕ класть никогда.
window.APP_CONFIG = {
  SUPABASE_URL: 'https://YOUR-PROJECT.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-ANON-KEY',
  PAGE_SIZE: 50,
};
