-- ============================================================
-- K-PROFIT · EMPLEADOS / CAJA POR CAJERO (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor, DESPUÉS de sucursales.sql.
--
-- 1. dev_ventas.cajero_id: quién cobró (auth.uid() lo llena el RPC;
--    el dueño también queda registrado cuando él vende).
-- 2. dev_cortes.cajero_id: permite corte por turno/empleado, no solo
--    por sucursal.
-- 3. perfiles.nombre: nombre para mostrar del empleado (el dueño lo
--    escribe al crear el cajero; el trigger lo toma del metadata).
-- 4. registrar_venta se recrea grabando cajero_id (misma firma,
--    create or replace alcanza).
-- ============================================================

alter table dev_ventas add column if not exists cajero_id uuid;
alter table dev_cortes add column if not exists cajero_id uuid;
alter table perfiles   add column if not exists nombre text;

-- El dueño también puede editar el nombre de sus cajeros
grant update (nombre_negocio, whatsapp, logo_url, color_marca, sucursal_id, nombre)
    on public.perfiles to authenticated;

-- Trigger: el perfil copia también el nombre del metadata (la Edge
-- Function crear-empleado lo manda al dar de alta al cajero).
create or replace function public.crear_perfil_nuevo_usuario()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
    insert into public.perfiles (id, fecha_vencimiento, nombre_negocio, whatsapp, rol, negocio_id, nombre)
    values (
        new.id,
        current_date + 30,
        new.raw_user_meta_data->>'nombre_negocio',
        new.raw_user_meta_data->>'whatsapp',
        coalesce(new.raw_user_meta_data->>'rol', 'admin'),
        (new.raw_user_meta_data->>'negocio_id')::uuid,
        new.raw_user_meta_data->>'nombre'
    )
    on conflict (id) do nothing;

    if coalesce(new.raw_user_meta_data->>'rol', 'admin') = 'admin' then
        insert into public.dev_cajas_financieras (user_id, nombre, porcentaje, saldo_acumulado)
        values
            (new.id, 'Surtido', 40, 0),
            (new.id, 'Gastos',  10, 0),
            (new.id, 'Salario', 50, 0)
        on conflict do nothing;
    end if;

    return new;
end $$;

-- registrar_venta: misma firma que la versión de sucursales, ahora
-- también guarda cajero_id = auth.uid() (quién cobró).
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

    if public.mi_sucursal() is not null then
        p_sucursal_id := public.mi_sucursal();
    end if;

    if p_local_id is not null and exists (
        select 1 from dev_ventas
        where user_id = v_user and local_id = p_local_id
    ) then
        return;
    end if;

    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago, items, local_id, descuento, sucursal_id, cajero_id)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos, p_items, p_local_id, p_descuento, p_sucursal_id, auth.uid());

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
