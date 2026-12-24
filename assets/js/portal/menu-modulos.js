//! Portal del cliente · menú agrupado por módulo (dic 2026): secciones plegables del
//! menú izquierdo, apartados del gobierno corporativo, panel «Módulos y paquetes» y
//! panel de módulo en desarrollo. El catálogo vive en assets/js/modulos-catalogo.js
//! (window.ModulosCatalogo), el mismo que usan el dashboard y modulos-cliente.
//! Script clásico: todo lleva el prefijo `menu` para no chocar con otros globales.
//! Se carga después de navegacion.js y antes de portal-app.js.

const MENU_LS = 'cl_menu_secciones_v1';   // { seccion: true (abierta) | false }
let _menuDesarrolloClave = null;

panelTitles.catalogo = 'Módulos y paquetes';
panelTitles.desarrollo = 'Módulo en desarrollo';
panelTitles.reforma40 = 'Transición a 40 horas — jornada máxima semanal';

function menuCat() { return window.ModulosCatalogo || null; }

function menuEstadoGuardado() {
  try { const v = JSON.parse(localStorage.getItem(MENU_LS) || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch (_) { return {}; }
}
function menuGuardarEstado(seccion, abierta) {
  const v = menuEstadoGuardado(); v[seccion] = abierta;
  try { localStorage.setItem(MENU_LS, JSON.stringify(v)); } catch (_) {}
}

function menuGrupo(seccion) { return document.querySelector('.sb-grupo[data-seccion="' + seccion + '"]'); }

function menuPonerAbierta(grupo, abierta) {
  if (!grupo || grupo.classList.contains('sb-grupo-base')) return;
  grupo.classList.toggle('cerrado', !abierta);
  const b = grupo.querySelector('.sb-sec-btn');
  if (b) b.setAttribute('aria-expanded', abierta ? 'true' : 'false');
}

function menuAlternarSeccion(seccion) {
  const g = menuGrupo(seccion);
  if (!g) return;
  const abrir = g.classList.contains('cerrado');
  menuPonerAbierta(g, abrir);
  menuGuardarEstado(seccion, abrir);
  if (typeof initScrollHintSidebar === 'function') initScrollHintSidebar();
}

// Abre la sección (sin guardar) y la deja a la vista
function menuAbrirSeccion(seccion) {
  const g = menuGrupo(seccion);
  if (!g || g.hidden) return false;
  menuPonerAbierta(g, true);
  menuGuardarEstado(seccion, true);
  try { g.scrollIntoView({ block: 'nearest' }); } catch (_) {}
  return true;
}

// Oculta las secciones sin entradas visibles y marca la que tiene la activa.
// Lo llama cargarModulos (navegacion.js) cuando llegan los módulos del cliente.
function menuActualizarSecciones() {
  document.querySelectorAll('.sb-grupo').forEach(g => {
    g.hidden = !g.querySelector('.nav-item:not([hidden])');
    g.classList.toggle('tiene-activo', !!g.querySelector('.nav-item.active'));
  });
  // Los mosaicos de «Generar documentos» siguen a los módulos
  const grid = document.getElementById('gen-grid');
  if (grid && grid.children.length && typeof renderGeneradores === 'function' && typeof clienteActual !== 'undefined' && clienteActual) {
    try { renderGeneradores(); } catch (_) {}
  }
  if (typeof initScrollHintSidebar === 'function') initScrollHintSidebar();
}

function menuIniciar() {
  const guardado = menuEstadoGuardado();
  document.querySelectorAll('.sb-grupo').forEach(g => {
    const s = g.dataset.seccion;
    // Por omisión las secciones van plegadas: el menú cabe y se lee por módulo
    menuPonerAbierta(g, guardado[s] === true);
  });
  menuActualizarSecciones();
}

// Hook de goPanel (navegacion.js): pinta los paneles nuevos y abre la
// sección de la entrada activa.
function menuAlCambiarPanel(id) {
  if (id === 'catalogo') menuRenderCatalogo();
  if (id === 'reforma40' && typeof renderReforma40 === 'function') renderReforma40();
  if (id === 'desarrollo') menuRenderDesarrollo();
  if (id === 'corporativo') {
    const tab = (typeof _corp !== 'undefined' && _corp && _corp.tab) || 'resumen';
    const sub = document.querySelector('.nav-item[data-corp="' + tab + '"]');
    if (sub) sub.classList.add('active');
  }
  const act = document.querySelector('.sb-nav .nav-item.active');
  const g = act && act.closest('.sb-grupo');
  if (g) menuPonerAbierta(g, true);
  document.querySelectorAll('.sb-grupo').forEach(x => x.classList.toggle('tiene-activo', !!x.querySelector('.nav-item.active')));
}

// Abre una herramienta en otra pestaña con la empresa precargada
function menuAbrir(url, conEmpresa) {
  let u = url;
  if (conEmpresa !== false && typeof clienteActual !== 'undefined' && clienteActual) {
    u += (u.indexOf('?') >= 0 ? '&' : '?') + 'empresa=' + encodeURIComponent(clienteActual.empresa || '') + '&rfc=' + encodeURIComponent(clienteActual.rfc || '');
  }
  window.open(u);
  cerrarSidebarMobile();
}

// Gobierno corporativo: cada apartado abre su pestaña del módulo
function menuCorp(tab) {
  if (moduloActivo('corporativo')) {
    if (_corp) _corp.tab = tab;
    else _corp = { tab: tab, rfc: null };   // renderCorporativo lo carga y respeta la pestaña
  }
  goPanel('corporativo');
}

function menuDesarrollo(clave) {
  if (!moduloActivo(clave)) { goPanel(clave); return; }
  _menuDesarrolloClave = clave;
  goPanel('desarrollo');
}

function menuRenderDesarrollo() {
  const C = menuCat(); const el = document.getElementById('desarrollo-contenido');
  if (!C || !el) return;
  const m = C.MODULO[_menuDesarrolloClave];
  if (!m) { el.innerHTML = ''; return; }
  const sec = C.SECCION[m.seccion];
  // Un módulo nuevo completo (su sección está en desarrollo) o una parte de una sección que ya se usa
  const completo = sec.estado === 'desarrollo';
  const lista = completo ? sec.incluye : (m.detalle || sec.proximamente || []);
  document.getElementById('topbar-title').textContent = (completo ? sec.nombre : m.nombre) + ' — en desarrollo';
  const nav = document.querySelector('.nav-item[data-modulo="' + m.clave + '"]');
  if (nav) nav.classList.add('active');
  el.innerHTML = '<div class="md-card">'
    + '<div style="font-size:38px;">' + esc(completo ? sec.icono : (nav ? nav.querySelector('.nav-icon').textContent : sec.icono)) + '</div>'
    + '<span class="mc-chip pronto">En desarrollo</span>'
    + '<h2>' + esc(completo ? sec.nombre : m.nombre) + '</h2>'
    + '<div class="mc-sec-r">' + esc(completo ? sec.resumen : ('Parte de «' + sec.nombre + '». ' + sec.resumen)) + '</div>'
    + (completo && sec.para ? '<div class="mc-sec-r" style="margin-top:8px;"><b>Para quién:</b> ' + esc(sec.para) + '</div>' : '')
    + '<h3>Lo que incluirá</h3><ul>' + lista.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>'
    + (completo && sec.base && sec.base.length ? '<h3>Fundamento</h3><div class="mc-base">' + sec.base.map(esc).join(' · ') + '</div>' : '')
    + (sec.nota ? '<div class="mc-base" style="margin-top:10px;">' + esc(sec.nota) + '</div>' : '')
    + '<div style="margin-top:20px;padding:14px 16px;background:#f8fafc;border-radius:10px;font-size:12.5px;color:var(--ink2);line-height:1.55;">Su cuenta ya tiene acceso anticipado. Estamos construyéndolo: si nos cuenta qué necesita, lo priorizamos con su caso.</div>'
    + '<div class="mc-acc" style="margin-top:14px;">'
    + '<button class="btn btn-primary btn-sm" onclick="menuSolicitar(\'' + esc(m.clave) + '\')">Contarnos lo que necesita</button>'
    + '<button class="btn btn-ghost btn-sm" onclick="goPanel(\'catalogo\')">Ver todos los módulos</button></div>'
    + '</div>';
}

// Prellena una solicitud de asesoría con el módulo o paquete que interesa
function menuSolicitar(clave) {
  const C = menuCat();
  let nombre = clave;
  if (C) {
    if (C.SECCION[clave]) nombre = 'el módulo «' + C.SECCION[clave].nombre + '»';
    else if (C.MODULO[clave]) {
      const m = C.MODULO[clave], sec = C.SECCION[m.seccion];
      nombre = '«' + (sec.estado === 'desarrollo' ? sec.nombre : m.nombre) + '»';
    }
    else { const p = C.PAQUETES.find(x => x.clave === clave); if (p) nombre = 'el paquete «' + p.nombre + '»'; }
  }
  goPanel('solicitudes');
  const tipo = document.getElementById('sol-tipo');
  if (tipo) tipo.value = 'Otro';
  const d = document.getElementById('sol-descripcion');
  if (d) {
    d.value = 'Me interesa ' + nombre + '. Por favor envíenme información y cotización. ';
    try { d.focus(); d.setSelectionRange(d.value.length, d.value.length); } catch (_) {}
  }
}

// { clave: true|false } según lo que el cliente ve en su menú
function menuEfectivos() {
  const C = menuCat(); const r = {};
  if (C) for (const m of C.MODULOS) r[m.clave] = moduloActivo(m.clave) && !!navModulo(m.clave);
  return r;
}

function menuRenderCatalogo() {
  const C = menuCat(); const el = document.getElementById('catalogo-contenido');
  if (!el) return;
  if (!C) { el.innerHTML = '<div class="card">No se pudo cargar el catálogo. Recargue la página.</div>'; return; }
  const ef = menuEfectivos();
  const secciones = C.SECCIONES.filter(s => !s.siempre);
  const tiene = secciones.filter(s => C.estadoSeccion(s.clave, ef) !== 'ninguna').length;
  // El paquete más completo que la cuenta ya cubre
  let incluido = null;
  for (const p of C.PAQUETES) {
    const req = C.modulosDePaquete(p.clave);
    if (Object.keys(req).every(k => !req[k] || ef[k])) incluido = p.clave;
  }
  const chip = (s) => {
    const e = C.estadoSeccion(s.clave, ef);
    if (e === 'completa') return '<span class="mc-chip incluido">✓ Incluido</span>';
    if (e === 'parte') return '<span class="mc-chip parte">Incluido en parte</span>';
    if (s.estado === 'desarrollo') return '<span class="mc-chip pronto">Próximamente</span>';
    return '<span class="mc-chip contratar">Disponible para contratar</span>';
  };
  const nombreCorto = k => (C.SECCION[k] ? C.SECCION[k].corto : k);
  el.innerHTML = ''
    + '<div class="mc-intro"><div><div class="card-title" style="font-size:16px;">Módulos de ClickLaboral</div>'
    + '<div class="card-sub">Su cuenta incluye ' + tiene + ' de ' + secciones.length + ' módulos. Cada módulo se puede contratar por separado o dentro de un paquete.</div></div>'
    + '<button class="btn btn-ghost btn-sm" onclick="menuSolicitar(\'catalogo\')">Hablar con un asesor</button></div>'
    + '<div class="card-title" style="margin-bottom:8px;">Paquetes</div>'
    + '<div class="mc-paquetes">' + C.PAQUETES.map(p => '<div class="mc-paq' + (p.clave === incluido ? ' incluido' : '') + '">'
      + '<div class="mc-paq-n">' + esc(p.icono + ' ' + p.nombre) + (p.clave === incluido ? ' <span class="mc-chip incluido">Su cuenta</span>' : '') + '</div>'
      + '<div class="mc-paq-l">' + esc(p.lema) + '</div>'
      + '<div class="mc-base">' + p.secciones.filter(k => k !== 'panel').map(nombreCorto).map(esc).join(' · ') + '</div>'
      + (p.clave === incluido ? '' : '<div><button class="btn btn-ghost btn-sm" onclick="menuSolicitar(\'' + p.clave + '\')">Solicitar cotización</button></div>')
      + '</div>').join('') + '</div>'
    + '<div class="card-title" style="margin-bottom:8px;">Todos los módulos</div>'
    + '<div class="mc-grid">' + secciones.map(s => {
      const e = C.estadoSeccion(s.clave, ef);
      const incl = (s.incluye || []).concat((s.proximamente || []).map(x => x + ' (próximamente)'));
      return '<div class="mc-sec" data-seccion="' + s.clave + '">'
        + '<div class="mc-sec-h"><div class="mc-sec-ico">' + esc(s.icono) + '</div><div style="flex:1;min-width:0;"><div class="mc-sec-n">' + esc(s.nombre) + '</div>' + chip(s) + '</div></div>'
        + '<div class="mc-sec-r">' + esc(s.resumen) + '</div>'
        + '<details><summary>Qué incluye</summary><ul>' + incl.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>'
        + (s.base && s.base.length ? '<div class="mc-base" style="margin-top:6px;">Fundamento: ' + s.base.map(esc).join(' · ') + '</div>' : '')
        + (s.nota ? '<div class="mc-base" style="margin-top:6px;">' + esc(s.nota) + '</div>' : '') + '</details>'
        + '<div class="mc-acc">' + (e !== 'ninguna'
          ? '<button class="btn btn-ghost btn-sm" onclick="menuVerEnMenu(\'' + s.clave + '\')">Ver en el menú</button>' + (e === 'parte' ? '<button class="btn btn-ghost btn-sm" onclick="menuSolicitar(\'' + s.clave + '\')">Completar</button>' : '')
          : '<button class="btn btn-primary btn-sm" onclick="menuSolicitar(\'' + s.clave + '\')">' + (s.estado === 'desarrollo' ? 'Me interesa' : 'Solicitar información') + '</button>')
        + '</div></div>';
    }).join('') + '</div>';
}

// Mosaicos de «Generar documentos» que pertenecen a otro módulo: si el
// cliente no lo tiene, no aparecen (lo llama renderGeneradores, documentos.js).
const MENU_GEN_MODULO = {
  'recibos-pagos.html': 'nomina', 'nom035-evaluacion.html': 'nom035', 'comisiones-mixtas.html': 'comisiones',
  'contrato-repse.html': 'repse_contrato', 'gestor-repse.html': 'repse_gestor', 'diagnostico-repse.html': 'repse_diagnostico',
  'cobranza-pagares.html': 'cobranza', 'cartas-poder-varios.html': 'cobranza',
  'asignacion-recursos.html': 'resguardo', 'confidencialidad-civiles.html': 'confidencialidad',
};
function menuFiltrarGeneradores(gens) {
  const quitar = g => { const k = g.accion === 'calculadora' ? 'calculadora' : MENU_GEN_MODULO[g.url]; return !!k && !moduloActivo(k); };
  for (let i = gens.length - 1; i >= 0; i--) if (quitar(gens[i])) gens.splice(i, 1);
}

function menuVerEnMenu(seccion) {
  // En celular el menú está oculto: se abre antes de mostrar la sección
  const sb = document.querySelector('.sidebar');
  if (sb && window.matchMedia && window.matchMedia('(max-width: 900px)').matches && !sb.classList.contains('open')) toggleSidebarMobile();
  if (menuAbrirSeccion(seccion)) {
    const g = menuGrupo(seccion);
    g.classList.add('tiene-activo');
    setTimeout(() => { if (!g.querySelector('.nav-item.active')) g.classList.remove('tiene-activo'); }, 2500);
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', menuIniciar);
else menuIniciar();
