/**
 * K-PROFIT · SERVICE WORKER
 * --------------------------
 * Hace que la app funcione sin internet de verdad: cachea el app shell
 * (páginas, JS, imágenes) y las librerías CDN (Tailwind, Supabase, jsPDF)
 * la primera vez que se cargan.
 *
 * Estrategia: cache-first con relleno en segundo plano.
 *   - GET same-origin / CDNs conocidos -> cache, si no hay -> red -> cachea
 *   - API de Supabase (supabase.co) -> nunca se cachea; el modo offline
 *     de las ventas lo maneja script.js con localStorage.
 *
 * IMPORTANTE: al modificar assets estáticos, sube CACHE_VERSION para
 * que los clientes recarguen el caché.
 */

const CACHE_VERSION = 'kprofit-v5';

const SHELL = [
    '/',
    '/index.html',
    '/manifest.json',
    '/html/ventas.html',
    '/html/inventario.html',
    '/html/finanzas.html',
    '/html/configuracion.html',
    '/html/precios.html',
    '/JS/supabase-config.js',
    '/JS/marca.js',
    '/JS/auth.js',
    '/JS/script.js',
    '/JS/inventario.js',
    '/JS/finanzas.js',
    '/JS/configuracion.js',
    '/imagenes/icon-512.png',
    '/imagenes/icon-192.png'
];

// CDNs que la app necesita offline (se cachean en runtime al primer uso)
const HOSTS_CACHEABLES = [
    'cdn.tailwindcss.com',
    'cdn.jsdelivr.net',
    'cdnjs.cloudflare.com'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_VERSION)
            .then((cache) => cache.addAll(SHELL))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);

    // La API de Supabase jamás pasa por caché
    if (url.hostname.endsWith('supabase.co')) return;

    const esCacheable = url.origin === self.location.origin ||
                        HOSTS_CACHEABLES.includes(url.hostname);
    if (!esCacheable) return;

    event.respondWith(
        caches.match(request).then((cached) => {
            const desdeRed = fetch(request).then((response) => {
                if (response && (response.status === 200 || response.type === 'opaque')) {
                    const copia = response.clone();
                    caches.open(CACHE_VERSION).then((cache) => cache.put(request, copia));
                }
                return response;
            }).catch(() => cached);

            return cached || desdeRed;
        })
    );
});
