-- ============================================================
-- K-PROFIT · EQUIPO: ACTIVO/DESACTIVADO (migración)
-- ============================================================
-- Corre esto UNA VEZ en el SQL Editor, DESPUÉS de empleados.sql.
--
-- perfiles.activo: flag de UI para marcar cajeros desactivados.
-- El bloqueo real lo hace el ban de Auth desde la Edge Function
-- (un cajero baneado no puede iniciar sesión ni usar su token);
-- este flag solo lo muestra la lista de Equipo y lo respeta
-- obtenerUsuario() como defensa extra.
-- ============================================================

alter table perfiles add column if not exists activo boolean default true;
