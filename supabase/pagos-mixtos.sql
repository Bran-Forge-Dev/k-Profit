-- ============================================================
-- K-PROFIT · PAGOS MIXTOS (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor de un proyecto existente.
--
-- Agrega la columna `metodos_pago` (jsonb) a dev_ventas para
-- guardar el desglose por método:
--   [{"metodo":"efectivo","monto":100},{"metodo":"tarjeta","monto":149}]
-- y reemplaza el RPC registrar_venta con la firma nueva
-- (parámetro opcional p_metodos al final).
--
-- pago_con y cambio se conservan:
--   pago_con = total entregado por el cliente (suma de métodos)
--   cambio   = solo lo que sobra de la parte en efectivo
-- ============================================================

alter table dev_ventas add column if not exists metodos_pago jsonb;

-- Hay que borrar la función vieja: create or replace no cambia
-- la lista de parámetros, solo crea una sobrecarga nueva.
drop function if exists public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text);

create or replace function public.registrar_venta(
    p_items   jsonb,          -- [{producto_id, cantidad}, ...]
    p_total   numeric,
    p_pago    numeric,
    p_cambio  numeric,
    p_fecha   timestamptz,
    p_detalle text,
    p_metodos jsonb default null  -- [{metodo, monto}, ...]
)
returns void
language plpgsql
as $$
declare
    item jsonb;
    ing  record;
    v_user uuid := auth.uid();
begin
    if v_user is null then
        raise exception 'No autenticado';
    end if;

    -- 1. Registrar la venta (con desglose de métodos de pago si llega)
    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos);

    -- 2. Descuento de stock según receta de cada producto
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

    -- 3. Distribución financiera (regla 40/10/50)
    update dev_cajas_financieras
    set saldo_acumulado = saldo_acumulado + (p_total * porcentaje / 100)
    where user_id = v_user;
end;
$$;

revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb) to authenticated;
