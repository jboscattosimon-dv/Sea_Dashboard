-- ============================================================
-- BANCO DE FOTOS E ARQUIVOS DO CLIENTE - rodar no SQL Editor do Supabase
-- ANTES de publicar o código. Pode rodar mais de uma vez.
--
-- Cria um espaço de arquivos PRIVADO (sem links públicos), porque ali
-- entram fotos de pacientes. O servidor gera endereços que valem 1 hora,
-- só para o próprio cliente e para a equipe. Não muda o bucket "Portal".
-- A chave anon só existe no servidor; aqui ela pode enviar e ler,
-- mas não trocar nem apagar.
-- ============================================================

insert into storage.buckets (id, name, public)
values ('portal-privado', 'portal-privado', false)
on conflict (id) do nothing;

drop policy if exists "portal-privado - enviar" on storage.objects;
create policy "portal-privado - enviar" on storage.objects
for insert to anon with check (bucket_id = 'portal-privado');

drop policy if exists "portal-privado - ler" on storage.objects;
create policy "portal-privado - ler" on storage.objects
for select to anon using (bucket_id = 'portal-privado');
