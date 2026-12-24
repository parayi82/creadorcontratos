//! Portal del cliente · navegación: módulos por cliente (navModulo, moduloActivo,
//! cargarModulos), cambio de panel (goPanel), menú móvil y aviso de scroll del menú.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ════════════════════════════════════════════
// MÓDULOS POR CLIENTE
// El admin enciende o apaga módulos por cliente o sucursal
// (dashboard-compliance → 🧩 Módulos). Cada entrada del menú lleva
// data-modulo="<clave>"; el HTML trae ya ocultos los que vienen apagados
// por omisión (NOM transporte), así que si la consulta falla el menú queda
// como siempre. El catálogo vive en netlify/functions/_modulos.js.
// ════════════════════════════════════════════
function navModulo(clave){
  return document.querySelector('.nav-item[data-modulo="'+clave+'"]');
}
function moduloActivo(clave){
  const el = navModulo(clave);
  return el ? !el.hidden : true;   // lo que no es un módulo siempre está disponible
}
async function cargarModulos(){
  try {
    if (!clienteActual?.rfc) return;
    const { data: _ses } = await sbAuth.auth.getSession();
    const tok = _ses?.session?.access_token;
    if (!tok) return;
    const res = await fetch('/.netlify/functions/modulos-cliente?rfc=' + encodeURIComponent(clienteActual.rfc), {
      headers: { Authorization: 'Bearer ' + tok },
    });
    if (!res.ok) return;
    const { modulos } = await res.json();
    if (!modulos) return;
    document.querySelectorAll('.nav-item[data-modulo]').forEach(el => {
      const v = modulos[el.dataset.modulo];
      if (typeof v === 'boolean') el.hidden = !v;
    });
    window._modulosCliente = modulos;
    if (typeof menuActualizarSecciones === 'function') menuActualizarSecciones();
    // Si estaba en un panel que quedó apagado, mostrar el aviso
    const activo = document.querySelector('.panel.active');
    const id = activo?.id?.replace(/^panel-/, '');
    if (id && !moduloActivo(id)) goPanel(id);
    if (typeof initScrollHintSidebar === 'function') initScrollHintSidebar();
  } catch (e) {
    console.warn('No se pudieron cargar los módulos del cliente:', e?.message || e);
  }
}

// ════════════════════════════════════════════
// HINT VISUAL DE SCROLL EN EL MENÚ LATERAL
// Evita que el cliente no se entere de que hay más opciones abajo
// (Suscripción, Configuración) cuando el menú no cabe completo.
// ════════════════════════════════════════════
function initScrollHintSidebar(){
  const nav = document.querySelector('.sb-nav');
  const hint = document.getElementById('sb-scroll-hint');
  if (!nav || !hint) return;

  function actualizarHint(){
    const haySobrante = nav.scrollHeight - nav.clientHeight > 4;
    const yaLlegoAlFondo = nav.scrollTop + nav.clientHeight >= nav.scrollHeight - 4;
    hint.classList.toggle('hidden', !haySobrante || yaLlegoAlFondo);
  }

  nav.addEventListener('scroll', actualizarHint);
  window.addEventListener('resize', actualizarHint);
  // Pequeño delay para que el layout ya esté pintado antes de medir
  setTimeout(actualizarHint, 50);
}

// ════════════════════════════════════════════
// NAVEGACIÓN
// ════════════════════════════════════════════
const panelTitles = {
  inicio:'Inicio', compliance:'Mi compliance', alertas:'Alertas',
  comisiones:'Comisiones mixtas — Guía de implementación',
  generadores:'Generar documento', reportes:'Reportes gerenciales',
  solicitudes:'Solicitar asesoría', calculadora:'Calculadora laboral',
  asistente:'Asistente Legal IA',
  nom035:'NOM-035 — Dashboard de cumplimiento',
  nomtransporte:'NOM — Sector transporte (autotransporte de carga)',
  corporativo:'Compliance corporativo — sociedad, asambleas y escrituras',
  historial:'Historial de movimientos de plantilla',
  firmas:'Mis firmas electrónicas',
  firma_simple:'Firma en pantalla — firma electrónica simple sin costo',
  suscripcion:'Mi suscripción', configuracion:'Configuración'
};

function goPanel(id){
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));
  if (!moduloActivo(id)) {
    const el = navModulo(id); let nombre = '';
    if (el) { const c = el.cloneNode(true); c.querySelectorAll('.nav-icon,.nav-badge').forEach(x => x.remove()); nombre = c.textContent.replace(/\s+/g,' ').trim(); }
    document.getElementById('modulo-off-nombre').textContent = nombre ? '«' + nombre + '» no está activo para esta empresa. ' : '';
    document.getElementById('panel-modulo-off')?.classList.add('active');
    document.getElementById('topbar-title').textContent = 'Módulo no incluido';
    cerrarSidebarMobile();
    return;
  }
  const el = document.getElementById('panel-'+id);
  if(el) el.classList.add('active');
  const nav = document.querySelector(`.nav-item[onclick="goPanel('${id}')"]`);
  if(nav) nav.classList.add('active');
  document.getElementById('topbar-title').textContent = panelTitles[id]||id;
  if(id==='solicitudes') cargarSolicitudesRecientes();
  if(id==='comisiones') renderComisiones();
  if(id==='calculadora') calcCargarRoster();
  if(id==='reportes') renderReportes();
  if(id==='asistente' && !window._asistInited) asistInit();
  if(id==='nom035') renderNom035();
  if(id==='nomtransporte') renderNomTransporte();
  if(id==='corporativo') renderCorporativo();
  if(id==='configuracion') dpCargar();
  if(id==='firma_simple') fsCargar();
  if(id==='suscripcion') trCargar();
  if(id==='historial') renderHistorial();
  if(id==='firmas') { cargarMisFirmas(); cargarCreditosFirma(); }
  if (typeof menuAlCambiarPanel === 'function') menuAlCambiarPanel(id);
  cerrarSidebarMobile();
}

// ════════════════════════════════════════════
// MENÚ MÓVIL — sidebar deslizable para pantallas ≤900px
// ════════════════════════════════════════════
function toggleSidebarMobile(){
  document.querySelector('.sidebar').classList.toggle('open');
  document.getElementById('sb-overlay').classList.toggle('show');
}
function cerrarSidebarMobile(){
  document.querySelector('.sidebar')?.classList.remove('open');
  document.getElementById('sb-overlay')?.classList.remove('show');
}

