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

    // Un cajero desactivado (Equipo > 🚫) queda fuera aunque su
    // sesión siga viva — el ban de Auth ya impide entrar de nuevo.
    if (perfil && perfil.activo === false) {
        alert('Tu cuenta fue desactivada. Contacta al administrador del negocio.');
        await supabase.auth.signOut();
        window.location.href = '../index.html';
        return null;
    }

    const rol = perfil?.rol || 'admin';
    const negocioId = perfil?.negocio_id || user.id;
    const sucursalId = perfil?.sucursal_id ?? null;

    // La licencia SIEMPRE es la del dueño del negocio; un cajero no
    // depende de su propia fecha de vencimiento.
    let licencia = perfil;
    if (negocioId !== user.id) {
        const { data: perfilDueno } = await supabase
            .from('perfiles')
            .select('*')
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
        sucursalId: sucursalId,
        nombre: perfil?.nombre ?? null,
        activo: perfil?.activo !== false,
        whatsapp: licencia.whatsapp ?? perfil?.whatsapp ?? null,
        fecha_vencimiento: licencia.fecha_vencimiento,
        nombre_negocio: nombreNegocio,
        logo_url: licencia.logo_url ?? perfil?.logo_url ?? null,
        color_marca: licencia.color_marca ?? perfil?.color_marca ?? null
    }));

    // Un cajero solo opera el POS; cualquier otra página lo regresa a ventas
    if (rol === 'cajero' && !window.location.pathname.endsWith('ventas.html')) {
        window.location.href = 'ventas.html';
        return null;
    }

    user.negocioId = negocioId;
    user.rol = rol;
    user.sucursalId = sucursalId;
    user.nombre = perfil?.nombre ?? null;
    return user;
}

// Oculta los módulos de admin si el usuario en caché es cajero,
// y aplica el branding (logo + color) del negocio.
// Corre sola en todas las páginas al cargar el DOM.
document.addEventListener('DOMContentLoaded', () => {
    try {
        const cache = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
        if (cache && cache.rol === 'cajero') {
            document.querySelectorAll('nav a').forEach(link => {
                if (!link.getAttribute('href').includes('ventas.html')) link.style.display = 'none';
            });
        }
        if (cache) aplicarBranding(cache);
    } catch (e) { /* sin caché aún */ }
});

/**
 * WHITE-LABEL: logo y color del negocio, leídos del caché del perfil.
 * El color se aplica remapeando las utilidades naranjas de Tailwind a
 * la marca del cliente; el logo+nombre van al inicio del nav.
 */
function aplicarBranding(cache) {
    if (cache.color_marca) aplicarColorMarca(cache.color_marca);

    const nav = document.querySelector('nav');
    if (nav && (cache.logo_url || cache.nombre_negocio) && !nav.querySelector('.marca-negocio')) {
        // Posición absoluta: no participa del flujo flex, así los links
        // quedan centrados igual en todas las páginas.
        nav.classList.add('relative');
        const span = document.createElement('span');
        span.className = 'marca-negocio absolute left-4 top-1/2 -translate-y-1/2 flex items-center gap-2 min-w-0 max-w-[30%]';
        span.innerHTML =
            (cache.logo_url
                ? `<img src="${cache.logo_url}" alt="" class="w-9 h-9 rounded-xl object-cover bg-slate-800 shrink-0">`
                : '') +
            (cache.nombre_negocio
                ? `<span class="marca-nombre font-black text-white text-xs md:text-sm uppercase italic tracking-tight truncate">${cache.nombre_negocio}</span>`
                : '');
        nav.prepend(span);

        // Si la marca se encima de algun elemento del nav (links o el
        // boton Salir), se degrada: primero solo el logo; si sigue
        // chocando, se integra al flujo flex como primer elemento.
        requestAnimationFrame(() => {
            const choca = () => [...nav.children].some(el => {
                if (el === span) return false;
                const r = el.getBoundingClientRect();
                const b = span.getBoundingClientRect();
                return b.right > r.left + 4 && b.left < r.right - 4
                    && b.bottom > r.top + 4 && b.top < r.bottom - 4;
            });
            if (choca()) {
                const nombre = span.querySelector('.marca-nombre');
                if (nombre) nombre.classList.add('hidden');
            }
            if (choca()) {
                span.className = 'marca-negocio flex items-center gap-2 min-w-0 max-w-[40%]';
                const nombre = span.querySelector('.marca-nombre');
                if (nombre) nombre.classList.remove('hidden');
            }
        });
    }
}

// Remapea los naranjas de Tailwind al color de la marca.
// hex claro/oscuro se derivan mezclando con blanco/negro.
function aplicarColorMarca(hex) {
    if (document.getElementById('estilo-marca')) return; // marca.js ya lo aplicó en el head
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
    const claro = mezclarColor(hex, '#ffffff', 0.18);
    const st = document.createElement('style');
    st.id = 'estilo-marca';
    st.textContent = `
        .text-orange-500, .text-orange-600 { color: ${hex} !important; }
        .text-orange-400 { color: ${claro} !important; }
        .bg-orange-600 { background-color: ${hex} !important; }
        .bg-orange-500 { background-color: ${claro} !important; }
        .border-orange-500, .border-orange-600 { border-color: ${hex} !important; }
        .hover\\:bg-orange-500:hover { background-color: ${claro} !important; }
        .hover\\:bg-orange-600:hover { background-color: ${hex} !important; }
        .hover\\:text-orange-500:hover { color: ${hex} !important; }
        .focus\\:border-orange-500:focus { border-color: ${hex} !important; }
        .shadow-orange-900\\/20 { --tw-shadow-color: ${hex}40 !important; }
    `;
    document.head.appendChild(st);
}

function mezclarColor(hex, otro, t) {
    const a = parseInt(hex.slice(1), 16), b = parseInt(otro.slice(1), 16);
    const r = Math.round(((a >> 16) & 255) * (1 - t) + ((b >> 16) & 255) * t);
    const g = Math.round(((a >> 8) & 255) * (1 - t) + ((b >> 8) & 255) * t);
    const bl = Math.round((a & 255) * (1 - t) + (b & 255) * t);
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
}

// Licencia validada en una sesión anterior: permite operar sin internet
// mientras la fecha de vencimiento en caché siga vigente.
function usuarioOfflineCacheado(uid) {
    try {
        const cache = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
        const hoy = new Date().toISOString().slice(0, 10);
        if (cache && cache.id === uid && cache.fecha_vencimiento >= hoy && cache.activo !== false) {
            if (cache.rol === 'cajero' && !window.location.pathname.endsWith('ventas.html')) {
                window.location.href = 'ventas.html';
                return null;
            }
            return { id: uid, negocioId: cache.negocioId || uid, rol: cache.rol || 'admin', sucursalId: cache.sucursalId ?? null, nombre: cache.nombre ?? null };
        }
    } catch (e) { /* caché corrupto */ }
    alert('Sin conexión y sin una licencia verificada en este dispositivo. Conecta a internet para continuar.');
    window.location.href = '../index.html';
    return null;
}

// Sucursal que opera ESTE dispositivo. El cajero usa la de su perfil;
// el admin la elige en Configuración > Sucursales (guardada por
// dispositivo). null = Matriz (bodega principal).
window.sucursalEfectiva = function (user) {
    if (user?.rol === 'cajero') return user.sucursalId || null;
    return localStorage.getItem('kprofit_sucursal_activa') || null;
};
