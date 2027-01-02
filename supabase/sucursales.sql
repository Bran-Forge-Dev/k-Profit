-- ============================================================
-- K-PROFIT · MULTI-SUCURSAL (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor, DESPUÉS de roles.sql,
-- terminal.sql y las migraciones anteriores.
--
-- MODELO
--   - dev_sucursales: sucursales del negocio (el dueño las crea).
--   - dev_stock: el stock YA NO vive en dev_insumos. Un insumo es
--     catálogo compartido (nombre/unidad/costo); su stock es una
--     fila por sucursal. sucursal_id NULL = "Matriz" (bodega).
--     Al correr esta migración, el stock actual de cada insumo
--     se copia a su fila de Matriz.
--   - perfiles.sucursal_id: ancla el cajero a su sucursal; el
--     admin no tiene sucursal propia (elige por dispositivo).
--   - dev_ventas.sucursal_id / dev_cortes.sucursal_id: en qué
--     sucursal ocurrió cada venta y cada corte.
--
-- OBLIGATORIA: el POS actualizado siempre manda p_sucursal_id a
-- registrar_venta, y el stock se lee/escribe en dev_stock.
-- ============================================================


-- ============ 1. TABLA DE SUCURSALES ============
create table if not exists dev_sucursales (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null,
    nombre      text not null,
    activa      boolean default true,
    created_at  timestamptz default now()
);

alter table dev_sucursales enable row level security;

drop policy if exists "owner" on dev_sucursales;
create policy "owner" on dev_sucursales for all
    using (user_id = public.mi_negocio()
        and exists (select 1 from perfiles p
                    where p.id = public.mi_negocio()
                      and p.fecha_vencimiento >= current_date))
    with check (user_id = public.mi_negocio()
        and exists (select 1 from perfiles p
                    where p.id = public.mi_negocio()
                      and p.fecha_vencimiento >= current_date));


-- ============ 2. COLUMNAS sucursal_id ============
-- NULL en cualquiera de estas columnas significa "Matriz".
alter table perfiles   add column if not exists sucursal_id uuid references dev_sucursales(id) on delete set null;
alter table dev_ventas add column if not exists sucursal_id uuid references dev_sucursales(id) on delete set null;
alter table dev_cortes add column if not exists sucursal_id uuid references dev_sucursales(id) on delete set null;


-- ============ 3. STOCK POR SUCURSAL ============
create table if not exists dev_stock (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null,
    insumo_id    uuid not null references dev_insumos(id) on delete cascade,
    sucursal_id  uuid references dev_sucursales(id) on delete cascade, -- null = Matriz
    stock_actual numeric not null default 0,
    updated_at   timestamptz default now()
);

-- Un insumo solo puede tener una fila por sucursal (y una de Matriz).
create unique index if not exists dev_stock_uq
    on dev_stock (insumo_id, coalesce(sucursal_id, '00000000-0000-0000-0000-000000000000'::uuid));

alter table dev_stock enable row level security;

drop policy if exists "owner" on dev_stock;
create policy "owner" on dev_stock for all
    using (user_id = public.mi_negocio()
        and exists (select 1 from perfiles p
                    where p.id = public.mi_negocio()
                      and p.fecha_vencimiento >= current_date))
    with check (user_id = public.mi_negocio()
        and exists (select 1 from perfiles p
                    where p.id = public.mi_negocio()
                      and p.fecha_vencimiento >= current_date));

-- Migrar el stock existente a filas de Matriz
insert into dev_stock (user_id, insumo_id, sucursal_id, stock_actual)
select user_id, id, null, coalesce(stock_actual, 0)
from dev_insumos
on conflict do nothing;

-- El stock ya no vive aquí (la columna se conserva solo si había
-- datos de otra app; el código nuevo no la usa)
alter table dev_insumos drop column if exists stock_actual;


-- ============ 4. mi_sucursal() ============
-- Sucursal anclada del usuario actual (para cajeros).
-- Admin devuelve NULL: su sucursal activa la elige por dispositivo.
create or replace function public.mi_sucursal()
returns uuid
language sql
security definer set search_path = public
stable
as $$
    select sucursal_id from perfiles where id = auth.uid()
$$;

revoke all on function public.mi_sucursal() from public;
grant execute on function public.mi_sucursal() to authenticated;


-- ============ 5. PERFILES: dueño gestiona cajeros ============
-- El dueño necesita LEER los perfiles de sus cajeros (lista de
-- empleados) y EDITARLES sucursal_id (anclarlos). Sigue sin poder
-- tocar rol ni fecha_vencimiento vía API (grant por columna).
drop policy if exists "own_and_owner" on perfiles;
drop policy if exists "own_profile_read" on perfiles;
create policy "own_and_owner" on perfiles for select
    using (id = auth.uid()
        or id = public.mi_negocio()
        or negocio_id = auth.uid());

drop policy if exists "own_profile_update" on perfiles;
create policy "own_profile_update" on perfiles for update
    using (id = auth.uid() or negocio_id = auth.uid())
    with check (id = auth.uid() or negocio_id = auth.uid());

grant update (nombre_negocio, whatsapp, logo_url, color_marca, sucursal_id)
    on public.perfiles to authenticated;


-- ============ 6. RPC: VENTA ATÓMICA CON SUCURSAL ============
-- p_sucursal_id = null cobra en Matriz. El stock se descuenta
-- de la fila dev_stock de ESA sucursal (se crea si no existe).
drop function if exists public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric);
drop function if exists public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric, uuid);

create or replace function public.registrar_venta(
    p_items       jsonb,
    p_total       numeric,
    p_pago        numeric,
    p_cambio      numeric,
    p_fecha       timestamptz,
    p_detalle     text,
    p_metodos     jsonb   default null,
    p_local_id    text    default null,
    p_descuento   numeric default 0,
    p_sucursal_id uuid    default null
)
returns void
language plpgsql
as $$
declare
    item jsonb;
    ing  record;
    v_user uuid;
    v_qty  numeric;
begin
    if auth.uid() is null then
        raise exception 'No autenticado';
    end if;

    v_user := public.mi_negocio();

    -- Sucursal efectiva: un cajero siempre cobra en la suya;
    -- el admin usa la que eligió en su dispositivo (la manda el POS).
    if public.mi_sucursal() is not null then
        p_sucursal_id := public.mi_sucursal();
    end if;

    if p_local_id is not null and exists (
        select 1 from dev_ventas
        where user_id = v_user and local_id = p_local_id
    ) then
        return;
    end if;

    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago, items, local_id, descuento, sucursal_id)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos, p_items, p_local_id, p_descuento, p_sucursal_id);

    for item in select * from jsonb_array_elements(p_items) loop
        for ing in
            select insumo_id, cantidad_necesaria
            from dev_recetas
            where producto_id = (item->>'producto_id')::uuid
              and user_id = v_user
        loop
            v_qty := ing.cantidad_necesaria * (item->>'cantidad')::numeric;
            update dev_stock
            set stock_actual = stock_actual - v_qty,
                updated_at = now()
            where insumo_id = ing.insumo_id
              and user_id = v_user
              and sucursal_id is not distinct from p_sucursal_id;
            if not found then
                insert into dev_stock (user_id, insumo_id, sucursal_id, stock_actual)
                values (v_user, ing.insumo_id, p_sucursal_id, -v_qty);
            end if;
        end loop;
    end loop;

    update dev_cajas_financieras
    set saldo_acumulado = saldo_acumulado + (p_total * porcentaje / 100)
    where user_id = v_user;
end;
$$;

revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric, uuid) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric, uuid) to authenticated;


-- ============ 7. RPC: CANCELAR VENTA (devuelve stock a SU sucursal) ============
create or replace function public.cancelar_venta(p_venta_id bigint)
returns void
language plpgsql
as $$
declare
    v_venta record;
    item    jsonb;
    ing     record;
    v_user  uuid;
    v_qty   numeric;
begin
    if auth.uid() is null then
        raise exception 'No autenticado';
    end if;

    v_user := public.mi_negocio();

    select * into v_venta
    from dev_ventas
    where id = p_venta_id and user_id = v_user
    for update;

    if not found then
        raise exception 'Venta no encontrada';
    end if;
    if v_venta.cancelada then
        raise exception 'La venta ya está cancelada';
    end if;

    if v_venta.items is not null then
        for item in select * from jsonb_array_elements(v_venta.items) loop
            for ing in
                select insumo_id, cantidad_necesaria
                from dev_recetas
                where producto_id = (item->>'producto_id')::uuid
                  and user_id = v_user
            loop
                v_qty := ing.cantidad_necesaria * (item->>'cantidad')::numeric;
                update dev_stock
                set stock_actual = stock_actual + v_qty,
                    updated_at = now()
                where insumo_id = ing.insumo_id
                  and user_id = v_user
                  and sucursal_id is not distinct from v_venta.sucursal_id;
                if not found then
                    insert into dev_stock (user_id, insumo_id, sucursal_id, stock_actual)
                    values (v_user, ing.insumo_id, v_venta.sucursal_id, v_qty);
                end if;
            end loop;
        end loop;
    end if;

    update dev_cajas_financieras
    set saldo_acumulado = saldo_acumulado - (v_venta.total_venta * porcentaje / 100)
    where user_id = v_user;

    update dev_ventas set cancelada = true where id = p_venta_id;
end;
$$;

revoke all on function public.cancelar_venta(bigint) from public;
grant execute on function public.cancelar_venta(bigint) to authenticated;
