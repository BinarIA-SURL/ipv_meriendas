'use strict';

/* =====================================================================
   IPV Meriendas - lógica de la pantalla principal
   ===================================================================== */

const BODY = document.body;
const ROL = BODY.dataset.rol;
const HOY = BODY.dataset.hoy;
const ES_ECONOMICO = ROL === 'economico';
const ES_PRESIDENCIA = ROL === 'presidencia';
const ES_DEPENDIENTA = ROL === 'dependienta';
const PUEDE_VER_REPORTES = ES_ECONOMICO || ES_PRESIDENCIA;
const URLS = JSON.parse(document.getElementById('ipv-urls').textContent);
const CAMPOS_EDITABLES = ['nombre', 'unidad', 'precio'];
const CLAVE_BORRADOR_VENTA = 'ipvVentaPendiente';

let data = JSON.parse(document.getElementById('ipv-data').textContent);
let turno = JSON.parse(document.getElementById('turno-data').textContent);
let filtro = '';
let sortKey = null;
let sortOrder = 'asc';
let activeCell = { id: null, field: null, label: 'A1' };
let fotoObjetivo = null;
let fotoTransferenciaBlob = null;
let fotoTransferenciaUrl = null;
let fotoTransferenciaToken = 0;
let procesandoFotoTransferencia = false;
let fichaAbierta = null;
let pagoActual = 'efectivo';
let pedidoPendienteEnCobro = null;
let enviando = false;
let restaurandoBorradorVenta = false;
let depVouchers = [];
let voucherActual = null;
let depCart = {};
let depSales = [];
let pedidosPendientes = [];
let errorPedidosPendientes = '';
let depActiveView = 'catalog';
let depActiveFilter = 'Todos';
let depPaymentFilter = 'ALL';

/* ----------------------------------------------------------- utilidades */
const nf = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
const n = (v) => nf.format(v || 0);
const money = (v) => n(v) + ' CUP';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (id) => document.getElementById(id);

function puedeRegistrar() {
    return !ES_PRESIDENCIA && data.fecha <= HOY && Boolean(turno && turno.abierto);
}

function csrf() {
    return document.querySelector('meta[name="csrf-token"]').content;
}

function notify(message, type = 'success') {
    const container = $('toastContainer');
    const toast = document.createElement('div');
    const bgClass = type === 'success' ? 'bg-brand-900 border-brand-500 text-white'
        : type === 'error' ? 'bg-red-900 border-red-500 text-white'
        : 'bg-slate-800 border-slate-600 text-white';
    const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'alert-circle' : 'info';
    toast.className = `toast-enter pointer-events-auto border px-4 py-3 rounded-xl shadow-xl flex items-center gap-3 text-xs font-medium ${bgClass}`;
    toast.innerHTML = `<i data-lucide="${iconName}" class="w-4 h-4 text-brand-300"></i><span>${esc(message)}</span>`;
    container.appendChild(toast);
    lucide.createIcons();
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, type === 'error' ? 4500 : 3000);
}

async function api(url, options = {}) {
    const opts = { credentials: 'same-origin', ...options };
    opts.headers = { 'X-CSRFToken': csrf(), 'X-Requested-With': 'XMLHttpRequest', ...(options.headers || {}) };
    let resp;
    try {
        resp = await fetch(url, opts);
    } catch (e) {
        throw new Error('Sin conexión con el servidor.');
    }
    if (resp.status === 401) {
        location.href = URLS.login + '?next=' + encodeURIComponent(location.pathname + location.search);
        throw new Error('Sesión expirada.');
    }
    let json = null;
    try { json = await resp.json(); } catch (e) { /* respuesta no JSON */ }
    if (!resp.ok || !json || json.ok === false) {
        throw new Error((json && json.error) || 'Error del servidor.');
    }
    return json;
}

function setIcono(id, nombre, clase) {
    const el = $(id);
    if (!el) return;
    el.outerHTML = `<i data-lucide="${nombre}" id="${id}" class="${clase}"></i>`;
    lucide.createIcons();
}

/* ----------------------------------------------------------- datos */
async function refrescar(silencioso = true) {
    try {
        const r = await api(`${URLS.ipv}?fecha=${data.fecha}`);
        data = r.ipv;
        turno = r.turno;
        render();
        if (ES_DEPENDIENTA) refrescarVentasDelDia();
        if (!ES_PRESIDENCIA) refrescarPedidosPendientes();
        if (!silencioso) notify('Datos actualizados', 'info');
    } catch (e) {
        if (!silencioso) notify(e.message, 'error');
    }
}

function filasVisibles() {
    let rows = data.filas.filter((f) => f.nombre.toLowerCase().includes(filtro));
    if (sortKey) {
        rows = [...rows].sort((a, b) => {
            const va = a[sortKey], vb = b[sortKey];
            const cmp = typeof va === 'string' ? va.localeCompare(vb, 'es') : va - vb;
            return sortOrder === 'asc' ? cmp : -cmp;
        });
    }
    return rows;
}

function sortTable(key) {
    if (sortKey === key) {
        sortOrder = sortOrder === 'asc' ? 'desc' : 'asc';
    } else {
        sortKey = key;
        sortOrder = 'asc';
    }
    render();
}

/* ----------------------------------------------------------- render */
function puedeEditarCampo(campo) {
    if (!ES_ECONOMICO || !CAMPOS_EDITABLES.includes(campo)) return false;
    // El precio solo se cambia desde la vista de hoy; en días pasados se muestra el precio con que se vendió.
    return campo !== 'precio' || data.fecha === HOY;
}

function celdaEditable(f, campo, rowNum, letra, claseInput, tipo = 'text', extra = '') {
    const valor = campo === 'precio' ? (data.fecha === HOY ? f.precio_actual : f.precio) : f[campo];
    const numerico = tipo === 'number';
    if (!puedeEditarCampo(campo)) {
        return `<td class="p-2 ${numerico ? 'text-right font-mono' : ''}" data-id="${f.id}" data-field="${campo}" data-cell="${letra}${rowNum}">
            <span class="${claseInput}">${numerico ? n(valor) : esc(valor)}</span></td>`;
    }
    return `<td class="p-1 ${numerico ? 'text-right font-mono' : ''}" data-id="${f.id}" data-field="${campo}" data-cell="${letra}${rowNum}">
        <input type="${tipo}" ${extra} value="${esc(valor)}" data-edit="${campo}" data-id="${f.id}"
            class="w-full ${numerico ? 'text-right' : ''} bg-transparent px-1.5 py-0.5 border border-transparent hover:border-slate-300 focus:border-brand-500 rounded focus:bg-white outline-none ${claseInput}"></td>`;
}

function celdaNumero(f, campo, rowNum, letra, clases) {
    return `<td class="p-2 text-right font-mono ${clases}" data-id="${f.id}" data-field="${campo}" data-cell="${letra}${rowNum}">${n(f[campo])}</td>`;
}

function render() {
    const rows = filasVisibles();
    const tbody = $('ipvBody');
    tbody.innerHTML = '';

    rows.forEach((f, idx) => {
        const r = idx + 1;
        const foto = f.foto
            ? `<img src="${esc(f.foto)}" alt="" class="w-9 h-9 rounded-lg object-cover border border-slate-200 mx-auto">`
            : `<div class="w-9 h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto"><i data-lucide="image" class="w-4 h-4 text-slate-400"></i></div>`;
        const claseFinal = f.final <= 0 ? 'text-red-600' : 'text-brand-900';

        const tr = document.createElement('tr');
        tr.className = 'transition';
        tr.innerHTML = `
            <td class="p-1 text-center bg-slate-50/50">
                <button onclick="verFicha(${f.id})" title="Ver ficha del producto" class="block mx-auto">${foto}</button>
            </td>
            <td class="p-2 text-center font-mono text-slate-400 bg-slate-50/50 text-[11px]">${r}</td>
            ${celdaEditable(f, 'nombre', r, 'A', 'font-semibold text-slate-900')}
            ${celdaEditable(f, 'unidad', r, 'B', 'text-slate-600')}
            ${celdaNumero(f, 'inicial', r, 'C', 'text-slate-600')}
            ${celdaNumero(f, 'entradas', r, 'D', 'text-slate-800')}
            ${celdaNumero(f, 'existencia', r, 'E', 'font-bold text-brand-900 bg-blue-50/40')}
            ${celdaNumero(f, 'gastos', r, 'F', 'text-amber-700')}
            ${celdaNumero(f, 'pedidos_pendientes', r, 'G', 'text-amber-700')}
            ${celdaNumero(f, 'importe_pendiente', r, 'H', 'text-amber-700')}
            ${celdaNumero(f, 'final', r, 'I', `font-bold bg-blue-50/40 ${claseFinal}`)}
            ${celdaNumero(f, 'ventas', r, 'J', 'text-slate-800')}
            ${celdaEditable(f, 'precio', r, 'K', 'text-slate-800', 'number', 'step="0.01" min="0"')}
            <td class="p-2 text-right font-mono font-bold text-brand-900 bg-blue-50/40" data-id="${f.id}" data-field="importe" data-cell="L${r}">${n(f.importe)}</td>
            <td class="p-2 text-center">
                <div class="flex items-center justify-center gap-1">
                    <button onclick="verFicha(${f.id})" title="Ver ficha de producto" class="text-slate-400 hover:text-brand-600 p-1 rounded transition">
                        <i data-lucide="eye" class="w-3.5 h-3.5"></i>
                    </button>
                </div>
            </td>`;
        tbody.appendChild(tr);
    });

    if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="15" class="p-10 text-center text-slate-400 font-medium">No hay productos para mostrar.</td></tr>`;
    }

    renderPie(rows);
    renderKpis(rows);
    renderFecha();
    renderTurno();
    if (ES_DEPENDIENTA) renderDependienta(rows);
    restaurarCeldaActiva();
    lucide.createIcons();
}

function suma(rows, campo) {
    return rows.reduce((acc, f) => acc + (f[campo] || 0), 0);
}

function renderPie(rows) {
    const foot = $('ipvFoot');
    if (!rows.length) { foot.innerHTML = ''; return; }
    const celda = (v, cls = '') => `<td class="p-2 text-right font-mono font-bold ${cls}">${n(v)}</td>`;
    foot.innerHTML = `
        <tr class="bg-slate-100 text-slate-800 border-t-2 border-slate-300">
            <td colspan="4" class="p-2 text-right font-bold uppercase tracking-wider text-[10px] text-slate-500">Totales del día</td>
            ${celda(suma(rows, 'inicial'))}
            ${celda(suma(rows, 'entradas'))}
            ${celda(suma(rows, 'existencia'), 'text-brand-900')}
            ${celda(suma(rows, 'gastos'), 'text-amber-700')}
            ${celda(suma(rows, 'pedidos_pendientes'), 'text-amber-700')}
            ${celda(suma(rows, 'importe_pendiente'), 'text-amber-700')}
            ${celda(suma(rows, 'final'), 'text-brand-900')}
            ${celda(suma(rows, 'ventas'))}
            <td class="p-2"></td>
            ${celda(suma(rows, 'importe'), 'text-brand-900')}
            <td class="p-2"></td>
        </tr>`;
}

function renderKpis(rows) {
    const t = data.totales;
    $('kpiImporte').textContent = money(t.importe);
    $('kpiUnidades').textContent = `${n(t.unidades_vendidas)} unidades vendidas`;
    $('kpiEfectivo').textContent = money(t.efectivo);
    $('kpiTransferencia').textContent = money(t.transferencia);
    $('kpiAgotados').textContent = t.agotados;
    $('kpiAgotadosTexto').textContent = `de ${t.productos} productos`;
    $('statusCount').textContent = rows.length;
    $('statusUnidades').textContent = n(suma(rows, 'ventas'));
    $('statusSuma').textContent = money(suma(rows, 'importe'));
    $('hojaNombre').textContent = `IPV_${data.fecha}`;
}

function renderDependienta(rows) {
    renderDepCategories();
    const visibles = rows.filter((f) => depActiveFilter === 'Todos'
        || (depActiveFilter === 'Disponibles' ? f.final > 0 : f.final <= 0));
    $('depCatalogHeading').textContent = depActiveFilter === 'Todos' ? 'Catálogo disponible' : depActiveFilter;
    $('depCatalogCount').textContent = `${visibles.length} producto${visibles.length === 1 ? '' : 's'}`;
    $('depProductCards').innerHTML = visibles.length ? visibles.map((f) => {
        const seleccionadas = depCart[f.id] || 0;
        const agotado = f.final <= 0;
        const sinTurno = !turno || !turno.abierto || data.fecha > HOY;
        const restantes = Math.max(0, f.final - seleccionadas);
        const image = f.foto
            ? `<img src="${esc(f.foto)}" alt="${esc(f.nombre)}" class="w-full h-28 object-cover">`
            : `<div class="w-full h-28 bg-brandLight flex items-center justify-center"><i data-lucide="package-open" class="w-9 h-9 text-brand"></i></div>`;
        return `<article class="bg-brandLight rounded-2xl overflow-hidden flex flex-col border border-brand/10 transition ${agotado ? 'opacity-65' : ''}">
            <div class="relative">
                ${image}
                <span class="absolute top-2 left-2 px-2 py-0.5 rounded-lg text-[10px] font-semibold ${agotado ? 'bg-rose-600 text-white' : f.final <= 3 ? 'bg-amber-500 text-white' : 'bg-white/90 text-brandDark'}">
                    ${agotado ? 'Agotado' : `Disp: ${n(f.final)}`}
                </span>
            </div>
            <div class="p-3 flex-1 flex flex-col">
                <h3 class="font-semibold text-sm text-brandDark leading-snug">${esc(f.nombre)}</h3>
                <p class="text-[11px] text-brandMuted line-clamp-2 mt-1 mb-2.5 flex-1">${esc(f.unidad)}</p>
                <div class="flex items-center justify-between pt-1 border-t border-brand/10">
                    <span class="font-bold text-sm text-brandDark">${money(f.precio_actual)}</span>
                    ${agotado
                        ? '<span class="text-[11px] font-semibold text-rose-600">Sin stock</span>'
                        : sinTurno
                            ? '<span class="text-[11px] font-semibold text-amber-700">Turno cerrado</span>'
                            : seleccionadas === 0
                                ? `<button onclick="ajustarCarrito(${f.id}, 1)" aria-label="Agregar ${esc(f.nombre)}" class="w-7 h-7 rounded-full bg-brand text-white flex items-center justify-center text-base font-bold shadow-sm active:scale-90 transition">+</button>`
                                : `<div class="flex items-center gap-1.5 bg-white rounded-full px-1.5 py-0.5 border border-brand/20">
                                    <button onclick="ajustarCarrito(${f.id}, -1)" aria-label="Quitar ${esc(f.nombre)}" class="w-5 h-5 rounded-full bg-brandChip text-brand font-bold text-xs flex items-center justify-center">−</button>
                                    <span class="text-xs font-bold text-brandDark min-w-[14px] text-center">${seleccionadas}</span>
                                    <button onclick="ajustarCarrito(${f.id}, 1)" aria-label="Añadir ${esc(f.nombre)}" ${restantes <= 0 ? 'disabled' : ''} class="w-5 h-5 rounded-full ${restantes <= 0 ? 'bg-slate-200 text-slate-400 cursor-not-allowed' : 'bg-brand text-white'} font-bold text-xs flex items-center justify-center">+</button>
                                </div>`
                    }
                </div>
            </div>
        </article>`;
    }).join('') : '<p class="col-span-2 text-center text-sm text-brandMuted py-8">No hay productos para mostrar.</p>';
    renderDepCart();
    updateDepCartUI();
    lucide.createIcons();
}

function renderDepCart() {
    const productos = data.filas.filter((fila) => depCart[fila.id] > 0);
    const lista = $('depCartProducts');
    const resumen = $('depCartSummary');
    const acciones = $('depCartActions');

    if (!productos.length) {
        lista.innerHTML = `
            <div class="bg-white border border-brand/15 rounded-2xl p-6 text-center shadow-sm">
                <i data-lucide="shopping-basket" class="w-10 h-10 text-brandMuted mx-auto mb-3"></i>
                <p class="font-semibold text-brandDark">Todavía no agregas productos</p>
                <p class="text-sm text-brandMuted mt-1 mb-4">Explora el catálogo para armar tu pedido.</p>
                <button onclick="switchDependientaTab('catalog')" class="px-5 py-2.5 rounded-xl bg-brand text-white font-semibold text-sm">Ver catálogo</button>
            </div>`;
        resumen.classList.add('hidden');
        acciones.classList.add('hidden');
        lucide.createIcons();
        return;
    }

    const unidades = productos.reduce((total, fila) => total + depCart[fila.id], 0);
    const importe = productos.reduce((total, fila) => total + depCart[fila.id] * fila.precio_actual, 0);
    lista.innerHTML = productos.map((fila) => {
        const cantidad = depCart[fila.id];
        const disponible = Math.max(0, fila.final - cantidad);
        const imagen = fila.foto
            ? `<img src="${esc(fila.foto)}" alt="${esc(fila.nombre)}" class="w-14 h-14 rounded-xl object-cover shrink-0">`
            : `<div class="w-14 h-14 rounded-xl bg-brandLight flex items-center justify-center shrink-0"><i data-lucide="package-open" class="w-6 h-6 text-brand"></i></div>`;
        return `
            <article class="bg-white border border-brand/15 rounded-2xl p-3 flex items-center gap-3 shadow-sm">
                ${imagen}
                <div class="flex-1 min-w-0">
                    <h2 class="font-semibold text-sm text-brandDark truncate">${esc(fila.nombre)}</h2>
                    <p class="text-[11px] text-brandMuted mt-0.5">${money(fila.precio_actual)} · ${esc(fila.unidad)}</p>
                    <p class="text-xs font-semibold text-brand mt-1">${money(cantidad * fila.precio_actual)}</p>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <button onclick="ajustarCarrito(${fila.id}, -1)" aria-label="Quitar ${esc(fila.nombre)}" class="w-8 h-8 rounded-full bg-brandChip text-brand font-bold text-lg flex items-center justify-center">−</button>
                    <span class="min-w-[18px] text-center text-sm font-bold text-brandDark">${n(cantidad)}</span>
                    <button onclick="ajustarCarrito(${fila.id}, 1)" aria-label="Añadir ${esc(fila.nombre)}" ${disponible <= 0 ? 'disabled' : ''} class="w-8 h-8 rounded-full ${disponible <= 0 ? 'bg-slate-100 text-slate-400' : 'bg-brand text-white'} font-bold text-lg flex items-center justify-center">+</button>
                </div>
            </article>`;
    }).join('');
    resumen.innerHTML = `
        <div class="flex justify-between text-sm text-brandMuted"><span>${n(unidades)} producto${unidades === 1 ? '' : 's'}</span><span>Subtotal</span></div>
        <p class="text-right text-xl font-bold text-brand mt-1">${money(importe)}</p>`;
    resumen.classList.remove('hidden');
    acciones.classList.remove('hidden');
    lucide.createIcons();
}

function renderDepCategories() {
    const opciones = ['Todos', 'Disponibles', 'Agotados'];
    $('depCategoryChips').innerHTML = opciones.map((categoria) => `
        <button onclick="seleccionarFiltroDependienta('${categoria}')" class="shrink-0 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${depActiveFilter === categoria ? 'bg-brand text-white shadow-sm' : 'bg-brandChip text-brandDark'}">
            ${categoria}
        </button>`).join('');
}

function seleccionarFiltroDependienta(categoria) {
    depActiveFilter = categoria;
    renderDependienta(filasVisibles());
}

function ajustarCarrito(productoId, delta) {
    if (bloquearSiNoPuede()) return;
    const producto = data.filas.find((fila) => fila.id === productoId);
    if (!producto) return;
    const actual = depCart[productoId] || 0;
    const siguiente = actual + delta;
    if (siguiente > producto.final) {
        notify(`Solo hay ${n(producto.final)} ${producto.unidad.toLowerCase()} disponibles.`, 'info');
        return;
    }
    if (siguiente <= 0) delete depCart[productoId];
    else depCart[productoId] = siguiente;
    renderDependienta(filasVisibles());
}

function updateDepCartUI() {
    if (!$('depFloatingSaleBar')) return;
    const productos = data.filas.filter((fila) => depCart[fila.id] > 0);
    const unidades = productos.reduce((total, fila) => total + depCart[fila.id], 0);
    const importe = productos.reduce((total, fila) => total + depCart[fila.id] * fila.precio_actual, 0);
    $('depCartBadge').textContent = unidades;
    $('depCartBadge').classList.toggle('hidden', unidades === 0);
    $('depBarItemCount').textContent = unidades;
    $('depBarTotal').textContent = money(importe);
    $('depBarMethodLabel').textContent = `Pago: ${pagoActual === 'efectivo' ? 'Efectivo' : 'Transferencia'}`;
    $('depFloatingSaleBar').classList.toggle('hidden', unidades === 0 || depActiveView !== 'catalog');
    $('depClearSale').classList.toggle('hidden', unidades === 0);
}

function limpiarCarritoDependienta() {
    if (!Object.keys(depCart).length || !confirm('¿Limpiar los productos seleccionados para esta venta?')) return;
    depCart = {};
    renderDependienta(filasVisibles());
    notify('Venta actual reiniciada.', 'info');
}

function switchDependientaTab(tab) {
    depActiveView = tab;
    const catalogo = tab === 'catalog';
    const carrito = tab === 'cart';
    const ventas = tab === 'sales';
    const pendientes = tab === 'pending';
    $('depViewCatalog').classList.toggle('hidden', !catalogo);
    $('depViewCart').classList.toggle('hidden', !carrito);
    $('depViewSales').classList.toggle('hidden', !ventas);
    $('depViewPending').classList.toggle('hidden', !pendientes);
    $('depNavCatalog').className = `flex-1 flex flex-col items-center gap-1 py-1.5 rounded-xl ${catalogo ? 'text-brand font-semibold' : 'text-brandMuted font-medium'} text-xs transition`;
    $('depNavCart').className = `relative flex-1 flex flex-col items-center gap-1 py-1.5 rounded-xl ${carrito ? 'text-brand font-semibold' : 'text-brandMuted font-medium'} text-xs transition`;
    $('depNavSales').className = `flex-1 flex flex-col items-center gap-1 py-1.5 rounded-xl ${ventas ? 'text-brand font-semibold' : 'text-brandMuted font-medium'} text-xs transition`;
    $('depNavPending').className = `flex-1 flex flex-col items-center gap-1 py-1.5 rounded-xl ${pendientes ? 'text-brand font-semibold' : 'text-brandMuted font-medium'} text-xs transition`;
    $('depMainScroll').scrollTo({ top: 0, behavior: 'smooth' });
    if (pendientes) refrescarPedidosPendientes();
    updateDepCartUI();
}

async function refrescarVentasDelDia() {
    try {
        const r = await api(`${URLS.movimientos}?fecha=${data.fecha}`);
        depSales = r.movimientos.cobros;
        depVouchers = r.movimientos.vouchers || [];
        renderDepSales();
    } catch (e) {
        $('depSalesList').innerHTML = `<p class="text-sm text-rose-600 text-center py-4">${esc(e.message)}</p>`;
    }
}

async function refrescarPedidosPendientes() {
    try {
        const respuesta = await api(URLS.pedidosPendientes);
        pedidosPendientes = respuesta.pedidos;
        errorPedidosPendientes = '';
        renderPedidosPendientes();
    } catch (error) {
        errorPedidosPendientes = error.message;
        pedidosPendientes = [];
        renderPedidosPendientes();
    }
}

function pedidosPendientesHtml() {
    if (errorPedidosPendientes) {
        return `<p class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">${esc(errorPedidosPendientes)}</p>`;
    }
    if (!pedidosPendientes.length) {
        return '<div class="rounded-2xl border border-slate-300 bg-slate-50 p-4 text-center"><p class="font-semibold text-slate-700">Todo al día</p><p class="mt-1 text-sm text-slate-500">No hay pedidos pendientes de pago.</p></div>';
    }
    return pedidosPendientes.map((pedido) => `
        <article class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-amber-300">
            <div class="flex items-start justify-between gap-3 border-b border-amber-100 bg-amber-50 px-4 py-3">
                <div class="min-w-0">
                    <p class="text-[10px] font-bold uppercase tracking-wider text-amber-700">Pedido pendiente · #${pedido.id}</p>
                    <p class="mt-0.5 truncate font-bold text-slate-800">${esc(pedido.nombre_cliente)}</p>
                    <p class="mt-1 text-[11px] text-slate-500">${esc(pedido.fecha)} · ${esc(pedido.hora)} · Registró: ${esc(pedido.usuario || '—')}</p>
                </div>
                <span class="shrink-0 rounded-full border border-amber-200 bg-white px-2.5 py-1 text-[10px] font-bold text-amber-800">Por cobrar</span>
            </div>
            <div class="space-y-2 p-4">
                <ul class="space-y-2">
                    ${pedido.lineas.map((linea) => `
                        <li class="flex items-center gap-2 rounded-xl bg-slate-50 px-2.5 py-2 text-xs">
                            <span class="shrink-0 rounded-md bg-white px-2 py-1 font-bold text-slate-700 shadow-sm">${n(linea.cantidad)}×</span>
                            <span class="min-w-0 flex-1 text-slate-700">${esc(linea.producto)}</span>
                            <span class="shrink-0 font-semibold text-slate-600">${money(linea.importe)}</span>
                        </li>`).join('')}
                </ul>
                <div class="flex flex-col gap-3 border-t border-slate-200 pt-4">
                    <div>
                        <p class="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Total pendiente</p>
                        <strong class="text-lg leading-tight text-brand-800">${money(pedido.total)}</strong>
                    </div>
                    <button type="button" onclick="abrirCobroPedido(${pedido.id})" ${puedeRegistrar() ? '' : 'disabled'}
                        class="w-full rounded-xl px-4 py-2.5 text-xs font-bold text-white shadow-sm transition ${puedeRegistrar() ? 'bg-emerald-600 hover:bg-emerald-700' : 'cursor-not-allowed bg-slate-400'}">
                        ${puedeRegistrar() ? 'Marcar como pagado' : 'Turno no abierto'}
                    </button>
                </div>
            </div>
        </article>`).join('');
}

function renderPedidosPendientes() {
    const cantidad = pedidosPendientes.length;
    const badge = $('pedidosPendientesBadge');
    if (badge) {
        badge.textContent = String(cantidad);
        badge.classList.toggle('hidden', cantidad === 0);
    }
    const depBadge = $('depPendingBadge');
    if (depBadge) {
        depBadge.textContent = String(cantidad);
        depBadge.classList.toggle('hidden', cantidad === 0);
    }
    if ($('depPendingList')) $('depPendingList').innerHTML = pedidosPendientesHtml();
}

async function abrirPedidosPendientes() {
    await refrescarPedidosPendientes();
    abrirDrawer({
        titulo: 'Pedidos pendientes',
        subtitulo: 'Pedidos entregados que aún no se han pagado',
        icono: 'clock-3',
        html: `<div class="space-y-3">${pedidosPendientesHtml()}</div>`,
    });
}

function abrirCobroPedido(id) {
    if (bloquearSiNoPuede()) return;
    if (drawerAbierto()) cerrarDrawer();
    const pedido = pedidosPendientes.find((item) => item.id === id);
    if (!pedido) {
        notify('El pedido ya no está pendiente. Actualiza la lista.', 'error');
        refrescarPedidosPendientes();
        return;
    }

    abrirVenta();
    pedidoPendienteEnCobro = pedido.id;
    $('ventaModalTitulo').textContent = 'Cobrar pedido pendiente';
    $('ventaPendienteToggle').classList.add('hidden');
    $('ventaClienteBox').classList.add('hidden');
    $('ventaProductos').classList.add('hidden');
    $('ventaPedidoPendienteInfo').innerHTML = `
        <p class="font-bold text-amber-900">${esc(pedido.nombre_cliente)}</p>
        <p class="text-[11px] text-amber-800 mt-1">Pedido del ${esc(pedido.fecha)} · ${esc(pedido.hora)}</p>
        <ul class="mt-2 space-y-1 text-xs text-slate-700">
            ${pedido.lineas.map((linea) => `<li>${n(linea.cantidad)} × ${esc(linea.producto)} · ${money(linea.importe)}</li>`).join('')}
        </ul>`;
    $('ventaPedidoPendienteInfo').classList.remove('hidden');
    $('ventaPagoBox').classList.remove('hidden');
    $('ventaTotalLabel').textContent = 'Total del pedido';
    $('ventaTotal').textContent = money(pedido.total);
    $('ventaGuardar').textContent = 'Marcar como pagado';
}

function renderDepSales() {
    if (!$('depSalesSummary')) return;
    const efectivo = depSales.filter((c) => c.forma_pago === 'efectivo').reduce((s, c) => s + c.total, 0);
    const transferencia = depSales.filter((c) => c.forma_pago === 'transferencia').reduce((s, c) => s + c.total, 0);
    $('depSalesSummary').innerHTML = `
        <div class="bg-brand text-white rounded-2xl p-3">
            <span class="block text-[10px] uppercase tracking-wider text-white/80">Total fecha</span>
            <b class="text-base font-bold mt-0.5 block">${money(efectivo + transferencia)}</b>
            <span class="text-[10px] text-white/80">${depSales.length} venta${depSales.length === 1 ? '' : 's'}</span>
        </div>
        <div class="bg-brandLight rounded-2xl p-3 border border-brand/10">
            <span class="block text-[10px] uppercase tracking-wider text-brandMuted">Efectivo</span>
            <b class="text-sm font-bold text-brandDark mt-0.5 block">${money(efectivo)}</b>
        </div>
        <div class="bg-brandLight rounded-2xl p-3 border border-brand/10">
            <span class="block text-[10px] uppercase tracking-wider text-brandMuted">Transferencia</span>
            <b class="text-sm font-bold text-brandDark mt-0.5 block">${money(transferencia)}</b>
        </div>`;
    document.querySelectorAll('.dep-mf-btn').forEach((boton) => {
        const activo = boton.dataset.mf === depPaymentFilter;
        boton.className = `dep-mf-btn flex-1 py-1.5 rounded-xl text-xs font-semibold transition ${activo ? 'bg-brand text-white' : 'bg-brandChip text-brandMuted'}`;
    });
    const ventas = [...depSales].reverse().filter((c) => depPaymentFilter === 'ALL' || c.forma_pago === depPaymentFilter);
    $('depSalesList').innerHTML = ventas.length ? ventas.map((c) => `
        <article onclick="abrirDetalleCobro(${c.id})" class="bg-white rounded-2xl p-3.5 border border-brand/15 shadow-sm cursor-pointer active:scale-[0.99] transition">
            <div class="flex justify-between items-start mb-1.5">
                <div>
                    <span class="font-bold text-sm text-brandDark">Venta #${c.id}</span>
                    <span class="text-xs text-brandMuted ml-1.5">· ${esc(c.hora)} hrs</span>
                </div>
                <span class="text-xs font-semibold px-2.5 py-0.5 rounded-full ${c.forma_pago === 'transferencia' ? 'bg-indigo-100 text-brand' : 'bg-emerald-100 text-emerald-800'}">${esc(c.forma_pago_texto)}</span>
            </div>
            <p class="text-xs text-brandMuted line-clamp-1 mb-2.5">${c.lineas.map((l) => `${n(l.cantidad)}× ${esc(l.producto)}`).join(', ')}</p>
            ${c.pedido_pendiente ? `<p class="text-[11px] text-amber-700 mb-2">Pago de pedido pendiente de ${esc(c.pedido_pendiente)}</p>` : ''}
            ${c.forma_pago === 'transferencia' ? `<p class="text-[11px] text-brandMuted mb-2">Autorizó: ${esc(c.transferencia_autorizada_por || 'No registrado')} · Realizó: ${esc(c.transferencia_realizada_por || 'No registrado')}</p>` : ''}
            <div class="flex justify-between items-center pt-2 border-t border-brand/10">
                <span class="text-[11px] font-medium ${c.forma_pago === 'transferencia' ? (c.foto ? 'text-emerald-700' : 'text-amber-700') : 'text-brandMuted'}">
                    ${c.forma_pago === 'transferencia' ? (c.foto ? 'Comprobante adjunto' : 'Sin foto adjunta') : 'Cobro directo en caja'}
                </span>
                <span class="text-base font-bold text-brand">${money(c.total)} ›</span>
            </div>
        </article>`).join('') : `<div class="bg-brandLight rounded-2xl p-6 text-center border border-brand/10">
            <p class="text-sm font-semibold text-brandDark">Sin ventas registradas</p>
            <p class="text-xs text-brandMuted mt-1">No hay operaciones para la fecha y filtro seleccionados.</p>
        </div>`;
    $('depVouchersCount').textContent = `${depVouchers.length}`;
    $('depVouchersList').innerHTML = depVouchers.length
        ? [...depVouchers].reverse().map((voucher) => `
            <article class="bg-white border border-brand/15 rounded-xl px-3.5 py-3 flex items-center justify-between gap-3">
                <div class="min-w-0">
                    <span class="block text-[10px] uppercase tracking-wider text-brandMuted">Código consumido</span>
                    <code class="block break-all text-sm font-bold text-brandDark">${esc(voucher.codigo)}</code>
                </div>
                <span class="shrink-0 text-xs font-semibold text-brandMuted">${esc(voucher.hora)} hrs</span>
            </article>`).join('')
        : '<p class="text-xs text-brandMuted text-center py-3">No hay vouchers consumidos en esta fecha.</p>';
    lucide.createIcons();
}

function abrirDetalleCobro(id) {
    const cobro = depSales.find((venta) => venta.id === id);
    if (!cobro) return;
    const filas = cobro.lineas.map((linea) => `
        <div class="flex justify-between text-xs py-1.5 border-b border-brand/10">
            <span class="text-brandDark"><b>${n(linea.cantidad)}×</b> ${esc(linea.producto)}</span>
            <span class="font-semibold text-brandDark">${money(linea.importe)}</span>
        </div>`).join('');
    const comprobante = cobro.foto
        ? `<img src="${esc(cobro.foto)}" alt="Comprobante de transferencia" class="w-full h-44 object-cover rounded-2xl border border-brand/15 mt-3">`
        : cobro.forma_pago === 'transferencia'
            ? '<p class="mt-3 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">Venta registrada sin foto de comprobante.</p>' : '';
    const datosTransferencia = cobro.forma_pago === 'transferencia'
        ? `<div class="text-xs text-brandMuted space-y-1 mb-3">
            <p>Autorizada por: <b class="text-brandDark">${esc(cobro.transferencia_autorizada_por || 'No registrado')}</b></p>
            <p>Realizada por: <b class="text-brandDark">${esc(cobro.transferencia_realizada_por || 'No registrado')}</b></p>
        </div>`
        : '';
    $('depTicketContent').innerHTML = `
        <div class="flex justify-between items-center mb-3">
            <div><span class="text-[11px] font-semibold uppercase tracking-wider text-brandMuted">Comprobante de operación</span><h3 class="font-serif text-2xl text-brandDark">Venta #${cobro.id}</h3></div>
            <button onclick="cerrarDetalleCobro()" class="w-8 h-8 rounded-full bg-brandChip text-brandDark font-bold">×</button>
        </div>
        <div class="bg-white rounded-2xl p-4 border border-brand/15 mb-4">
            <div class="flex justify-between text-xs text-brandMuted pb-3 mb-2 border-b border-brand/15"><span>Fecha: <b class="text-brandDark">${data.fecha}</b></span><span>Hora: <b class="text-brandDark">${esc(cobro.hora)}</b></span></div>
            <div class="mb-3">${filas}</div>
            ${cobro.pedido_pendiente ? `<p class="text-xs text-amber-800 mb-2">Pedido pendiente de: <b>${esc(cobro.pedido_pendiente)}</b></p>` : ''}
            <div class="flex justify-between items-center text-xs mb-1"><span class="text-brandMuted">Método de pago</span><span class="font-semibold text-brandDark">${esc(cobro.forma_pago_texto)}</span></div>
            ${datosTransferencia}
            <div class="flex justify-between items-center pt-2 border-t border-brand/15"><span class="text-sm font-bold text-brandDark">Total cobrado</span><span class="text-lg font-bold text-brand">${money(cobro.total)}</span></div>
        </div>${comprobante}
        <button onclick="cerrarDetalleCobro()" class="w-full h-12 rounded-2xl bg-brand text-white font-semibold text-sm mt-4">Cerrar detalle</button>`;
    $('depTicketBackdrop').classList.remove('hidden');
}

function cerrarDetalleCobro() {
    $('depTicketBackdrop').classList.add('hidden');
}

async function abrirVoucher() {
    if (!ES_DEPENDIENTA) return;
    voucherActual = null;
    $('modalVoucher').classList.remove('hidden');
    $('modalVoucher').classList.add('flex');
    $('voucherContenido').innerHTML = '<p class="text-sm text-brandMuted">Buscando un voucher disponible...</p>';
    try {
        const respuesta = await api(URLS.voucherDisponible);
        voucherActual = respuesta.voucher;
        if (!voucherActual) {
            $('voucherContenido').innerHTML = `
                <i data-lucide="ticket" class="w-8 h-8 text-amber-600 mx-auto mb-2"></i>
                <p class="font-semibold text-brandDark">No hay vouchers disponibles</p>
                <p class="text-xs text-brandMuted mt-1">Solicita a la económica que cargue un nuevo archivo CSV.</p>`;
        } else {
            $('voucherContenido').innerHTML = `
                <p class="text-xs font-semibold text-brandMuted mb-2">Código para entregar al cliente</p>
                <code class="block break-all text-2xl font-extrabold tracking-wider text-brand py-3">${esc(voucherActual.codigo)}</code>
                <button type="button" onclick="consumirVoucher()" class="w-full mt-2 py-3 rounded-xl bg-brand text-white font-bold text-sm">
                    Consumir y entregar
                </button>`;
        }
        lucide.createIcons();
    } catch (error) {
        $('voucherContenido').innerHTML = `
            <p class="text-sm text-rose-700">${esc(error.message)}</p>
            <button type="button" onclick="abrirVoucher()" class="mt-3 px-4 py-2 rounded-xl bg-brandChip text-brand font-semibold">Reintentar</button>`;
    }
}

function cerrarModalVoucher() {
    $('modalVoucher').classList.add('hidden');
    $('modalVoucher').classList.remove('flex');
    voucherActual = null;
}

async function consumirVoucher() {
    if (!voucherActual) return;
    const codigo = voucherActual.codigo;
    const fd = new FormData();
    fd.append('id', voucherActual.id);
    try {
        const respuesta = await api(URLS.consumirVoucher, { method: 'POST', body: fd });
        notify(`${respuesta.mensaje} Código: ${codigo}`);
        cerrarModalVoucher();
        await refrescarVentasDelDia();
    } catch (error) {
        notify(error.message, 'error');
        if (error.message.includes('ya fue consumido')) abrirVoucher();
    }
}

function renderFecha() {
    $('fechaInput').value = data.fecha;
    if ($('depFechaInput')) $('depFechaInput').value = data.fecha;
    if ($('depFloatingVoucher')) $('depFloatingVoucher').classList.toggle('hidden', data.fecha !== HOY);
    if ($('fechaTurnoHeader')) $('fechaTurnoHeader').textContent = data.fecha;
    const d = new Date(data.fecha + 'T00:00:00');
    $('fechaTexto').textContent = d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    $('soloLectura').classList.toggle('hidden', puedeRegistrar());
}

function renderTurno() {
    const abierto = Boolean(turno && turno.abierto);
    const estado = abierto ? 'Turno abierto' : turno && turno.cerrado ? 'Turno cerrado' : 'Turno sin abrir';
    const identificador = turno && turno.folio_ipv ? ` · IPV ${turno.folio_ipv}` : '';
    const header = $('turnoEstadoHeader');
    if (header) header.textContent = `${estado}${identificador}`;
    const dependientaEstado = $('depTurnoEstado');
    if (dependientaEstado) {
        dependientaEstado.textContent = abierto
            ? `Turno abierto para ${data.fecha}. Puedes registrar ventas.`
            : `${estado}${identificador} para ${data.fecha}. Solicita a la económica que lo abra para registrar ventas.`;
        dependientaEstado.className = `text-[11px] font-semibold mt-2 ${abierto ? 'text-emerald-700' : 'text-amber-700'}`;
    }
    if ($('btnAbrirTurno')) $('btnAbrirTurno').classList.toggle('hidden', abierto);
    if ($('btnCerrarTurno')) $('btnCerrarTurno').classList.toggle('hidden', !abierto);
    ['btnEntrada', 'btnGasto', 'btnVentaRibbon'].forEach((id) => {
        if ($(id)) {
            $(id).disabled = !abierto;
            $(id).classList.toggle('opacity-50', !abierto);
        }
    });
}

/* ----------------------------------------------------------- celdas y barra de fórmulas */
function formulaDe(f, campo) {
    switch (campo) {
        case 'nombre': return f.nombre;
        case 'unidad': return f.unidad;
        case 'precio': return String(data.fecha === HOY ? f.precio_actual : f.precio);
        case 'inicial': return `=${f.inicial}   · final del día anterior`;
        case 'entradas': return `=${f.entradas}   · suma de entradas del día`;
        case 'existencia': return `=${f.inicial}+${f.entradas}-${f.preparados}   · cantidad total después de preparaciones`;
        case 'gastos': return `=${f.gastos}   · suma de gastos del día (no se cobran)`;
        case 'pedidos_pendientes':
            return `=${f.pedidos_pendientes}   · unidades entregadas como pendientes en esta fecha`;
        case 'importe_pendiente':
            return `=${f.importe_pendiente}   · importe al entregar los pedidos pendientes`;
        case 'final': return `=${f.existencia}-${f.gastos}-${f.pedidos_pendientes}-${f.ventas}`;
        case 'ventas': return `=${f.ventas}   · ventas directas que descuentan inventario en esta fecha`;
        case 'importe':
            return `=${f.importe} CUP cobrados en esta fecha (incluye pagos de pedidos pendientes anteriores)`;
        default: return '';
    }
}

function enfocarCelda(td) {
    document.querySelectorAll('.cell-active').forEach((el) => el.classList.remove('cell-active'));
    td.classList.add('cell-active');
    const id = Number(td.dataset.id);
    const campo = td.dataset.field;
    const f = data.filas.find((x) => x.id === id);
    if (!f) return;
    activeCell = { id, field: campo, label: td.dataset.cell };
    $('activeCellLabel').textContent = td.dataset.cell;
    const bar = $('formulaBar');
    bar.value = formulaDe(f, campo);
    bar.readOnly = !puedeEditarCampo(campo);
}

function restaurarCeldaActiva() {
    if (!activeCell.id) return;
    const td = document.querySelector(`td[data-id="${activeCell.id}"][data-field="${activeCell.field}"]`);
    if (td) td.classList.add('cell-active');
}

function commitFormulaEdit() {
    if (!activeCell.id || !puedeEditarCampo(activeCell.field)) return;
    guardarProducto(activeCell.id, activeCell.field, $('formulaBar').value);
}

async function guardarProducto(id, campo, valor) {
    const fd = new FormData();
    fd.append(campo, valor);
    try {
        const r = await api(URLS.editarProducto.replace('/0/', `/${id}/`), { method: 'POST', body: fd });
        notify(r.mensaje);
    } catch (e) {
        notify(e.message, 'error');
    }
    await refrescar(true);
    if (fichaAbierta === id) verFicha(id, true);
}

/* ----------------------------------------------------------- pestañas */
function switchRibbonTab(tabName) {
    if (tabName === 'reportes' && !PUEDE_VER_REPORTES) return;
    if (tabName === 'usuarios' && !ES_PRESIDENCIA) return;
    document.querySelectorAll('.ribbon-tab').forEach((b) => {
        b.classList.remove('border-brand-600', 'font-semibold', 'text-brand-700', 'bg-white');
        b.classList.add('border-transparent');
    });
    document.querySelectorAll('.ribbon-panel').forEach((p) => p.classList.add('hidden'));
    const btn = $(`tab-${tabName}`);
    btn.classList.add('border-brand-600', 'font-semibold', 'text-brand-700', 'bg-white');
    btn.classList.remove('border-transparent');
    const panel = $(`panel-${tabName}`);
    if (panel) panel.classList.remove('hidden');

    const mostrandoReportes = tabName === 'reportes';
    const mostrandoUsuarios = tabName === 'usuarios';
    ['formulaBarSection', 'ipvKpis', 'gridContainer', 'ipvStatusBar'].forEach((id) => {
        $(id).classList.toggle('hidden', mostrandoReportes || mostrandoUsuarios);
    });
    if ($('reportesVista')) $('reportesVista').classList.toggle('hidden', !mostrandoReportes);
    if ($('usuariosVista')) $('usuariosVista').classList.toggle('hidden', !mostrandoUsuarios);
    $('ribbonActions').classList.toggle('hidden', mostrandoReportes || mostrandoUsuarios);
}

/* ----------------------------------------------------------- fecha */
function irAFecha(iso) {
    if (!iso) return;
    const u = new URL(location.href);
    u.searchParams.set('fecha', iso > HOY ? HOY : iso);
    location.href = u.toString();
}

function moverFecha(delta) {
    const d = new Date(data.fecha + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    const pad = (x) => String(x).padStart(2, '0');
    const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (iso > HOY) { notify('No hay días posteriores a hoy', 'info'); return; }
    irAFecha(iso);
}

function exportarExcel() {
    window.location.href = `${URLS.exportar}?fecha=${data.fecha}`;
}

/* ----------------------------------------------------------- modales */
function abrirModal(id) {
    $(id).classList.remove('hidden');
    lucide.createIcons();
}

function cerrarModal(id) {
    $(id).classList.add('hidden');
    if (id === 'modalVenta') {
        borrarBorradorVenta();
        limpiarFotoTransferencia();
        pedidoPendienteEnCobro = null;
    }
}

function limpiarFotoTransferencia() {
    fotoTransferenciaToken += 1;
    procesandoFotoTransferencia = false;
    fotoTransferenciaBlob = null;
    if (fotoTransferenciaUrl) URL.revokeObjectURL(fotoTransferenciaUrl);
    fotoTransferenciaUrl = null;
    $('ventaFoto').value = '';
    $('ventaFoto').disabled = false;
    $('ventaFotoPrev').removeAttribute('src');
    $('ventaFotoPrev').classList.add('hidden');
    $('ventaFotoBtnTexto').textContent = 'Seleccionar foto';
}

function lineasVentaActuales() {
    return [...document.querySelectorAll('#ventaLineas input[data-linea]')]
        .map((input) => ({ producto: Number(input.dataset.linea), cantidad: Number(input.value) || 0 }))
        .filter((linea) => linea.cantidad > 0);
}

function borrarBorradorVenta() {
    try {
        sessionStorage.removeItem(CLAVE_BORRADOR_VENTA);
    } catch (error) {
        notify('No se pudo borrar el borrador local de la venta.', 'error');
    }
}

function guardarBorradorVenta(fotoPendiente = false) {
    if (pedidoPendienteEnCobro) return;
    if (restaurandoBorradorVenta || $('modalVenta').classList.contains('hidden')) return;
    const lineas = lineasVentaActuales();
    if (!lineas.length) {
        borrarBorradorVenta();
        return;
    }
    const pendiente = $('ventaEsPendiente').checked;
    const borrador = {
        fecha: data.fecha,
        forma_pago: pagoActual,
        pendiente,
        nombre_cliente: pendiente ? $('ventaNombreCliente').value : '',
        lineas,
        transferencia_autorizada_por: pagoActual === 'transferencia' ? $('ventaAutorizadaPor').value : '',
        transferencia_realizada_por: pagoActual === 'transferencia' ? $('ventaRealizadaPor').value : '',
        fotoPendiente: !pendiente && pagoActual === 'transferencia'
            && (fotoPendiente || Boolean(fotoTransferenciaBlob || procesandoFotoTransferencia))
    };
    try {
        sessionStorage.setItem(CLAVE_BORRADOR_VENTA, JSON.stringify(borrador));
    } catch (error) {
        notify('No se pudo conservar el borrador. Evita salir de IPV hasta cobrar la venta.', 'error');
    }
}

function restaurarBorradorVenta() {
    let borrador;
    try {
        const guardado = sessionStorage.getItem(CLAVE_BORRADOR_VENTA);
        if (!guardado) return;
        borrador = JSON.parse(guardado);
    } catch (error) {
        borrarBorradorVenta();
        notify('El borrador de venta no se pudo leer y fue descartado.', 'error');
        return;
    }

    const formasValidas = ['efectivo', 'transferencia'];
    const valido = borrador && typeof borrador.fecha === 'string'
        && formasValidas.includes(borrador.forma_pago)
        && (borrador.pendiente === undefined || typeof borrador.pendiente === 'boolean')
        && Array.isArray(borrador.lineas)
        && borrador.lineas.every((linea) =>
            linea && Number.isInteger(linea.producto) && Number.isInteger(linea.cantidad) && linea.cantidad > 0
        );
    if (!valido) {
        borrarBorradorVenta();
        notify('El borrador de venta no es válido y fue descartado.', 'error');
        return;
    }

    if (borrador.fecha !== data.fecha) {
        notify(`Hay un borrador pendiente para ${borrador.fecha}. Selecciona esa fecha para recuperarlo.`, 'info');
        return;
    }
    if (!puedeRegistrar()) {
        notify(`El borrador se conservó, pero el turno de ${data.fecha} no está abierto. Pide a la económica que lo abra.`, 'error');
        return;
    }

    restaurandoBorradorVenta = true;
    abrirVenta();
    $('ventaEsPendiente').checked = Boolean(borrador.pendiente);
    $('ventaNombreCliente').value = typeof borrador.nombre_cliente === 'string' ? borrador.nombre_cliente : '';
    $('ventaAutorizadaPor').value = typeof borrador.transferencia_autorizada_por === 'string'
        ? borrador.transferencia_autorizada_por : '';
    $('ventaRealizadaPor').value = typeof borrador.transferencia_realizada_por === 'string'
        ? borrador.transferencia_realizada_por : '';
    let restauradas = 0;
    let cantidadesAjustadas = 0;
    borrador.lineas.forEach((linea) => {
        const input = inputLinea(linea.producto);
        if (!input || input.disabled) return;
        const cantidad = Math.min(linea.cantidad, Number(input.dataset.max));
        if (cantidad < linea.cantidad) cantidadesAjustadas += 1;
        input.value = String(cantidad);
        restauradas += 1;
    });
    elegirPago(borrador.forma_pago);
    actualizarModoVentaPendiente();
    totalVenta();
    restaurandoBorradorVenta = false;

    if (!restauradas) {
        cerrarModal('modalVenta');
        notify('Los productos del borrador ya no están disponibles. La venta no se guardó.', 'error');
        return;
    }
    guardarBorradorVenta(Boolean(borrador.fotoPendiente));
    notify(
        borrador.fotoPendiente
            ? 'Borrador recuperado. Selecciona la foto de nuevo y pulsa Cobrar.'
            : borrador.pendiente
                ? 'Borrador de pedido pendiente recuperado. Revisa los datos y pulsa Guardar pendiente.'
                : 'Borrador de venta recuperado. Revisa los datos y pulsa Cobrar.',
        'info'
    );
    if (cantidadesAjustadas) notify('Algunas cantidades se ajustaron a las existencias actuales.', 'info');
}

function modalAbierto() {
    return ['modalMov', 'modalVenta', 'modalProducto', 'modalTurnoResumen', 'modalUsuario', 'modalImportarVouchers', 'modalVoucher'].some((id) => $(id) && !$(id).classList.contains('hidden'))
        || Boolean($('depTicketBackdrop') && !$('depTicketBackdrop').classList.contains('hidden'));
}

function bloquearSiNoPuede() {
    if (puedeRegistrar()) return false;
    notify('No hay un turno abierto para esta fecha. La económica debe abrirlo.', 'error');
    return true;
}

function mostrarResumenTurno(titulo, datos, accion = null) {
    $('turnoResumenTitulo').textContent = titulo;
    $('turnoResumenFecha').textContent = `Fecha del turno: ${datos.fecha}`;
    const fila = (etiqueta, valor) => `<div class="flex items-center justify-between gap-3 py-2 border-b border-slate-100 last:border-0"><span class="text-slate-500">${etiqueta}</span><strong class="text-slate-800 text-right">${valor}</strong></div>`;
    $('turnoResumenContenido').innerHTML = `
        <div class="rounded-xl bg-slate-50 border border-slate-200 px-4">
            ${fila('Estado', datos.abierto ? 'Abierto' : datos.cerrado ? 'Cerrado' : 'Sin abrir')}
            ${datos.folio_ipv ? fila('ID del IPV', esc(datos.folio_ipv)) : ''}
            ${fila('Abierto por', `${esc(datos.abierto_por || '—')} ${esc(datos.abierto_en || '')}`)}
            ${datos.cerrado ? fila('Cerrado por', `${esc(datos.cerrado_por || '—')} ${esc(datos.cerrado_en || '')}`) : ''}
        </div>
        <div>
            <h4 class="text-xs font-bold uppercase tracking-wide text-brand-700 mb-1">Entradas y gastos</h4>
            <div class="rounded-xl border border-slate-200 px-4">
                ${fila('Entradas', `${n(datos.entradas.unidades)} unidades · ${n(datos.entradas.registros)} registros`)}
                ${fila('Gastos', `${n(datos.gastos.unidades)} unidades · ${n(datos.gastos.registros)} registros`)}
            </div>
        </div>
        <div>
            <h4 class="text-xs font-bold uppercase tracking-wide text-emerald-700 mb-1">Ventas</h4>
            <div class="rounded-xl border border-slate-200 px-4">
                ${fila('Ventas registradas', `${n(datos.ventas.registros)} · ${n(datos.ventas.unidades)} unidades`)}
                ${fila('Efectivo', money(datos.ventas.efectivo))}
                ${fila('Transferencias', money(datos.ventas.transferencia))}
                ${fila('Total vendido', money(datos.ventas.importe))}
            </div>
        </div>`;
    const boton = $('btnConfirmarAccionTurno');
    boton.dataset.accion = accion || '';
    boton.textContent = accion === 'abrir' ? 'Confirmar apertura' : 'Confirmar cierre';
    boton.classList.toggle('hidden', !accion);
    abrirModal('modalTurnoResumen');
}

function abrirTurno() {
    if (!ES_ECONOMICO || (turno && turno.abierto)) return;
    mostrarResumenTurno('Abrir turno', turno || { fecha: data.fecha, abierto: false, cerrado: false,
        abierto_por: '', abierto_en: '', cerrado_por: '', cerrado_en: '',
        entradas: { registros: 0, unidades: 0 }, gastos: { registros: 0, unidades: 0 },
        ventas: { registros: 0, unidades: 0, importe: 0, efectivo: 0, transferencia: 0 } }, 'abrir');
}

function prepararCierreTurno() {
    if (!ES_ECONOMICO || !turno || !turno.abierto) return;
    mostrarResumenTurno('Confirmar cierre del turno', turno, 'cerrar');
}

async function confirmarAccionTurno() {
    const accion = $('btnConfirmarAccionTurno').dataset.accion;
    if (!accion || enviando) return;
    const boton = $('btnConfirmarAccionTurno');
    const fd = new FormData();
    fd.append('fecha', data.fecha);
    const url = accion === 'abrir' ? URLS.abrirTurno : URLS.cerrarTurno;
    enviando = true;
    boton.disabled = true;
    try {
        const respuesta = await api(url, { method: 'POST', body: fd });
        turno = respuesta.turno;
        render();
        notify(respuesta.mensaje);
        mostrarResumenTurno(respuesta.mensaje, turno);
    } catch (e) {
        notify(e.message, 'error');
    } finally {
        enviando = false;
        boton.disabled = false;
    }
}

function opcionesProductos() {
    return data.filas.map((f) => `<option value="${f.id}">${esc(f.nombre)}</option>`).join('');
}

/* ---- entrada / gasto ---- */
function abrirMovimiento(tipo) {
    if (bloquearSiNoPuede()) return;
    const esGasto = tipo === 'gasto';
    $('movTipo').value = tipo;
    $('movTitulo').textContent = esGasto ? 'Registrar Gasto' : 'Registrar Entrada';
    setIcono('movIcono', esGasto ? 'package-minus' : 'package-plus', 'w-5 h-5 text-brand-300');
    $('movNotaLabel').textContent = esGasto ? 'Motivo (opcional)' : 'Nota (opcional)';
    $('movCategoriaBox').classList.toggle('hidden', !esGasto);
    $('movCategoriaGasto').value = 'cuenta_casa';
    $('movAutorizadoBox').classList.toggle('hidden', !esGasto);
    $('movAutorizado').required = esGasto;
    $('movGuardar').textContent = esGasto ? 'Registrar Gasto' : 'Registrar Entrada';
    $('movProducto').innerHTML = opcionesProductos();
    $('movCantidad').value = '';
    $('movNota').value = '';
    $('movAutorizado').value = '';
    actualizarDisponible();
    abrirModal('modalMov');
    setTimeout(() => $('movCantidad').focus(), 50);
}

function actualizarDisponible() {
    const p = $('movDisponible');
    const tipo = $('movTipo').value;
    const f = data.filas.find((x) => x.id === Number($('movProducto').value));
    if (tipo === 'gasto') {
        p.textContent = f ? `Disponible: ${n(f.final)} ${f.unidad.toLowerCase()}` : '';
    } else if (tipo === 'entrada' && f && f.es_variante_pan) {
        const pan = data.filas.find((x) => x.es_pan_base);
        p.textContent = pan
            ? `Pan simple disponible para preparar: ${n(pan.final)} unidades.`
            : 'No se encontró el producto Pan para esta preparación.';
    } else {
        p.classList.add('hidden');
        return;
    }
    p.classList.remove('hidden');
}

async function enviarFormulario(url, fd, boton, textoOk) {
    if (enviando) return false;
    enviando = true;
    boton.disabled = true;
    boton.classList.add('opacity-60');
    try {
        const r = await api(url, { method: 'POST', body: fd });
        notify(r.mensaje || textoOk);
        await refrescar(true);
        return true;
    } catch (e) {
        notify(e.message, 'error');
        return false;
    } finally {
        enviando = false;
        boton.disabled = false;
        boton.classList.remove('opacity-60');
    }
}

$('formMov').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const tipo = $('movTipo').value;
    const fd = new FormData();
    fd.append('producto', $('movProducto').value);
    fd.append('cantidad', $('movCantidad').value);
    fd.append('nota', $('movNota').value);
    if (tipo === 'gasto') {
        fd.append('categoria', $('movCategoriaGasto').value);
        fd.append('autorizado_por', $('movAutorizado').value);
    }
    fd.append('fecha', data.fecha);
    const ok = await enviarFormulario(URLS[tipo], fd, $('movGuardar'));
    if (ok) cerrarModal('modalMov');
});
$('movProducto').addEventListener('change', actualizarDisponible);

/* ---- venta ---- */
function abrirVenta(productoSeleccionado = null) {
    if (bloquearSiNoPuede()) return;
    pedidoPendienteEnCobro = null;
    $('ventaModalTitulo').textContent = 'Registrar Venta';
    $('ventaEsPendiente').checked = false;
    $('ventaNombreCliente').value = '';
    $('ventaPendienteToggle').classList.remove('hidden');
    $('ventaPedidoPendienteInfo').classList.add('hidden');
    $('ventaPagoBox').classList.remove('hidden');
    $('ventaProductos').classList.remove('hidden');
    if (productoSeleccionado !== null) {
        const producto = data.filas.find((fila) => fila.id === Number(productoSeleccionado));
        if (producto && (depCart[producto.id] || 0) < producto.final) {
            depCart[producto.id] = (depCart[producto.id] || 0) + 1;
        }
    }
    limpiarFotoTransferencia();
    $('ventaAutorizadaPor').value = '';
    $('ventaRealizadaPor').value = '';
    $('ventaLineas').innerHTML = data.filas.map((f) => {
        const agotado = f.final <= 0;
        const cantidadInicial = Math.min(depCart[f.id] || 0, Math.max(f.final, 0));
        const foto = f.foto
            ? `<img src="${esc(f.foto)}" alt="" class="w-10 h-10 rounded-lg object-cover border border-slate-200 shrink-0">`
            : `<div class="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0"><i data-lucide="image" class="w-4 h-4 text-slate-400"></i></div>`;
        return `
        <div class="flex items-center gap-3 border border-slate-200 rounded-xl p-2.5 ${agotado ? 'opacity-50' : ''}">
            ${foto}
            <div class="flex-1 min-w-0">
                <p class="font-semibold text-slate-800 truncate">${esc(f.nombre)}</p>
                <p class="text-[11px] text-slate-500 font-mono">${n(f.precio_actual)} CUP · ${agotado ? 'Agotado' : 'disp. ' + n(f.final)}</p>
            </div>
            <div class="flex items-center gap-1">
                <button type="button" data-step="-1" data-id="${f.id}" ${agotado ? 'disabled' : ''} class="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-700"><i data-lucide="minus" class="w-4 h-4"></i></button>
                <input type="number" min="0" max="${Math.max(f.final, 0)}" value="${cantidadInicial}" inputmode="numeric" data-linea="${f.id}" data-precio="${f.precio_actual}" data-max="${Math.max(f.final, 0)}" ${agotado ? 'disabled' : ''}
                    class="w-14 text-center border border-slate-300 rounded-lg py-1.5 font-mono font-bold outline-none focus:ring-2 focus:ring-brand-500">
                <button type="button" data-step="1" data-id="${f.id}" ${agotado ? 'disabled' : ''} class="w-8 h-8 rounded-lg bg-brand-50 hover:bg-brand-100 flex items-center justify-center text-brand-700"><i data-lucide="plus" class="w-4 h-4"></i></button>
            </div>
        </div>`;
    }).join('');
    elegirPago(pagoActual);
    actualizarModoVentaPendiente();
    totalVenta();
    abrirModal('modalVenta');
}

function inputLinea(id) {
    return document.querySelector(`#ventaLineas input[data-linea="${id}"]`);
}

function totalVenta() {
    let total = 0;
    const siguienteCarrito = {};
    document.querySelectorAll('#ventaLineas input[data-linea]').forEach((inp) => {
        const cantidad = Number(inp.value) || 0;
        const id = Number(inp.dataset.linea);
        total += cantidad * Number(inp.dataset.precio);
        if (cantidad > 0) siguienteCarrito[id] = cantidad;
    });
    depCart = siguienteCarrito;
    $('ventaTotal').textContent = money(total);
    if (ES_DEPENDIENTA) {
        renderDependienta(filasVisibles());
        updateDepCartUI();
    }
    return total;
}

$('ventaLineas').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-step]');
    if (!b) return;
    const inp = inputLinea(b.dataset.id);
    const max = Number(inp.dataset.max);
    const nuevo = (Number(inp.value) || 0) + Number(b.dataset.step);
    inp.value = Math.min(Math.max(nuevo, 0), max);
    totalVenta();
    guardarBorradorVenta();
});

$('ventaLineas').addEventListener('input', (ev) => {
    const inp = ev.target.closest('input[data-linea]');
    if (!inp) return;
    const max = Number(inp.dataset.max);
    let v = Math.floor(Number(inp.value) || 0);
    if (v < 0) v = 0;
    if (v > max) { v = max; notify(`Solo hay ${max} disponibles.`, 'info'); }
    if (inp.value !== '') inp.value = v;
    totalVenta();
    guardarBorradorVenta();
});

function elegirPago(forma) {
    pagoActual = forma;
    const on = 'border-brand-600 bg-brand-50 text-brand-800';
    const off = 'border-slate-200 text-slate-600 hover:bg-slate-50';
    const pendiente = $('ventaEsPendiente').checked && !pedidoPendienteEnCobro;
    $('pagoEfectivo').className = `border-2 rounded-xl px-3 py-3 flex items-center justify-center gap-2 font-semibold transition ${forma === 'efectivo' ? on : off}`;
    $('pagoTransferencia').className = `border-2 rounded-xl px-3 py-3 flex items-center justify-center gap-2 font-semibold transition ${forma === 'transferencia' ? on : off}`;
    $('ventaDatosTransferencia').classList.toggle('hidden', forma !== 'transferencia' || pendiente);
    $('ventaAutorizadaPor').required = forma === 'transferencia' && !pendiente;
    $('ventaRealizadaPor').required = forma === 'transferencia' && !pendiente;
    $('ventaFotoBox').classList.toggle('hidden', forma !== 'transferencia' || pendiente);
    if (!pedidoPendienteEnCobro) {
        $('ventaPagoBox').classList.toggle('hidden', pendiente);
        $('ventaGuardar').textContent = pendiente ? 'Guardar pendiente' : 'Cobrar';
        $('ventaTotalLabel').textContent = pendiente ? 'Total del pedido' : 'Total a cobrar';
    }
    guardarBorradorVenta(Boolean(fotoTransferenciaBlob || procesandoFotoTransferencia));
    if (ES_DEPENDIENTA) updateDepCartUI();
}

function actualizarModoVentaPendiente() {
    const pendiente = $('ventaEsPendiente').checked && !pedidoPendienteEnCobro;
    $('ventaClienteBox').classList.toggle('hidden', !pendiente);
    $('ventaNombreCliente').required = pendiente;
    $('ventaPagoBox').classList.toggle('hidden', pendiente);
    $('ventaAutorizadaPor').required = !pendiente && pagoActual === 'transferencia';
    $('ventaRealizadaPor').required = !pendiente && pagoActual === 'transferencia';
    $('ventaDatosTransferencia').classList.toggle('hidden', pendiente || pagoActual !== 'transferencia');
    $('ventaFotoBox').classList.toggle('hidden', pendiente || pagoActual !== 'transferencia');
    $('ventaGuardar').textContent = pendiente ? 'Guardar pendiente' : 'Cobrar';
    $('ventaTotalLabel').textContent = pendiente ? 'Total del pedido' : 'Total a cobrar';
}

$('ventaEsPendiente').addEventListener('change', () => {
    actualizarModoVentaPendiente();
    guardarBorradorVenta();
});
$('ventaNombreCliente').addEventListener('input', () => guardarBorradorVenta());

['ventaAutorizadaPor', 'ventaRealizadaPor'].forEach((id) => {
    $(id).addEventListener('input', () => guardarBorradorVenta());
});

function seleccionarFotoTransferencia() {
    if (procesandoFotoTransferencia) return;
    guardarBorradorVenta(true);
    $('ventaFoto').click();
}

$('ventaFoto').addEventListener('change', () => {
    const archivo = $('ventaFoto').files[0];
    if (!archivo) {
        notify('La cámara no devolvió una foto. Tómala antes y selecciónala desde Galería.', 'error');
        return;
    }
    prepararFotoTransferencia(archivo);
});

async function decodificarImagen(archivo) {
    if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(archivo, { resizeWidth: 1280, resizeQuality: 'high' });
        return {
            imagen: bitmap,
            ancho: bitmap.width,
            alto: bitmap.height,
            liberar: () => bitmap.close()
        };
    }

    const url = URL.createObjectURL(archivo);
    const imagen = new Image();
    try {
        await new Promise((resolve, reject) => {
            imagen.onload = resolve;
            imagen.onerror = () => reject(new Error('El navegador no pudo leer la imagen.'));
            imagen.src = url;
        });
        return {
            imagen,
            ancho: imagen.naturalWidth,
            alto: imagen.naturalHeight,
            liberar: () => {
                imagen.src = '';
                URL.revokeObjectURL(url);
            }
        };
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
}

async function comprimirFotoTransferencia(archivo) {
    if (!archivo) {
        throw new Error('Selecciona una foto válida.');
    }

    const decodificada = await decodificarImagen(archivo);
    const escala = Math.min(1, 1280 / Math.max(decodificada.ancho, decodificada.alto));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(decodificada.ancho * escala));
    canvas.height = Math.max(1, Math.round(decodificada.alto * escala));

    try {
        const contexto = canvas.getContext('2d');
        if (!contexto) throw new Error('El navegador no puede procesar la foto.');
        contexto.drawImage(decodificada.imagen, 0, 0, canvas.width, canvas.height);
        const comprimida = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
        if (!comprimida) throw new Error('No se pudo comprimir la foto.');
        return comprimida;
    } finally {
        decodificada.liberar();
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function prepararFotoTransferencia(archivo) {
    const token = ++fotoTransferenciaToken;
    const preview = $('ventaFotoPrev');
    if (!archivo) {
        limpiarFotoTransferencia();
        return;
    }

    procesandoFotoTransferencia = true;
    fotoTransferenciaBlob = null;
    $('ventaFoto').disabled = true;
    $('ventaFotoBtnTexto').textContent = 'Procesando...';
    preview.classList.add('hidden');
    if (fotoTransferenciaUrl) URL.revokeObjectURL(fotoTransferenciaUrl);
    fotoTransferenciaUrl = null;

    try {
        const comprimida = await comprimirFotoTransferencia(archivo);
        if (token !== fotoTransferenciaToken) return;
        fotoTransferenciaBlob = comprimida;
        fotoTransferenciaUrl = URL.createObjectURL(comprimida);
        preview.src = fotoTransferenciaUrl;
        preview.classList.remove('hidden');
        $('ventaFotoBtnTexto').textContent = 'Cambiar foto';
        guardarBorradorVenta(true);
        notify('Foto lista para adjuntar a la venta.', 'info');
    } catch (error) {
        if (token === fotoTransferenciaToken) {
            $('ventaFoto').value = '';
            notify(error.message || 'No se pudo procesar la foto. Intenta tomarla de nuevo.', 'error');
        }
    } finally {
        if (token === fotoTransferenciaToken) {
            procesandoFotoTransferencia = false;
            $('ventaFoto').disabled = false;
            if (!fotoTransferenciaBlob) $('ventaFotoBtnTexto').textContent = 'Seleccionar foto';
        }
    }
}

$('formVenta').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (procesandoFotoTransferencia) {
        notify('Espera a que termine el procesamiento de la foto.', 'info');
        return;
    }
    if (pedidoPendienteEnCobro) {
        if (pagoActual === 'transferencia' && !fotoTransferenciaBlob) {
            if (!confirm('No has tomado la foto de la transferencia. ¿Registrar el pago sin foto?')) return;
        }
        const fd = new FormData();
        fd.append('forma_pago', pagoActual);
        fd.append('fecha', data.fecha);
        if (pagoActual === 'transferencia' && fotoTransferenciaBlob) {
            fd.append('foto', fotoTransferenciaBlob, 'transferencia.jpg');
        }
        if (pagoActual === 'transferencia') {
            fd.append('transferencia_autorizada_por', $('ventaAutorizadaPor').value);
            fd.append('transferencia_realizada_por', $('ventaRealizadaPor').value);
        }
        const url = URLS.pagarPedidoPendiente.replace('/0/', `/${pedidoPendienteEnCobro}/`);
        const ok = await enviarFormulario(url, fd, $('ventaGuardar'));
        if (ok) {
            depCart = {};
            pagoActual = 'efectivo';
            cerrarModal('modalVenta');
            if (drawerAbierto()) cerrarDrawer();
            if (ES_DEPENDIENTA) renderDependienta(filasVisibles());
        }
        return;
    }

    const lineas = [];
    document.querySelectorAll('#ventaLineas input[data-linea]').forEach((inp) => {
        const cantidad = Number(inp.value) || 0;
        if (cantidad > 0) lineas.push({ producto: Number(inp.dataset.linea), cantidad });
    });
    if (!lineas.length) { notify('Agrega al menos un producto a la venta.', 'error'); return; }

    const esPendiente = $('ventaEsPendiente').checked;
    if (esPendiente && !$('ventaNombreCliente').value.trim()) {
        notify('Escribe el nombre de la persona que se lleva el pedido.', 'error');
        $('ventaNombreCliente').focus();
        return;
    }
    if (!esPendiente && pagoActual === 'transferencia' && !fotoTransferenciaBlob) {
        if (!confirm('No has tomado la foto de la transferencia. ¿Registrar la venta sin foto?')) return;
    }
    if (!esPendiente) guardarBorradorVenta(pagoActual === 'transferencia' && !fotoTransferenciaBlob);
    const fd = new FormData();
    fd.append('lineas', JSON.stringify(lineas));
    fd.append('fecha', data.fecha);
    if (esPendiente) {
        fd.append('pendiente', '1');
        fd.append('nombre_cliente', $('ventaNombreCliente').value.trim());
    } else {
        fd.append('forma_pago', pagoActual);
    }
    if (!esPendiente && pagoActual === 'transferencia' && fotoTransferenciaBlob) {
        fd.append('foto', fotoTransferenciaBlob, 'transferencia.jpg');
    }
    if (!esPendiente && pagoActual === 'transferencia') {
        fd.append('transferencia_autorizada_por', $('ventaAutorizadaPor').value);
        fd.append('transferencia_realizada_por', $('ventaRealizadaPor').value);
    }
    const ok = await enviarFormulario(URLS.venta, fd, $('ventaGuardar'));
    if (ok) {
        depCart = {};
        pagoActual = 'efectivo';
        cerrarModal('modalVenta');
        renderDependienta(filasVisibles());
    }
});

/* ---- nuevo producto (económico) ---- */
function abrirProducto() {
    if (!ES_ECONOMICO) return;
    $('formProducto').reset();
    $('prodUnidad').value = 'Unidad';
    abrirModal('modalProducto');
    setTimeout(() => $('prodNombre').focus(), 50);
}

if ($('formProducto')) {
    $('formProducto').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData();
        fd.append('nombre', $('prodNombre').value);
        fd.append('unidad', $('prodUnidad').value);
        fd.append('precio', $('prodPrecio').value);
        if ($('prodFoto').files[0]) fd.append('foto', $('prodFoto').files[0]);
        const ok = await enviarFormulario(URLS.nuevoProducto, fd, ev.submitter || $('formProducto').querySelector('button[type=submit]'));
        if (ok) cerrarModal('modalProducto');
    });
}

/* ----------------------------------------------------------- panel lateral */
function abrirDrawer({ titulo, subtitulo, icono, html, acciones = '' }) {
    $('drawerTitulo').textContent = titulo;
    $('drawerSubtitulo').textContent = subtitulo || '';
    setIcono('drawerIcono', icono, 'w-5 h-5 text-brand-300');
    $('drawerContent').innerHTML = html;
    $('drawerAcciones').innerHTML = acciones;
    const overlay = $('detailDrawerOverlay');
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => {
        overlay.classList.remove('opacity-0');
        $('detailDrawer').classList.remove('translate-x-full');
    });
    lucide.createIcons();
}

function cerrarDrawer() {
    $('detailDrawer').classList.add('translate-x-full');
    $('detailDrawerOverlay').classList.add('opacity-0');
    fichaAbierta = null;
    setTimeout(() => {
        if ($('detailDrawer').classList.contains('translate-x-full')) $('detailDrawerOverlay').classList.add('hidden');
    }, 300);
}

function drawerAbierto() {
    return !$('detailDrawer').classList.contains('translate-x-full');
}

function verFicha(id) {
    const f = data.filas.find((x) => x.id === id);
    if (!f) return;
    fichaAbierta = id;

    const estado = f.final <= 0
        ? `<span class="bg-red-100 text-red-800 font-bold text-xs px-3 py-1 rounded-full border border-red-200">Agotado</span>`
        : `<span class="bg-emerald-100 text-emerald-800 font-bold text-xs px-3 py-1 rounded-full border border-emerald-200">Disponible (${n(f.final)} ${esc(f.unidad.toLowerCase())})</span>`;
    const imagen = f.foto
        ? `<img src="${esc(f.foto)}" alt="${esc(f.nombre)}" onclick="abrirVisor('${esc(f.foto)}')" class="w-full h-56 object-cover cursor-zoom-in group-hover:scale-105 transition-transform duration-500">`
        : `<div class="w-full h-56 flex flex-col items-center justify-center text-slate-400 gap-2"><i data-lucide="image" class="w-10 h-10"></i><span class="text-xs font-medium">Sin foto</span></div>`;
    const fila = (t, v, cls = '') => `<div class="flex items-center justify-between px-4 py-2.5 ${cls}"><span class="text-slate-500">${t}</span><span class="font-mono font-bold text-slate-800">${v}</span></div>`;

    const html = `
        <div class="relative bg-slate-100 rounded-2xl overflow-hidden border border-slate-200 shadow-inner group">
            ${imagen}
            <div class="absolute top-3 left-3 bg-slate-900/80 text-white text-[10px] font-mono px-2.5 py-1 rounded-md font-semibold tracking-wider">${n(f.precio_actual)} CUP</div>
            <div class="absolute bottom-3 right-3">${estado}</div>
        </div>
        <div>
            <h4 class="text-lg font-extrabold text-slate-900 leading-tight">${esc(f.nombre)}</h4>
            <p class="text-xs text-slate-500 mt-0.5">Unidad de medida: ${esc(f.unidad)}</p>
        </div>
        <div class="grid grid-cols-2 gap-3">
            <div class="bg-slate-50 border border-slate-200 rounded-xl p-3">
                <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Precio unitario</p>
                <p class="text-lg font-extrabold text-slate-800 mt-0.5">${money(f.precio_actual)}</p>
            </div>
            <div class="bg-blue-50 border border-brand-200 rounded-xl p-3">
                <p class="text-[10px] font-bold text-brand-700 uppercase tracking-wider">Importe del día</p>
                <p class="text-lg font-extrabold text-brand-700 mt-0.5">${money(f.importe)}</p>
            </div>
        </div>
        <div class="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-200 text-xs">
            ${fila('Cantidad inicial', n(f.inicial))}
            ${fila('Entradas', n(f.entradas))}
            ${fila('Cantidad total', n(f.existencia), 'bg-blue-50/40')}
            ${fila('Gastos', n(f.gastos))}
            ${f.es_pan_base ? fila('Panes usados para preparar variantes', n(f.preparados)) : ''}
            ${fila('Pedidos pendientes entregados', n(f.pedidos_pendientes))}
            ${fila('Importe de pedidos pendientes', money(f.importe_pendiente))}
            ${fila('Ventas', n(f.ventas))}
            ${fila('Cantidad final', n(f.final), 'bg-blue-50/40')}
        </div>`;

    let acciones = '';
    if (ES_ECONOMICO) {
        acciones = `
            <button onclick="cambiarFoto(${f.id})" class="px-3 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-lg font-semibold transition flex items-center gap-1.5">
                <i data-lucide="camera" class="w-3.5 h-3.5 text-brand-600"></i><span>${f.foto ? 'Cambiar foto' : 'Subir foto'}</span>
            </button>
            ${f.foto ? `<button onclick="quitarFoto(${f.id})" class="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg font-semibold transition flex items-center gap-1.5 border border-red-200">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i><span>Quitar</span></button>` : ''}`;
    }
    abrirDrawer({ titulo: 'Ficha del Producto', subtitulo: `IPV del ${data.fecha}`, icono: 'package', html, acciones });
}

function cambiarFoto(id) {
    fotoObjetivo = id;
    $('fotoProductoInput').value = '';
    $('fotoProductoInput').click();
}

async function quitarFoto(id) {
    if (!confirm('¿Quitar la foto de este producto?')) return;
    await guardarProducto(id, 'quitar_foto', '1');
}

if ($('fotoProductoInput')) {
    $('fotoProductoInput').addEventListener('change', async () => {
        const archivo = $('fotoProductoInput').files[0];
        if (!archivo || !fotoObjetivo) return;
        const fd = new FormData();
        fd.append('foto', archivo);
        const id = fotoObjetivo;
        try {
            const r = await api(URLS.editarProducto.replace('/0/', `/${id}/`), { method: 'POST', body: fd });
            notify(r.mensaje);
        } catch (e) {
            notify(e.message, 'error');
        }
        await refrescar(true);
        if (fichaAbierta === id) verFicha(id);
    });
}

/* ---- visor de imagen ---- */
function abrirVisor(url) {
    $('visorImg').src = url;
    $('visorImagen').classList.remove('hidden');
    $('visorImagen').classList.add('flex');
}

function cerrarVisor() {
    $('visorImagen').classList.add('hidden');
    $('visorImagen').classList.remove('flex');
}

/* ---- movimientos del día ---- */
async function abrirMovimientos() {
    try {
        const r = await api(`${URLS.movimientos}?fecha=${data.fecha}`);
        pintarMovimientos(r.movimientos);
    } catch (e) {
        notify(e.message, 'error');
    }
}

function botonEliminar(tipo, id, puede) {
    if (!puede) return '';
    return `<button onclick="eliminarMovimiento('${tipo}', ${id})" title="Eliminar" class="text-slate-400 hover:text-red-600 p-1 rounded transition"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>`;
}

function pintarMovimientos(m) {
    const puede = m.puede_eliminar;
    const simple = (lista, tipo, vacio) => lista.length ? lista.map((x) => `
        <div class="flex items-center justify-between gap-2 px-4 py-2.5">
            <div class="min-w-0">
                <p class="font-semibold text-slate-800 truncate">${n(x.cantidad)} x ${esc(x.producto)}</p>
                <p class="text-[11px] text-slate-400">${esc(x.hora)} · ${esc(x.usuario)}${x.nota ? ' · ' + esc(x.nota) : ''}${tipo === 'gasto' ? ` · Tipo: ${esc(x.categoria_texto || 'Cuenta casa')} · Autoriza: ${esc(x.autorizado_por)} · ${n(x.cantidad)} ${esc(x.unidad)}; estimado a precio actual: ${money(x.importe)}` : ''}${tipo === 'entrada' && x.cantidad_pan_consumido ? ` · Preparación: consume ${n(x.cantidad_pan_consumido)} Pan` : ''}</p>
            </div>
            ${botonEliminar(tipo, x.id, puede)}
        </div>`).join('') : `<p class="px-4 py-3 text-slate-400">${vacio}</p>`;

    const cobros = m.cobros.length ? m.cobros.map((c) => `
        <div class="px-4 py-3 space-y-2">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <span class="${c.forma_pago === 'efectivo' ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : 'bg-blue-50 text-brand-800 border-brand-200'} font-bold text-[10px] px-2.5 py-0.5 rounded-full border">${esc(c.forma_pago_texto)}</span>
                    <span class="text-[11px] text-slate-400">${esc(c.hora)} · ${esc(c.usuario)}</span>
                </div>
                <div class="flex items-center gap-1">
                    <span class="font-mono font-extrabold text-brand-700">${money(c.total)}</span>
                    ${botonEliminar('cobro', c.id, puede)}
                </div>
            </div>
            <div class="flex items-start justify-between gap-3">
                <ul class="text-slate-600 space-y-0.5 flex-1">
                    ${c.lineas.map((l) => `<li>${n(l.cantidad)} x ${esc(l.producto)} <span class="text-slate-400 font-mono">(${n(l.precio)})</span></li>`).join('')}
                </ul>
                ${c.foto ? `<button onclick="abrirVisor('${esc(c.foto)}')" title="Ver foto de la transferencia"><img src="${esc(c.foto)}" alt="Transferencia" class="w-16 h-16 object-cover rounded-lg border border-slate-200"></button>` : ''}
            </div>
            ${c.pedido_pendiente ? `<p class="text-[11px] text-amber-700">Pago de pedido pendiente de ${esc(c.pedido_pendiente)}</p>` : ''}
            ${c.forma_pago === 'transferencia' ? `<p class="text-[11px] text-slate-500">Autorizó: ${esc(c.transferencia_autorizada_por || 'No registrado')} · Realizó: ${esc(c.transferencia_realizada_por || 'No registrado')}</p>` : ''}
        </div>`).join('') : `<p class="px-4 py-3 text-slate-400">Sin ventas registradas.</p>`;

    const seccion = (titulo, icono, color, cuerpo) => `
        <div>
            <h4 class="text-xs font-bold ${color} uppercase tracking-wider mb-2 flex items-center gap-1.5"><i data-lucide="${icono}" class="w-4 h-4"></i>${titulo}</h4>
            <div class="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-200 text-xs">${cuerpo}</div>
        </div>`;

    abrirDrawer({
        titulo: 'Movimientos del Día',
        subtitulo: `Registros del ${m.fecha}`,
        icono: 'list',
        html: seccion('Ventas', 'shopping-cart', 'text-emerald-700', cobros)
            + seccion('Entradas', 'package-plus', 'text-brand-700', simple(m.entradas, 'entrada', 'Sin entradas registradas.'))
            + seccion('Gastos', 'package-minus', 'text-amber-700', simple(m.gastos, 'gasto', 'Sin gastos registrados.')),
    });
}

/* ---- reportes del usuario económico ---- */
let periodoReporte = 'day';
let solicitudReporte = 0;

function abrirReportes() {
    if (!PUEDE_VER_REPORTES) return;
    const desde = new Date(`${HOY}T00:00:00`);
    desde.setDate(desde.getDate() - 29);
    $('reportDesde').value = fechaReporteISO(desde);
    $('reportHasta').value = HOY;
    switchRibbonTab('reportes');
    seleccionarPeriodoReporte('day');
}

function cerrarReportes() {
    switchRibbonTab('inicio');
}

function fechaReporteISO(fecha) {
    const pad = (valor) => String(valor).padStart(2, '0');
    return `${fecha.getFullYear()}-${pad(fecha.getMonth() + 1)}-${pad(fecha.getDate())}`;
}

function rangoPeriodoReporte(periodo) {
    const ancla = new Date(`${HOY}T00:00:00`);
    const desde = new Date(ancla);
    if (periodo === 'week') {
        desde.setDate(desde.getDate() - (desde.getDay() + 6) % 7);
    } else if (periodo === 'month') {
        desde.setDate(1);
    } else if (periodo === 'year') {
        desde.setMonth(0, 1);
    } else if (periodo === 'range') {
        return { desde: $('reportDesde').value, hasta: $('reportHasta').value };
    }
    return { desde: fechaReporteISO(desde), hasta: HOY };
}

function seleccionarPeriodoReporte(periodo) {
    periodoReporte = periodo;
    document.querySelectorAll('.report-period-tab').forEach((boton) => {
        const activo = boton.dataset.reportPeriod === periodo;
        boton.classList.toggle('active', activo);
        boton.setAttribute('aria-selected', String(activo));
    });
    $('reportRange').classList.toggle('hidden', periodo !== 'range');
    cargarDashboardReportes();
}

function formatearFechaReporte(fecha, mensual) {
    const partes = fecha.split('-');
    return mensual ? `${partes[1]}/${partes[0].slice(2)}` : `${partes[2]}/${partes[1]}`;
}

function atributosTooltipReporte(texto) {
    const ariaLabel = texto.replace(/\n/g, ', ');
    const textoSeguro = esc(texto).replace(/\n/g, '&#10;');
    return `tabindex="0" data-report-tooltip="${textoSeguro}" aria-label="${esc(ariaLabel)}"`;
}

function mostrarTooltipReporte(elemento, x, y) {
    const tooltip = $('reportTooltip');
    if (!tooltip || !elemento) return;
    tooltip.textContent = elemento.dataset.reportTooltip;
    tooltip.style.display = 'block';
    tooltip.setAttribute('aria-hidden', 'false');
    const left = Math.max(8, Math.min(x + 14, window.innerWidth - tooltip.offsetWidth - 8));
    const top = Math.max(8, Math.min(y + 14, window.innerHeight - tooltip.offsetHeight - 8));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
}

function ocultarTooltipReporte() {
    const tooltip = $('reportTooltip');
    if (tooltip) {
        tooltip.style.display = 'none';
        tooltip.setAttribute('aria-hidden', 'true');
    }
}

function iniciarTooltipsReportes() {
    const panel = $('reportesVista');
    if (!panel) return;
    let elementoActivo = null;
    let timerToque = null;
    const obtenerMarca = (objetivo) => objetivo.closest('[data-report-tooltip]');
    const programarCierreToque = () => {
        clearTimeout(timerToque);
        timerToque = setTimeout(ocultarTooltipReporte, 3500);
    };

    panel.addEventListener('pointerover', (ev) => {
        const marca = obtenerMarca(ev.target);
        const anterior = ev.relatedTarget instanceof Element
            ? obtenerMarca(ev.relatedTarget) : null;
        if (!marca || marca === anterior) return;
        elementoActivo = marca;
        mostrarTooltipReporte(marca, ev.clientX, ev.clientY);
        if (ev.pointerType === 'touch') programarCierreToque();
    });
    panel.addEventListener('pointermove', (ev) => {
        if (elementoActivo && elementoActivo === obtenerMarca(ev.target)) {
            mostrarTooltipReporte(elementoActivo, ev.clientX, ev.clientY);
        }
    });
    panel.addEventListener('pointerout', (ev) => {
        const marca = obtenerMarca(ev.target);
        const siguiente = ev.relatedTarget instanceof Element ? obtenerMarca(ev.relatedTarget) : null;
        if (marca && marca !== siguiente) {
            elementoActivo = null;
            ocultarTooltipReporte();
        }
    });
    panel.addEventListener('touchstart', (ev) => {
        const marca = obtenerMarca(ev.target);
        if (!marca) return;
        elementoActivo = marca;
        mostrarTooltipReporte(marca, ev.touches[0].clientX, ev.touches[0].clientY);
        programarCierreToque();
    }, { passive: true });
    panel.addEventListener('focusin', (ev) => {
        const marca = obtenerMarca(ev.target);
        if (!marca) return;
        elementoActivo = marca;
        const rect = marca.getBoundingClientRect();
        mostrarTooltipReporte(marca, rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    panel.addEventListener('focusout', (ev) => {
        const marca = obtenerMarca(ev.target);
        const siguiente = ev.relatedTarget instanceof Element ? obtenerMarca(ev.relatedTarget) : null;
        if (marca && marca !== siguiente) {
            elementoActivo = null;
            ocultarTooltipReporte();
        }
    });
}

function graficoVentasReporte(filas, desde, hasta) {
    const intervalo = Math.floor((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000) + 1;
    const mensual = intervalo > 45;
    const periodos = new Map();
    if (mensual) {
        const cursor = new Date(`${desde.slice(0, 7)}-01T00:00:00`);
        const fin = new Date(`${hasta.slice(0, 7)}-01T00:00:00`);
        while (cursor <= fin) {
            const clave = fechaReporteISO(cursor).slice(0, 7);
            periodos.set(clave, { fecha: clave, efectivo: 0, transferencia: 0, total: 0, unidades: 0 });
            cursor.setMonth(cursor.getMonth() + 1);
        }
    } else {
        const cursor = new Date(`${desde}T00:00:00`);
        const fin = new Date(`${hasta}T00:00:00`);
        while (cursor <= fin) {
            const clave = fechaReporteISO(cursor);
            periodos.set(clave, { fecha: clave, efectivo: 0, transferencia: 0, total: 0, unidades: 0 });
            cursor.setDate(cursor.getDate() + 1);
        }
    }
    filas.forEach((fila) => {
        const clave = mensual ? fila.fecha.slice(0, 7) : fila.fecha;
        const periodo = periodos.get(clave);
        if (!periodo) return;
        if (fila.forma_pago === 'efectivo') periodo.efectivo += fila.importe;
        else periodo.transferencia += fila.importe;
        periodo.total += fila.importe;
        periodo.unidades += fila.unidades;
    });

    const datos = [...periodos.values()];
    const maxVentas = Math.max(...datos.map((p) => p.total), 0);
    const maxUnidades = Math.max(...datos.map((p) => p.unidades), 0);
    const escala = (maximo) => {
        if (!maximo) return 1;
        const bruto = maximo / 4;
        const potencia = 10 ** Math.floor(Math.log10(bruto));
        const normalizado = bruto / potencia;
        const factor = normalizado <= 1 ? 1 : normalizado <= 2 ? 2 : normalizado <= 5 ? 5 : 10;
        return factor * potencia;
    };
    const pasoVentas = escala(maxVentas);
    const pasoUnidades = escala(maxUnidades);
    const topeVentas = Math.max(pasoVentas, Math.ceil(maxVentas / pasoVentas) * pasoVentas);
    const topeUnidades = Math.max(pasoUnidades, Math.ceil(maxUnidades / pasoUnidades) * pasoUnidades);
    const ancho = 640;
    const alto = 250;
    const izquierda = 54;
    const derecha = 42;
    const arriba = 14;
    const abajo = 38;
    const anchoGrafico = ancho - izquierda - derecha;
    const altoGrafico = alto - arriba - abajo;
    const yVentas = (valor) => arriba + altoGrafico * (1 - valor / topeVentas);
    const yUnidades = (valor) => arriba + altoGrafico * (1 - valor / topeUnidades);
    const valorEjeVentas = (valor) => valor >= 1000000
        ? `${(valor / 1000000).toFixed(1)}M`
        : valor >= 1000 ? `${(valor / 1000).toFixed(1)}k` : n(valor);
    const marcas = [];
    for (let i = 0; i <= 4; i += 1) {
        const valorVenta = topeVentas * i / 4;
        const valorUnidades = topeUnidades * i / 4;
        const y = yVentas(valorVenta);
        marcas.push(`<line x1="${izquierda}" x2="${ancho - derecha}" y1="${y}" y2="${y}" stroke="#e5e7eb"/>`);
        marcas.push(`<text x="${izquierda - 7}" y="${y + 4}" fill="#6b7280" font-size="12" text-anchor="end">${valorEjeVentas(valorVenta)}</text>`);
        marcas.push(`<text x="${ancho - derecha + 7}" y="${y + 4}" fill="#6b7280" font-size="12">${n(valorUnidades)}</text>`);
    }
    const pasoEtiqueta = Math.max(1, Math.ceil(datos.length / 9));
    const barras = [];
    const puntos = [];
    const pasoX = datos.length ? anchoGrafico / datos.length : anchoGrafico;
    const anchoBarra = Math.min(28, pasoX * 0.6);
    datos.forEach((p, i) => {
        const centro = izquierda + pasoX * (i + 0.5);
        const y = yVentas(p.total);
        const h = Math.max(0, arriba + altoGrafico - y);
        const descripcion = `${formatearFechaReporte(p.fecha, mensual)}\nVentas: ${money(p.total)}\nUnidades: ${n(p.unidades)}\nEfectivo: ${money(p.efectivo)}\nTransferencia: ${money(p.transferencia)}`;
        barras.push(`<rect class="report-chart-mark" x="${centro - anchoBarra / 2}" y="${y}" width="${anchoBarra}" height="${h}" rx="3" fill="#2563eb" ${atributosTooltipReporte(descripcion)}/>`); 
        puntos.push(`${centro},${yUnidades(p.unidades)}`);
        if (i % pasoEtiqueta === 0 || i === datos.length - 1) {
            barras.push(`<text x="${centro}" y="${alto - 9}" fill="#6b7280" font-size="12" text-anchor="middle">${formatearFechaReporte(p.fecha, mensual)}</text>`);
        }
    });
    const linea = datos.length > 1
        ? `<polyline points="${puntos.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`
        : '';
    const circulos = datos.map((p, i) => {
        const centro = izquierda + pasoX * (i + 0.5);
        const descripcion = `${formatearFechaReporte(p.fecha, mensual)}\nUnidades vendidas: ${n(p.unidades)}\nVentas: ${money(p.total)}`;
        return `<circle class="report-chart-mark" cx="${centro}" cy="${yUnidades(p.unidades)}" r="4" fill="#38bdf8" stroke="#fff" stroke-width="1.5" ${atributosTooltipReporte(descripcion)}/>`;
    }).join('');
    const svg = `<svg class="report-chart-svg" viewBox="0 0 ${ancho} ${alto}" preserveAspectRatio="none" role="img" aria-label="Ventas y unidades por fecha">
        ${marcas.join('')}
        <text x="12" y="${arriba + altoGrafico / 2}" fill="#6b7280" font-size="11" text-anchor="middle" transform="rotate(-90 12 ${arriba + altoGrafico / 2})">CUP</text>
        <text x="${ancho - 5}" y="${arriba + altoGrafico / 2}" fill="#6b7280" font-size="11" text-anchor="middle" transform="rotate(-90 ${ancho - 5} ${arriba + altoGrafico / 2})">Unidades</text>
        ${barras.join('')}${linea}${circulos}
    </svg>`;
    return `${svg}<div class="report-legend">
        <span><i style="background:#2563eb"></i>Ventas (CUP)</span>
        <span><i style="background:#38bdf8"></i>Unidades</span>
    </div>`;
}

function graficoPagosReporte(filas, efectivo, transferencia) {
    const total = efectivo + transferencia;
    const porcentajeEfectivo = total ? efectivo / total * 100 : 0;
    const porcentajeTransferencia = total ? transferencia / total * 100 : 0;
    const unidadesEfectivo = filas.filter((f) => f.forma_pago === 'efectivo').reduce((suma, f) => suma + f.unidades, 0);
    const unidadesTransferencia = filas.filter((f) => f.forma_pago === 'transferencia').reduce((suma, f) => suma + f.unidades, 0);
    const radio = 62;
    const circunferencia = 2 * Math.PI * radio;
    const dashEfectivo = total ? efectivo / total * circunferencia : 0;
    const dashTransferencia = total ? transferencia / total * circunferencia : 0;
    const ariaLabel = `Efectivo ${money(efectivo)}; transferencia ${money(transferencia)}`;
    const donut = `<svg class="report-chart-svg" viewBox="0 0 180 180" role="img" aria-label="${esc(ariaLabel)}">
        <circle cx="90" cy="90" r="${radio}" fill="none" stroke="#eef0f3" stroke-width="24"/>
        ${efectivo ? `<circle class="report-chart-mark" cx="90" cy="90" r="${radio}" fill="none" stroke="#2563eb" stroke-width="24" stroke-dasharray="${dashEfectivo} ${circunferencia - dashEfectivo}" transform="rotate(-90 90 90)" ${atributosTooltipReporte(`Efectivo\n${money(efectivo)} · ${n(porcentajeEfectivo)}%\n${n(unidadesEfectivo)} unidades`)}/>` : ''}
        ${transferencia ? `<circle class="report-chart-mark" cx="90" cy="90" r="${radio}" fill="none" stroke="#38bdf8" stroke-width="24" stroke-dasharray="${dashTransferencia} ${circunferencia - dashTransferencia}" stroke-dashoffset="${-dashEfectivo}" transform="rotate(-90 90 90)" ${atributosTooltipReporte(`Transferencia\n${money(transferencia)} · ${n(porcentajeTransferencia)}%\n${n(unidadesTransferencia)} unidades`)}/>` : ''}
        <text x="90" y="87" fill="#111827" font-size="19" font-weight="700" text-anchor="middle">${esc(n(total))}</text>
        <text x="90" y="106" fill="#6b7280" font-size="12" text-anchor="middle">CUP</text>
    </svg>`;
    return `<div class="report-donut-wrap">${donut}</div>
    <div class="report-legend">
        <span><i style="background:#2563eb"></i>Efectivo ${n(porcentajeEfectivo)}%</span>
        <span><i style="background:#38bdf8"></i>Transferencia ${n(porcentajeTransferencia)}%</span>
    </div>`;
}

function graficoProductosReporte(productos) {
    const primeros = [...productos].sort((a, b) => b.unidades - a.unidades).slice(0, 5);
    if (!primeros.length) return '<p class="text-slate-500 text-sm py-4 text-center">No hay ventas de productos en este período.</p>';
    const maximo = Math.max(...primeros.map((p) => p.unidades), 0);
    const colores = ['#2563eb', '#38bdf8', '#1e3a8a', '#60a5fa', '#0ea5e9'];
    return primeros.map((p, i) => {
        const ancho = maximo ? p.unidades / maximo * 100 : 0;
        const ayuda = `${p.producto}\n${n(p.unidades)} unidades\nVentas: ${money(p.importe)}`;
        return `<div class="report-product-row" ${atributosTooltipReporte(ayuda)}>
            <div class="report-product-label"><span>${esc(p.producto)}</span><strong>${n(p.unidades)}</strong></div>
            <div class="report-product-bar"><i style="width:${ancho}%;background:${colores[i % colores.length]}"></i></div>
        </div>`;
    }).join('');
}

function tablaProductosReporte(productos) {
    if (!productos.length) return '<p class="text-slate-500 text-sm py-4 text-center">No hay ventas en este período.</p>';
    const filas = [...productos].sort((a, b) => b.importe - a.importe).map((p) => {
        const ayuda = `${p.producto}\n${n(p.unidades)} unidades\nVentas: ${money(p.importe)}`;
        return `<tr ${atributosTooltipReporte(ayuda)}><td>${esc(p.producto)}</td><td class="text-right">${n(p.unidades)}</td><td class="text-right"><strong>${money(p.importe)}</strong></td></tr>`;
    }).join('');
    return `<div class="report-table-scroll"><table class="report-table">
        <thead><tr><th>Producto</th><th class="text-right">Unid.</th><th class="text-right">Ventas</th></tr></thead>
        <tbody>${filas}</tbody>
    </table></div>`;
}

function tablaVentasReporte(cobros) {
    const ventas = [...cobros].reverse().slice(0, 14);
    if (!ventas.length) return '<p class="text-slate-500 text-sm py-4 text-center">No hay ventas en este período.</p>';
    const filas = ventas.map((c) => {
        const detalle = c.lineas.slice(0, 2).map((l) => `${n(l.cantidad)} × ${esc(l.producto)}`).join('<br>');
        const pedidoPendiente = c.pedido_pendiente
            ? `<br><small>Pedido pendiente de: ${esc(c.pedido_pendiente)}</small>`
            : '';
        const datosTransferencia = c.forma_pago === 'transferencia'
            ? `<br><small>Autorizó: ${esc(c.transferencia_autorizada_por || 'No registrado')} · Realizó: ${esc(c.transferencia_realizada_por || 'No registrado')}</small>`
            : '';
        const descripcion = `${c.fecha} ${c.hora}\n${c.forma_pago}: ${money(c.total)}\n${c.pedido_pendiente ? `Pedido pendiente de: ${c.pedido_pendiente}\n` : ''}${c.forma_pago === 'transferencia' ? `Autorizó: ${c.transferencia_autorizada_por || 'No registrado'}\nRealizó: ${c.transferencia_realizada_por || 'No registrado'}\n` : ''}${c.lineas.map((l) => `${n(l.cantidad)} × ${l.producto} · ${money(l.importe)}`).join('\n')}`;
        return `<tr ${atributosTooltipReporte(descripcion)}><td>${esc(c.hora)}<br><small>${esc(c.fecha)}</small></td>
            <td>${detalle}${c.lineas.length > 2 ? '<br>…' : ''}${pedidoPendiente}${datosTransferencia}</td>
            <td>${esc(c.forma_pago)}</td><td class="text-right"><strong>${money(c.total)}</strong></td></tr>`;
    }).join('');
    return `<div class="report-table-scroll"><table class="report-table">
        <thead><tr><th>Hora</th><th>Detalle</th><th>Pago</th><th class="text-right">Monto</th></tr></thead>
        <tbody>${filas}</tbody>
    </table></div>`;
}

function tablaGastosReporte(gastos) {
    if (!gastos.length) return '<p class="text-slate-500 text-sm py-4 text-center">No hay gastos registrados en este período.</p>';
    const filas = [...gastos].reverse().map((g) => {
        const detalle = `${n(g.cantidad)} ${esc(g.unidad)} × ${esc(g.producto)}`;
        const categoria = g.categoria_texto || 'Cuenta casa';
        const ayuda = `${g.fecha} ${g.hora}\nTipo: ${categoria}\n${detalle}\nAutoriza: ${g.autorizado_por || '—'}${g.nota ? `\nMotivo: ${g.nota}` : ''}\nImporte estimado: ${money(g.importe)}`;
        return `<tr ${atributosTooltipReporte(ayuda)}>
            <td>${esc(g.fecha)}<br><small>${esc(g.hora)}</small></td>
            <td>${esc(categoria)}</td>
            <td>${detalle}</td>
            <td>${esc(g.autorizado_por || '—')}</td>
            <td>${esc(g.nota || '—')}</td>
            <td class="text-right"><strong>${money(g.importe)}</strong></td>
        </tr>`;
    }).join('');
    return `<div class="report-table-scroll"><table class="report-table">
        <thead><tr><th>Fecha / hora</th><th>Tipo</th><th>Producto</th><th>Autorizó</th><th>Motivo</th><th class="text-right">Importe estimado</th></tr></thead>
        <tbody>${filas}</tbody>
    </table></div>`;
}

function tablaEstadisticasGastos(gastosPorTipo) {
    const filas = gastosPorTipo.map((gasto) => `
        <tr>
            <td>${esc(gasto.tipo)}</td>
            <td class="text-right">${n(gasto.registros)}</td>
            <td class="text-right"><strong>${money(gasto.importe)}</strong></td>
        </tr>`).join('');
    return `<div class="report-table-scroll"><table class="report-table">
        <thead><tr><th>Tipo de gasto</th><th class="text-right">Registros</th><th class="text-right">Importe estimado</th></tr></thead>
        <tbody>${filas}</tbody>
    </table></div>`;
}

function renderComprobantesReporte(cobros) {
    const comprobantes = cobros.filter((c) => c.foto);
    if (!comprobantes.length) {
        return '<p class="text-slate-500 text-sm py-4 text-center">No hay comprobantes de transferencia con imagen en este período.</p>';
    }
    return comprobantes.map((c) => {
        const url = URLS.imprimirComprobante.replace('/0/', `/${c.id}/`);
        return `<article class="flex items-center gap-3 border border-slate-200 rounded-xl p-3">
            <img src="${esc(c.foto)}" alt="Comprobante del cobro ${c.id}" class="w-16 h-16 object-cover rounded-lg border border-slate-200">
            <div class="min-w-0 flex-1">
                <p class="font-semibold text-slate-800">Cobro #${n(c.id)} · ${money(c.total)}</p>
                <p class="text-xs text-slate-500">${esc(c.fecha)} · ${esc(c.hora)}</p>
                ${c.pedido_pendiente ? `<p class="text-xs text-amber-700">Pedido pendiente de: ${esc(c.pedido_pendiente)}</p>` : ''}
                ${c.forma_pago === 'transferencia' ? `<p class="text-xs text-slate-500">Autorizó: ${esc(c.transferencia_autorizada_por || 'No registrado')} · Realizó: ${esc(c.transferencia_realizada_por || 'No registrado')}</p>` : ''}
                <a href="${esc(url)}" target="_blank" rel="noopener" class="inline-flex mt-2 text-xs font-semibold text-brand-700 hover:underline">Abrir e imprimir</a>
            </div>
        </article>`;
    }).join('');
}

function renderDashboardReportes(recaudacion, productos, movimientos, desde, hasta) {
    const efectivo = recaudacion.filas.filter((f) => f.forma_pago === 'efectivo').reduce((total, f) => total + f.importe, 0);
    const transferencia = recaudacion.filas.filter((f) => f.forma_pago === 'transferencia').reduce((total, f) => total + f.importe, 0);
    const total = efectivo + transferencia;
    const unidades = recaudacion.filas.reduce((suma, f) => suma + f.unidades, 0);
    const gastos = movimientos.gastos.reduce((suma, g) => suma + g.importe, 0);
    $('reportKpis').innerHTML = [
        ['Ventas totales', money(total)],
        ['Gastos estimados', money(gastos)],
        ['Unidades vendidas', n(unidades)],
        ['Efectivo', money(efectivo)],
        ['Transferencia', money(transferencia)],
    ].map(([titulo, valor]) => `<div class="report-kpi"><small>${titulo}</small><strong>${valor}</strong></div>`).join('');
    $('reportSalesChart').innerHTML = graficoVentasReporte(recaudacion.filas, desde, hasta);
    $('reportPaymentChart').innerHTML = graficoPagosReporte(recaudacion.filas, efectivo, transferencia);
    $('reportTopProducts').innerHTML = graficoProductosReporte(productos.filas);
    $('reportProductTable').innerHTML = tablaProductosReporte(productos.filas);
    $('reportSalesTable').innerHTML = tablaVentasReporte(movimientos.cobros);
    $('reportExpenseStats').innerHTML = tablaEstadisticasGastos(movimientos.gastos_por_tipo || []);
    $('reportExpenses').innerHTML = tablaGastosReporte(movimientos.gastos);
    $('reportReceipts').innerHTML = renderComprobantesReporte(movimientos.cobros);

    const etiquetas = { day: 'Hoy', week: 'Semana', month: 'Mes', year: 'Año', range: 'Rango' };
    $('reportPeriodo').textContent = `${etiquetas[periodoReporte]} · ${desde} — ${hasta}`;
    $('reportError').classList.add('hidden');
    $('reportEmpty').classList.add('hidden');
    $('reportResultado').classList.remove('hidden');
}

async function cargarDashboardReportes() {
    const solicitud = ++solicitudReporte;
    const { desde, hasta } = rangoPeriodoReporte(periodoReporte);
    $('reportResultado').classList.add('hidden');
    $('reportError').classList.add('hidden');
    $('reportEmpty').classList.remove('hidden');
    $('reportEmpty').textContent = 'Cargando reporte...';

    if (!desde || !hasta || desde > hasta || hasta > HOY) {
        $('reportEmpty').classList.add('hidden');
        $('reportError').textContent = 'Selecciona un rango de fechas válido.';
        $('reportError').classList.remove('hidden');
        return;
    }

    const parametros = new URLSearchParams({ desde, hasta });
    try {
        const [recaudacion, productos, movimientos] = await Promise.all([
            api(`${URLS.reportes}?tipo=recaudacion&${parametros.toString()}`),
            api(`${URLS.reportes}?tipo=producto&${parametros.toString()}`),
            api(`${URLS.reportes}?tipo=movimientos&${parametros.toString()}`),
        ]);
        if (solicitud !== solicitudReporte) return;
        renderDashboardReportes(recaudacion, productos, movimientos, desde, hasta);
    } catch (e) {
        if (solicitud !== solicitudReporte) return;
        $('reportEmpty').classList.add('hidden');
        $('reportError').textContent = e.message;
        $('reportError').classList.remove('hidden');
    }
}

if ($('reportPeriodTabs')) {
    $('reportPeriodTabs').addEventListener('click', (ev) => {
        const boton = ev.target.closest('[data-report-period]');
        if (boton) seleccionarPeriodoReporte(boton.dataset.reportPeriod);
    });
    ['reportDesde', 'reportHasta'].forEach((id) => {
        $(id).addEventListener('change', () => {
            if (periodoReporte === 'range') cargarDashboardReportes();
        });
    });
}

let usuariosSistema = [];

function renderUsuarios() {
    $('usuariosTabla').innerHTML = usuariosSistema.length
        ? `<table class="w-full min-w-[680px] text-left text-xs">
            <thead><tr class="border-b border-slate-200 text-slate-500">
                <th class="p-3 font-semibold">Usuario</th><th class="p-3 font-semibold">Nombre / correo</th>
                <th class="p-3 font-semibold">Rol</th><th class="p-3 font-semibold">Estado</th><th class="p-3"></th>
            </tr></thead><tbody>${usuariosSistema.map((u) => `<tr class="border-b border-slate-100">
                <td class="p-3 font-semibold text-slate-800">${esc(u.username)}</td>
                <td class="p-3"><span>${esc(u.nombre || '—')}</span><br><span class="text-slate-500">${esc(u.email || '')}</span></td>
                <td class="p-3">${esc({ dependienta: 'Dependienta', economico: 'Económico', presidencia: 'Presidencia', secretaria: 'Secretaría', Administrador: 'Administrador' }[u.rol] || 'Sin rol')}</td>
                <td class="p-3"><span class="${u.activo ? 'text-emerald-700 bg-emerald-50' : 'text-slate-600 bg-slate-100'} px-2 py-1 rounded-full font-semibold">${u.activo ? 'Activo' : 'Inactivo'}</span></td>
                <td class="p-3 text-right">${u.protegido
                    ? '<span class="text-slate-400">Protegido</span>'
                    : `<button type="button" data-editar-usuario="${u.id}" class="text-brand-700 font-semibold hover:underline">Editar</button>`}</td>
            </tr>`).join('')}</tbody></table>`
        : '<p class="text-center text-slate-500 py-6">No hay usuarios registrados.</p>';
}

async function cargarUsuarios() {
    $('usuariosError').classList.add('hidden');
    $('usuariosTabla').textContent = 'Cargando usuarios...';
    try {
        const r = await api(URLS.usuarios);
        usuariosSistema = r.usuarios;
        renderUsuarios();
    } catch (e) {
        $('usuariosTabla').textContent = '';
        $('usuariosError').textContent = e.message;
        $('usuariosError').classList.remove('hidden');
    }
}

function abrirAdministracionUsuarios() {
    if (!ES_PRESIDENCIA) return;
    switchRibbonTab('usuarios');
    cargarUsuarios();
}

function abrirFormularioUsuario(usuario = null) {
    if (!ES_PRESIDENCIA) return;
    $('formUsuario').reset();
    $('usuarioId').value = usuario ? usuario.id : '';
    $('usuarioUsername').value = usuario ? usuario.username : '';
    $('usuarioNombre').value = usuario ? usuario.nombre : '';
    $('usuarioEmail').value = usuario ? usuario.email : '';
    $('usuarioRol').value = usuario && ['dependienta', 'economico', 'presidencia'].includes(usuario.rol)
        ? usuario.rol : 'dependienta';
    $('usuarioPassword').value = '';
    $('usuarioPassword').required = !usuario;
    $('usuarioPasswordHint').textContent = usuario
        ? '(déjala vacía para conservarla)' : '(obligatoria, mínimo 6 caracteres)';
    $('usuarioActivo').checked = usuario ? usuario.activo : true;
    $('usuarioActivo').disabled = Boolean(usuario && usuario.actual);
    $('usuarioRol').disabled = Boolean(usuario && usuario.actual);
    $('usuarioModalTitulo').textContent = usuario ? `Editar usuario · ${usuario.username}` : 'Crear usuario';
    abrirModal('modalUsuario');
}

if ($('usuariosTabla')) {
    $('usuariosTabla').addEventListener('click', (ev) => {
        const boton = ev.target.closest('[data-editar-usuario]');
        if (!boton) return;
        const usuario = usuariosSistema.find((u) => u.id === Number(boton.dataset.editarUsuario));
        if (usuario) abrirFormularioUsuario(usuario);
    });
}

if ($('formUsuario')) {
    $('formUsuario').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData();
        fd.append('id', $('usuarioId').value);
        fd.append('username', $('usuarioUsername').value);
        fd.append('nombre', $('usuarioNombre').value);
        fd.append('email', $('usuarioEmail').value);
        fd.append('rol', $('usuarioRol').value);
        fd.append('activo', $('usuarioActivo').checked ? '1' : '0');
        fd.append('password', $('usuarioPassword').value);
        const boton = $('usuarioGuardar');
        boton.disabled = true;
        try {
            const r = await api(URLS.gestionarUsuario, { method: 'POST', body: fd });
            notify(r.mensaje);
            cerrarModal('modalUsuario');
            await cargarUsuarios();
        } catch (e) {
            notify(e.message, 'error');
        } finally {
            boton.disabled = false;
        }
    });
}

if ($('formImportarVouchers')) {
    $('formImportarVouchers').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const archivo = $('archivoVouchers').files[0];
        if (!archivo) {
            notify('Selecciona el archivo CSV.', 'error');
            return;
        }
        const fd = new FormData();
        fd.append('archivo', archivo);
        const boton = $('btnImportarVouchers');
        boton.disabled = true;
        try {
            const respuesta = await api(URLS.importarVouchers, { method: 'POST', body: fd });
            notify(respuesta.mensaje);
            $('formImportarVouchers').reset();
            cerrarModal('modalImportarVouchers');
        } catch (error) {
            notify(error.message, 'error');
        } finally {
            boton.disabled = false;
        }
    });
}

iniciarTooltipsReportes();

async function eliminarMovimiento(tipo, id) {
    if (!confirm('¿Eliminar este movimiento? Esta acción no se puede deshacer.')) return;
    const fd = new FormData();
    fd.append('tipo', tipo);
    fd.append('id', id);
    try {
        const r = await api(URLS.eliminar, { method: 'POST', body: fd });
        notify(r.mensaje);
    } catch (e) {
        notify(e.message, 'error');
    }
    await refrescar(true);
    abrirMovimientos();
}

/* ----------------------------------------------------------- eventos globales */
const tbody = $('ipvBody');

tbody.addEventListener('click', (ev) => {
    const td = ev.target.closest('td[data-field]');
    if (td) enfocarCelda(td);
});

tbody.addEventListener('focusin', (ev) => {
    const td = ev.target.closest('td[data-field]');
    if (td) enfocarCelda(td);
});

tbody.addEventListener('change', (ev) => {
    const inp = ev.target.closest('input[data-edit]');
    if (inp) guardarProducto(Number(inp.dataset.id), inp.dataset.edit, inp.value);
});

tbody.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.matches('input[data-edit]')) ev.target.blur();
});

$('formulaBar').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); commitFormulaEdit(); }
});

$('searchInput').addEventListener('input', (ev) => {
    filtro = ev.target.value.trim().toLowerCase();
    render();
});

if ($('depSearchInput')) {
    $('depSearchInput').addEventListener('input', (ev) => {
        filtro = ev.target.value.trim().toLowerCase();
        $('searchInput').value = ev.target.value;
        render();
    });
}

$('fechaInput').addEventListener('change', (ev) => irAFecha(ev.target.value));
if ($('depFechaInput')) $('depFechaInput').addEventListener('change', (ev) => irAFecha(ev.target.value));
document.querySelectorAll('.dep-mf-btn').forEach((boton) => {
    boton.addEventListener('click', () => {
        depPaymentFilter = boton.dataset.mf;
        renderDepSales();
    });
});

document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    cerrarVisor();
    ['modalMov', 'modalVenta', 'modalProducto', 'modalTurnoResumen', 'modalUsuario'].forEach((id) => {
        if ($(id) && !$(id).classList.contains('hidden')) cerrarModal(id);
    });
    if ($('modalImportarVouchers') && !$('modalImportarVouchers').classList.contains('hidden')) cerrarModal('modalImportarVouchers');
    if ($('modalVoucher') && !$('modalVoucher').classList.contains('hidden')) cerrarModalVoucher();
    if ($('reportesVista') && !$('reportesVista').classList.contains('hidden')) cerrarReportes();
    if (drawerAbierto()) cerrarDrawer();
    if ($('depTicketBackdrop') && !$('depTicketBackdrop').classList.contains('hidden')) cerrarDetalleCobro();
});

if ($('depTicketBackdrop')) {
    $('depTicketBackdrop').addEventListener('click', (ev) => {
        if (ev.target === $('depTicketBackdrop')) cerrarDetalleCobro();
    });
}

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refrescar(true);
});

/* Sincronización en vivo: los cambios de otros usuarios (precios, ventas) aparecen solos. */
setInterval(() => {
    if (document.hidden || modalAbierto()) return;
    const a = document.activeElement;
    if (a && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName)) return;
    refrescar(true);
}, 15000);

lucide.createIcons();
render();
if (ES_DEPENDIENTA) {
    $('depClock').textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });
    setInterval(() => {
        $('depClock').textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });
    }, 30000);
    refrescarVentasDelDia();
}
if (!ES_PRESIDENCIA) restaurarBorradorVenta();
if (!ES_PRESIDENCIA) refrescarPedidosPendientes();
if (ES_DEPENDIENTA) refrescarVentasDelDia();
