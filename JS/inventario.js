/**
 * 1. CONFIGURACIÓN, ESTADO GLOBAL Y PROTECCIÓN DE RUTA
 */
var insumosDB = [];
var recetasDB = [];
var sucursalesDB = [];
var stockDB = [];
var editandoId = null;
// 'todas' = suma de todas las sucursales; 'matriz' = bodega principal; uuid = una sucursal
var sucursalSel = localStorage.getItem('kprofit_inv_sucursal') || 'todas';

// Referencias al DOM
var tbody = document.getElementById('tabla-insumos');
var modalInsumo = document.getElementById('modal-insumo');
var selectorProducto = document.getElementById('selector-producto-analisis');
var selectorSucursal = document.getElementById('selector-sucursal');

/**
 * 2. CARGA DE DATOS DESDE SUPABASE (Tablas dev_)
 */
async function cargarDatosInventario() {
    const user = await obtenerUsuario();
    if (!user) return;

    // A. Traer Insumos
    const { data: insumos, error: errI } = await supabase
        .from('dev_insumos')
        .select('*')
        .eq('user_id', user.negocioId)
        .order('nombre', { ascending: true });

    // B. Traer Recetas vinculadas
    const { data: recetas, error: errR } = await supabase
        .from('dev_recetas')
        .select(`
            id,
            cantidad_necesaria,
            producto_id,
            insumo_id,
            dev_insumos (nombre, costo_unitario, unidad)
        `)
        .eq('user_id', user.negocioId);

    // C. Traer Productos para el selector de márgenes
    const { data: productos, error: errP } = await supabase
        .from('dev_productos')
        .select('id, nombre')
        .eq('user_id', user.negocioId)
        .order('nombre', { ascending: true });

    // D. Sucursales + stock por sucursal (ver supabase/sucursales.sql)
    const { data: sucursales } = await supabase
        .from('dev_sucursales')
        .select('id, nombre')
        .eq('user_id', user.negocioId)
        .eq('activa', true)
        .order('nombre', { ascending: true });

    const { data: stock } = await supabase
        .from('dev_stock')
        .select('id, insumo_id, sucursal_id, stock_actual')
        .eq('user_id', user.negocioId);

    if (errI || errR || errP) return console.error("Error cargando datos de inventario");

    insumosDB = insumos || [];
    recetasDB = recetas || [];
    sucursalesDB = sucursales || [];
    stockDB = stock || [];

    renderizarSelectorSucursal();

    // Llenar selector dinámicamente
    if (selectorProducto) {
        selectorProducto.innerHTML = '<option value="">Selecciona un producto...</option>' + 
            productos.map(p => `<option value="${p.id}">${p.nombre}</option>`).join('');
    }

    renderizarTablaInsumos();
    actualizarResumenSuperior();
    actualizarAnalisisMargen();
}

// Stock de un insumo según la sucursal seleccionada ('todas' suma todo)
function stockDe(insumoId) {
    return stockDB.reduce((acc, s) => {
        if (s.insumo_id !== insumoId) return acc;
        if (sucursalSel === 'todas') return acc + (s.stock_actual || 0);
        const esMatriz = s.sucursal_id === null;
        if (sucursalSel === 'matriz' ? esMatriz : s.sucursal_id === sucursalSel)
            return acc + (s.stock_actual || 0);
        return acc;
    }, 0);
}

function renderizarSelectorSucursal() {
    if (!selectorSucursal) return;
    if (sucursalesDB.length === 0) { selectorSucursal.classList.add('hidden'); return; }
    selectorSucursal.classList.remove('hidden');
    selectorSucursal.innerHTML =
        '<option value="todas">📦 Todas las sucursales</option>' +
        '<option value="matriz">🏪 Matriz (bodega)</option>' +
        sucursalesDB.map(s => `<option value="${s.id}">🏬 ${s.nombre}</option>`).join('');
    selectorSucursal.value = sucursalSel;
    if (selectorSucursal.value !== sucursalSel) {
        selectorSucursal.value = 'todas';
        sucursalSel = 'todas';
    }
}

window.cambiarSucursalInv = function() {
    sucursalSel = selectorSucursal.value;
    localStorage.setItem('kprofit_inv_sucursal', sucursalSel);
    renderizarTablaInsumos();
    actualizarResumenSuperior();
};

/**
 * 3. RENDERIZADO DE INTERFAZ (TABLA Y RESUMEN)
 */
function renderizarTablaInsumos() {
    if (!tbody) return;
    tbody.innerHTML = '';

    insumosDB.forEach(item => {
        tbody.innerHTML += `
            <tr class="border-b border-slate-800 hover:bg-slate-800/20 transition-colors text-sm">
                <td class="p-6 font-bold text-white tracking-tight">${item.nombre}</td>
                <td class="p-6 text-slate-500 italic uppercase text-xs tracking-widest">${item.unidad}</td>
                <td class="p-6 text-center">
                    <span class="bg-slate-950 px-3 py-1 rounded-full font-mono text-orange-400 border border-orange-500/20 shadow-inner">
                        ${stockDe(item.id).toLocaleString()} <small class="text-[9px] uppercase">${item.unidad}</small>
                    </span>
                </td>
                <td class="p-6 font-mono text-green-400 text-center font-bold">$${parseFloat(item.costo_unitario).toFixed(4)}</td>
                <td class="p-6 text-right">
                    <button onclick="prepararEdicion('${item.id}')" class="bg-slate-800 hover:bg-orange-600 text-orange-100 px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-tighter transition-all">SURTIR / EDITAR</button>
                </td>
            </tr>`;
    });
}

function actualizarResumenSuperior() {
    const pollo = insumosDB.find(i => i.nombre.toLowerCase().includes('pollo'));
    const papa = insumosDB.find(i => i.nombre.toLowerCase().includes('papa'));

    if(document.getElementById('resumen-pollo-stock')) 
        document.getElementById('resumen-pollo-stock').innerText = pollo ? `${stockDe(pollo.id).toLocaleString()} ${pollo.unidad}` : '0 gr';
    if(document.getElementById('resumen-papa-stock'))
        document.getElementById('resumen-papa-stock').innerText = papa ? `${stockDe(papa.id).toLocaleString()} ${papa.unidad}` : '0 gr';
    if(document.getElementById('resumen-total-items'))
        document.getElementById('resumen-total-items').innerText = `${insumosDB.length} Items`;
}

/**
 * 4. ANÁLISIS DE MARGEN
 */
window.actualizarAnalisisMargen = async function() {
    const user = await obtenerUsuario();
    const contenedor = document.getElementById('desglose-receta');
    if (!user || !selectorProducto || !contenedor) return;
    
    const productoId = selectorProducto.value;
    if (!productoId) {
        contenedor.innerHTML = '';
        document.getElementById('calc-precio-venta').innerText = '$0.00';
        document.getElementById('calc-ganancia-neta').innerText = '$0.00';
        document.getElementById('calc-porcentaje').innerText = '0%';
        return;
    }

    const { data: producto } = await supabase.from('dev_productos').select('precio_venta').eq('id', productoId).eq('user_id', user.negocioId).single();

    const ingredientes = recetasDB.filter(r => r.producto_id === productoId);

    let totalCostoProduccion = 0;
    contenedor.innerHTML = '<p class="text-[10px] text-slate-500 uppercase font-black tracking-widest mb-2">Ingredientes de la receta</p>';

    ingredientes.forEach(ing => {
        const infoInsumo = ing.dev_insumos;
        const costoCalculado = infoInsumo.costo_unitario * ing.cantidad_necesaria;
        totalCostoProduccion += costoCalculado;

        contenedor.innerHTML += `
            <div class="flex justify-between items-center p-4 bg-slate-950 border border-slate-800 rounded-2xl mb-3 shadow-sm">
                <span class="text-white font-bold">${infoInsumo.nombre} (${ing.cantidad_necesaria}${infoInsumo.unidad || 'gr'})</span>
                <div class="flex items-center gap-4">
                    <span class="font-mono text-white font-bold tracking-tighter">$${costoCalculado.toFixed(2)}</span>
                    <button onclick="eliminarIngredienteReceta('${ing.id}')" title="Quitar de la receta"
                        class="text-slate-600 hover:text-red-500 font-black text-sm transition-colors">✕</button>
                </div>
            </div>`;
    });

    if (ingredientes.length === 0) {
        contenedor.innerHTML += '<p class="text-slate-600 italic text-xs mb-3">Este producto no tiene receta todavía. Agrega su primer ingrediente:</p>';
    }

    contenedor.innerHTML += `
        <div class="flex flex-wrap gap-2 items-center p-3 bg-slate-900 border border-dashed border-slate-700 rounded-2xl">
            <select id="nuevo-ing-insumo" onchange="actualizarPistaUnidadIngrediente()"
                class="flex-1 min-w-[140px] bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-white outline-none focus:border-orange-500 cursor-pointer">
                <option value="">+ Insumo...</option>
                ${insumosDB.map(i => `<option value="${i.id}" data-unidad="${i.unidad || 'gr'}">${i.nombre} (${i.unidad})</option>`).join('')}
            </select>
            <input type="number" id="nuevo-ing-cantidad" placeholder="Cant." step="0.01" min="0"
                class="w-28 bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-white text-center outline-none focus:border-orange-500 font-mono">
            <button onclick="agregarIngredienteReceta()"
                class="bg-orange-600 hover:bg-orange-500 text-white px-4 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95">
                Agregar
            </button>
        </div>`;

    const gananciaBruta = (producto?.precio_venta || 0) - totalCostoProduccion;
    const porcentajeUtilidad = producto?.precio_venta > 0 ? (gananciaBruta / producto.precio_venta) * 100 : 0;

    document.getElementById('calc-precio-venta').innerText = `$${parseFloat(producto?.precio_venta || 0).toFixed(2)}`;
    document.getElementById('calc-ganancia-neta').innerText = `$${gananciaBruta.toFixed(2)}`;
    
    const elUtilidad = document.getElementById('calc-porcentaje');
    if(elUtilidad) {
        elUtilidad.innerText = `${porcentajeUtilidad.toFixed(0)}%`;
        elUtilidad.className = "text-green-400 font-black not-italic text-xl ml-2";
    }
}

// Muestra la unidad del insumo elegido en el campo de cantidad,
// para evitar poner "0.15" pensando en kg cuando el insumo va en gr.
window.actualizarPistaUnidadIngrediente = function() {
    const sel = document.getElementById('nuevo-ing-insumo');
    const input = document.getElementById('nuevo-ing-cantidad');
    if (!sel || !input) return;
    const unidad = sel.selectedOptions[0]?.getAttribute('data-unidad');
    input.placeholder = unidad ? `Cant. (${unidad})` : 'Cant.';
};

/**
 * 4.5 EDICIÓN DE RECETAS (agregar / quitar ingredientes)
 */
async function refrescarRecetas() {
    const selPrevio = selectorProducto ? selectorProducto.value : '';
    await cargarDatosInventario();
    if (selectorProducto && selPrevio) {
        selectorProducto.value = selPrevio;
        actualizarAnalisisMargen();
    }
}

window.agregarIngredienteReceta = async function() {
    const user = await obtenerUsuario();
    if (!user || !selectorProducto) return;

    const productoId = selectorProducto.value;
    const insumoId = document.getElementById('nuevo-ing-insumo').value;
    const cantidad = parseFloat(document.getElementById('nuevo-ing-cantidad').value);

    if (!insumoId || !(cantidad > 0)) return alert("Elige un insumo y una cantidad válida");
    if (recetasDB.some(r => r.producto_id === productoId && r.dev_insumos && r.insumo_id === insumoId)) {
        return alert("Ese insumo ya está en la receta — quítalo y vuelve a agregarlo para cambiar la cantidad");
    }

    const { error } = await supabase.from('dev_recetas').insert([{
        user_id: user.negocioId,
        producto_id: productoId,
        insumo_id: insumoId,
        cantidad_necesaria: cantidad
    }]);

    if (error) {
        alert("Error al agregar ingrediente: " + error.message);
    } else {
        refrescarRecetas();
    }
};

window.eliminarIngredienteReceta = async function(recetaId) {
    const user = await obtenerUsuario();
    if (!user) return;

    const { error } = await supabase
        .from('dev_recetas')
        .delete()
        .eq('id', recetaId)
        .eq('user_id', user.negocioId);

    if (error) {
        alert("Error al quitar ingrediente: " + error.message);
    } else {
        refrescarRecetas();
    }
};

/**
 * 5. GESTIÓN DE MODAL (SURTIR / NUEVO)
 */
// Fija la unidad en el select; si el insumo tiene una unidad vieja
// escrita a mano (ej. "piezas"), se agrega como opción temporal para
// no perderla al editar.
function fijarUnidad(valor) {
    const sel = document.getElementById('insumo-unidad');
    const v = (valor || 'gr').toLowerCase();
    if (![...sel.options].some(o => o.value === v)) {
        const opt = document.createElement('option');
        opt.value = v;
        opt.innerText = `${v} (existente)`;
        sel.appendChild(opt);
    }
    sel.value = v;
    cambioUnidad();
}

window.cambioUnidad = function() {
    const u = document.getElementById('insumo-unidad').value;
    document.querySelectorAll('.unidad-dinamica').forEach(el => el.innerText = u);
    const lblCosto = document.getElementById('label-unidad-costo');
    if (lblCosto) lblCosto.innerText = u;
    recalcularCostoCompra();
}

// Un input de "surtir" por sucursal (Matriz siempre existe)
function buildStockInputs() {
    const cont = document.getElementById('stock-por-sucursal');
    if (!cont) return;
    const u = document.getElementById('insumo-unidad').value || 'gr';
    const sucs = [{ id: 'matriz', nombre: '🏪 Matriz' },
        ...sucursalesDB.map(s => ({ id: s.id, nombre: `🏬 ${s.nombre}` }))];
    cont.innerHTML = sucs.map(s => `
        <div class="flex items-center justify-between gap-3">
            <span class="text-[10px] font-black uppercase tracking-widest text-slate-500 w-28 text-left truncate">${s.nombre}</span>
            <input type="number" data-sucursal="${s.id}" placeholder="0" class="flex-1 max-w-[140px] bg-transparent text-2xl font-black outline-none text-white text-center border-b-2 border-slate-800 focus:border-orange-500 transition-all font-mono">
            <span class="unidad-dinamica text-slate-600 font-black uppercase text-sm w-10 text-left">${u}</span>
        </div>`).join('');
}

// Compra asistida: cantidad comprada + total pagado -> costo unitario
function recalcularCostoCompra() {
    const cant = parseFloat(document.getElementById('insumo-cant-compra').value) || 0;
    const total = parseFloat(document.getElementById('insumo-costo-compra').value) || 0;
    const hint = document.getElementById('compra-hint');
    const u = document.getElementById('insumo-unidad').value;

    if (cant > 0 && total > 0) {
        const costo = total / cant;
        document.getElementById('insumo-costo').value = costo.toFixed(4);
        hint.innerText = `→ $${costo.toFixed(4)} por ${u} (${total}/${cant})`;
        hint.className = 'text-[10px] text-green-400 font-mono text-center';
    } else {
        hint.innerText = `Ej: compraste 2500 ${u} por $450 → costo calculado solo`;
        hint.className = 'text-[10px] text-slate-600 font-mono text-center';
    }
}

['insumo-cant-compra', 'insumo-costo-compra'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', recalcularCostoCompra);
});

window.prepararNuevo = function() {
    editandoId = null;
    document.getElementById('insumo-nombre').value = '';
    document.getElementById('insumo-costo').value = '';
    document.getElementById('insumo-cant-compra').value = '';
    document.getElementById('insumo-costo-compra').value = '';
    fijarUnidad('gr');
    buildStockInputs();
    document.getElementById('modal-titulo').innerText = "Nuevo Insumo";
    modalInsumo.classList.remove('hidden');
}

window.prepararEdicion = function(id) {
    const item = insumosDB.find(i => i.id === id);
    editandoId = id;
    document.getElementById('insumo-nombre').value = item.nombre;
    document.getElementById('insumo-costo').value = item.costo_unitario;
    document.getElementById('insumo-cant-compra').value = '';
    document.getElementById('insumo-costo-compra').value = '';
    fijarUnidad(item.unidad);
    buildStockInputs();
    document.getElementById('modal-titulo').innerText = `Surtir ${item.nombre}`;
    modalInsumo.classList.remove('hidden');
}

window.cerrarModalInsumo = function() { modalInsumo.classList.add('hidden'); }

window.guardarInsumo = async function() {
    const user = await obtenerUsuario();
    if (!user) return;

    const n = document.getElementById('insumo-nombre').value;
    const u = document.getElementById('insumo-unidad').value.toLowerCase();
    const c = parseFloat(document.getElementById('insumo-costo').value) || 0;

    // Cantidades a surtir por sucursal (vacío o 0 = no toca esa sucursal)
    const ajustes = [...document.querySelectorAll('#stock-por-sucursal input')]
        .map(el => ({
            suc: el.dataset.sucursal === 'matriz' ? null : el.dataset.sucursal,
            val: parseFloat(el.value) || 0
        }))
        .filter(a => a.val !== 0);

    if (!n) return alert("El nombre es obligatorio");

    let insumoId = editandoId;
    if (editandoId) {
        const { error } = await supabase
            .from('dev_insumos')
            .update({ nombre: n, unidad: u, costo_unitario: c })
            .eq('id', editandoId)
            .eq('user_id', user.negocioId);
        if (error) return alert("Error al actualizar: " + error.message);
    } else {
        const { data, error } = await supabase
            .from('dev_insumos')
            .insert([{ user_id: user.negocioId, nombre: n, unidad: u, costo_unitario: c }])
            .select('id')
            .single();
        if (error) return alert("Error al guardar: " + error.message);
        insumoId = data.id;
    }

    // Stock por sucursal: actualiza la fila dev_stock existente o la crea
    for (const a of ajustes) {
        const fila = stockDB.find(s => s.insumo_id === insumoId &&
            (a.suc === null ? s.sucursal_id === null : s.sucursal_id === a.suc));
        if (fila) {
            await supabase.from('dev_stock')
                .update({ stock_actual: (fila.stock_actual || 0) + a.val })
                .eq('id', fila.id);
        } else {
            await supabase.from('dev_stock').insert([{
                user_id: user.negocioId,
                insumo_id: insumoId,
                sucursal_id: a.suc,
                stock_actual: a.val
            }]);
        }
    }

    modalInsumo.classList.add('hidden');
    cargarDatosInventario();
}

/**
 * 6. NAVEGACIÓN Y CARGA INICIAL
 */
function marcarPaginaActiva() {
    let currentPath = window.location.pathname.split("/").pop().toLowerCase() || "index.html";
    document.querySelectorAll('nav a').forEach(link => {
        const linkPath = link.getAttribute('href').split("/").pop().toLowerCase();
        if (currentPath === linkPath) {
            link.classList.add('text-orange-500', 'border-b-2', 'border-orange-500');
            link.classList.remove('text-slate-400');
        }
    });
}

document.addEventListener('DOMContentLoaded', () => {
    marcarPaginaActiva();
    cargarDatosInventario();
});