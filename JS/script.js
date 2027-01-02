/**
 * 1. CONFIGURACIÓN, ESTADO GLOBAL Y PROTECCIÓN DE RUTA
 */
var carrito = carrito || [];
var modoPago = 'efectivo';        // 'efectivo' | 'mixto'
var ultimaVenta = null;           // snapshot de la última venta (para reimprimir)
var usuarioCache = null;
var descuento = { activo: false, tipo: 'porcentaje', valor: 0 }; // tipo: 'porcentaje'|'fijo'

// Claves de localStorage (offline)
const LS_CATALOGO = 'kprofit_catalogo_';   // + user.negocioId
const LS_COLA = 'kprofit_cola_ventas';     // ventas pendientes de sincronizar
const LS_FALLIDAS = 'kprofit_ventas_fallidas';
const LS_PERFIL = 'kprofit_perfil_cache';  // lo escribe obtenerUsuario() en supabase-config.js

// Referencias al DOM
const gridProductos = document.getElementById('grid-productos');
const contenedorCarrito = document.getElementById('contenedor-carrito');
const displayTotalTicket = document.getElementById('total-ticket');
const modalCobro = document.getElementById('modal-cobro');
const inputEfectivo = document.getElementById('input-efectivo');
const badgeOffline = document.getElementById('badge-offline');

/**
 * 2. CARGA DINÁMICA DESDE SUPABASE (con caché offline)
 */
function pintarProductos(productos) {
    gridProductos.innerHTML = '';

    if (!productos || productos.length === 0) {
        gridProductos.innerHTML = '<div class="col-span-full text-center p-20 text-slate-600 italic">No hay productos disponibles. Agrega productos en tu configuración.</div>';
        return;
    }

    productos.forEach(prod => {
        gridProductos.innerHTML += `
            <button class="producto-card ${prod.categoria} group bg-slate-900 border-2 border-slate-800 p-4 rounded-3xl transition-all hover:border-orange-500 active:scale-95 text-left" 
            onclick="agregarAlCarrito('${prod.nombre.replace(/'/g, "\\'")}', ${prod.precio_venta}, '${prod.id}')">
                <span class="text-4xl mb-3 block">${prod.icono}</span> 
                <h3 class="font-black text-lg leading-tight text-white uppercase italic tracking-tighter">${prod.nombre}</h3>
                <p class="text-slate-400 text-[11px] mt-1 mb-3 line-clamp-2 leading-tight">
                    ${prod.descripcion || 'Sin descripción detallada'}
                </p>
                <span class="text-orange-500 font-mono font-bold text-xl block">$${parseFloat(prod.precio_venta).toFixed(2)}</span>
            </button>`;
    });
}

async function cargarCatalogoDinamico() {
    const user = usuarioCache || await obtenerUsuario();
    if (!user || !gridProductos) return;
    usuarioCache = user;

    // Filtramos por user_id para que cada negocio vea solo sus productos
    const { data: productos, error } = await supabase
        .from('dev_productos')
        .select('*')
        .eq('user_id', user.negocioId)
        .order('nombre', { ascending: true });

    if (error) {
        console.error('Error al cargar catálogo:', error.message);
        const cache = localStorage.getItem(LS_CATALOGO + user.negocioId);
        if (cache) {
            pintarProductos(JSON.parse(cache));
            actualizarBadgeOffline();
        } else {
            gridProductos.innerHTML = '<div class="col-span-full text-center p-20 text-slate-600 italic">Sin conexión y sin catálogo guardado. Conecta a internet al menos una vez.</div>';
        }
        return;
    }

    localStorage.setItem(LS_CATALOGO + user.negocioId, JSON.stringify(productos));
    pintarProductos(productos);
}

/**
 * 3. LÓGICA DEL CARRITO
 */
function actualizarInterfaz() {
    if (!contenedorCarrito) return;
    contenedorCarrito.innerHTML = '';
    let totalAcumulado = 0;

    if (carrito.length === 0) {
        contenedorCarrito.innerHTML = '<p class="text-slate-500 italic text-center mt-10 text-xs">Esperando orden...</p>';
        displayTotalTicket.innerText = `$0.00`;
        return;
    }

    carrito.forEach((item, index) => {
        totalAcumulado += item.precio * item.cantidad;
        contenedorCarrito.innerHTML += `
            <div class="flex justify-between items-center bg-slate-800/40 p-3 rounded-2xl border border-slate-700/50 mb-2">
                <div class="max-w-[140px]">
                    <p class="font-bold text-xs truncate text-white">${item.nombre}</p>
                    <p class="text-[10px] text-slate-500 font-mono">$${item.precio.toFixed(2)} c/u</p>
                </div>
                <div class="flex items-center gap-2 bg-slate-950 p-1 rounded-xl">
                    <button onclick="cambiarCantidad(${index}, -1)" class="w-6 h-6 flex items-center justify-center bg-slate-800 rounded-lg text-xs hover:bg-slate-700">-</button>
                    <span class="font-mono text-xs font-bold w-4 text-center text-white">${item.cantidad}</span>
                    <button onclick="cambiarCantidad(${index}, 1)" class="w-6 h-6 flex items-center justify-center bg-slate-800 rounded-lg text-xs hover:bg-slate-700">+</button>
                </div>
            </div>`;
    });
    displayTotalTicket.innerText = `$${totalAcumulado.toFixed(2)}`;
}

window.agregarAlCarrito = (nombre, precio, id) => {
    const existe = carrito.find(p => p.id === id);
    if (existe) existe.cantidad++;
    else carrito.push({ id, nombre, precio, cantidad: 1 });
    actualizarInterfaz();
};

window.cambiarCantidad = (index, cambio) => {
    carrito[index].cantidad += cambio;
    if (carrito[index].cantidad <= 0) carrito.splice(index, 1);
    actualizarInterfaz();
};

window.vaciarCarrito = () => { if(confirm("¿Vaciar orden?")) { carrito = []; actualizarInterfaz(); } };

/**
 * 3.5 DESCUENTOS
 */
function totalCarrito() {
    return carrito.reduce((acc, p) => acc + p.precio * p.cantidad, 0);
}

function montoDescuento(subtotal) {
    if (!descuento.activo || !descuento.valor || descuento.valor <= 0) return 0;
    const monto = descuento.tipo === 'porcentaje'
        ? subtotal * descuento.valor / 100
        : descuento.valor;
    return Math.min(Math.max(monto, 0), subtotal); // nunca negativo ni mayor al total
}

function refrescarTotalModal() {
    const subtotal = totalCarrito();
    const monto = montoDescuento(subtotal);
    const total = subtotal - monto;

    document.getElementById('modal-total').innerText = `$${total.toFixed(2)}`;
    const linea = document.getElementById('linea-descuento');
    if (monto > 0) {
        linea.innerText = `Subtotal $${subtotal.toFixed(2)} · Descuento -$${monto.toFixed(2)}`;
        linea.classList.remove('hidden');
    } else {
        linea.classList.add('hidden');
    }
    calcularCambio();
    actualizarMixto();
}

window.toggleDescuento = () => {
    const panel = document.getElementById('panel-descuento');
    const btn = document.getElementById('btn-descuento');
    descuento.activo = !descuento.activo;
    panel.classList.toggle('hidden', !descuento.activo);
    panel.classList.toggle('flex', descuento.activo);
    btn.classList.toggle('flex-1', !descuento.activo);
    btn.classList.toggle('hidden', descuento.activo);
    if (!descuento.activo) quitarDescuento();
    else document.getElementById('desc-valor').focus();
};

window.alternarTipoDescuento = () => {
    descuento.tipo = descuento.tipo === 'porcentaje' ? 'fijo' : 'porcentaje';
    document.getElementById('desc-tipo').innerText = descuento.tipo === 'porcentaje' ? '%' : '$';
    refrescarTotalModal();
};

window.quitarDescuento = () => {
    descuento = { activo: false, tipo: 'porcentaje', valor: 0 };
    document.getElementById('desc-valor').value = '';
    document.getElementById('panel-descuento').classList.add('hidden');
    document.getElementById('panel-descuento').classList.remove('flex');
    document.getElementById('btn-descuento').classList.remove('hidden');
    document.getElementById('btn-descuento').classList.add('flex-1');
    refrescarTotalModal();
};

const inputDescuento = document.getElementById('desc-valor');
if (inputDescuento) inputDescuento.addEventListener('input', () => {
    descuento.valor = parseFloat(inputDescuento.value) || 0;
    refrescarTotalModal();
});

/**
 * 4. PAGOS (solo efectivo o mixto)
 */
const NOMBRES_METODO = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta' };

window.cambiarModoPago = (modo) => {
    modoPago = modo;
    ['efectivo', 'mixto', 'terminal'].forEach(m => {
        const panel = document.getElementById('panel-' + m);
        const tab = document.getElementById('tab-' + m);
        if (panel) panel.classList.toggle('hidden', m !== modo);
        if (tab) tab.className = `py-2.5 rounded-xl font-black text-xs uppercase tracking-widest transition-all ${m === modo ? 'bg-orange-600 text-white' : 'bg-transparent text-slate-400'}`;
    });
    const btnConfirmar = document.getElementById('btn-confirmar');
    if (btnConfirmar) btnConfirmar.classList.toggle('hidden', modo === 'terminal');
    if (modo === 'terminal') actualizarTerminal();
};

function leerMixto() {
    return {
        efectivo: parseFloat(document.getElementById('mix-efectivo').value) || 0,
        transferencia: parseFloat(document.getElementById('mix-transferencia').value) || 0,
        tarjeta: parseFloat(document.getElementById('mix-tarjeta').value) || 0
    };
}

// El cambio solo puede salir del efectivo: si el cliente paga $100 en
// tarjeta de un total de $80, ese excedente no se regresa.
function calcularCambioMixto(total, mix) {
    const noEfectivo = mix.transferencia + mix.tarjeta;
    return Math.max(0, mix.efectivo - Math.max(0, total - noEfectivo));
}

function actualizarMixto() {
    const total = parseFloat(document.getElementById('modal-total').innerText.replace('$', '')) || 0;
    const mix = leerMixto();
    const restante = total - mix.efectivo - mix.transferencia - mix.tarjeta;
    const cambio = calcularCambioMixto(total, mix);

    const elRestante = document.getElementById('mix-restante');
    elRestante.innerText = `$${Math.max(0, restante).toFixed(2)}`;
    elRestante.className = `text-2xl font-bold ${restante > 0 ? 'text-red-400' : 'text-green-400'}`;
    document.getElementById('mix-cambio').innerText = `$${cambio.toFixed(2)}`;
}

window.rellenarRestanteTarjeta = () => {
    const total = parseFloat(document.getElementById('modal-total').innerText.replace('$', '')) || 0;
    const mix = leerMixto();
    const restante = total - mix.efectivo - mix.transferencia;
    document.getElementById('mix-tarjeta').value = Math.max(0, restante).toFixed(2);
    actualizarMixto();
};

// Devuelve { ok, pagos:[{metodo,monto}], pagoTotal, cambio, msg }
function resolverPagos(total) {
    if (modoPago === 'efectivo') {
        const pago = parseFloat(inputEfectivo.value) || 0;
        if (pago < total) return { ok: false, msg: "El pago es menor al total" };
        return {
            ok: true,
            pagos: [{ metodo: 'efectivo', monto: pago }],
            pagoTotal: pago,
            cambio: pago - total
        };
    }

    const mix = leerMixto();
    const suma = mix.efectivo + mix.transferencia + mix.tarjeta;
    if (suma < total) return { ok: false, msg: `Faltan $${(total - suma).toFixed(2)} por cubrir` };
    if (mix.transferencia > total || mix.tarjeta > total) {
        return { ok: false, msg: "Un método sin cambio no puede exceder el total" };
    }

    const pagos = Object.entries(mix)
        .filter(([, monto]) => monto > 0)
        .map(([metodo, monto]) => ({ metodo, monto }));

    return { ok: true, pagos, pagoTotal: suma, cambio: calcularCambioMixto(total, mix) };
}

/**
 * 5. VENTA: RPC ATÓMICO + COLA OFFLINE
 */
function esErrorDeRed(err) {
    if (!navigator.onLine) return true;
    const msg = (err && (err.message || err.toString())) || '';
    return /fetch|network|internet|timeout|failed/i.test(msg);
}

function obtenerCola() {
    try { return JSON.parse(localStorage.getItem(LS_COLA)) || []; }
    catch { return []; }
}

function guardarCola(cola) {
    localStorage.setItem(LS_COLA, JSON.stringify(cola));
    actualizarBadgeOffline();
}

function actualizarBadgeOffline() {
    if (!badgeOffline) return;
    const pendientes = obtenerCola().length;
    if (!navigator.onLine) {
        badgeOffline.textContent = `📡 Sin conexión${pendientes ? ` · ${pendientes} venta${pendientes > 1 ? 's' : ''} en espera` : ''}`;
        badgeOffline.classList.remove('hidden');
    } else if (pendientes > 0) {
        badgeOffline.textContent = `⏳ ${pendientes} venta${pendientes > 1 ? 's' : ''} por sincronizar`;
        badgeOffline.classList.remove('hidden');
    } else {
        badgeOffline.classList.add('hidden');
    }
}

async function sincronizarCola() {
    if (!navigator.onLine) { actualizarBadgeOffline(); return; }
    const cola = obtenerCola();
    if (cola.length === 0) { actualizarBadgeOffline(); return; }

    for (const venta of [...cola]) {
        const { error } = await supabase.rpc('registrar_venta', {
            p_items: venta.items,
            p_total: venta.total,
            p_pago: venta.pago,
            p_cambio: venta.cambio,
            p_fecha: venta.fecha,
            p_detalle: venta.detalle,
            p_metodos: venta.metodos,
            p_local_id: venta.local_id,
            p_descuento: venta.descuento || 0,
            p_sucursal_id: venta.sucursal_id ?? null
        });

        if (error) {
            if (esErrorDeRed(error)) break; // reintenta en el próximo intento
            // Error real (datos, licencia, RLS): se aparta para no bloquear la cola
            console.error('Venta offline rechazada:', error.message, venta);
            const fallidas = JSON.parse(localStorage.getItem(LS_FALLIDAS) || '[]');
            fallidas.push({ ...venta, motivo: error.message });
            localStorage.setItem(LS_FALLIDAS, JSON.stringify(fallidas));
        }

        guardarCola(obtenerCola().filter(v => v.local_id !== venta.local_id));
    }
    actualizarBadgeOffline();
}

function registrarVentaExitosa(venta, nota) {
    ultimaVenta = venta; // snapshot con nombres/precios para el ticket
    document.getElementById('exito-total').innerText = `$${venta.total.toFixed(2)}`;
    document.getElementById('exito-nota').innerText = nota || '';
    document.getElementById('panel-cobro').classList.add('hidden');
    document.getElementById('panel-exito').classList.remove('hidden');

    carrito = [];
    actualizarInterfaz();
    if (navigator.onLine) cargarCatalogoDinamico();
}

window.confirmarVenta = async () => {
    const user = usuarioCache || await obtenerUsuario();
    if (!user) return;
    usuarioCache = user;

    const subtotal = totalCarrito();
    const montoDesc = montoDescuento(subtotal);
    const total = subtotal - montoDesc;
    const res = resolverPagos(total);
    if (!res.ok) return alert(res.msg);

    const ahora = new Date();
    const tzo = ahora.getTimezoneOffset() * 60000;

    const venta = {
        local_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        items: carrito.map(p => ({ producto_id: p.id, cantidad: p.cantidad })),
        lineas: carrito.map(p => ({ nombre: p.nombre, precio: p.precio, cantidad: p.cantidad })),
        subtotal: subtotal,
        descuento: montoDesc,
        total: total,
        pago: res.pagoTotal,
        cambio: res.cambio,
        fecha: new Date(ahora.getTime() - tzo).toISOString(),
        detalle: carrito.map(p => `${p.cantidad}x ${p.nombre}`).join(', '),
        metodos: res.pagos,
        sucursal_id: sucursalEfectiva(user)
    };

    return finalizarVenta(venta);
};

// Envía la venta al RPC atómico; si no hay red, la encola.
// Compartida por confirmarVenta y por el cobro con terminal.
async function finalizarVenta(venta) {
    const encolar = () => {
        const cola = obtenerCola();
        cola.push(venta);
        guardarCola(cola);
        registrarVentaExitosa(venta, 'Sin conexión: se sincronizará sola cuando regrese el internet.');
    };

    if (!navigator.onLine) return encolar();

    try {
        // Una sola llamada RPC: venta + descuento de stock + cajas
        // se ejecutan en una transacción atómica en la base de datos.
        // Ver supabase/rpc-venta.sql
        const { error } = await supabase.rpc('registrar_venta', {
            p_items: venta.items,
            p_total: venta.total,
            p_pago: venta.pago,
            p_cambio: venta.cambio,
            p_fecha: venta.fecha,
            p_detalle: venta.detalle,
            p_metodos: venta.metodos,
            p_local_id: venta.local_id,
            p_descuento: venta.descuento || 0,
            p_sucursal_id: venta.sucursal_id ?? null
        });

        if (error) {
            if (esErrorDeRed(error)) return encolar();
            throw error;
        }

        registrarVentaExitosa(venta, '');
    } catch (err) {
        if (esErrorDeRed(err)) return encolar();
        console.error("Error crítico:", err);
        alert("Error al procesar la venta.");
    }
}

/**
 * 5.5 COBRO CON TERMINAL (Clip PinPad vía Edge Function)
 * El efectivo capturado queda como pago parcial; el resto (o el
 * total) se manda a la terminal. El webhook/polling confirma el
 * cobro y entonces se registra la venta normal con sus métodos.
 */
var pollingCobro = null;
var terminalDisponible = false;
var ultimaVentaEsperaRef = null;

// Detecta si el negocio tiene terminal configurada (sin exponer credenciales)
async function detectarTerminal() {
    try {
        const { data, error } = await supabase.functions.invoke('clip-terminal', {
            body: { action: 'salud_terminal' }
        });
        terminalDisponible = !error && !(data && data.error);
    } catch (e) {
        terminalDisponible = false;
    }
    const tab = document.getElementById('tab-terminal');
    const tabs = document.getElementById('tabs-pago');
    if (tab && terminalDisponible) {
        tab.classList.remove('hidden');
        if (tabs) tabs.className = 'grid grid-cols-3 gap-2 bg-slate-950 p-1.5 rounded-2xl border border-slate-800';
    }
}

window.actualizarTerminal = () => {
    const total = parseFloat(document.getElementById('modal-total').innerText.replace('$', '')) || 0;
    const efectivo = parseFloat(document.getElementById('term-efectivo').value) || 0;
    const aTerminal = Math.max(0, total - efectivo);
    document.getElementById('term-monto').innerText = `$${aTerminal.toFixed(2)}`;
};

window.cobrarConTerminal = async () => {
    const user = usuarioCache || await obtenerUsuario();
    if (!user) return;
    usuarioCache = user;

    const subtotal = totalCarrito();
    const montoDesc = montoDescuento(subtotal);
    const total = subtotal - montoDesc;
    const efectivo = parseFloat(document.getElementById('term-efectivo').value) || 0;
    const aTerminal = Math.max(0, total - efectivo);

    const ahora = new Date();
    const tzo = ahora.getTimezoneOffset() * 60000;
    const venta = {
        local_id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        items: carrito.map(p => ({ producto_id: p.id, cantidad: p.cantidad })),
        lineas: carrito.map(p => ({ nombre: p.nombre, precio: p.precio, cantidad: p.cantidad })),
        subtotal: subtotal,
        descuento: montoDesc,
        total: total,
        fecha: new Date(ahora.getTime() - tzo).toISOString(),
        detalle: carrito.map(p => `${p.cantidad}x ${p.nombre}`).join(', '),
        sucursal_id: sucursalEfectiva(user)
    };

    // Si el efectivo cubre todo, ni se llama a la terminal
    if (aTerminal <= 0) {
        venta.pago = efectivo;
        venta.cambio = Math.max(0, efectivo - total);
        venta.metodos = [{ metodo: 'efectivo', monto: efectivo }];
        return finalizarVenta(venta);
    }

    if (!navigator.onLine) {
        return alert('El cobro con terminal necesita conexión. Usa efectivo o pago mixto.');
    }

    // Enviar a la terminal
    let resp;
    try {
        const { data, error } = await supabase.functions.invoke('clip-terminal', {
            body: { action: 'crear', referencia: venta.local_id, monto: aTerminal }
        });
        if (error) {
            let msg = error.message;
            try {
                const cuerpo = await error.context?.json();
                if (cuerpo?.error) msg = cuerpo.error;
            } catch (_) {}
            throw new Error(msg);
        }
        if (data && data.error) return alert('Terminal: ' + data.error);
        resp = data;
    } catch (e) {
        return alert('No se pudo contactar la terminal: ' + e.message);
    }

    // Estado de espera
    ultimaVentaEsperaRef = venta.local_id;
    document.getElementById('panel-cobro').classList.add('hidden');
    document.getElementById('panel-espera').classList.remove('hidden');
    document.getElementById('espera-monto').innerText = `$${aTerminal.toFixed(2)}`;

    // Polling hasta que Clip confirme (el webhook actualiza la fila;
    // el polling es el respaldo recomendado por la doc de Clip)
    let intentos = 0;
    pollingCobro = setInterval(async () => {
        intentos++;
        try {
            const { data } = await supabase.functions.invoke('clip-terminal', {
                body: { action: 'estado', referencia: venta.local_id }
            });
            const estado = data && data.estado;

            if (estado === 'aprobado') {
                detenerPolling();
                venta.pago = efectivo + aTerminal;
                venta.cambio = 0;
                venta.metodos = [
                    ...(efectivo > 0 ? [{ metodo: 'efectivo', monto: efectivo }] : []),
                    { metodo: 'tarjeta', monto: aTerminal }
                ];
                document.getElementById('panel-espera').classList.add('hidden');
                return finalizarVenta(venta);
            }
            if (['rechazado', 'cancelado', 'error'].includes(estado)) {
                detenerPolling();
                document.getElementById('panel-espera').classList.add('hidden');
                document.getElementById('panel-cobro').classList.remove('hidden');
                alert('La terminal ' + (estado === 'rechazado' ? 'rechazó el pago' : 'canceló el cobro') + '.');
                return;
            }
            if (intentos > 48) { // ~2 min
                await cancelarCobroTerminal();
            }
        } catch (e) { /* reintenta el siguiente tick */ }
    }, 2500);
};

window.cancelarCobroTerminal = async () => {
    detenerPolling();
    const ventaRef = ultimaVentaEsperaRef;
    document.getElementById('panel-espera').classList.add('hidden');
    document.getElementById('panel-cobro').classList.remove('hidden');
    if (!ventaRef) return;
    try {
        await supabase.functions.invoke('clip-terminal', {
            body: { action: 'cancelar', referencia: ventaRef }
        });
    } catch (e) { /* la intención expira sola en la terminal */ }
};

function detenerPolling() {
    if (pollingCobro) { clearInterval(pollingCobro); pollingCobro = null; }
}

/**
 * 6. TICKET DE IMPRESIÓN
 */
function obtenerNombreNegocio() {
    try {
        const perfil = JSON.parse(localStorage.getItem(LS_PERFIL));
        return perfil?.nombre_negocio || 'K-PROFIT';
    } catch { return 'K-PROFIT'; }
}

function obtenerLogoNegocio() {
    try {
        const perfil = JSON.parse(localStorage.getItem(LS_PERFIL));
        return perfil?.logo_url || null;
    } catch { return null; }
}

function obtenerWhatsappNegocio() {
    try {
        const perfil = JSON.parse(localStorage.getItem(LS_PERFIL));
        return perfil?.whatsapp || null;
    } catch { return null; }
}

function obtenerNombreCajero() {
    try {
        const perfil = JSON.parse(localStorage.getItem(LS_PERFIL));
        // Si el que cobró es el dueño sin nombre de empleado, igual se distingue
        return perfil?.nombre || (perfil?.rol === 'admin' ? 'Dueño' : null);
    } catch { return null; }
}

function construirTicket(venta) {
    const lineas = venta.lineas || [{ nombre: venta.detalle, precio: venta.total, cantidad: 1 }];
    const fecha = new Date(venta.fecha);
    const cajero = obtenerNombreCajero();
    const pagos = (venta.metodos || [{ metodo: 'efectivo', monto: venta.pago }])
        .map(p => `<div class="t-fila"><span>${NOMBRES_METODO[p.metodo] || p.metodo}</span><span>$${p.monto.toFixed(2)}</span></div>`)
        .join('');

    const logo = obtenerLogoNegocio();
    document.getElementById('ticket-impresion').innerHTML = `
        ${logo ? `<div class="t-centro"><img src="${logo}" style="width:48px;height:48px;object-fit:cover;margin:0 auto 4px;border-radius:6px;" alt=""></div>` : ''}
        <div class="t-centro"><b>${obtenerNombreNegocio()}</b><br>Ticket de venta${localStorage.getItem('kprofit_sucursal_nombre') ? ` · ${localStorage.getItem('kprofit_sucursal_nombre')}` : ''}</div>
        <div class="t-linea"></div>
        <div>${fecha.toLocaleDateString('es-MX')} ${fecha.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</div>
        ${cajero ? `<div>Atendió: ${cajero}</div>` : ''}
        <div class="t-linea"></div>
        ${lineas.map(l => `<div class="t-fila"><span>${l.cantidad}x ${l.nombre}</span><span>$${(l.precio * l.cantidad).toFixed(2)}</span></div>`).join('')}
        <div class="t-linea"></div>
        ${(venta.descuento || 0) > 0 ? `
        <div class="t-fila"><span>Subtotal</span><span>$${(venta.subtotal || venta.total + venta.descuento).toFixed(2)}</span></div>
        <div class="t-fila"><span>Descuento</span><span>-$${venta.descuento.toFixed(2)}</span></div>` : ''}
        <div class="t-fila t-total"><span>TOTAL</span><span>$${venta.total.toFixed(2)}</span></div>
        ${pagos}
        ${venta.cambio > 0 ? `<div class="t-fila"><span>Cambio</span><span>$${venta.cambio.toFixed(2)}</span></div>` : ''}
        <div class="t-linea"></div>
        <div class="t-centro">¡Gracias por su compra!</div>
        ${obtenerWhatsappNegocio() ? `<div class="t-centro" style="font-size:9px;margin-top:4px;">📲 Pedidos: ${obtenerWhatsappNegocio()}</div>` : ''}`;
}

window.imprimirTicket = () => {
    if (!ultimaVenta) return;
    construirTicket(ultimaVenta);
    window.print();
};

// Envía el ticket al cliente vía wa.me (link gratuito, sin API).
// El número del NEGOCIO no se usa para enviar — es el del cliente.
window.enviarTicketWhatsApp = () => {
    if (!ultimaVenta) return;
    const venta = ultimaVenta;

    let num = (prompt('WhatsApp del cliente (10 dígitos):') || '').replace(/\D/g, '');
    if (!num) return;
    if (num.length === 10) num = '52' + num; // MX por defecto
    if (num.length < 12) return alert('Número incompleto — escribe los 10 dígitos');

    const lineas = venta.lineas || [{ nombre: venta.detalle, precio: venta.total, cantidad: 1 }];
    const fecha = new Date(venta.fecha);
    const pagos = (venta.metodos || [{ metodo: 'efectivo', monto: venta.pago }])
        .map(p => `${NOMBRES_METODO[p.metodo] || p.metodo}: $${p.monto.toFixed(2)}`)
        .join('\n');
    const cajero = obtenerNombreCajero();
    const sucursal = localStorage.getItem('kprofit_sucursal_nombre');

    const texto = [
        `*${obtenerNombreNegocio()}*${sucursal ? ` · ${sucursal}` : ''}`,
        `Ticket de venta`,
        `${fecha.toLocaleDateString('es-MX')} ${fecha.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}`,
        cajero ? `Atendió: ${cajero}` : null,
        `--------------------------`,
        ...lineas.map(l => `${l.cantidad}x ${l.nombre} — $${(l.precio * l.cantidad).toFixed(2)}`),
        `--------------------------`,
        (venta.descuento || 0) > 0 ? `Subtotal: $${(venta.subtotal || venta.total + venta.descuento).toFixed(2)}\nDescuento: -$${venta.descuento.toFixed(2)}` : null,
        `*TOTAL: $${venta.total.toFixed(2)}*`,
        pagos,
        venta.cambio > 0 ? `Cambio: $${venta.cambio.toFixed(2)}` : null,
        `--------------------------`,
        `¡Gracias por su compra!`,
    ].filter(Boolean).join('\n');

    window.open(`https://wa.me/${num}?text=${encodeURIComponent(texto)}`, '_blank');
};

/**
 * 7. AUXILIARES DE UI
 */
window.abrirModal = () => {
    if (totalCarrito() <= 0) return alert("Agrega productos primero");
    refrescarTotalModal();
    document.getElementById('panel-cobro').classList.remove('hidden');
    document.getElementById('panel-exito').classList.add('hidden');
    document.getElementById('panel-espera').classList.add('hidden');
    modalCobro.classList.remove('hidden');
    const foco = modoPago === 'mixto' ? 'mix-efectivo' : modoPago === 'terminal' ? 'term-efectivo' : null;
    setTimeout(() => (foco ? document.getElementById(foco) : inputEfectivo).focus(), 100);
};

window.cerrarModal = () => {
    detenerPolling();
    modalCobro.classList.add('hidden');
    document.getElementById('panel-espera').classList.add('hidden');
    inputEfectivo.value = '';
    ['mix-efectivo', 'mix-transferencia', 'mix-tarjeta', 'term-efectivo'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    if (descuento.activo) quitarDescuento();
};

window.pagoRapido = (v) => { inputEfectivo.value = v; calcularCambio(); };

function calcularCambio() {
    const total = parseFloat(document.getElementById('modal-total').innerText.replace('$', ''));
    const pago = parseFloat(inputEfectivo.value) || 0;
    const cambio = pago - total;
    const elCambio = document.getElementById('modal-cambio');
    elCambio.innerText = `$${(cambio > 0 ? cambio : 0).toFixed(2)}`;
    elCambio.className = cambio < 0 ? "text-2xl font-bold text-red-500 font-mono" : "text-2xl font-bold text-orange-400 font-mono";
}

if(inputEfectivo) inputEfectivo.addEventListener('input', calcularCambio);
['mix-efectivo', 'mix-transferencia', 'mix-tarjeta'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', actualizarMixto);
});

window.resaltarFiltro = (cat, btn) => {
    document.querySelectorAll('.filter-btn').forEach(b => {
        b.classList.remove('bg-orange-600', 'text-white');
        b.classList.add('bg-slate-800', 'text-slate-400');
    });
    btn.classList.replace('bg-slate-800', 'bg-orange-600');
    btn.classList.replace('text-slate-400', 'text-white');

    document.querySelectorAll('.producto-card').forEach(card => {
        if (cat === 'todos' || card.classList.contains(cat)) card.classList.remove('hidden');
        else card.classList.add('hidden');
    });
};

window.addEventListener('online', () => { actualizarBadgeOffline(); sincronizarCola(); });
window.addEventListener('offline', actualizarBadgeOffline);

// Badge de la sucursal que opera este POS (solo si el negocio tiene
// sucursales registradas — un negocio de una sola sede no ve nada).
async function pintarSucursalActual() {
    const badge = document.getElementById('badge-sucursal');
    if (!badge) return;
    const user = usuarioCache || await obtenerUsuario();
    if (!user) return;
    usuarioCache = user;

    const { data: sucs } = await supabase
        .from('dev_sucursales')
        .select('id, nombre')
        .eq('user_id', user.negocioId);
    if (!sucs || sucs.length === 0) return;

    const sucId = sucursalEfectiva(user);
    const suc = sucs.find(s => s.id === sucId);
    badge.innerText = suc ? `🏬 ${suc.nombre}` : '🏪 Matriz';
    badge.classList.remove('hidden');
    localStorage.setItem('kprofit_sucursal_nombre', suc ? suc.nombre : 'Matriz');
}

document.addEventListener('DOMContentLoaded', () => {
    cargarCatalogoDinamico();
    actualizarInterfaz();
    actualizarBadgeOffline();
    sincronizarCola();
    detectarTerminal();
    pintarSucursalActual();
});
