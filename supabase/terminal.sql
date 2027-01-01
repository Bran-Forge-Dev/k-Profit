-- ============================================================
-- MIGRACIÓN: TERMINAL DE PAGO (proveedor-agnóstica)
-- ============================================================
-- Corre en el SQL Editor. Idempotente.
--
-- Capa neutra para terminales bancarias: hoy Clip (PinPad API),
-- mañana Mercado Pago Point u otra — el frontend habla siempre
-- con las mismas dos tablas y la Edge Function decide el
-- proveedor por fila de config.
--
--   dev_terminal_config : credenciales del negocio (1 por negocio)
--   dev_cobros_terminal : bitácora/estado de cada intento de cobro

-- ------------------------------------------------------------
-- CONFIG (una fila por negocio)
-- ------------------------------------------------------------
create table if not exists dev_terminal_config (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null,                 -- el negocio (mi_negocio)
    proveedor     text not null default 'clip',  -- 'clip' | 'mercadopago' | ...
    api_key       text not null,                 -- API Key del Panel de Desarrolladores
    api_secret    text not null,                 -- Secret (token = base64(key:secret))
    serial        text not null,                 -- serial_number_pos de la terminal
    nombre        text,                          -- "Terminal mostrador" (futuro multi-terminal)
    activa        boolean not null default true,
    created_at    timestamptz default now(),
    unique (user_id, proveedor)
);

alter table dev_terminal_config enable row level security;

-- La config contiene credenciales: solo el DUEÑO la ve y edita
-- (auth.uid(), no mi_negocio — un cajero no debe ver la api_key).
-- La Edge Function la lee con service role (bypasa RLS).
drop policy if exists terminal_config_select on dev_terminal_config;
drop policy if exists terminal_config_insert on dev_terminal_config;
drop policy if exists terminal_config_update on dev_terminal_config;
drop policy if exists terminal_config_delete on dev_terminal_config;

create policy terminal_config_select on dev_terminal_config for select
    using (user_id = auth.uid());
create policy terminal_config_insert on dev_terminal_config for insert
    with check (user_id = auth.uid());
create policy terminal_config_update on dev_terminal_config for update
    using (user_id = auth.uid());
create policy terminal_config_delete on dev_terminal_config for delete
    using (user_id = auth.uid());

-- ------------------------------------------------------------
-- COBROS (bitácora de intentos)
-- ------------------------------------------------------------
create table if not exists dev_cobros_terminal (
    id            bigint generated always as identity primary key,
    user_id       uuid not null,
    proveedor     text not null default 'clip',
    referencia    text not null,               -- local_id de la venta
    monto         numeric(10,2) not null,
    moneda        text not null default 'MXN',
    estado        text not null default 'pendiente',
                  -- pendiente | en_proceso | aprobado | rechazado | cancelado | error
    provider_ref  text,                        -- pinpad_request_id u otro id del proveedor
    detalle       jsonb,                       -- respuesta cruda (últimas partes relevantes)
    created_at    timestamptz default now(),
    updated_at    timestamptz default now()
);

alter table dev_cobros_terminal enable row level security;

drop policy if exists cobros_select on dev_cobros_terminal;
drop policy if exists cobros_insert on dev_cobros_terminal;
drop policy if exists cobros_update on dev_cobros_terminal;

create policy cobros_select on dev_cobros_terminal for select
    using (user_id = public.mi_negocio());
-- INSERT/UPDATE solo vía Edge Function con service role (bypasa RLS):
-- un cajero no puede crear ni "autorizar" cobros directo en la tabla.

create index if not exists idx_cobros_referencia on dev_cobros_terminal (referencia);
create index if not exists idx_cobros_provider_ref on dev_cobros_terminal (provider_ref);

-- ------------------------------------------------------------
-- RPC: el cajero consulta el estado de SU cobro por referencia.
-- (select por RLS ya lo permite; esta función es solo un azúcar
-- para el polling del POS)
-- ------------------------------------------------------------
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

revoke all on function public.estado_cobro_terminal(text) from public;
grant execute on function public.estado_cobro_terminal(text) to authenticated;
