/**
 * EDGE FUNCTION: crear-empleado
 * -----------------------------
 * El dueño da de alta cajeros desde Configuración > Equipo sin
 * tocar el dashboard de Supabase. Usa la service_role (que nunca
 * llega al navegador) para crear el usuario de Auth; el trigger
 * crear_perfil_nuevo_usuario arma su perfil con rol/negocio/nombre
 * tomados del metadata, y aquí se ancla su sucursal.
 *
 * POST { email, password, nombre, sucursal_id? } con JWT del dueño.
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
        return json({ error: 'Solo el dueño puede crear empleados' }, 403);
    }
    const negocioId = perfil.negocio_id ?? user.id;

    // ---- Validaciones ----
    const body = await req.json().catch(() => ({}));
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

    // ---- Crear el usuario de Auth (el trigger arma su perfil) ----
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

    // Anclar sucursal (opcional; null = Matriz)
    if (sucursal_id) {
        await svc.from('perfiles')
            .update({ sucursal_id })
            .eq('id', nuevo.user.id);
    }

    return json({ ok: true, id: nuevo.user.id });
});
