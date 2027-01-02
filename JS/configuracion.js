/**
 * 1. CONFIGURACIÓN INICIAL Y PROTECCIÓN DE RUTA
 */
var listaHtml = document.getElementById('lista-productos');
var modalConfig = document.getElementById('modal-form');
var productosDB = [];
var editandoProductoId = null;

/**
 * 2. LEER DATOS (SELECT - Tablas dev_)
 * Consulta la tabla 'dev_productos' filtrando por el usuario logueado.
 */
async function pintarTablaAdmin() {
    const user = await obtenerUsuario();
    if (!user || !listaHtml) return;
    
    // Consultamos solo los productos que pertenecen a este usuario
    const { data: productos, error } = await supabase
        .from('dev_productos')
        .select('*')
        .eq('user_id', user.negocioId)
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error al cargar productos:', error.message);
        return;
    }

    listaHtml.innerHTML = '';
    productosDB = productos;

    if (productos.length === 0) {
        listaHtml.innerHTML = `
            <tr>
                <td colspan="5" class="p-10 text-center text-slate-600 italic">
                    No tienes productos registrados. Haz clic en "Nuevo Producto" para comenzar.
                </td>
            </tr>`;
        return;
    }

    // Dibujamos las filas con los datos del usuario
    productos.forEach((p) => {
        listaHtml.innerHTML += `
            <tr class="border-b border-slate-800 hover:bg-slate-800/20 transition-colors">
                <td class="p-6 font-bold text-white">
                    <span class="mr-3 text-xl">${p.icono}</span> ${p.nombre}
                </td>
                <td class="p-6 text-slate-400 text-xs italic">${p.descripcion || 'Sin descripción'}</td>
                <td class="p-6 uppercase text-[10px] font-black text-slate-500 tracking-widest">${p.categoria}</td>
                <td class="p-6 font-mono text-green-400 font-bold">$${parseFloat(p.precio_venta).toFixed(2)}</td>
                <td class="p-6 text-right space-x-4">
                    <button onclick="prepararEdicionProducto('${p.id}')"
                        class="text-slate-600 hover:text-orange-500 font-black text-[10px] uppercase tracking-widest transition-colors">
                        Editar
                    </button>
                    <button onclick="eliminarProducto('${p.id}')"
                        class="text-slate-600 hover:text-red-500 font-black text-[10px] uppercase tracking-widest transition-colors">
                        Eliminar
                    </button>
                </td>
            </tr>
        `;
    });
}

/**
 * 3. GUARDAR DATOS (INSERT - Tablas dev_)
 * Envía el nuevo producto vinculándolo permanentemente al ID del usuario.
 */
window.guardarNuevoProducto = async function() {
    const user = await obtenerUsuario();
    if (!user) return;

    const icono = document.getElementById('p-icono').value || '❓';
    const nombre = document.getElementById('p-nombre').value;
    const descripcion = document.getElementById('p-descripcion').value;
    const categoria = document.getElementById('p-categoria').value;
    const precio = document.getElementById('p-precio').value;

    if(!nombre || !precio) return alert("Nombre y Precio son obligatorios");

    const datos = {
        icono: icono,
        nombre: nombre,
        descripcion: descripcion,
        categoria: categoria,
        precio_venta: parseFloat(precio)
    };

    let error;
    if (editandoProductoId) {
        // UPDATE: edición de producto existente
        ({ error } = await supabase
            .from('dev_productos')
            .update(datos)
            .eq('id', editandoProductoId)
            .eq('user_id', user.negocioId));
    } else {
        // INSERT: nuevo producto vinculado al user_id
        datos.user_id = user.negocioId;
        ({ error } = await supabase.from('dev_productos').insert([datos]));
    }

    if (error) {
        alert("Error al guardar: " + error.message);
    } else {
        cerrarModal();
        pintarTablaAdmin(); 
    }
};

/**
 * 4. ELIMINAR DATOS (DELETE)
 * El RLS de Supabase asegura que solo el dueño pueda borrarlo, 
 * pero agregamos el filtro de user_id en la consulta por seguridad extra.
 */
window.eliminarProducto = async function(id) {
    const user = await obtenerUsuario();
    if (!user) return;

    if(confirm("¿Seguro que quieres eliminar este producto del catálogo?")) {
        const { error } = await supabase
            .from('dev_productos')
            .delete()
            .eq('id', id)
            .eq('user_id', user.negocioId); // Doble verificación de seguridad

        if (error) {
            alert("Error al eliminar: " + error.message);
        } else {
            pintarTablaAdmin();
        }
    }
};

/**
 * 4.5 SELECTOR DE EMOJIS
 * Catálogo por categorías; el grid se pinta dinámicamente.
 */
var EMOJIS = {
    '🍗 Pollo y rápida': ['🍗','🍔','🍟','🌭','🍕','🌮','🌯','🥪','🫔','🥡','🍤','🍖','🍘'],
    '🍽️ Comida':        ['🥩','🥓','🐟','🦐','🍝','🍜','🍲','🥘','🍛','🍱','🥗','🫕','🍳','🥙','🧆','🍚','🫓','🥟','🍢','🥠'],
    '🥐 Pan y desayuno': ['🥐','🥯','🍞','🥞','🧇','🧀','🥚','🍳','🥣','🥛','🧈','🥖'],
    '🍰 Postres':        ['🍰','🧁','🍦','🍨','🍧','🍩','🍪','🎂','🍫','🍬','🍭','🥧','🍮','🍡','🥮','🍯'],
    '🥤 Bebidas':        ['🥤','🧃','🧋','🍹','🍸','🧉','🫗','🥛','🍼','🍶','🍺','🍻','🍷','🥂','🍾','🥃','🫖'],
    '☕ Café':           ['☕','🍵','🫖','🧋','🥛','🍯','🫘'],
    '🍎 Frutas':         ['🍎','🍊','🍋','🍉','🍇','🍓','🫐','🍑','🍍','🥭','🍌','🥑','🍅','🍒','🥝','🍈','🍐','🥥'],
    '🥬 Verduras':       ['🥦','🥕','🌽','🌶️','🫑','🥒','🥬','🧄','🧅','🍄','🥔','🍠','🫛','🫜','🍆','🥗'],
    '🍿 Snacks':         ['🍿','🥨','🥜','🧂','🫘','🥫','🧊','🍬','🌰','🍥']
};

window.abrirSelectorEmoji = function() {
    const modal = document.getElementById('modal-emoji');
    if (!modal) return;
    pintarFiltrosEmoji();
    pintarEmojis('todo');
    modal.classList.remove('hidden');
};

window.cerrarSelectorEmoji = function() {
    const modal = document.getElementById('modal-emoji');
    if (modal) modal.classList.add('hidden');
};

window.seleccionarEmoji = function(emoji) {
    document.getElementById('p-icono').value = emoji;
    cerrarSelectorEmoji();
};

function pintarFiltrosEmoji() {
    const cont = document.getElementById('emoji-filtros');
    if (!cont) return;
    const categorias = ['todo', ...Object.keys(EMOJIS)];
    cont.innerHTML = categorias.map(cat =>
        `<button type="button" onclick="pintarEmojis('${cat}')"
            class="px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest whitespace-nowrap bg-slate-800 text-slate-400 hover:bg-orange-600 hover:text-white transition-all">
            ${cat === 'todo' ? '🌟 Todo' : cat}
        </button>`
    ).join('');
}

window.pintarEmojis = function(categoria) {
    const grid = document.getElementById('grid-emojis');
    if (!grid) return;
    const grupos = categoria === 'todo' ? Object.keys(EMOJIS) : [categoria];
    grid.innerHTML = grupos.flatMap(grupo =>
        EMOJIS[grupo].map(em =>
            `<button type="button" onclick="seleccionarEmoji('${em}')"
                class="text-2xl p-2 bg-slate-800 hover:bg-orange-600 rounded-xl transition-all active:scale-90">${em}</button>`
        )
    ).join('');
};

/**
 * 4.55 MI MARCA (white-label self-service)
 * nombre_negocio + logo (Supabase Storage 'logos') + color_marca
 * se guardan en perfiles; el resto del sistema los lee del caché
 * que arma obtenerUsuario() en supabase-config.js.
 */
var logoPendiente = null; // url del logo recién subido, aún no guardado

async function pintarMarca() {
    const user = await obtenerUsuario();
    if (!user) return;

    const { data: perfil } = await supabase
        .from('perfiles')
        .select('*')
        .eq('id', user.negocioId)
        .single();

    if (!perfil) return;
    document.getElementById('marca-nombre').value = perfil.nombre_negocio || '';
    document.getElementById('marca-whatsapp').value = perfil.whatsapp || '';
    document.getElementById('marca-color').value = perfil.color_marca || '#ea580c';
    mostrarLogoPreview(perfil.logo_url);
}

function mostrarLogoPreview(url) {
    const img = document.getElementById('marca-preview');
    const ph = document.getElementById('marca-sin-logo');
    if (url) {
        img.src = url;
        img.classList.remove('hidden');
        ph.classList.add('hidden');
    } else {
        img.classList.add('hidden');
        ph.classList.remove('hidden');
    }
}

window.subirLogo = async function(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 1024 * 1024) return alert('La imagen no debe pasar de 1MB');

    const user = await obtenerUsuario();
    if (!user) return;

    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const path = `${user.negocioId}/logo.${ext}`;

    const { error } = await supabase.storage
        .from('logos')
        .upload(path, file, { upsert: true, contentType: file.type });

    if (error) return alert('Error al subir el logo: ' + error.message);

    // ?v= rompe el caché del navegador al reusar el mismo nombre
    const { data } = supabase.storage.from('logos').getPublicUrl(path);
    logoPendiente = data.publicUrl + '?v=' + Date.now();
    mostrarLogoPreview(logoPendiente);
};

window.guardarMarca = async function() {
    const user = await obtenerUsuario();
    if (!user) return;

    const nombre = document.getElementById('marca-nombre').value.trim();
    const whatsapp = document.getElementById('marca-whatsapp').value.trim();
    const color = document.getElementById('marca-color').value;

    const { error } = await supabase
        .from('perfiles')
        .update({
            nombre_negocio: nombre || null,
            whatsapp: whatsapp || null,
            color_marca: color,
            ...(logoPendiente ? { logo_url: logoPendiente } : {})
        })
        .eq('id', user.negocioId);

    if (error) return alert('Error al guardar: ' + error.message);

    // Actualiza el caché para que la marca se vea sin re-login
    try {
        const cache = JSON.parse(localStorage.getItem('kprofit_perfil_cache')) || {};
        cache.nombre_negocio = nombre || cache.nombre_negocio;
        cache.whatsapp = whatsapp || cache.whatsapp;
        cache.color_marca = color;
        if (logoPendiente) cache.logo_url = logoPendiente;
        localStorage.setItem('kprofit_perfil_cache', JSON.stringify(cache));
    } catch (e) { /* se refresca en el próximo login */ }

    logoPendiente = null;
    alert('Marca guardada. Se aplica en todo el sistema.');
    location.reload();
};

/**
 * 4.56 TERMINAL DE PAGO
 * Credenciales del proveedor (hoy Clip PinPad) en dev_terminal_config.
 * El RLS solo deja ver/editar la fila al dueño (auth.uid()); el
 * cobro real lo ejecuta la Edge Function 'clip-terminal'.
 */
async function pintarTerminal() {
    const user = await obtenerUsuario();
    if (!user || user.rol !== 'admin') return;

    const { data: cfg } = await supabase
        .from('dev_terminal_config')
        .select('*')
        .eq('user_id', user.negocioId)
        .eq('proveedor', 'clip')
        .maybeSingle();

    if (!cfg) return;
    document.getElementById('term-serial').value = cfg.serial || '';
    document.getElementById('term-apikey').value = cfg.api_key || '';
    document.getElementById('term-secret').value = cfg.api_secret || '';
    document.getElementById('term-estado').innerText = cfg.activa ? 'Terminal activa' : 'Config guardada (inactiva)';
}

window.guardarTerminal = async function() {
    const user = await obtenerUsuario();
    if (!user) return;

    const serial = document.getElementById('term-serial').value.trim();
    const apiKey = document.getElementById('term-apikey').value.trim();
    const secret = document.getElementById('term-secret').value.trim();

    if (!serial || !apiKey || !secret) return alert('Serial, API Key y Secret son obligatorios');

    const { error } = await supabase
        .from('dev_terminal_config')
        .upsert({
            user_id: user.negocioId,
            proveedor: 'clip',
            serial: serial,
            api_key: apiKey,
            api_secret: secret,
            activa: true
        }, { onConflict: 'user_id,proveedor' });

    if (error) return alert('Error al guardar: ' + error.message);
    document.getElementById('term-estado').innerText = 'Guardada ✓';
};

window.probarTerminal = async function() {
    const estado = document.getElementById('term-estado');
    estado.innerText = 'Consultando...';
    try {
        const { data, error } = await supabase.functions.invoke('clip-terminal', {
            body: { action: 'salud_terminal' }
        });
        if (error) {
            // FunctionsHttpError: el cuerpo de la respuesta trae el motivo real
            let msg = error.message;
            try {
                const cuerpo = await error.context?.json();
                if (cuerpo?.error) msg = cuerpo.error;
            } catch (_) {}
            throw new Error(msg);
        }
        estado.innerText = data && data.error ? 'Clip: ' + data.error : JSON.stringify(data).slice(0, 300);
    } catch (e) {
        estado.innerText = 'Error: ' + e.message;
    }
};

/**
 * 4.57 SUCURSALES
 * Lista/creadora de puntos de venta, selector de "sucursal de este
 * dispositivo" (localStorage kprofit_sucursal_activa, lo lee el POS
 * vía sucursalEfectiva) y ancla de cajeros a su sucursal
 * (perfiles.sucursal_id — el dueño puede editarlo, ver sucursales.sql).
 */
var sucursalesConfig = [];

async function pintarSucursales() {
    const user = await obtenerUsuario();
    if (!user) return;
    const lista = document.getElementById('lista-sucursales');
    const selDisp = document.getElementById('suc-dispositivo');
    const listaC = document.getElementById('lista-cajeros');
    if (!lista || !selDisp || !listaC) return;

    const { data: sucs } = await supabase
        .from('dev_sucursales')
        .select('id, nombre')
        .eq('user_id', user.negocioId)
        .order('nombre', { ascending: true });
    sucursalesConfig = sucs || [];

    lista.innerHTML = sucursalesConfig.length
        ? sucursalesConfig.map(s => `
            <div class="flex justify-between items-center p-4 bg-slate-950 border border-slate-800 rounded-2xl mb-3">
                <span class="font-bold text-white">🏬 ${s.nombre}</span>
                <button onclick="borrarSucursal('${s.id}')" title="Eliminar sucursal"
                        class="text-slate-600 hover:text-red-500 font-black text-sm transition-colors">✕</button>
            </div>`).join('')
        : '<p class="text-slate-600 text-sm italic">Sin sucursales — todo opera en Matriz.</p>';

    selDisp.innerHTML = '<option value="">🏪 Matriz (bodega)</option>' +
        sucursalesConfig.map(s => `<option value="${s.id}">🏬 ${s.nombre}</option>`).join('');
    selDisp.value = localStorage.getItem('kprofit_sucursal_activa') || '';

    // El form de alta también ofrece las sucursales
    const selEmp = document.getElementById('emp-sucursal');
    if (selEmp) {
        selEmp.innerHTML = '<option value="">🏪 Matriz</option>' +
            sucursalesConfig.map(s => `<option value="${s.id}">🏬 ${s.nombre}</option>`).join('');
    }

    // Cajeros del negocio y su sucursal anclada
    const { data: perfs } = await supabase
        .from('perfiles')
        .select('id, nombre, nombre_negocio, whatsapp, rol, sucursal_id, activo')
        .eq('negocio_id', user.negocioId);
    const cajeros = (perfs || []).filter(p => p.rol === 'cajero');

    listaC.innerHTML = cajeros.length
        ? cajeros.map(c => {
            const apagado = c.activo === false;
            return `
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-slate-950 border border-slate-800 rounded-2xl mb-3 ${apagado ? 'opacity-50' : ''}">
                <span class="font-bold text-white text-sm truncate">
                    ${apagado ? '🚫' : '👤'} ${c.nombre || c.nombre_negocio || c.whatsapp || `Cajero ${c.id.slice(0, 8)}`}
                    ${apagado ? '<span class="text-[9px] text-red-400 uppercase font-black ml-2">desactivado</span>' : ''}
                </span>
                <div class="flex items-center gap-2">
                    <select onchange="asignarCajero('${c.id}', this.value)"
                            class="bg-slate-900 border border-slate-700 p-3 rounded-xl text-xs font-bold text-white cursor-pointer outline-none focus:border-orange-500">
                        <option value="">🏪 Matriz</option>
                        ${sucursalesConfig.map(s => `<option value="${s.id}" ${c.sucursal_id === s.id ? 'selected' : ''}>🏬 ${s.nombre}</option>`).join('')}
                    </select>
                    <button onclick="resetCajero('${c.id}', '${(c.nombre || 'cajero').replace(/'/g, '')}')" title="Nueva contraseña temporal"
                            class="bg-slate-900 hover:bg-slate-700 border border-slate-700 px-3 py-3 rounded-xl text-xs transition-colors">🔑</button>
                    <button onclick="toggleCajero('${c.id}', ${apagado})" title="${apagado ? 'Reactivar' : 'Desactivar'}"
                            class="bg-slate-900 hover:bg-slate-700 border ${apagado ? 'border-green-700' : 'border-red-900'} px-3 py-3 rounded-xl text-xs transition-colors">${apagado ? '✅' : '🚫'}</button>
                </div>
            </div>`;
        }).join('')
        : '<p class="text-slate-600 text-sm italic">Sin cajeros registrados.</p>';
}

// Helper: invoca la Edge Function de empleados y muestra el error real
async function accionEmpleado(body) {
    const { data, error } = await supabase.functions.invoke('crear-empleado', { body });
    if (error) {
        const detalle = await error.context?.json?.().catch(() => null);
        throw new Error(detalle?.error || error.message);
    }
    if (data?.error) throw new Error(data.error);
    return data;
}

window.resetCajero = async function(empleadoId, nombre) {
    if (!confirm(`¿Generar contraseña nueva para ${nombre}? La anterior deja de funcionar.`)) return;
    try {
        const data = await accionEmpleado({ action: 'reset_password', empleado_id: empleadoId });
        alert(`Nueva contraseña de ${nombre}:\n\n${data.password}\n\nPásala al empleado — solo se muestra una vez.`);
    } catch (e) {
        alert('No se pudo reiniciar: ' + e.message);
    }
};

window.toggleCajero = async function(empleadoId, estaApagado) {
    const accion = estaApagado ? 'reactivar' : 'desactivar';
    try {
        await accionEmpleado({ action: accion, empleado_id: empleadoId });
        pintarSucursales();
    } catch (e) {
        alert('No se pudo ' + accion + ': ' + e.message);
    }
};

// Alta self-service de cajeros vía Edge Function (la service_role
// nunca toca el navegador). Ver supabase/functions/crear-empleado.
window.crearCajero = async function() {
    const estado = document.getElementById('emp-estado');
    const nombre = document.getElementById('emp-nombre').value.trim();
    const email = document.getElementById('emp-email').value.trim();
    const password = document.getElementById('emp-password').value;
    const sucursal_id = document.getElementById('emp-sucursal').value || null;

    if (!nombre || !email || !password) return alert('Llena nombre, correo y contraseña');
    estado.innerText = 'Creando...';

    try {
        await accionEmpleado({ action: 'crear', email, password, nombre, sucursal_id });
        estado.innerText = `✓ ${nombre} creado — ya puede entrar con su correo`;
        ['emp-nombre', 'emp-email', 'emp-password'].forEach(id => document.getElementById(id).value = '');
        pintarSucursales();
    } catch (e) {
        estado.innerText = '✗ Error';
        alert('No se pudo crear: ' + (e.message || 'error desconocido'));
    }
};

window.crearSucursal = async function() {
    const user = await obtenerUsuario();
    if (!user) return;
    const input = document.getElementById('suc-nueva');
    const nombre = input.value.trim();
    if (!nombre) return alert('Escribe el nombre de la sucursal');

    const { error } = await supabase
        .from('dev_sucursales')
        .insert([{ user_id: user.negocioId, nombre }]);
    if (error) return alert('No se pudo crear: ' + error.message);
    input.value = '';
    pintarSucursales();
};

window.borrarSucursal = async function(id) {
    const s = sucursalesConfig.find(x => x.id === id);
    if (!confirm(`¿Eliminar "${s?.nombre}"? Su stock se borra y sus ventas pasan a Matriz.`)) return;
    const { error } = await supabase.from('dev_sucursales').delete().eq('id', id);
    if (error) return alert('No se pudo eliminar: ' + error.message);
    pintarSucursales();
};

window.elegirSucursalDispositivo = function() {
    const v = document.getElementById('suc-dispositivo').value;
    if (v) localStorage.setItem('kprofit_sucursal_activa', v);
    else localStorage.removeItem('kprofit_sucursal_activa');
};

window.asignarCajero = async function(cajeroId, sucursalId) {
    const { error } = await supabase
        .from('perfiles')
        .update({ sucursal_id: sucursalId || null })
        .eq('id', cajeroId);
    if (error) alert('No se pudo asignar: ' + error.message);
};

/**
 * 4.6 CAMBIAR CONTRASEÑA
 * El usuario ya está logueado, así que basta un updateUser;
 * no requiere correo ni confirmación adicional.
 */
async function pintarCuenta() {
    const user = await obtenerUsuario();
    if (!user) return;

    const { data: perfil } = await supabase
        .from('perfiles')
        .select('nombre_negocio')
        .eq('id', user.negocioId)
        .single();

    const elNegocio = document.getElementById('cuenta-negocio');
    const elEmail = document.getElementById('cuenta-email');
    if (elNegocio) elNegocio.innerText = (perfil && perfil.nombre_negocio) || 'Negocio sin nombre';
    if (elEmail) elEmail.innerText = user.email;
}

window.cambiarPassword = async function() {
    const nueva = document.getElementById('pw-nueva').value;
    const confirmar = document.getElementById('pw-confirmar').value;

    if (nueva.length < 6) return alert("La contraseña debe tener al menos 6 caracteres");
    if (nueva !== confirmar) return alert("Las contraseñas no coinciden");

    const { error } = await supabase.auth.updateUser({ password: nueva });

    if (error) {
        alert("Error al actualizar: " + error.message);
    } else {
        alert("Contraseña actualizada correctamente");
        document.getElementById('pw-nueva').value = '';
        document.getElementById('pw-confirmar').value = '';
    }
};

/**
 * 5. CONTROLES DEL MODAL
 */
window.prepararEdicionProducto = function(id) {
    const p = productosDB.find(x => x.id === id);
    if (!p) return;
    editandoProductoId = id;
    document.getElementById('p-icono').value = p.icono || '';
    document.getElementById('p-nombre').value = p.nombre;
    document.getElementById('p-descripcion').value = p.descripcion || '';
    document.getElementById('p-categoria').value = p.categoria;
    document.getElementById('p-precio').value = p.precio_venta;
    const titulo = document.getElementById('modal-form-titulo');
    if (titulo) titulo.innerText = 'Editar Producto';
    if (modalConfig) modalConfig.classList.remove('hidden');
};

window.abrirModal = () => {
    editandoProductoId = null;
    const titulo = document.getElementById('modal-form-titulo');
    if (titulo) titulo.innerText = 'Datos del Producto';
    if(modalConfig) modalConfig.classList.remove('hidden');
};

window.cerrarModal = () => {
    if(modalConfig) modalConfig.classList.add('hidden');
    editandoProductoId = null;
    document.getElementById('p-icono').value = '';
    document.getElementById('p-nombre').value = '';
    document.getElementById('p-descripcion').value = '';
    document.getElementById('p-precio').value = '';
};

/**
 * 6. INICIALIZACIÓN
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
    pintarTablaAdmin();
    pintarCuenta();
    pintarMarca();
    pintarTerminal();
    pintarSucursales();
});