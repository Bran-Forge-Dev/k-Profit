-- ============================================================
-- K-PROFIT · CORTE DE CAJA (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor.
--
-- Crea dev_cortes: registro de cada cierre de turno/día.
--   total_ventas        venta bruta del día (sin canceladas)
--   num_ventas          cuántas ventas vigentes se contaron
--   desglose            {"efectivo":X,"transferencia":Y,"tarjeta":Z}
--                       (montos BRUTOS por método desde metodos_pago)
--   efectivo_calculado  efectivo bruto - cambio devuelto
--                       (lo que DEBERÍA haber físicamente en la caja)
--   efectivo_declarado  lo que el cajero contó y reportó
--   diferencia          declarado - calculado
--                       (positivo = sobrante, negativo = faltante)
-- ============================================================

create table if not exists dev_cortes (
    id                  bigint generated always as identity primary key,
    user_id             uuid not null references auth.users(id),
    fecha               timestamptz default now(),
    total_ventas        numeric not null,
    num_ventas          integer default 0,
    desglose            jsonb,
    efectivo_calculado  numeric,
    efectivo_declarado  numeric,
    diferencia          numeric,
    nota                text,
    created_at          timestamptz default now()
);

alter table dev_cortes enable row level security;

-- Dueño de la fila + licencia vigente (misma regla que el resto de tablas)
drop policy if exists "owner" on dev_cortes;
create policy "owner" on dev_cortes for all
    using (auth.uid() = user_id and exists (select 1 from perfiles p where p.id = auth.uid() and p.fecha_vencimiento >= current_date))
    with check (auth.uid() = user_id and exists (select 1 from perfiles p where p.id = auth.uid() and p.fecha_vencimiento >= current_date));
