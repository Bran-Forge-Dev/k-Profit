/**
 * 1. CONFIGURACIÓN, SELECTORES Y PROTECCIÓN DE RUTA
 */
var elTotalDia = document.getElementById('total-acumulado');
var elSurtido = document.getElementById('caja-surtido');
var elGastos = document.getElementById('caja-gastos');
var elSalario = document.getElementById('caja-salario');
var tablaMovimientos = document.getElementById('tabla-movimientos-body');
var selectorFecha = document.getElementById('filtro-fecha');
var selectorSucursal = document.getElementById('selector-sucursal');
var selectorCajero = document.getElementById('selector-cajero');
var ventasCache = [];   // para reimprimir tickets desde el historial
var sucursalesDB = [];
var empleadosDB = [];   // dueño + cajeros del negocio
// 'todas' = todo el negocio; 'matriz' = sucursal_id null; uuid = una sucursal
var sucursalSel = localStorage.getItem('kprofit_fin_sucursal') || 'todas';
// 'todos' = todos los que cobran; uuid = un cajero/empleado específico
var cajeroSel = localStorage.getItem('kprofit_fin_cajero') || 'todos';

/**
 * FUNCIÓN AUXILIAR: Obtener fecha local en formato AAAA-MM-DD
 */
function obtenerFechaLocalActual() {
    const ahora = new Date();
    const anio = ahora.getFullYear();
    const mes = String(ahora.getMonth() + 1).padStart(2, '0');
    const dia = String(ahora.getDate()).padStart(2, '0');
    return `${anio}-${mes}-${dia}`;
}

/**
 * 2. CARGA DE DATOS DESDE SUPABASE (Tablas dev_)
 */
async function cargarFinanzasReales() {
    const user = await obtenerUsuario();
    if (!user) return;

    let fechaFiltro = selectorFecha?.value;
    
    if (!fechaFiltro) {
        fechaFiltro = obtenerFechaLocalActual();
        if (selectorFecha) selectorFecha.value = fechaFiltro;
    }

    // Sucursales del negocio (selector se oculta si no hay ninguna)
    const { data: sucs } = await supabase
        .from('dev_sucursales')
        .select('id, nombre')
        .eq('user_id', user.negocioId)
        .eq('activa', true)
        .order('nombre', { ascending: true });
    sucursalesDB = sucs || [];

    // Empleados: dueño + cajeros (para filtrar quién cobró)
    const { data: perfs } = await supabase
        .from('perfiles')
        .select('id, nombre, rol')
        .or(`id.eq.${user.negocioId},negocio_id.eq.${user.negocioId}`);
    empleadosDB = perfs || [];

    renderizarSelectorSucursal();
    renderizarSelectorCajero();

    // Filtramos por fecha y por user_id para que los reportes sean privados
    let query = supabase
        .from('dev_ventas')
        .select('*')
        .eq('user_id', user.negocioId)
        .gte('fecha', `${fechaFiltro}T00:00:00Z`)
        .lte('fecha', `${fechaFiltro}T23:59:59Z`);

    if (sucursalSel === 'matriz') query = query.is('sucursal_id', null);
    else if (sucursalSel !== 'todas') query = query.eq('sucursal_id', sucursalSel);

    if (cajeroSel !== 'todos') query = query.eq('cajero_id', cajeroSel);

    const { data: ventas, error: errV } = await query.order('fecha', { ascending: false });

    if (errV) return console.error("Error cargando ventas:", errV.message);

    ventasCache = ventas || [];
    actualizarInterfazFinanzas(ventas);
}

// Nombre legible de la sucursal seleccionada (para cortes y tickets)
function nombreSucursalSel() {
    if (sucursalSel === 'todas') return 'Todas las sucursales';
    if (sucursalSel === 'matriz') return 'Matriz';
    return sucursalesDB.find(s => s.id === sucursalSel)?.nombre || 'Sucursal';
}

// UUID de la sucursal seleccionada, null si es Matriz o Todas
function sucursalIdSel() {
    return (sucursalSel === 'todas' || sucursalSel === 'matriz') ? null : sucursalSel;
}

function renderizarSelectorSucursal() {
    if (!selectorSucursal) return;
    if (sucursalesDB.length === 0) { selectorSucursal.classList.add('hidden'); return; }
    selectorSucursal.classList.remove('hidden');
    selectorSucursal.innerHTML =
        '<option value="todas">📦 Todas</option>' +
        '<option value="matriz">🏪 Matriz</option>' +
        sucursalesDB.map(s => `<option value="${s.id}">🏬 ${s.nombre}</option>`).join('');
    selectorSucursal.value = sucursalSel;
    if (selectorSucursal.value !== sucursalSel) {
        selectorSucursal.value = 'todas';
        sucursalSel = 'todas';
    }
}

window.cambiarSucursalFin = function() {
    sucursalSel = selectorSucursal.value;
    localStorage.setItem('kprofit_fin_sucursal', sucursalSel);
    cargarFinanzasReales();
    cargarUltimoCorte();
};

function renderizarSelectorCajero() {
    if (!selectorCajero) return;
    if (empleadosDB.length <= 1) { selectorCajero.classList.add('hidden'); return; }
    selectorCajero.classList.remove('hidden');
    selectorCajero.innerHTML =
        '<option value="todos">👥 Todos</option>' +
        empleadosDB.map(e =>
            `<option value="${e.id}">${e.rol === 'admin' ? '👑' : '👤'} ${e.nombre || 'Sin nombre'}</option>`
        ).join('');
    selectorCajero.value = cajeroSel;
    if (selectorCajero.value !== cajeroSel) {
        selectorCajero.value = 'todos';
        cajeroSel = 'todos';
    }
}

window.cambiarCajeroFin = function() {
    cajeroSel = selectorCajero.value;
    localStorage.setItem('kprofit_fin_cajero', cajeroSel);
    cargarFinanzasReales();
    cargarUltimoCorte();
};

// Nombre del cajero seleccionado (para cortes)
function nombreCajeroSel() {
    if (cajeroSel === 'todos') return 'Todos';
    return empleadosDB.find(e => e.id === cajeroSel)?.nombre || 'Cajero';
}

/**
 * 3. RENDERIZADO DE LA INTERFAZ
 */
// Totales por método de pago de las ventas vigentes.
// Ventas viejas sin metodos_pago cuentan como efectivo por su pago_con.
function resumenPorMetodo(ventasVigentes) {
    const totales = { efectivo: 0, transferencia: 0, tarjeta: 0 };
    let cambioTotal = 0;

    let descuentosTotal = 0;
    ventasVigentes.forEach(v => {
        cambioTotal += parseFloat(v.cambio) || 0;
        descuentosTotal += parseFloat(v.descuento) || 0;
        const metodos = Array.isArray(v.metodos_pago) && v.metodos_pago.length
            ? v.metodos_pago
            : [{ metodo: 'efectivo', monto: parseFloat(v.pago_con) || parseFloat(v.total_venta) || 0 }];
        metodos.forEach(p => {
            const metodo = totales[p.metodo] !== undefined ? p.metodo : 'efectivo';
            totales[metodo] += parseFloat(p.monto) || 0;
        });
    });

    // Efectivo esperado en el cajón: lo entregado menos el cambio devuelto
    return { ...totales, efectivoEsperado: totales.efectivo - cambioTotal, cambioTotal, descuentosTotal };
}

function actualizarInterfazFinanzas(ventas) {
    // 1. Calcular el Total Bruto del día (las canceladas no suman)
    const ventasVigentes = ventas ? ventas.filter(v => !v.cancelada) : [];
    const totalDia = ventasVigentes.reduce((acc, v) => acc + parseFloat(v.total_venta || 0), 0);

    // 1b. Totales por método de pago (para el corte)
    const resumen = resumenPorMetodo(ventasVigentes);
    const elEfe = document.getElementById('metodo-efectivo');
    const elTra = document.getElementById('metodo-transferencia');
    const elTar = document.getElementById('metodo-tarjeta');
    if (elEfe) elEfe.innerText = `$${resumen.efectivoEsperado.toFixed(2)}`;
    if (elTra) elTra.innerText = `$${resumen.transferencia.toFixed(2)}`;
    if (elTar) elTar.innerText = `$${resumen.tarjeta.toFixed(2)}`;
    
    // 2. Cálculos dinámicos para las cajas (40/10/50)
    const montoSurtido = totalDia * 0.40;
    const montoGastos = totalDia * 0.10;
    const montoSalario = totalDia * 0.50;

    // Actualizar etiquetas en la pantalla
    if (elTotalDia) elTotalDia.innerText = `$${totalDia.toFixed(2)}`;
    if (elSurtido) elSurtido.innerText = `$${montoSurtido.toFixed(2)}`;
    if (elGastos) elGastos.innerText = `$${montoGastos.toFixed(2)}`;
    if (elSalario) elSalario.innerText = `$${montoSalario.toFixed(2)}`;

    // 3. Tabla de movimientos
    if (tablaMovimientos) {
        if (!ventas || ventas.length === 0) {
            tablaMovimientos.innerHTML = `
                <tr>
                    <td colspan="3" class="p-10 text-center text-slate-600 italic uppercase text-[10px] tracking-widest">
                        No hay ventas registradas en esta fecha
                    </td>
                </tr>`;
        } else {
            tablaMovimientos.innerHTML = ventas.map((venta, idx) => {
                const fechaLimpia = venta.fecha.replace('Z', '').replace('+00:00', '');
                const horaLocal = new Date(fechaLimpia).toLocaleTimeString('es-MX', { 
                    hour: '2-digit', 
                    minute: '2-digit',
                    hour12: true 
                });

                const concepto = venta.detalle_venta || "Registro de Venta";

                const ICONOS_METODO = { efectivo: '💵', transferencia: '📱', tarjeta: '💳' };
                const metodos = Array.isArray(venta.metodos_pago) && venta.metodos_pago.length
                    ? venta.metodos_pago.map(p => ICONOS_METODO[p.metodo] || '💰').join(' ')
                    : '💵';

                const emp = empleadosDB.find(e => e.id === venta.cajero_id);
                const cajeroTag = venta.cajero_id && empleadosDB.length > 1 && emp
                    ? ` · ${emp.rol === 'admin' ? `👑 ${emp.nombre || 'Dueño'}` : `👤 ${emp.nombre || 'Cajero'}`}`
                    : '';

                if (venta.cancelada) {
                    return `
                        <tr class="border-b border-slate-800/50 opacity-40">
                            <td class="p-6 text-slate-500 font-mono text-xs">${horaLocal}</td>
                            <td class="p-6">
                                <div class="flex flex-col">
                                    <span class="text-slate-500 font-bold tracking-tight line-through">${concepto}</span>
                                    <span class="text-[10px] text-red-500 uppercase tracking-tighter font-black">Cancelada · ID: #${venta.id.toString().slice(-5)}${cajeroTag}</span>
                                </div>
                            </td>
                            <td class="p-6 text-right whitespace-nowrap">
                                <span class="font-black text-slate-600 font-mono text-lg line-through">$${parseFloat(venta.total_venta).toFixed(2)}</span>
                            </td>
                        </tr>`;
                }

                return `
                    <tr class="border-b border-slate-800/50 hover:bg-slate-800/20 transition-colors group">
                        <td class="p-6 text-slate-500 font-mono text-xs">${horaLocal}</td>
                        <td class="p-6">
                            <div class="flex flex-col">
                                <span class="text-white font-bold tracking-tight">${concepto}</span>
                                <span class="text-[10px] text-slate-500 uppercase tracking-tighter">${metodos} &nbsp;ID: #${venta.id.toString().slice(-5)}${cajeroTag}</span>
                            </div>
                        </td>
                        <td class="p-6 text-right whitespace-nowrap">
                            <span class="font-black text-green-400 font-mono text-lg">+$${parseFloat(venta.total_venta).toFixed(2)}</span>
                            <button onclick="reimprimirTicket(${idx})" title="Reimprimir ticket"
                                class="ml-3 text-slate-600 hover:text-orange-400 text-sm transition-colors">🖨️</button>
                            <button onclick="cancelarVenta(${venta.id})" title="Cancelar venta (devuelve el stock)"
                                class="ml-2 text-slate-600 hover:text-red-400 text-sm transition-colors">✕</button>
                        </td>
                    </tr>`;
            }).join('');
        }
    }
}

/**
 * 4. EXPORTACIÓN A PDF
 */
window.exportarReportePDF = async function() {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();
    const fecha = selectorFecha.value || obtenerFechaLocalActual();

    doc.setFillColor(15, 23, 42); 
    doc.rect(0, 0, 210, 40, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(22);
    doc.text('K-PROFIT | CORTE DE CAJA', 14, 25);
    doc.setFontSize(10);
    doc.text(`FECHA SELECCIONADA: ${fecha}   |   SUCURSAL: ${nombreSucursalSel().toUpperCase()}`, 14, 33);

    doc.setTextColor(0, 0, 0);
    doc.text('RESUMEN FINANCIERO:', 14, 55);
    doc.autoTable({
        startY: 60,
        head: [['Caja', 'Detalle', 'Saldo']],
        body: [
            ['Surtido (40%)', 'Reposición de insumos', elSurtido?.innerText || "$0.00"],
            ['Gastos (10%)', 'Servicios generales', elGastos?.innerText || "$0.00"],
            ['Salario (50%)', 'Utilidad neta', elSalario?.innerText || "$0.00"],
            ['TOTAL DEL DIA', 'Venta bruta', elTotalDia?.innerText || "$0.00"]
        ],
        theme: 'striped',
        headStyles: { fillColor: [249, 115, 22] }
    });

    const filasVentas = Array.from(document.querySelectorAll('#tabla-movimientos-body tr')).map(tr => {
        const celdas = tr.querySelectorAll('td');
        if (celdas.length < 3) return null;
        return Array.from(celdas).map(td => td.innerText.split('\n')[0]);
    }).filter(fila => fila !== null);

    if (filasVentas.length > 0) {
        doc.text('HISTORIAL DE MOVIMIENTOS:', 14, doc.lastAutoTable.finalY + 15);
        doc.autoTable({
            startY: doc.lastAutoTable.finalY + 20,
            head: [['Hora', 'Concepto', 'Monto']],
            body: filasVentas,
            theme: 'grid',
            styles: { fontSize: 9 }
        });
    }

    doc.save(`Reporte_Finanzas_${fecha}.pdf`);
};

/**
 * 4.4 CANCELAR VENTA — revierte stock y cajas vía RPC atómico
 * (ver supabase/cancelar-venta.sql)
 */
window.cancelarVenta = async (ventaId) => {
    const venta = ventasCache.find(v => v.id === ventaId);
    if (!venta) return;
    const tieneItems = Array.isArray(venta.items) && venta.items.length > 0;
    const aviso = tieneItems
        ? 'Se devolverán los insumos al stock y se restará de las cajas.'
        : 'Esta venta no tiene items guardados: solo se restará de las cajas, el stock NO se ajustará.';

    if (!confirm(`¿Cancelar la venta #${ventaId} por $${parseFloat(venta.total_venta).toFixed(2)}?\n\n${aviso}`)) return;

    const { error } = await supabase.rpc('cancelar_venta', { p_venta_id: ventaId });
    if (error) {
        console.error('Error al cancelar:', error.message);
        return alert('No se pudo cancelar la venta: ' + error.message);
    }
    cargarFinanzasReales();
};

/**
 * 4.4b VENTAS FALLIDAS (cola offline rechazada por la BD)
 * Las lee script.js en ventas.html al sincronizar; aquí se muestran
 * para que no se pierdan en silencio.
 */
const LS_FALLIDAS = 'kprofit_ventas_fallidas';
const LS_COLA = 'kprofit_cola_ventas';

function obtenerFallidas() {
    try { return JSON.parse(localStorage.getItem(LS_FALLIDAS)) || []; }
    catch { return []; }
}

function renderFallidas() {
    const panel = document.getElementById('panel-fallidas');
    const lista = document.getElementById('lista-fallidas');
    if (!panel || !lista) return;

    const fallidas = obtenerFallidas();
    if (fallidas.length === 0) { panel.classList.add('hidden'); return; }

    panel.classList.remove('hidden');
    lista.innerHTML = fallidas.map((v, i) => `
        <div class="flex flex-wrap items-center gap-3 bg-slate-950/60 border border-red-500/20 rounded-2xl p-4">
            <div class="flex-1 min-w-[200px]">
                <p class="text-white font-bold text-sm">${v.detalle || 'Venta offline'}</p>
                <p class="text-[10px] text-red-400 uppercase tracking-tight font-mono">${v.motivo || 'rechazada por la base de datos'}</p>
            </div>
            <span class="font-mono font-black text-red-300">$${parseFloat(v.total).toFixed(2)}</span>
            <button onclick="reintentarVentaFallida(${i})" class="text-[10px] font-black uppercase tracking-widest bg-orange-600/20 text-orange-400 hover:bg-orange-600/40 px-3 py-2 rounded-xl transition-colors">Reintentar</button>
            <button onclick="descartarVentaFallida(${i})" class="text-[10px] font-black uppercase tracking-widest text-slate-500 hover:text-red-400 px-3 py-2 transition-colors">Descartar</button>
        </div>`).join('');
}

window.reintentarVentaFallida = (idx) => {
    const fallidas = obtenerFallidas();
    const venta = fallidas[idx];
    if (!venta) return;
    // La regresa a la cola del POS; se sincroniza al entrar a Ventas
    const cola = JSON.parse(localStorage.getItem(LS_COLA) || '[]');
    cola.push(venta);
    localStorage.setItem(LS_COLA, JSON.stringify(cola));
    fallidas.splice(idx, 1);
    localStorage.setItem(LS_FALLIDAS, JSON.stringify(fallidas));
    renderFallidas();
    alert('La venta regresó a la cola. Abre la página de Ventas para sincronizarla.');
};

window.descartarVentaFallida = (idx) => {
    const fallidas = obtenerFallidas();
    const venta = fallidas[idx];
    if (!venta) return;
    if (!confirm(`¿Descartar la venta "${venta.detalle}" por $${parseFloat(venta.total).toFixed(2)}?\n\nNo se registrará en la base de datos.`)) return;
    fallidas.splice(idx, 1);
    localStorage.setItem(LS_FALLIDAS, JSON.stringify(fallidas));
    renderFallidas();
};

/**
 * 4.4c CORTE DE CAJA
 * Compara el efectivo esperado (entregado - cambio) contra lo contado.
 * Se guarda en dev_cortes con el desglose del día.
 */
var corteResumen = null; // resumen del día capturado al abrir el modal

window.abrirCorte = () => {
    const ventasVigentes = ventasCache.filter(v => !v.cancelada);
    const resumen = resumenPorMetodo(ventasVigentes);
    const totalDia = ventasVigentes.reduce((acc, v) => acc + parseFloat(v.total_venta || 0), 0);
    corteResumen = { ...resumen, totalDia, numVentas: ventasVigentes.length, fecha: selectorFecha?.value || obtenerFechaLocalActual(), sucursal: nombreSucursalSel(), cajero: nombreCajeroSel() };

    document.getElementById('corte-fecha').innerText = `${corteResumen.fecha} · ${corteResumen.sucursal} · ${corteResumen.cajero}`;
    document.getElementById('corte-num-ventas').innerText = corteResumen.numVentas;
    document.getElementById('corte-total').innerText = `$${totalDia.toFixed(2)}`;
    document.getElementById('corte-descuentos').innerText = `-$${resumen.descuentosTotal.toFixed(2)}`;
    document.getElementById('corte-transferencia').innerText = `$${resumen.transferencia.toFixed(2)}`;
    document.getElementById('corte-tarjeta').innerText = `$${resumen.tarjeta.toFixed(2)}`;
    document.getElementById('corte-efectivo-bruto').innerText = `$${resumen.efectivo.toFixed(2)}`;
    document.getElementById('corte-cambio').innerText = `-$${resumen.cambioTotal.toFixed(2)}`;
    document.getElementById('corte-esperado').innerText = `$${resumen.efectivoEsperado.toFixed(2)}`;
    document.getElementById('corte-declarado').value = '';
    document.getElementById('corte-diferencia').innerText = '$0.00';
    document.getElementById('corte-diferencia').className = 'text-3xl font-bold text-slate-400';

    document.getElementById('modal-corte').classList.remove('hidden');
    setTimeout(() => document.getElementById('corte-declarado').focus(), 100);
};

window.cerrarCorte = () => document.getElementById('modal-corte').classList.add('hidden');

function actualizarDiferenciaCorte() {
    if (!corteResumen) return;
    const declarado = parseFloat(document.getElementById('corte-declarado').value) || 0;
    const dif = declarado - corteResumen.efectivoEsperado;
    const el = document.getElementById('corte-diferencia');
    el.innerText = `${dif >= 0 ? '+' : ''}$${dif.toFixed(2)}`;
    el.className = `text-3xl font-bold ${dif === 0 ? 'text-green-400' : dif < 0 ? 'text-red-400' : 'text-orange-400'}`;
}

const inputDeclarado = document.getElementById('corte-declarado');
if (inputDeclarado) inputDeclarado.addEventListener('input', actualizarDiferenciaCorte);

window.guardarCorte = async () => {
    if (!corteResumen) return;
    const user = await obtenerUsuario();
    if (!user) return;

    const declarado = parseFloat(document.getElementById('corte-declarado').value);
    if (isNaN(declarado)) return alert('Escribe cuánto efectivo contaste.');

    const { error } = await supabase.from('dev_cortes').insert({
        user_id: user.negocioId,
        sucursal_id: sucursalIdSel(),
        cajero_id: cajeroSel === 'todos' ? null : cajeroSel,
        total_ventas: corteResumen.totalDia,
        num_ventas: corteResumen.numVentas,
        desglose: {
            efectivo: corteResumen.efectivo,
            transferencia: corteResumen.transferencia,
            tarjeta: corteResumen.tarjeta,
            cambio_devuelto: corteResumen.cambioTotal,
            descuentos_otorgados: corteResumen.descuentosTotal
        },
        efectivo_calculado: corteResumen.efectivoEsperado,
        efectivo_declarado: declarado,
        diferencia: declarado - corteResumen.efectivoEsperado
    });

    if (error) {
        console.error('Error guardando corte:', error.message);
        return alert('No se pudo guardar el corte: ' + error.message);
    }

    alert('Corte guardado.');
    cerrarCorte();
    cargarUltimoCorte();
};

window.imprimirCorte = () => {
    if (!corteResumen) return;
    const declarado = parseFloat(document.getElementById('corte-declarado').value);
    const difTxt = isNaN(declarado) ? '—' : `$${(declarado - corteResumen.efectivoEsperado).toFixed(2)}`;

    document.getElementById('ticket-impresion').innerHTML = `
        <div class="t-centro"><b>${obtenerNombreNegocio()}</b><br>CORTE DE CAJA</div>
        <div class="t-linea"></div>
        <div>${corteResumen.fecha} · ${corteResumen.numVentas} ventas · ${corteResumen.sucursal} · ${corteResumen.cajero}</div>
        <div class="t-linea"></div>
        <div class="t-fila"><span>TOTAL VENDIDO</span><span>$${corteResumen.totalDia.toFixed(2)}</span></div>
        <div class="t-fila"><span>Transferencia</span><span>$${corteResumen.transferencia.toFixed(2)}</span></div>
        <div class="t-fila"><span>Tarjeta</span><span>$${corteResumen.tarjeta.toFixed(2)}</span></div>
        <div class="t-fila"><span>Efectivo entregado</span><span>$${corteResumen.efectivo.toFixed(2)}</span></div>
        <div class="t-fila"><span>Cambio devuelto</span><span>-$${corteResumen.cambioTotal.toFixed(2)}</span></div>
        <div class="t-linea"></div>
        <div class="t-fila t-total"><span>EFECTIVO ESPERADO</span><span>$${corteResumen.efectivoEsperado.toFixed(2)}</span></div>
        <div class="t-fila"><span>Efectivo contado</span><span>${isNaN(declarado) ? '—' : '$' + declarado.toFixed(2)}</span></div>
        <div class="t-fila"><span>Diferencia</span><span>${difTxt}</span></div>
        <div class="t-linea"></div>
        <div class="t-centro">Fin del corte</div>`;

    window.print();
};

async function cargarUltimoCorte() {
    const el = document.getElementById('ultimo-corte');
    if (!el) return;
    const user = await obtenerUsuario();
    if (!user) return;

    let q = supabase
        .from('dev_cortes')
        .select('fecha, diferencia')
        .eq('user_id', user.negocioId);
    if (sucursalSel === 'matriz') q = q.is('sucursal_id', null);
    else if (sucursalSel !== 'todas') q = q.eq('sucursal_id', sucursalSel);
    if (cajeroSel !== 'todos') q = q.eq('cajero_id', cajeroSel);

    const { data: corte } = await q
        .order('fecha', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (corte) {
        const fecha = new Date(corte.fecha).toLocaleDateString('es-MX');
        const dif = parseFloat(corte.diferencia) || 0;
        el.innerText = `Último corte: ${fecha} · ${dif === 0 ? 'cuadrado ✓' : `dif. $${dif.toFixed(2)}`}`;
    }
}

/**
 * 4.5 REIMPRESIÓN DE TICKET
 * El historial no guarda precio por producto (solo detalle_venta en texto),
 * así que la reimpresión lista conceptos sin subtotales por línea.
 */
const NOMBRES_METODO = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta' };

function obtenerNombreNegocio() {
    try {
        const perfil = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
        return perfil?.nombre_negocio || 'K-PROFIT';
    } catch { return 'K-PROFIT'; }
}

function obtenerLogoNegocio() {
    try {
        const perfil = JSON.parse(localStorage.getItem('kprofit_perfil_cache'));
        return perfil?.logo_url || null;
    } catch { return null; }
}

window.reimprimirTicket = (idx) => {
    const venta = ventasCache[idx];
    if (!venta) return;

    const lineas = (venta.detalle_venta || '').split(', ').filter(Boolean);
    const fecha = new Date(venta.fecha.replace('Z', '').replace('+00:00', ''));
    const total = parseFloat(venta.total_venta) || 0;
    const cambio = parseFloat(venta.cambio) || 0;
    const pagos = Array.isArray(venta.metodos_pago) && venta.metodos_pago.length
        ? venta.metodos_pago
        : [{ metodo: 'efectivo', monto: parseFloat(venta.pago_con) || total }];

    const logo = obtenerLogoNegocio();
    document.getElementById('ticket-impresion').innerHTML = `
        ${logo ? `<div class="t-centro"><img src="${logo}" style="width:48px;height:48px;object-fit:cover;margin:0 auto 4px;border-radius:6px;" alt=""></div>` : ''}
        <div class="t-centro"><b>${obtenerNombreNegocio()}</b><br>Reimpresión de ticket</div>
        <div class="t-linea"></div>
        <div>${fecha.toLocaleDateString('es-MX')} ${fecha.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })} · Venta #${venta.id}</div>
        <div class="t-linea"></div>
        ${lineas.map(l => `<div class="t-fila"><span>${l}</span></div>`).join('')}
        <div class="t-linea"></div>
        ${(parseFloat(venta.descuento) || 0) > 0 ? `
        <div class="t-fila"><span>Subtotal</span><span>$${(total + parseFloat(venta.descuento)).toFixed(2)}</span></div>
        <div class="t-fila"><span>Descuento</span><span>-$${parseFloat(venta.descuento).toFixed(2)}</span></div>` : ''}
        <div class="t-fila t-total"><span>TOTAL</span><span>$${total.toFixed(2)}</span></div>
        ${pagos.map(p => `<div class="t-fila"><span>${NOMBRES_METODO[p.metodo] || p.metodo}</span><span>$${parseFloat(p.monto).toFixed(2)}</span></div>`).join('')}
        ${cambio > 0 ? `<div class="t-fila"><span>Cambio</span><span>$${cambio.toFixed(2)}</span></div>` : ''}
        <div class="t-linea"></div>
        <div class="t-centro">¡Gracias por su compra!</div>`;

    window.print();
};

/**
 * 4.6 GRÁFICA SEMANAL + TOP PRODUCTOS
 * Barras CSS puras (sin dependencias, offline-friendly).
 * Lee ventas vigentes de los últimos 7 días y agrupa por día local;
 * el top usa el jsonb `items` de cada venta.
 */
async function cargarSemana() {
    const elGrafica = document.getElementById('grafica-semana');
    const elTop = document.getElementById('top-productos');
    if (!elGrafica) return;
    const user = await obtenerUsuario();
    if (!user) return;

    const hace7 = new Date();
    hace7.setDate(hace7.getDate() - 6);
    hace7.setHours(0, 0, 0, 0);
    const tzo = hace7.getTimezoneOffset() * 60000;
    const desdeISO = new Date(hace7.getTime() - tzo).toISOString();

    const { data: ventas, error } = await supabase
        .from('dev_ventas')
        .select('fecha, total_venta, cancelada, items')
        .eq('user_id', user.negocioId)
        .gte('fecha', desdeISO);

    if (error) return console.error('Error cargando semana:', error.message);

    const vigentes = (ventas || []).filter(v => !v.cancelada);

    // Agrupar por día local (fecha ya viene en hora local del negocio)
    const porDia = {};
    vigentes.forEach(v => {
        const dia = (v.fecha || '').slice(0, 10);
        porDia[dia] = (porDia[dia] || 0) + parseFloat(v.total_venta || 0);
    });

    const nombresDia = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const dias = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        dias.push({ key, label: nombresDia[d.getDay()], num: d.getDate(), total: porDia[key] || 0, hoy: i === 0 });
    }

    const maxDia = Math.max(...dias.map(d => d.total), 1);
    elGrafica.innerHTML = dias.map(d => `
        <div class="flex-1 flex flex-col items-center gap-1 h-full justify-end">
            <span class="text-[9px] font-mono ${d.total > 0 ? 'text-slate-300' : 'text-transparent'}">$${Math.round(d.total)}</span>
            <div class="w-full rounded-t-lg ${d.hoy ? 'bg-orange-500' : 'bg-slate-700'} transition-all" 
                 style="height:${d.total > 0 ? Math.max(d.total / maxDia * 100, 4) : 2}%"></div>
            <span class="text-[9px] font-black uppercase ${d.hoy ? 'text-orange-400' : 'text-slate-500'}">${d.label} ${d.num}</span>
        </div>`).join('');

    // Top 5 productos por cantidad vendida (usa items jsonb)
    const { data: productos } = await supabase
        .from('dev_productos')
        .select('id, nombre, icono')
        .eq('user_id', user.negocioId);

    const info = {};
    (productos || []).forEach(p => { info[p.id] = p; });

    const conteo = {};
    vigentes.forEach(v => {
        (Array.isArray(v.items) ? v.items : []).forEach(it => {
            const id = it.producto_id;
            conteo[id] = (conteo[id] || 0) + (parseFloat(it.cantidad) || 0);
        });
    });

    const top = Object.entries(conteo).sort((a, b) => b[1] - a[1]).slice(0, 5);

    if (elTop) {
        if (top.length === 0) {
            elTop.innerHTML = '<p class="text-slate-600 italic text-xs">Sin ventas con detalle en los últimos 7 días.</p>';
        } else {
            const maxQty = top[0][1];
            elTop.innerHTML = top.map(([id, qty], i) => {
                const p = info[id] || { nombre: 'Producto eliminado', icono: '🍽️' };
                return `
                    <div>
                        <div class="flex justify-between text-xs mb-1">
                            <span class="text-white font-bold">${i + 1}. ${p.icono} ${p.nombre}</span>
                            <span class="font-mono text-orange-400 font-black">${qty}</span>
                        </div>
                        <div class="h-2 bg-slate-800 rounded-full overflow-hidden">
                            <div class="h-2 bg-orange-600 rounded-full" style="width:${qty / maxQty * 100}%"></div>
                        </div>
                    </div>`;
            }).join('');
        }
    }
}

/**
 * 5. INICIALIZACIÓN
 */
function marcarPaginaActiva() {
    let currentPath = window.location.pathname.split("/").pop().toLowerCase() || "index.html";
    document.querySelectorAll('nav a').forEach(link => {
        const linkPath = link.getAttribute('href').split("/").pop().toLowerCase();
        if (currentPath === linkPath) {
            link.classList.add('text-orange-500', 'border-b-2', 'border-orange-500');
        }
    });
}

if (selectorFecha) {
    selectorFecha.addEventListener('input', cargarFinanzasReales);
}

document.addEventListener('DOMContentLoaded', () => {
    marcarPaginaActiva();
    if (selectorFecha) {
        selectorFecha.value = obtenerFechaLocalActual();
    }
    cargarFinanzasReales();
    renderFallidas();
    cargarUltimoCorte();
    cargarSemana();
});