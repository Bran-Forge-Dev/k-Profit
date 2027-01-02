-- ============================================================
-- K-PROFIT · CANCELACIÓN DE VENTAS + IDEMPOTENCIA (migración)
-- ============================================================
-- ⚠️ SUPERADO por supabase/sucursales.sql: esa migración recrea
-- cancelar_venta devolviendo stock a dev_stock por sucursal. Corre
-- este archivo solo en instalaciones SIN multi-sucursal.
--
-- Corre esto UNA VEZ en el SQL Editor, DESPUÉS de pagos-mixtos.sql.
--
-- 1. dev_ventas gana 3 columnas:
--      items      jsonb  -> detalle estructurado [{producto_id, cantidad}]
--                           (necesario para devolver stock al cancelar)
--      cancelada  bool   -> la venta queda en el historial tachada,
--                           no se borra (auditabilidad)
--      local_id   text   -> llave idempotente de la cola offline:
--                           si la sincronización reintenta una venta ya
--                           registrada, el RPC la ignora en vez de
--                           duplicarla (antes descontaba stock dos veces)
--
-- 2. registrar_venta: firma nueva con p_items persistido y p_local_id.
-- 3. cancelar_venta(p_venta_id): revierte stock + cajas y marca la venta.
--    Ventas viejas sin `items` se cancelan igual pero NO devuelven stock
--    (no hay forma de saber qué llevaban).
-- ============================================================

alter table dev_ventas add column if not exists items      jsonb;
alter table dev_ventas add column if not exists cancelada  boolean default false;
alter table dev_ventas add column if not exists local_id   text;

-- Unicidad por negocio; los NULL de ventas viejas no chocan entre sí
create unique index if not exists dev_ventas_local_id_uidx
    on dev_ventas (user_id, local_id)
    where local_id is not null;

-- ============================================================
-- registrar_venta (firma nueva, idempotente)
-- ============================================================
drop function if exists public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb);

create or replace function public.registrar_venta(
    p_items    jsonb,           -- [{producto_id, cantidad}, ...]
    p_total    numeric,
    p_pago     numeric,
    p_cambio   numeric,
    p_fecha    timestamptz,
    p_detalle  text,
    p_metodos  jsonb default null,  -- [{metodo, monto}, ...]
    p_local_id text  default null   -- llave idempotente de la cola offline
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

    -- Reintento de sincronización: ya existe, no hacer nada
    if p_local_id is not null and exists (
        select 1 from dev_ventas
        where user_id = v_user and local_id = p_local_id
    ) then
        return;
    end if;

    -- 1. Registrar la venta (guarda items para poder cancelar después)
    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago, items, local_id)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos, p_items, p_local_id);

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

revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text) to authenticated;

-- ============================================================
-- cancelar_venta: revierte stock + cajas, marca cancelada
-- ============================================================
create or replace function public.cancelar_venta(p_venta_id bigint)
returns void
language plpgsql
as $$
declare
    v_venta record;
    item    jsonb;
    ing     record;
    v_user  uuid := auth.uid();
begin
    if v_user is null then
        raise exception 'No autenticado';
    end if;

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

    -- 1. Devolver stock según las recetas (solo si la venta guardó items)
    if v_venta.items is not null then
        for item in select * from jsonb_array_elements(v_venta.items) loop
            for ing in
                select insumo_id, cantidad_necesaria
                from dev_recetas
                where producto_id = (item->>'producto_id')::uuid
                  and user_id = v_user
            loop
                update dev_insumos
                set stock_actual = stock_actual + (ing.cantidad_necesaria * (item->>'cantidad')::numeric)
                where id = ing.insumo_id and user_id = v_user;
            end loop;
        end loop;
    end if;

    -- 2. Revertir la distribución financiera
    update dev_cajas_financieras
    set saldo_acumulado = saldo_acumulado - (v_venta.total_venta * porcentaje / 100)
    where user_id = v_user;

    -- 3. Marcar cancelada (se conserva la fila para el historial)
    update dev_ventas set cancelada = true where id = p_venta_id;
end;
$$;

revoke all on function public.cancelar_venta(bigint) from public;
grant execute on function public.cancelar_venta(bigint) to authenticated;
