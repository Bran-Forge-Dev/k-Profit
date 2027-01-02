-- ============================================================
-- K-PROFIT · VENTA ATÓMICA (RPC)
-- ============================================================
-- ⚠️ SUPERADO por supabase/sucursales.sql: esa migración recrea
-- registrar_venta con p_sucursal_id y stock en dev_stock. Corre
-- este archivo solo en instalaciones SIN multi-sucursal.
--
-- Corre esto UNA VEZ en el SQL Editor.
--
-- Antes: el frontend hacia ~10 llamadas separadas (venta + un update
-- por ingrediente + cajas). Si el internet se caía a la mitad, la
-- venta quedaba registrada pero el stock sin descontar.
--
-- Ahora todo ocurre en una sola transacción de base de datos: si algo
-- falla, se revierte TODO (ni venta ni stock ni cajas se alteran).
--
-- La función es SECURITY INVOKER: corre con los permisos del usuario
-- autenticado y respeta el RLS (incluido el bloqueo por licencia).
-- ============================================================

-- Nota: si el proyecto ya tiene la firma de 6 parámetros, primero
-- corre `drop function public.registrar_venta(jsonb, numeric, numeric,
-- numeric, timestamptz, text);` o usa pagos-mixtos.sql directamente.

create or replace function public.registrar_venta(
    p_items    jsonb,          -- [{producto_id, cantidad}, ...]
    p_total    numeric,
    p_pago     numeric,
    p_cambio   numeric,
    p_fecha    timestamptz,
    p_detalle  text,
    p_metodos  jsonb  default null,  -- [{metodo, monto}, ...] pagos mixtos
    p_local_id text   default null,  -- llave idempotente (cola offline)
    p_descuento numeric default 0    -- monto descontado del cobro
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

    -- El negocio real: el dueño si es cajero (ver roles.sql)
    v_user := public.mi_negocio();

    -- Reintento de sincronización offline: ya existe, no duplicar
    if p_local_id is not null and exists (
        select 1 from dev_ventas
        where user_id = v_user and local_id = p_local_id
    ) then
        return;
    end if;

    -- 1. Registrar la venta (items se guardan para poder cancelar después)
    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago, items, local_id, descuento)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos, p_items, p_local_id, p_descuento);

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

-- Solo usuarios autenticados pueden ejecutarla
revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric) to authenticated;
