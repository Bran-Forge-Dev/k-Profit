-- ============================================================
-- K-PROFIT · DESCUENTOS (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor, DESPUÉS de roles.sql.
--
-- dev_ventas.descuento = monto descontado del cobro (en pesos).
-- total_venta sigue siendo lo que realmente pagó el cliente, así
-- finanzas y cortes no cambian; para saber el subtotal original:
--   total_venta + descuento
--
-- registrar_venta gana el parámetro opcional p_descuento.
-- ============================================================

alter table dev_ventas add column if not exists descuento numeric default 0;

drop function if exists public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text);

create or replace function public.registrar_venta(
    p_items     jsonb,
    p_total     numeric,        -- total COBRADO (ya con descuento)
    p_pago      numeric,
    p_cambio    numeric,
    p_fecha     timestamptz,
    p_detalle   text,
    p_metodos   jsonb  default null,
    p_local_id  text   default null,
    p_descuento numeric default 0
)
returns void
language plpgsql
as $$
declare
    item jsonb;
    ing  record;
    v_user uuid;
begin
    if auth.uid() is null then
        raise exception 'No autenticado';
    end if;

    -- El negocio real: el dueño si es cajero, el propio si es admin
    v_user := public.mi_negocio();

    -- Reintento de sincronización offline: ya existe, no duplicar
    if p_local_id is not null and exists (
        select 1 from dev_ventas
        where user_id = v_user and local_id = p_local_id
    ) then
        return;
    end if;

    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago, items, local_id, descuento)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos, p_items, p_local_id, p_descuento);

    for item in select * from jsonb_array_elements(p_items) loop
        for ing in
            select insumo_id, cantidad_necesaria
            from dev_recetas
            where producto_id = (item->>'producto_id')::uuid
              and user_id = v_user
        loop
            update dev_insumos
            set stock_actual = stock_actual - (ing.cantidad_necesaria * (item->>'cantidad')::numeric)
            where id = ing.insumo_id and user_id = v_user;
        end loop;
    end loop;

    update dev_cajas_financieras
    set saldo_acumulado = saldo_acumulado + (p_total * porcentaje / 100)
    where user_id = v_user;
end;
$$;

revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric) to authenticated;

notify pgrst, 'reload schema';
