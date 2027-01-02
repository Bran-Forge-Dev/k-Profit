-- ============================================================
-- K-PROFIT · SETUP COMPLETO DE BASE DE DATOS
-- ============================================================
-- ⚠️ DESTRUCTIVO: la SECCIÓN A borra y recrea todas las tablas dev_*.
-- Todos los datos existentes se pierden. Los usuarios de Auth NO se
-- tocan.
--
-- Pasos en el proyecto de Supabase:
--   1. Corre la SECCIÓN A (drop + esquema + RLS) en el SQL Editor.
--   2. En Authentication > Users crea el usuario demo
--      (ej. demo@kprofit.app / KprofitDemo2026!, marcar Auto Confirm)
--      y copia su UUID.
--   3. Pega ese UUID en `uid` de la SECCIÓN B y córrela.
--   4. Ajusta demoEmail/demoPassword en JS/supabase-config.js si usaste otros.
--
-- Después de crear usuarios de clientes (Authentication > Users),
-- registra su negocio con un UPDATE a perfiles (ejemplos en perfiles.sql).
-- Si creas usuarios por API con metadata {"nombre_negocio", "whatsapp"},
-- el trigger lo copia a perfiles automáticamente.
--
-- Para sembrar datos también en TU usuario real, corre la SECCIÓN B
-- una segunda vez con tu UUID.
--
-- Para resetear solo la demo: borra las filas del usuario demo y
-- vuelve a correr la SECCIÓN B.
-- ============================================================


-- ============ SECCIÓN A: DROP + ESQUEMA + RLS ============
-- El orden del drop no importa gracias a CASCADE (también elimina
-- las políticas RLS viejas y las FK entre tablas).

drop table if exists dev_cortes cascade;
drop table if exists dev_recetas cascade;
drop table if exists dev_stock cascade;
drop table if exists dev_ventas cascade;
drop table if exists dev_cajas_financieras cascade;
drop table if exists dev_productos cascade;
drop table if exists dev_insumos cascade;
drop table if exists dev_sucursales cascade;
drop table if exists perfiles cascade;

create table dev_productos (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users(id),
    icono       text,
    nombre      text not null,
    descripcion text,
    categoria   text,
    precio_venta numeric not null,
    created_at  timestamptz default now()
);

-- El insumo es catálogo compartido: nombre/unidad/costo. El stock
-- vive en dev_stock, una fila por sucursal (ver sucursales.sql).
create table dev_insumos (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references auth.users(id),
    nombre        text not null,
    unidad        text,
    costo_unitario numeric default 0,
    created_at    timestamptz default now()
);

create table dev_sucursales (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null,
    nombre      text not null,
    activa      boolean default true,
    created_at  timestamptz default now()
);

-- Stock por sucursal. sucursal_id NULL = "Matriz" (bodega principal).
create table dev_stock (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null,
    insumo_id    uuid not null references dev_insumos(id) on delete cascade,
    sucursal_id  uuid references dev_sucursales(id) on delete cascade,
    stock_actual numeric not null default 0,
    updated_at   timestamptz default now()
);

create unique index dev_stock_uq
    on dev_stock (insumo_id, coalesce(sucursal_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table dev_recetas (
    id                 uuid primary key default gen_random_uuid(),
    user_id            uuid not null references auth.users(id),
    producto_id        uuid not null references dev_productos(id) on delete cascade,
    insumo_id          uuid not null references dev_insumos(id) on delete cascade,
    cantidad_necesaria numeric not null,
    created_at         timestamptz default now()
);

create table dev_ventas (
    id            bigint generated always as identity primary key,
    user_id       uuid not null references auth.users(id),
    total_venta   numeric not null,
    pago_con      numeric,
    cambio        numeric,
    fecha         timestamptz default now(),
    detalle_venta text,
    metodos_pago  jsonb,       -- [{metodo, monto}, ...] pagos mixtos
    items         jsonb,       -- [{producto_id, cantidad}, ...] para cancelar
    cancelada     boolean default false,
    local_id      text,        -- llave idempotente de la cola offline
    descuento     numeric default 0,  -- monto descontado; subtotal = total + descuento
    sucursal_id   uuid references dev_sucursales(id) on delete set null,  -- null = Matriz
    cajero_id     uuid             -- quién cobró (auth.uid() lo pone el RPC)
);

create unique index dev_ventas_local_id_uidx
    on dev_ventas (user_id, local_id)
    where local_id is not null;

create table dev_cortes (
    id                  bigint generated always as identity primary key,
    user_id             uuid not null references auth.users(id),
    fecha               timestamptz default now(),
    total_ventas        numeric not null,
    sucursal_id         uuid references dev_sucursales(id) on delete set null,
    cajero_id           uuid,          -- corte por empleado (ver empleados.sql)
    num_ventas          integer default 0,
    desglose            jsonb,
    efectivo_calculado  numeric,
    efectivo_declarado  numeric,
    diferencia          numeric,
    nota                text,
    created_at          timestamptz default now()
);

create table dev_cajas_financieras (
    id              uuid primary key default gen_random_uuid(),
    user_id         uuid not null references auth.users(id),
    nombre          text,
    porcentaje      numeric not null,
    saldo_acumulado numeric default 0,
    created_at      timestamptz default now()
);

create table perfiles (
    id                uuid primary key references auth.users(id),
    fecha_vencimiento date not null,
    nombre_negocio    text,
    whatsapp          text,
    rol               text default 'admin',      -- 'admin' | 'cajero'
    negocio_id        uuid,                      -- cajero -> id del dueño
    logo_url          text,                      -- white-label (ver branding.sql)
    color_marca       text,
    sucursal_id       uuid references dev_sucursales(id) on delete set null,  -- cajero anclado
    nombre            text,            -- nombre del empleado (cajero)
    created_at        timestamptz default now()
);

-- RLS: cada usuario solo ve y modifica los datos de su negocio.
-- mi_negocio() devuelve el dueño si el usuario es cajero (ver roles.sql).
alter table dev_productos          enable row level security;
alter table dev_insumos            enable row level security;
alter table dev_recetas            enable row level security;
alter table dev_ventas             enable row level security;
alter table dev_cortes             enable row level security;
alter table dev_cajas_financieras  enable row level security;
alter table dev_sucursales         enable row level security;
alter table dev_stock              enable row level security;
alter table perfiles               enable row level security;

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

-- Sucursal anclada del usuario (para cajeros; ver sucursales.sql)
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

-- Dueño de la fila (o su negocio) + licencia vigente DEL DUEÑO
do $$
declare
    t text;
    tablas text[] := array[
        'dev_productos', 'dev_insumos', 'dev_recetas',
        'dev_ventas', 'dev_cortes', 'dev_cajas_financieras',
        'dev_sucursales', 'dev_stock'
    ];
begin
    foreach t in array tablas loop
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

-- El perfil se puede leer (el propio + el del dueño + los cajeros del
-- negocio) y editar solo en columnas de branding/contacto/sucursal —
-- nunca rol ni fecha_vencimiento.
create policy "own_and_owner" on perfiles for select
    using (id = auth.uid()
        or id = public.mi_negocio()
        or negocio_id = auth.uid());

revoke update on public.perfiles from authenticated;
revoke update on public.perfiles from anon;
grant update (nombre_negocio, whatsapp, logo_url, color_marca, sucursal_id, nombre)
    on public.perfiles to authenticated;

create policy "own_profile_update" on perfiles for update
    using (id = auth.uid() or negocio_id = auth.uid())
    with check (id = auth.uid() or negocio_id = auth.uid());

-- Bucket público para logos de marca (escritura solo en carpeta propia)
insert into storage.buckets (id, name, public)
values ('logos', 'logos', true)
on conflict (id) do nothing;

create policy "logos_lectura" on storage.objects for select
    using (bucket_id = 'logos');
create policy "logos_escritura" on storage.objects for insert
    with check (bucket_id = 'logos'
                and (storage.foldername(name))[1] = auth.uid()::text);
create policy "logos_update" on storage.objects for update
    using (bucket_id = 'logos'
           and (storage.foldername(name))[1] = auth.uid()::text);
create policy "logos_borra" on storage.objects for delete
    using (bucket_id = 'logos'
           and (storage.foldername(name))[1] = auth.uid()::text);

-- Perfil automático con 30 días al crear un usuario en Auth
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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.crear_perfil_nuevo_usuario();

-- Backfill: perfil de 30 días para usuarios ya existentes
insert into perfiles (id, fecha_vencimiento)
select id, current_date + 30 from auth.users
on conflict (id) do nothing;

-- Backfill: cajas 40/10/50 a usuarios existentes que aún no las tengan
insert into dev_cajas_financieras (user_id, nombre, porcentaje, saldo_acumulado)
select u.id, c.nombre, c.porcentaje, 0
from auth.users u
cross join (values ('Surtido', 40), ('Gastos', 10), ('Salario', 50)) as c(nombre, porcentaje)
where not exists (
    select 1 from dev_cajas_financieras cf
    where cf.user_id = u.id and cf.nombre = c.nombre
);


-- ============ RPC: VENTA ATÓMICA ============
-- venta + stock + cajas en una sola transacción (ver rpc-venta.sql)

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

    -- El negocio real: el dueño si es cajero, el propio si es admin
    v_user := public.mi_negocio();

    -- Sucursal efectiva: un cajero siempre cobra en la suya;
    -- el admin usa la que eligió en su dispositivo (la manda el POS).
    if public.mi_sucursal() is not null then
        p_sucursal_id := public.mi_sucursal();
    end if;

    -- Reintento de sincronización offline: ya existe, no duplicar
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

revoke all on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric, uuid) from public;
grant execute on function public.registrar_venta(jsonb, numeric, numeric, numeric, timestamptz, text, jsonb, text, numeric, uuid) to authenticated;


-- ============ RPC: CANCELAR VENTA ============
-- Devuelve stock según las recetas, revierte las cajas y marca la venta
-- (ver cancelar-venta.sql). Ventas sin `items` se cancelan sin devolver
-- stock.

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


-- ============ SECCIÓN B: DATOS SEMILLA ============
-- Reemplaza el UUID de abajo por el del usuario (demo o el tuyo)
-- antes de correr esta sección.

do $$
declare
    uid uuid := 'PEGA_AQUI_EL_UUID_DEL_USUARIO';

    -- insumos
    v_pollo    uuid; v_papa uuid; v_aceite uuid; v_harina uuid;
    v_refresco uuid; v_agua  uuid;

    -- productos
    v_paquete8 uuid; v_paquete12 uuid; v_tenders uuid;
    v_papas    uuid; v_refresco_p uuid; v_agua_p uuid;
begin
    -- Insumos
    insert into dev_insumos (user_id, nombre, unidad, costo_unitario) values
        (uid, 'Pollo fresco',        'kg',  65.00)   returning id into v_pollo;
    insert into dev_insumos (user_id, nombre, unidad, costo_unitario) values
        (uid, 'Papa',                'kg',  28.00)   returning id into v_papa;
    insert into dev_insumos (user_id, nombre, unidad, costo_unitario) values
        (uid, 'Aceite vegetal',      'lt',  48.00)   returning id into v_aceite;
    insert into dev_insumos (user_id, nombre, unidad, costo_unitario) values
        (uid, 'Harina para empanizar','kg', 35.00)   returning id into v_harina;
    insert into dev_insumos (user_id, nombre, unidad, costo_unitario) values
        (uid, 'Refresco 600ml',      'pza', 18.00)   returning id into v_refresco;
    insert into dev_insumos (user_id, nombre, unidad, costo_unitario) values
        (uid, 'Agua embotellada',    'pza', 10.00)   returning id into v_agua;

    -- Stock inicial en la Matriz (sucursal_id null)
    insert into dev_stock (user_id, insumo_id, sucursal_id, stock_actual) values
        (uid, v_pollo,    null, 25),
        (uid, v_papa,     null, 40),
        (uid, v_aceite,   null, 20),
        (uid, v_harina,   null, 10),
        (uid, v_refresco, null, 48),
        (uid, v_agua,     null, 36);

    -- Productos (categoria debe coincidir con los filtros: paquetes/extras/bebidas)
    insert into dev_productos (user_id, icono, nombre, descripcion, categoria, precio_venta) values
        (uid, '🍗', 'Paquete 8 piezas', '8 piezas de pollo + papas familiares', 'paquetes', 249.00) returning id into v_paquete8;
    insert into dev_productos (user_id, icono, nombre, descripcion, categoria, precio_venta) values
        (uid, '🍗', 'Paquete 12 piezas', '12 piezas + papas + 2 refrescos', 'paquetes', 349.00) returning id into v_paquete12;
    insert into dev_productos (user_id, icono, nombre, descripcion, categoria, precio_venta) values
        (uid, '🍟', 'Papas grandes', 'Orden grande de papas fritas', 'extras', 59.00) returning id into v_papas;
    insert into dev_productos (user_id, icono, nombre, descripcion, categoria, precio_venta) values
        (uid, '🌶️', 'Tenders x5', '5 tiras empanizadas con aderezo', 'extras', 89.00) returning id into v_tenders;
    insert into dev_productos (user_id, icono, nombre, descripcion, categoria, precio_venta) values
        (uid, '🥤', 'Refresco 600ml', 'Botella fría, sabores varios', 'bebidas', 25.00) returning id into v_refresco_p;
    insert into dev_productos (user_id, icono, nombre, descripcion, categoria, precio_venta) values
        (uid, '💧', 'Agua 500ml', 'Botella de agua natural', 'bebidas', 15.00) returning id into v_agua_p;

    -- Recetas (insumo_id + cantidad por unidad vendida)
    insert into dev_recetas (user_id, producto_id, insumo_id, cantidad_necesaria) values
        (uid, v_paquete8,  v_pollo,    1.6),
        (uid, v_paquete8,  v_papa,     0.8),
        (uid, v_paquete8,  v_aceite,   0.3),
        (uid, v_paquete8,  v_harina,   0.2),
        (uid, v_paquete12, v_pollo,    2.4),
        (uid, v_paquete12, v_papa,     1.0),
        (uid, v_paquete12, v_aceite,   0.45),
        (uid, v_paquete12, v_harina,   0.3),
        (uid, v_paquete12, v_refresco, 2),
        (uid, v_tenders,   v_pollo,    0.35),
        (uid, v_tenders,   v_harina,   0.1),
        (uid, v_tenders,   v_aceite,   0.1),
        (uid, v_papas,     v_papa,     0.4),
        (uid, v_papas,     v_aceite,   0.08),
        (uid, v_refresco_p, v_refresco, 1),
        (uid, v_agua_p,    v_agua,      1);

    -- Cajas financieras (regla 40/10/50)
    insert into dev_cajas_financieras (user_id, nombre, porcentaje, saldo_acumulado) values
        (uid, 'Surtido', 40, 0),
        (uid, 'Gastos',  10, 0),
        (uid, 'Salario', 50, 0);

    -- Ventas de ejemplo para que el reporte de finanzas muestre datos
    insert into dev_ventas (user_id, total_venta, pago_con, cambio, fecha, detalle_venta) values
        (uid, 249.00, 300.00,  51.00, now() - interval '5 hours', '1x Paquete 8 piezas'),
        (uid, 374.00, 400.00,  26.00, now() - interval '3 hours', '1x Paquete 12 piezas, 1x Refresco 600ml'),
        (uid, 134.00, 200.00,  66.00, now() - interval '1 hour',  '1x Papas grandes, 1x Tenders x5');
end $$;

-- ============================================================
-- TERMINAL DE PAGO (ver supabase/terminal.sql para la migración
-- standalone con comentarios detallados)
-- ============================================================
create table dev_terminal_config (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null,
    proveedor     text not null default 'clip',
    api_key       text not null,
    api_secret    text not null,
    serial        text not null,
    nombre        text,
    activa        boolean not null default true,
    created_at    timestamptz default now(),
    unique (user_id, proveedor)
);
alter table dev_terminal_config enable row level security;

create policy terminal_config_select on dev_terminal_config for select
    using (user_id = auth.uid());
create policy terminal_config_insert on dev_terminal_config for insert
    with check (user_id = auth.uid());
create policy terminal_config_update on dev_terminal_config for update
    using (user_id = auth.uid());
create policy terminal_config_delete on dev_terminal_config for delete
    using (user_id = auth.uid());

create table dev_cobros_terminal (
    id            bigint generated always as identity primary key,
    user_id       uuid not null,
    proveedor     text not null default 'clip',
    referencia    text not null,
    monto         numeric(10,2) not null,
    moneda        text not null default 'MXN',
    estado        text not null default 'pendiente',
    provider_ref  text,
    detalle       jsonb,
    created_at    timestamptz default now(),
    updated_at    timestamptz default now()
);
alter table dev_cobros_terminal enable row level security;

create policy cobros_select on dev_cobros_terminal for select
    using (user_id = public.mi_negocio());

create index idx_cobros_referencia on dev_cobros_terminal (referencia);
create index idx_cobros_provider_ref on dev_cobros_terminal (provider_ref);

create or replace function public.estado_cobro_terminal(p_referencia text)
returns table (estado text, provider_ref text, monto numeric, detalle jsonb)
language sql
security definer set search_path = public
as $$
    select estado, provider_ref, monto, detalle
    from dev_cobros_terminal
    where referencia = p_referencia
      and user_id = public.mi_negocio()
    order by id desc
    limit 1;
$$;

grant execute on function public.estado_cobro_terminal(text) to authenticated;
