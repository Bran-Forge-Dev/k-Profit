/**
 * MARCA TEMPRANA — corre en el <head>, antes del primer pintado.
 * Aplica solo el COLOR de marca (remap del naranja Tailwind) para
 * que la página nunca muestre un flash del color default al navegar.
 * El logo y el nombre del nav los pone aplicarBranding() en
 * supabase-config.js, que corre en DOMContentLoaded.
 *
 * Se incluye con <script src="../JS/marca.js"></script> en el <head>
 * de cada página de la app.
 */
(function () {
    var cache;
    try {
        cache = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
    } catch (e) { return; }
    if (!cache || !cache.color_marca) return;
    if (!/^#[0-9a-fA-F]{6}$/.test(cache.color_marca)) return;

    var hex = cache.color_marca;
    var claro = mezclar(hex, '#ffffff', 0.18);

    var st = document.createElement('style');
    st.id = 'estilo-marca';
    st.textContent =
        '.text-orange-500,.text-orange-600{color:' + hex + '!important}' +
        '.text-orange-400{color:' + claro + '!important}' +
        '.bg-orange-600{background-color:' + hex + '!important}' +
        '.bg-orange-500{background-color:' + claro + '!important}' +
        '.border-orange-500,.border-orange-600{border-color:' + hex + '!important}' +
        '.hover\\:bg-orange-500:hover{background-color:' + claro + '!important}' +
        '.hover\\:bg-orange-600:hover{background-color:' + hex + '!important}' +
        '.hover\\:text-orange-500:hover{color:' + hex + '!important}' +
        '.focus\\:border-orange-500:focus{border-color:' + hex + '!important}' +
        '.shadow-orange-900\\/20{--tw-shadow-color:' + hex + '40 !important}';
    document.head.appendChild(st);

    function mezclar(a, b, t) {
        var x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
        var r = Math.round(((x >> 16) & 255) * (1 - t) + ((y >> 16) & 255) * t);
        var g = Math.round(((x >> 8) & 255) * (1 - t) + ((y >> 8) & 255) * t);
        var l = Math.round((x & 255) * (1 - t) + (y & 255) * t);
        return '#' + ((1 << 24) + (r << 16) + (g << 8) + l).toString(16).slice(1);
    }
})();
