/**
 * EDGE FUNCTION: crear-empleado
 * -----------------------------
 * El dueño gestiona cajeros desde Configuración > Equipo sin tocar
 * el dashboard de Supabase. Usa la service_role (que nunca llega al
 * navegador) para administrar usuarios de Auth.
 *
 * Acciones (POST JSON con JWT del dueño):
 *   { action: 'crear',          email, password, nombre, sucursal_id? }
 *   { action: 'desactivar',     empleado_id }  → ban + activo=false
 *   { action: 'reactivar',      empleado_id }  → quita ban + activo=true
 *   { action: 'reset_password', empleado_id }  → devuelve nueva contraseña temporal
 *
 * Sin `action` se asume 'crear' (compatibilidad).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json' },
    });

const BAN_LARGO = '876000h'; // ~100 años = desactivado permanente

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

    // ---- Quien llama debe ser el DUEÑO ----
    const authHeader = req.headers.get('Authorization') ?? '';
    const svc = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );
    const userClient = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_ANON_KEY')!,
        { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'No autenticado' }, 401);

    const { data: perfil } = await svc
        .from('perfiles')
        .select('rol, negocio_id')
        .eq('id', user.id)
        .single();
    if (perfil?.rol !== 'admin') {
        return json({ error: 'Solo el dueño puede gestionar empleados' }, 403);
    }
    const negocioId = perfil.negocio_id ?? user.id;

    const body = await req.json().catch(() => ({}));
    const action = body.action || 'crear';

    // ---- Valida que el objetivo sea un cajero DE ESTE negocio ----
    const cajeroDelNegocio = async (id: string) => {
        const { data } = await svc
            .from('perfiles')
            .select('id, rol, negocio_id')
            .eq('id', id)
            .single();
        return data?.rol === 'cajero' && data?.negocio_id === negocioId ? data : null;
    };

    if (action === 'crear') {
        const { email, password, nombre, sucursal_id } = body;

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return json({ error: 'Correo inválido' }, 400);
        }
        if (!password || String(password).length < 6) {
            return json({ error: 'La contraseña necesita mínimo 6 caracteres' }, 400);
        }
        if (!nombre || !String(nombre).trim()) {
            return json({ error: 'Falta el nombre del empleado' }, 400);
        }

        const { data: nuevo, error: errCrear } = await svc.auth.admin.createUser({
            email: email.trim(),
            password: String(password),
            email_confirm: true,
            user_metadata: {
                rol: 'cajero',
                negocio_id: negocioId,
                nombre: String(nombre).trim(),
            },
        });
        if (errCrear) return json({ error: errCrear.message }, 400);

        if (sucursal_id) {
            await svc.from('perfiles')
                .update({ sucursal_id })
                .eq('id', nuevo.user.id);
        }

        return json({ ok: true, id: nuevo.user.id });
    }

    // ---- Acciones sobre un cajero existente ----
    const empleadoId = body.empleado_id;
    if (!empleadoId) return json({ error: 'Falta empleado_id' }, 400);

    const objetivo = await cajeroDelNegocio(empleadoId);
    if (!objetivo) return json({ error: 'Empleado no encontrado en tu negocio' }, 404);

    if (action === 'desactivar') {
        const { error } = await svc.auth.admin.updateUserById(empleadoId, { ban_duration: BAN_LARGO });
        if (error) return json({ error: error.message }, 400);
        await svc.from('perfiles').update({ activo: false }).eq('id', empleadoId);
        return json({ ok: true });
    }

    if (action === 'reactivar') {
        const { error } = await svc.auth.admin.updateUserById(empleadoId, { ban_duration: 'none' });
        if (error) return json({ error: error.message }, 400);
        await svc.from('perfiles').update({ activo: true }).eq('id', empleadoId);
        return json({ ok: true });
    }

    if (action === 'reset_password') {
        // Contraseña temporal legible generada aquí (no viaja desde el navegador)
        const temporal = 'K' + Math.random().toString(36).slice(2, 8).toUpperCase() + Math.floor(Math.random() * 90 + 10);
        const { error } = await svc.auth.admin.updateUserById(empleadoId, { password: temporal });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true, password: temporal });
    }

    return json({ error: 'Acción desconocida' }, 400);
});
