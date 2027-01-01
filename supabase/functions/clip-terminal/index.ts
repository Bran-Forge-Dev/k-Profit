/**
 * EDGE FUNCTION: clip-terminal
 * ----------------------------
 * Proxy entre K-Profit y la PinPad API de Clip (tarjeta presente).
 * Mantiene la api_key/secret fuera del frontend y concentra el
 * mapeo de estados del proveedor.
 *
 * Acciones (POST JSON):
 *   { action: 'crear',    referencia, monto }          → crea intención de pago en la terminal
 *   { action: 'estado',   referencia }                 → consulta/refresca el estado del cobro
 *   { action: 'cancelar', referencia }                 → cancela una intención no procesada
 *   { action: 'salud_terminal' }                       → estado de conectividad del dispositivo
 *   { event_type: 'PINPAD_INTENT_STATUS_CHANGED', id } → webhook público de Clip
 *
 * Despliegue (con Supabase CLI):
 *   supabase functions deploy clip-terminal --no-verify-jwt
 * (no-verify-jwt porque el webhook de Clip llega sin JWT; las
 * acciones de negocio verifican el JWT del usuario manualmente)
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CLIP_BASE = 'https://api.payclip.io';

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

// ---- Clientes Supabase ----
const serviceClient = () =>
    createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

// Resuelve el negocio real del usuario autenticado (dueño si es cajero)
async function negocioDelUsuario(authHeader: string) {
    const userClient = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_ANON_KEY')!,
        { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return null;

    const { data: perfil } = await serviceClient()
        .from('perfiles')
        .select('negocio_id')
        .eq('id', user.id)
        .single();

    return perfil?.negocio_id ?? user.id;
}

// ---- Clip ----
const clipHeaders = (cfg: { api_key: string; api_secret: string }) => ({
    'Authorization': 'Basic ' + btoa(`${cfg.api_key}:${cfg.api_secret}`),
    'Content-Type': 'application/json',
    'Accept': 'application/json',
});

async function configDe(negocioId: string) {
    const { data } = await serviceClient()
        .from('dev_terminal_config')
        .select('*')
        .eq('user_id', negocioId)
        .eq('proveedor', 'clip')
        .eq('activa', true)
        .single();
    return data;
}

// Mapea el estado de Clip al estado interno del cobro
function mapearEstado(pago: any): string {
    const s = (pago?.status || '').toUpperCase();
    if (s === 'PENDING') return 'pendiente';
    if (s === 'IN_PROCESS') return 'en_proceso';
    if (s === 'COMPLETED') {
        const txs = pago?.detail?.results || [];
        const estados = txs.map((t: any) => (t.status || '').toUpperCase());
        if (estados.some((e: string) => e.includes('APPROV'))) return 'aprobado';
        if (estados.some((e: string) => e.includes('CANCEL'))) return 'cancelado';
        if (estados.length) return 'rechazado';
        return 'rechazado'; // COMPLETED sin transacciones = sin cobro exitoso
    }
    return 'pendiente';
}

// Consulta el detalle en Clip y actualiza la fila local del cobro
async function refrescarCobro(cobro: any, cfg: any) {
    if (!cobro.provider_ref) return cobro.estado;
    const r = await fetch(
        `${CLIP_BASE}/f2f/pinpad/v1/payment?pinpadRequestId=${cobro.provider_ref}`,
        { headers: { ...clipHeaders(cfg), 'Pinpad-Include-Detail': 'true' } }
    );
    if (!r.ok) return cobro.estado;
    const pago = await r.json();
    const estado = mapearEstado(pago);
    await serviceClient()
        .from('dev_cobros_terminal')
        .update({ estado, detalle: pago, updated_at: new Date().toISOString() })
        .eq('id', cobro.id);
    return estado;
}

async function ultimoCobro(negocioId: string, referencia: string) {
    const { data } = await serviceClient()
        .from('dev_cobros_terminal')
        .select('*')
        .eq('user_id', negocioId)
        .eq('referencia', referencia)
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();
    return data;
}

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

    const body = await req.json().catch(() => ({}));

    // ---- Webhook público de Clip (sin JWT) ----
    if (body.event_type === 'PINPAD_INTENT_STATUS_CHANGED') {
        const providerRef = body.id;
        if (!providerRef) return json({ ok: true });
        const { data: cobro } = await serviceClient()
            .from('dev_cobros_terminal')
            .select('*')
            .eq('provider_ref', providerRef)
            .order('id', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (cobro) {
            const cfg = await configDe(cobro.user_id);
            if (cfg) await refrescarCobro(cobro, cfg);
        }
        return json({ ok: true }); // 200 inmediato, Clip no reintenta
    }

    // ---- Acciones autenticadas ----
    const authHeader = req.headers.get('Authorization') ?? '';
    const negocioId = await negocioDelUsuario(authHeader);
    if (!negocioId) return json({ error: 'No autenticado' }, 401);

    const cfg = await configDe(negocioId);
    if (!cfg) return json({ error: 'No hay terminal configurada para este negocio' }, 400);

    const { action, referencia, monto } = body;

    if (action === 'salud_terminal') {
        const r = await fetch(`${CLIP_BASE}/f2f/pinpad/v1/devices/status`, {
            headers: clipHeaders(cfg),
        });
        return json(r.ok ? await r.json() : { error: `Clip respondió ${r.status}` }, r.ok ? 200 : 502);
    }

    if (!referencia) return json({ error: 'Falta referencia' }, 400);

    if (action === 'crear') {
        const montoNum = parseFloat(monto);
        if (!montoNum || montoNum <= 0) return json({ error: 'Monto inválido' }, 400);

        // No duplicar: si la referencia ya tiene un cobro vivo, se reusa
        const previo = await ultimoCobro(negocioId, referencia);
        if (previo && ['pendiente', 'en_proceso', 'aprobado'].includes(previo.estado)) {
            return json({ cobro_id: previo.id, provider_ref: previo.provider_ref, estado: previo.estado });
        }

        const r = await fetch(`${CLIP_BASE}/f2f/pinpad/v1/payment`, {
            method: 'POST',
            headers: clipHeaders(cfg),
            body: JSON.stringify({
                reference: String(referencia).slice(0, 100),
                amount: montoNum.toFixed(2),
                serial_number_pos: cfg.serial,
                webhook_url: `${Deno.env.get('SUPABASE_URL')}/functions/v1/clip-terminal`,
            }),
        });

        const resp = await r.json().catch(() => ({}));
        if (!r.ok) return json({ error: 'Clip rechazó el cobro', detalle: resp }, 502);

        const { data: cobro } = await serviceClient()
            .from('dev_cobros_terminal')
            .insert({
                user_id: negocioId,
                proveedor: 'clip',
                referencia,
                monto: montoNum,
                provider_ref: resp.pinpad_request_id || resp.id || null,
                estado: 'pendiente',
                detalle: resp,
            })
            .select()
            .single();

        return json({ cobro_id: cobro?.id, provider_ref: cobro?.provider_ref, estado: 'pendiente' });
    }

    if (action === 'estado') {
        const cobro = await ultimoCobro(negocioId, referencia);
        if (!cobro) return json({ estado: 'sin_cobro' });
        if (['pendiente', 'en_proceso'].includes(cobro.estado)) {
            cobro.estado = await refrescarCobro(cobro, cfg);
        }
        return json({ estado: cobro.estado, provider_ref: cobro.provider_ref, monto: cobro.monto });
    }

    if (action === 'cancelar') {
        const cobro = await ultimoCobro(negocioId, referencia);
        if (!cobro) return json({ estado: 'sin_cobro' });
        if (['pendiente', 'en_proceso'].includes(cobro.estado) && cobro.provider_ref) {
            await fetch(`${CLIP_BASE}/f2f/pinpad/v1/payment/${cobro.provider_ref}`, {
                method: 'DELETE',
                headers: clipHeaders(cfg),
            }).catch(() => {});
            await serviceClient()
                .from('dev_cobros_terminal')
                .update({ estado: 'cancelado', updated_at: new Date().toISOString() })
                .eq('id', cobro.id);
        }
        return json({ estado: 'cancelado' });
    }

    return json({ error: 'Acción desconocida' }, 400);
});
