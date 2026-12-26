-- ============================================================
-- K-PROFIT · ROLES CAJERO/ADMIN (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor, DESPUÉS de las migraciones
-- anteriores (pagos-mixtos, cancelar-venta, corte-caja).
--
-- MODELO
--   - admin: el dueño. Ve y hace todo (default para usuarios viejos).
--   - cajero: empleado. Es un usuario Auth aparte cuyo perfil apunta
--     al dueño con negocio_id; opera LOS DATOS DEL DUEÑO desde el POS.
--   - La licencia siempre se valida contra el DUEÑO (negocio_id), así
--     un cajero no depende de su propia fecha_vencimiento.
--
-- CÓMO CONVERTIR UN USUARIO EN CAJERO
--   1. Authentication > Users > Add User (Auto Confirm).
--   2. Copia su UUID y el UUID del DUEÑO (está en perfiles o en
--      Authentication > Users).
--   3. Corre:
--        update perfiles
--        set rol = 'cajero', negocio_id = 'UUID_DEL_DUENO'
--        where id = 'UUID_DEL_EMPLEADO';
--   O al crearlo por API/metadata: {"rol":"cajero","negocio_id":"..."}
--   y el trigger lo toma solo.
--
-- NOTA: a nivel de datos, un cajero tiene los mismos permisos RLS que
-- el dueño (necesita escribir ventas/stock en su nombre). La
-- restricción es de INTERFAZ: solo ve el POS. Un cajero técnico
-- podría consultar la API — si eso te preocupa, pide ayuda para
-- políticas por rol.
-- ============================================================

alter table perfiles add column if not exists rol        text default 'admin';
alter table perfiles add column if not exists negocio_id uuid;

-- ============================================================
-- mi_negocio(): id del negocio que opera el usuario actual.
-- Admin -> su propio id. Cajero -> el id de su dueño.
-- SECURITY DEFINER: lee perfiles sin pasar por RLS (evita recursión).
-- ============================================================
create or replace function public.mi_negocio()
returns uuid
language sql
security definer set search_path = public
stable
as $$
    select coalesce(
        (select negocio_id from perfiles where id = auth.uid()),
        auth.uid()
    );
$$;

revoke all on function public.mi_negocio() from public;
grant execute on function public.mi_negocio() to authenticated;

-- ============================================================
-- POLÍTICAS RLS: la fila es del negocio (mi_negocio) y la licencia
-- se revisa contra el DUEÑO de ese negocio.
-- ============================================================
do $$
declare
    t text;
    tablas text[] := array[
        'dev_productos', 'dev_insumos', 'dev_recetas',
        'dev_ventas', 'dev_cortes', 'dev_cajas_financieras'
    ];
begin
    foreach t in array tablas loop
        execute format('drop policy if exists "owner" on %I', t);
        execute format(
            'create policy "owner" on %I for all
             using (user_id = public.mi_negocio()
                and exists (select 1 from perfiles p
                            where p.id = public.mi_negocio()
                              and p.fecha_vencimiento >= current_date))
             with check (user_id = public.mi_negocio()
                and exists (select 1 from perfiles p
                            where p.id = public.mi_negocio()
                              and p.fecha_vencimiento >= current_date))',
            t
        );
    end loop;
end $$;

-- Perfiles: cada quien lee el suyo + el de su dueño (para licencia,
-- nombre del negocio en el ticket, etc.)
drop policy if exists "own_profile_read" on perfiles;
create policy "own_and_owner" on perfiles for select
    using (id = auth.uid() or id = public.mi_negocio());

-- ============================================================
-- TRIGGER: copia rol/negocio_id si el usuario se crea con metadata
-- ============================================================
create or replace function public.crear_perfil_nuevo_usuario()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
    insert into public.perfiles (id, fecha_vencimiento, nombre_negocio, whatsapp, rol, negocio_id)
    values (
        new.id,
        current_date + 30,
        new.raw_user_meta_data->>'nombre_negocio',
        new.raw_user_meta_data->>'whatsapp',
        coalesce(new.raw_user_meta_data->>'rol', 'admin'),
        (new.raw_user_meta_data->>'negocio_id')::uuid
    )
    on conflict (id) do nothing;

    -- Las cajas 40/10/50 solo se crean para negocios (admin);
    -- un cajero opera las de su dueño, no necesita propias.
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

-- ============================================================
-- RPCs: operan siempre sobre mi_negocio() (el negocio real)
-- ============================================================
drop function if exists public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text);

create or replace function public.registrar_venta(
    p_items    jsonb,
    p_total    numeric,
    p_pago     numeric,
    p_cambio   numeric,
    p_fecha    timestamptz,
    p_detalle  text,
    p_metodos  jsonb default null,
    p_local_id text  default null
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

    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta, metodos_pago, items, local_id)
    values (v_user, p_total, p_pago, p_cambio, p_fecha, p_detalle, p_metodos, p_items, p_local_id);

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

revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text) to authenticated;

create or replace function public.cancelar_venta(p_venta_id bigint)
returns void
language plpgsql
as $$
declare
    v_venta record;
    item    jsonb;
    ing     record;
    v_user  uuid;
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
                update dev_insumos
                set stock_actual = stock_actual + (ing.cantidad_necesaria * (item->>'cantidad')::numeric)
                where id = ing.insumo_id and user_id = v_user;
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

-- PostgREST: recargar el esquema para tomar las funciones nuevas
notify pgrst, 'reload schema';
