/**
 * CONFIGURACIÓN DE ENTORNOS — K-Profit
 * -----------------------------------
 * Un solo código, dos entornos sobre el MISMO proyecto Supabase:
 *   - prod: usuarios reales del negocio
 *   - demo: usuario de demostración para el portafolio
 *
 * El aislamiento lo da el RLS: cada usuario solo ve sus propios datos
 * por user_id, así que la demo es simplemente "un usuario más".
 *
 * CÓMO SE ELIGE EL ENTORNO (en orden de prioridad):
 *   1. ?env=demo o ?env=prod en la URL (se guarda en localStorage,
 *      útil para probar en local sin cambiar código)
 *   2. HOST_ENV: dominio exacto -> entorno (agrega aquí tus URLs de Netlify/Vercel)
 *   3. Si el hostname contiene "demo" -> demo
 *   4. Por defecto -> prod
 */

var ENVIRONMENTS = {
    prod: {
        url: 'https://zskmxfxafxgbdohcxvgf.supabase.co',
        key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inpza214ZnhhZnhnYmRvaGN4dmdmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI2NzIyNjksImV4cCI6MjA4ODI0ODI2OX0.LNQ2N8dx8chWj7NL1HVAjp37bGSu9sKUCMxLZuEEGY0'
    },
    demo: {
        // Credenciales del usuario demo — créalo en Authentication > Users
        // del proyecto principal (marcar "Auto Confirm"). Es seguro
        // publicarlas: el RLS lo limita exclusivamente a sus datos de ejemplo.
        demoEmail: 'demo@kprofit.app',
        demoPassword: 'KprofitDemo2026!'
    }
};

// La demo comparte el backend de prod (ver comentario superior).
// Si algún día quieres un proyecto Supabase separado para la demo,
// solo reemplaza estas dos líneas por su url/key:
ENVIRONMENTS.demo.url = ENVIRONMENTS.prod.url;
ENVIRONMENTS.demo.key = ENVIRONMENTS.prod.key;

// Dominio exacto -> entorno. Ejemplo:
//   'kprofit-demo.vercel.app': 'demo',
//   'kprofit.com': 'prod'
var HOST_ENV = {
    'localhost': 'prod',
    '127.0.0.1': 'prod',
    'k-profit.vercel.app': 'prod'
};

function detectarEntorno() {
    var param = new URLSearchParams(window.location.search).get('env');
    if (param === 'demo' || param === 'prod') {
        localStorage.setItem('kprofit_env', param);
        return param;
    }

    // El override guardado solo se respeta en local, para que un visitante
    // del sitio real nunca quede atrapado en el entorno demo.
    var esLocal = window.location.hostname === 'localhost' ||
                  window.location.hostname === '127.0.0.1' ||
                  window.location.hostname === '';
    if (esLocal) {
        var guardado = localStorage.getItem('kprofit_env');
        if (guardado === 'demo' || guardado === 'prod') return guardado;
    }

    if (HOST_ENV[window.location.hostname]) return HOST_ENV[window.location.hostname];
    if (window.location.hostname.includes('demo')) return 'demo';
    return 'prod';
}

var APP_ENV = detectarEntorno();
var APP_CONFIG = ENVIRONMENTS[APP_ENV];

if (APP_CONFIG.url.indexOf('https://') !== 0) {
    console.error('[K-Profit] Entorno "' + APP_ENV + '" sin credenciales configuradas. Edita JS/supabase-config.js');
}

// window.supabase = librería CDN; la variable global `supabase` queda como el cliente
var supabase = window.supabase.createClient(APP_CONFIG.url, APP_CONFIG.key);

console.log('[K-Profit] Entorno activo: ' + APP_ENV);

// PWA: service worker que cachea el app shell para uso offline real.
// Solo corre en HTTPS (o localhost); ver sw.js.
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js')
            .catch((e) => console.warn('[K-Profit] SW no registrado:', e.message));
    });
}

/**
 * Función compartida de protección de ruta + verificación de licencia.
 * - Sin sesión -> redirige al login.
 * - Con licencia vencida (o sin perfil) -> avisa, cierra sesión y redirige.
 * - Sin internet: si hay una licencia válida en caché (guardada en la
 *   última verificación exitosa), deja trabajar offline.
 * Los archivos de página la llaman al cargar sus datos.
 */
async function obtenerUsuario() {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session || !session.user) {
        window.location.href = '../index.html';
        return null;
    }

    const { data: { user }, error: errUser } = await supabase.auth.getUser();
    if (errUser || !user) {
        if (!navigator.onLine) return usuarioOfflineCacheado(session.user.id);
        window.location.href = '../index.html';
        return null;
    }

    // select('*') en vez de columnas fijas: si el proyecto corre un
    // esquema viejo sin nombre_negocio/rol/negocio_id, no truena
    const { data: perfil, error: errPerfil } = await supabase
        .from('perfiles')
        .select('*')
        .eq('id', user.id)
        .single();

    // PGRST116 = .single() sin filas -> perfil inexistente (cae a vencido)
    const sinFila = errPerfil && errPerfil.code === 'PGRST116';

    if (errPerfil && !sinFila) {
        if (!navigator.onLine) return usuarioOfflineCacheado(user.id);
        alert('No se pudo verificar tu licencia. Intenta de nuevo.');
        // signOut evita el bucle: el login reenvía de vuelta si hay sesión
        await supabase.auth.signOut();
        window.location.href = '../index.html';
        return null;
    }

    const rol = perfil?.rol || 'admin';
    const negocioId = perfil?.negocio_id || user.id;

    // La licencia SIEMPRE es la del dueño del negocio; un cajero no
    // depende de su propia fecha de vencimiento.
    let licencia = perfil;
    if (negocioId !== user.id) {
        const { data: perfilDueno } = await supabase
            .from('perfiles')
            .select('fecha_vencimiento, nombre_negocio')
            .eq('id', negocioId)
            .single();
        licencia = perfilDueno ? { ...perfilDueno, fecha_vencimiento: perfilDueno.fecha_vencimiento } : null;
    }

    const hoy = new Date().toISOString().slice(0, 10);
    if (!licencia || licencia.fecha_vencimiento < hoy) {
        alert('Tu acceso venció o está suspendido. Contacta a soporte para renovar tu licencia.');
        await supabase.auth.signOut();
        window.location.href = '../index.html';
        return null;
    }

    // Caché para modo offline y datos del ticket (nombre del negocio)
    const nombreNegocio = licencia.nombre_negocio ?? perfil?.nombre_negocio ?? null;
    localStorage.setItem('kprofit_perfil_cache', JSON.stringify({
        id: user.id,
        negocioId: negocioId,
        rol: rol,
        fecha_vencimiento: licencia.fecha_vencimiento,
        nombre_negocio: nombreNegocio
    }));

    // Un cajero solo opera el POS; cualquier otra página lo regresa a ventas
    if (rol === 'cajero' && !window.location.pathname.endsWith('ventas.html')) {
        window.location.href = 'ventas.html';
        return null;
    }

    user.negocioId = negocioId;
    user.rol = rol;
    return user;
}

// Oculta los módulos de admin si el usuario en caché es cajero.
// Corre sola en todas las páginas al cargar el DOM.
document.addEventListener('DOMContentLoaded', () => {
    try {
        const cache = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
        if (cache && cache.rol === 'cajero') {
            document.querySelectorAll('nav a').forEach(link => {
                if (!link.getAttribute('href').includes('ventas.html')) link.style.display = 'none';
            });
        }
    } catch (e) { /* sin caché aún */ }
});

// Licencia validada en una sesión anterior: permite operar sin internet
// mientras la fecha de vencimiento en caché siga vigente.
function usuarioOfflineCacheado(uid) {
    try {
        const cache = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
        const hoy = new Date().toISOString().slice(0, 10);
        if (cache && cache.id === uid && cache.fecha_vencimiento >= hoy) {
            if (cache.rol === 'cajero' && !window.location.pathname.endsWith('ventas.html')) {
                window.location.href = 'ventas.html';
                return null;
            }
            return { id: uid, negocioId: cache.negocioId || uid, rol: cache.rol || 'admin' };
        }
    } catch (e) { /* caché corrupto */ }
    alert('Sin conexión y sin una licencia verificada en este dispositivo. Conecta a internet para continuar.');
    window.location.href = '../index.html';
    return null;
}
