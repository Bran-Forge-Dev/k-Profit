# K-Profit

POS/sistema de control para negocio de comida. Sitio estático puro:
HTML + Tailwind (CDN) + Supabase JS (CDN). Sin build, sin package.json.

## Servir en local

```bash
npx serve .          # o: python -m http.server 8000
```

No abrir con `file://` — las rutas relativas y la sesión lo requieren servido por HTTP.

## Entornos (demo / prod)

Definidos en `JS/supabase-config.js` (`ENVIRONMENTS`). La selección, en orden:

1. `?env=demo` o `?env=prod` en la URL — override manual, persiste en
   `localStorage` (`kprofit_env`) y **solo se respeta en localhost**.
2. `HOST_ENV` — mapa dominio → entorno (agregar URLs de Netlify/Vercel ahí).
3. Hostname que contenga `demo` → demo.
4. Default → `prod`.

`window.APP_ENV` y `window.APP_CONFIG` quedan disponibles en todas las páginas.

En modo demo, `index.html` muestra el botón "Explorar Demo sin registro"
(auth.js) que entra con `APP_CONFIG.demoEmail/demoPassword`.

## Backend

- Un solo proyecto Supabase; tablas con prefijo `dev_`, multi-tenant por
  columna `user_id` + RLS.
- El entorno **demo comparte el proyecto de prod**: es solo un usuario más
  (`demo@kprofit.app`) cuyos datos quedan aislados por RLS. Las credenciales
  del proyecto se toman del bloque `prod` en `supabase-config.js`.
- `supabase/setup.sql`: Sección A = drop + esquema + RLS (**destructivo,
  borra todos los datos**); Sección B = datos semilla para el UUID que
  se pegue en `uid` (correrla por usuario).
- **Licencias**: tabla `perfiles` con `fecha_vencimiento`. Un trigger crea
  perfil de +30 días a cada usuario nuevo de Auth. `obtenerUsuario()`
  (en `supabase-config.js`, compartida por todas las páginas) bloquea
  acceso si la fecha ya pasó. Renovar = UPDATE a la fecha en el dashboard.
- **Registro de clientes**: `perfiles` también guarda `nombre_negocio` y
  `whatsapp`. Tras crear el usuario en Auth, se llenan con un UPDATE
  (ejemplos en `supabase/perfiles.sql`); el trigger también los toma del
  user metadata si el usuario se crea por API.
- `supabase/perfiles.sql`: migración standalone para agregar licencias a
  un proyecto existente (equivalente a la parte de perfiles de setup.sql).
- `supabase/pagos-mixtos.sql`: migración para `dev_ventas.metodos_pago`
  (jsonb) + firma nueva de `registrar_venta` con `p_metodos`. **Obligatoria**
  antes de usar el POS actualizado: el frontend siempre manda `p_metodos`.
- `supabase/cancelar-venta.sql`: migración para `items`/`cancelada`/`local_id`
  en dev_ventas, RPC `cancelar_venta` (devuelve stock + revierte cajas) e
  idempotencia por `local_id`. **Obligatoria**: el frontend siempre manda
  `p_items` para persistir y `p_local_id`.
- `supabase/descuentos.sql`: `dev_ventas.descuento` + `p_descuento` en
  registrar_venta. `total_venta` = lo cobrado; subtotal = total + descuento.
- `supabase/branding.sql`: white-label self-service. `perfiles.logo_url`
  + `perfiles.color_marca`, política UPDATE en perfiles limitada a la
  fila propia y grant solo a columnas de branding (rol y
  fecha_vencimiento quedan fuera del alcance de la API). Bucket
  `logos` en Storage: lectura pública, escritura en carpeta `<uid>/`.
- `supabase/terminal.sql`: terminal de pago proveedor-agnóstica.
  `dev_terminal_config` (credenciales por negocio — RLS solo
  `auth.uid()`, ni el cajero las ve) y `dev_cobros_terminal`
  (bitácora de cobros; insert/update solo vía Edge Function con
  service role). `estado_cobro_terminal(ref)` RPC para polling.
- `supabase/functions/clip-terminal/index.ts`: Edge Function proxy
  a la PinPad API de Clip (`api.payclip.io`). Acciones: crear /
  estado / cancelar / salud_terminal + webhook público de Clip.
  Se despliega con `supabase functions deploy clip-terminal
  --no-verify-jwt` (el webhook llega sin JWT; las acciones
  verifican el JWT del usuario dentro del código).
  Solo compatible con terminales standalone Android
  (Clip Total 3, Ultra, PinPad, Stand 2) — NO lectores Bluetooth.
- `supabase/roles.sql`: migración para roles admin/cajero.
  `perfiles.rol` + `perfiles.negocio_id`; `public.mi_negocio()`
  (security definer) es el id del negocio real que operan las
  políticas RLS y los RPCs. Convertir usuario en cajero =
  `update perfiles set rol='cajero', negocio_id='UUID_DUENO'`.
  La licencia siempre se valida contra el dueño. **Obligatoria**:
  sin ella las consultas por `user.negocioId` fallan.
- `supabase/sucursales.sql`: multi-sucursal. `dev_sucursales`
  (puntos de venta del negocio) + `dev_stock` (stock por sucursal;
  `sucursal_id` NULL = Matriz — el insumo queda como catálogo
  compartido y `dev_insumos.stock_actual` ya no existe).
  `sucursal_id` en dev_ventas/dev_cortes/perfiles + `mi_sucursal()`.
  `registrar_venta` gana `p_sucursal_id` (un cajero siempre cobra
  en su sucursal anclada; el admin manda la que eligió en el
  dispositivo). `cancelar_venta` devuelve stock a la sucursal de
  la venta. El dueño puede leer los perfiles de sus cajeros y
  editarles `sucursal_id` (política + grant por columna).
  **Obligatoria**: el POS siempre manda `p_sucursal_id` y el
  inventario lee/escribe `dev_stock`.
- `supabase/empleados.sql`: atribución por cajero + alta self-service.
  `dev_ventas.cajero_id` (lo llena el RPC con `auth.uid()`), `dev_cortes.
  cajero_id` (corte por turno) y `perfiles.nombre`. El trigger copia
  `nombre` del metadata. La Edge Function
  `supabase/functions/crear-empleado` crea el usuario de Auth con la
  service_role (rol=cajero + negocio_id + sucursal_id vía metadata y
  update) — solo el dueño puede llamarla. En Finanzas el corte puede
  filtrarse por cajero; en Configuración → Equipo el dueño crea
  cajeros con correo+password+nombre+sucursal sin tocar el dashboard.
- `supabase/equipo.sql`: `perfiles.activo` (flag de UI; el bloqueo
  real es el ban de Auth). La Edge Function `crear-empleado` acepta
  acciones `desactivar`/`reactivar`/`reset_password` (genera y
  devuelve contraseña temporal). `obtenerUsuario()` expulsa sesiones
  con activo=false. **Obligatoria** para que Equipo muestre estado.
- **WhatsApp**: `perfiles.whatsapp` (del negocio) se edita en
  Configuración → Mi Marca y se imprime en el pie del ticket
  ("Pedidos: <num>"). El botón "📲 Enviar por WhatsApp" del panel de
  venta exitosa abre wa.me con el ticket en texto al número del
  CLIENTE (se pide al momento) — gratis, sin API de Meta.
- Al cambiar la firma de un RPC hay que `drop function` primero:
  `create or replace` no altera la lista de parámetros.

## POS (ventas.html / script.js)

- **Roles**: `user.negocioId` (no `user.id`) es el id correcto para
  filtrar datos — para un cajero es el id del dueño. `user.rol` es
  'admin'|'cajero'; un cajero solo puede estar en ventas.html
  (redirección en `obtenerUsuario()`) y el nav se le oculta solo.
  La restricción es de interfaz; el RLS le da al cajero los mismos
  permisos sobre los datos del negocio que al dueño.
- **Sucursales**: `sucursalEfectiva(user)` (en supabase-config.js)
  resuelve en qué sucursal opera el dispositivo: el cajero usa
  `user.sucursalId` (de su perfil); el admin usa
  `localStorage.kprofit_sucursal_activa`, elegida en Configuración.
  La venta lleva `sucursal_id` y el badge del POS la muestra. En
  Inventario y Finanzas el admin tiene selector
  (Todas/Matriz/cada sucursal, persistido en localStorage).
- **Descuentos**: botón 🏷️ en el modal de cobro; % o monto fijo sobre el
  subtotal del carrito (`totalCarrito()`). El descuento se recalcula al
  abrir el modal; el ticket muestra Subtotal/Descuento/Total.
- **Pagos mixtos**: efectivo / transferencia / tarjeta en una sola venta.
  `pago_con` = suma entregada, `cambio` = sobra solo de la parte en efectivo
  (tarjeta/transferencia nunca generan cambio). Desglose en `metodos_pago`.
- **Ticket térmico**: `#ticket-impresion` + `@media print` (72mm, monospace).
  Imprimir al cobrar o reimprimir desde el historial de finanzas.
- **Modo offline**: catálogo en `localStorage` (`kprofit_catalogo_<uid>`),
  ventas en cola (`kprofit_cola_ventas`) que se sincronizan solas al volver
  la conexión (evento `online` + al cargar). Ventas rechazadas por la BD
  (no por red) van a `kprofit_ventas_fallidas` con el motivo.
  `obtenerUsuario()` permite operar offline si `kprofit_perfil_cache`
  tiene una licencia vigente; también guarda `nombre_negocio` para el ticket.
- **PWA**: `manifest.json` + `sw.js` (registrado desde supabase-config.js)
  cachean el app shell y los CDN; sin el SW el modo offline no sobrevive
  a una recarga. Subir `CACHE_VERSION` en sw.js al cambiar assets.
- **Cancelación**: botón ✕ por fila en finanzas → RPC `cancelar_venta`
  (revierte stock si la venta tiene `items`, resta de cajas, marca
  `cancelada`). Las canceladas se muestran tachadas y no suman al total.
- **Ventas fallidas**: panel rojo en finanzas lista
  `kprofit_ventas_fallidas` con opción reintentar (vuelve a la cola) o
  descartar.
- **Corte de caja**: `dev_cortes` (ver supabase/corte-caja.sql).
  Finanzas muestra totales por método del día; el corte compara
  efectivo esperado (entregado − cambio) vs. contado y se imprime
  con la misma plantilla térmica.
- **Cobro con terminal**: tercer tab "📟 Terminal" en el modal de
  cobro (visible solo si `salud_terminal` responde). El efectivo
  capturado es pago parcial; el resto va a la terminal. Polling
  cada 2.5s contra la Edge Function; al aprobar se registra la
  venta con metodos efectivo+tarjeta. Requiere Edge Function
  desplegada + `terminal.sql` + config del negocio en
  Configuración → Terminal de Pago.
- **White-label**: `perfiles.logo_url/color_marca` se guardan en el
  caché del perfil (`kprofit_perfil_cache`); `aplicarBranding()` en
  supabase-config.js remapea las utilidades naranjas de Tailwind al
  color de marca y pone logo+nombre al inicio del nav. El logo sale
  también en el encabezado del ticket. Se edita en Configuración
  ("Mi Marca"); el logo se sube a Storage `logos/<negocioId>/`.

## Inventario (inventario.html / inventario.js)

- `costo_unitario` = costo por **la unidad declarada** del insumo
  (ej. unidad `gr` + carne 2kg a $360 → 0.18). Las recetas descuentan
  `cantidad_necesaria` en esa misma unidad para el análisis de margen.
- La unidad es un `<select>` fijo (gr/kg/lt/ml/pza); si un insumo
  viejo trae una unidad personalizada, `fijarUnidad()` la agrega como
  opción temporal "(existente)" para no perderla al editar.
- **Compra asistida**: campos cantidad comprada + total pagado en el
  modal calculan `costo_unitario` solos; el campo manual sigue libre.
- En el editor de recetas la cantidad muestra la unidad del insumo
  elegido (placeholder "Cant. (gr)") para evitar confusiones gr/kg.

## Convenciones de commits

- Conventional Commits: `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, etc.
- Sin footer "Generated with Devin" ni `Co-Authored-By`.

## Pendiente para activar la demo

- [ ] Correr `supabase/setup.sql` Sección A en el SQL Editor (borra y recrea las tablas)
- [ ] Crear el usuario demo en Authentication > Users (Auto Confirm)
- [ ] Correr Sección B con el UUID del usuario demo
- [ ] Ajustar `demoEmail`/`demoPassword` en `ENVIRONMENTS.demo`
- [ ] Desplegar el sitio demo (hostname con "demo" lo detecta solo)
