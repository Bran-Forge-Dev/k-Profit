-- ============================================================
-- MIGRACIÓN: WHITE-LABEL (logo + color + nombre por negocio)
-- ============================================================
-- Corre en el SQL Editor. Idempotente.
--
--   1. Columnas logo_url / color_marca en perfiles
--   2. UPDATE en perfiles limitado a la fila propia y a columnas
--      de branding/contacto (un usuario NO puede cambiarse el rol
--      ni su fecha_vencimiento por la API)
--   3. Bucket 'logos' en Storage: lectura pública, escritura solo
--      en la carpeta del propio usuario (logos/<uid>/logo.png)

alter table perfiles add column if not exists logo_url    text;
alter table perfiles add column if not exists color_marca text;

-- ---- UPDATE seguro sobre perfiles ----
-- La tabla nunca tuvo política UPDATE; se agrega ahora junto con
-- un grant por columna para que el self-service no abra la puerta
-- a cambiar rol/negocio_id/fecha_vencimiento desde el navegador.
revoke update on public.perfiles from authenticated;
revoke update on public.perfiles from anon;
grant update (nombre_negocio, whatsapp, logo_url, color_marca)
    on public.perfiles to authenticated;

drop policy if exists "own_profile_update" on perfiles;
create policy "own_profile_update" on perfiles for update
    using (id = auth.uid())
    with check (id = auth.uid());

-- ---- Bucket de logos ----
insert into storage.buckets (id, name, public)
values ('logos', 'logos', true)
on conflict (id) do nothing;

drop policy if exists "logos_lectura"   on storage.objects;
drop policy if exists "logos_escritura" on storage.objects;
drop policy if exists "logos_update"    on storage.objects;
drop policy if exists "logos_borra"     on storage.objects;

-- Cualquiera puede VER logos (el ticket/nav los muestra sin auth extra)
create policy "logos_lectura" on storage.objects for select
    using (bucket_id = 'logos');

-- Escribir solo dentro de la carpeta con el propio UUID
create policy "logos_escritura" on storage.objects for insert
    with check (bucket_id = 'logos'
                and (storage.foldername(name))[1] = auth.uid()::text);

create policy "logos_update" on storage.objects for update
    using (bucket_id = 'logos'
           and (storage.foldername(name))[1] = auth.uid()::text);

create policy "logos_borra" on storage.objects for delete
    using (bucket_id = 'logos'
           and (storage.foldername(name))[1] = auth.uid()::text);
