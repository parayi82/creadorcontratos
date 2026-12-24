//! Portal del cliente · Mis documentos (expediente), catálogo de generadores y menú
//! de generadores por trabajador.
//! Antes era parte de portal-app.js. Es un script clásico: sus funciones y variables son
//! globales y las usan los onclick del HTML y los demás archivos. Se carga antes que
//! portal-app.js (ver el orden en portal-cliente.html). tests/portal-split.test.js revisa
//! que su código sea idéntico al original.
// ── Mis documentos — carga en tiempo real desde documentos_expediente ──
let _todosLosDocs = [];
let _filtroDocsActual = 'todos';

async function cargarMisDocumentos() {
  const lista = document.getElementById('docs-lista');
  if (!lista) return;
  lista.innerHTML = '<div style="text-align:center;padding:24px;color:var(--ink3);">⏳ Cargando documentos...</div>';

  try {
    const rfc = clienteActual?.rfc;
    if (!rfc) { lista.innerHTML = '<div style="text-align:center;padding:24px;color:var(--ink3);">Inicie sesión para ver sus documentos.</div>'; return; }

    // Todos (antes solo los 200 más recientes: los filtros por tipo no
    // encontraban los anteriores). Se pintan máximo 300; los filtros buscan en todos.
    const { data, error } = await sbTodo(() => sbAuth
      .from('documentos_expediente')
      .select('id, nombre, tipo, fecha, generado_en, generador, trabajador_id, metadata')
      .eq('cliente_rfc', rfc)
      .order('generado_en', { ascending: false }).order('id'), 50000);

    if (error) throw error;
    _todosLosDocs = data || [];
    renderMisDocumentos();
  } catch(e) {
    lista.innerHTML = `<div style="text-align:center;padding:24px;color:var(--ink3);">Error al cargar: ${e.message||e}</div>`;
  }
}

function filtrarDocs(tipo, btn) {
  _filtroDocsActual = tipo;
  document.querySelectorAll('#docs-filtros .btn').forEach(b => b.classList.remove('active-filter'));
  if (btn) btn.classList.add('active-filter');
  renderMisDocumentos();
}

function renderMisDocumentos() {
  const lista = document.getElementById('docs-lista');
  if (!lista) return;

  // Aplicar filtro
  let docs = _todosLosDocs;
  if (_filtroDocsActual !== 'todos') {
    docs = docs.filter(d => (d.tipo||'').toLowerCase().includes(_filtroDocsActual) ||
                             (d.nombre||'').toLowerCase().includes(_filtroDocsActual));
  }

  if (!docs.length) {
    lista.innerHTML = `<div style="text-align:center;padding:32px;color:var(--ink3);">
      ${_filtroDocsActual !== 'todos' ? 'Sin documentos de ese tipo.' : 'Sin documentos guardados todavía.'}
      <div style="margin-top:12px;"><button class="btn btn-primary btn-sm" onclick="goPanel(\'generadores\')">Generar primer documento →</button></div>
    </div>`;
    return;
  }

  // Iconos por tipo
  const ICONOS = {
    contrato:'📋', acta:'📝', carta:'✉️', finiquito:'💸', liquidacion:'💸',
    reglamento:'📖', formato:'🗂', comision:'🏛', convenio:'🤝', permiso:'🏖',
    recibo:'💵', nomina:'💵', solicitud:'👤', confidencialidad:'🔒',
    evaluacion:'📊', oferta:'📨', default:'📄',
  };
  const getIcono = tipo => {
    const t = (tipo||'').toLowerCase();
    return Object.entries(ICONOS).find(([k]) => t.includes(k))?.[1] || ICONOS.default;
  };

  // Mapa de generador → URL del generador para reabrir
  const GENERADORES_URL = {
    'acta-administrativa.html':          'acta-administrativa.html',
    'cartas-laborales.html':             'cartas-laborales.html',
    'contrato-indeterminado.html':       'contrato-indeterminado.html',
    'contrato-tiempo-determinado.html':  'contrato-tiempo-determinado.html',
    'contrato-prueba.html':              'contrato-prueba.html',
    'contrato-capacitacion.html':        'contrato-capacitacion.html',
    'contratos-nuevos.html':             'contratos-nuevos.html',
    'contratos-especiales.html':         'contratos-especiales.html',
    'reglamento-interior.html':          'reglamento-interior.html',
    'comisiones-mixtas.html':            'comisiones-mixtas.html',
    'recibos-pagos.html':                'recibos-pagos.html',
    'formatos-rh.html':                  'formatos-rh.html',
    'permisos-ausencias.html':           'permisos-ausencias.html',
    'horario-anexos.html':               'horario-anexos.html',
    'convenios-economicos.html':         'convenios-economicos.html',
    'confidencialidad-civiles.html':     'confidencialidad-civiles.html',
    'asignacion-recursos.html':          'asignacion-recursos.html',
    'proceso-contratacion.html':         'proceso-contratacion.html',
    'cobranza-pagares.html':             'cobranza-pagares.html',
    'aviso-rescision.html':              'aviso-rescision.html',
    'cartas-poder-varios.html':          'cartas-poder-varios.html',
  };

  const totalDocs = docs.length;
  const MAX_PINTAR = 300;
  if (docs.length > MAX_PINTAR) docs = docs.slice(0, MAX_PINTAR);
  lista.innerHTML = (totalDocs > MAX_PINTAR ? `<div style="font-size:12px;color:var(--ink3);padding:6px 2px 10px;">Mostrando los ${MAX_PINTAR} más recientes de ${totalDocs.toLocaleString('es-MX')}. Use los filtros por tipo para encontrar los demás.</div>` : '') + docs.map(d => {
    const icono    = getIcono(d.tipo);
    const fecha    = d.fecha || d.generado_en?.slice(0,10) || '—';
    const fechaFmt = fecha !== '—' ? new Date(fecha+'T12:00:00').toLocaleDateString('es-MX', {day:'2-digit',month:'short',year:'numeric'}) : '—';
    const genUrl   = d.generador ? GENERADORES_URL[d.generador] : null;
    const params   = new URLSearchParams({ empresa: clienteActual.empresa||'', rfc: clienteActual.rfc||'' });
    const abrirUrl = genUrl ? `${genUrl}?${params}` : null;

    return `<div class="doc-row" style="cursor:${abrirUrl?'pointer':'default'};"
        title="${abrirUrl?'Doble clic para abrir en el generador':''}"
        ondblclick="${abrirUrl?`abrirDocumentoEnGenerador('${abrirUrl}')`:''}"
        style="cursor:${abrirUrl?'pointer':'default'};transition:background .15s;">
        <div class="doc-icon">${icono}</div>
        <div class="doc-info" style="flex:1;">
          <div class="doc-name">${d.nombre || d.tipo || 'Documento'}</div>
          <div class="doc-meta">${d.tipo||'Documento'} · ${fechaFmt}${abrirUrl?` · <span style="color:var(--navy2);font-size:10px;">Doble clic para abrir en el generador</span>`:''}</div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          ${abrirUrl ? `<button class="btn btn-ghost btn-sm" onclick="abrirDocumentoEnGenerador('${abrirUrl}')" title="Abrir en el generador" style="font-size:11px;">✏️ Abrir</button>` : ''}
          <button class="btn btn-danger btn-sm" onclick="eliminarDocumento('${d.id}','${(d.nombre||'este documento').replace(/'/g,"\\'")}',this)" title="Eliminar documento" style="font-size:11px;">✕</button>
        </div>
      </div>`;
  }).join('');
}

function abrirDocumentoEnGenerador(url) {
  window.open(url, '_blank');
}

async function eliminarDocumento(id, nombre, btn) {
  if (!confirm(`¿Eliminar el registro de "${nombre}" del expediente?\n\nNota: esto elimina el registro guardado, no el documento impreso.`)) return;
  btn.disabled = true; btn.textContent = '...';
  try {
    const { error } = await sbAuth.from('documentos_expediente').delete().eq('id', id);
    if (error) throw error;
    _todosLosDocs = _todosLosDocs.filter(d => d.id !== id);
    renderMisDocumentos();
  } catch(e) {
    alert('Error al eliminar: ' + (e.message||e));
    btn.disabled = false; btn.textContent = '✕';
  }
}

function renderDocs(){
  // Compatibilidad: si se llama desde initPortal, usar la carga real
  cargarMisDocumentos();
}

function renderGeneradores(){
  const c = clienteActual;
  const params = `?empresa=${encodeURIComponent(c.empresa)}&rfc=${encodeURIComponent(c.rfc)}`;
  const gens = [
    // ── Nómina y recibos ──
    {icon:'💵', name:'Lista de Nómina y Recibos',     art:'Nómina · Aguinaldo · PTU · Vacaciones',  url:'recibos-pagos.html'},
    // ── RH y selección ──
    {icon:'🧑‍💼', name:'Formatos de RH',               art:'Solicitud empleo · Carta oferta · Privacidad · Evaluación · Encuesta salida', url:'formatos-rh.html'},
    // ── Contratación ──
    {icon:'🗂', name:'Entrevista + Expediente',       art:'Art. 804 LFT',                          url:'proceso-contratacion.html'},
    {icon:'📋', name:'Contrato Indeterminado',         art:'Art. 35 LFT',                           url:'contrato-indeterminado.html'},
    {icon:'⏱',  name:'Contrato Determinado',           art:'Arts. 35-36 LFT',                       url:'contrato-tiempo-determinado.html'},
    {icon:'🔬', name:'Período a Prueba',               art:'Art. 39-A LFT',                         url:'contrato-prueba.html'},
    {icon:'🎓', name:'Capacitación Inicial',           art:'Art. 39-B LFT',                         url:'contrato-capacitacion.html'},
    {icon:'💼', name:'Comisionista / Viajante',        art:'Arts. 285-289 LFT',                     url:'contratos-especiales.html'},
    {icon:'📊', name:'Asimilados a Salarios',          art:'Art. 94 LISR',                          url:'contratos-especiales.html'},
    {icon:'📜', name:'Contratos Especiales',           art:'Colectivo · Obra · Teletrabajo · Domicilio', url:'contratos-nuevos.html'},
    // ── Terminación ──
    {icon:'📤', name:'Cartas Laborales',               art:'Renuncia · Recomendación · Constancia', url:'cartas-laborales.html'},
    {icon:'💸', name:'Finiquito / Liquidación',        art:'Arts. 47, 48, 53, 162 LFT',             url:'cartas-laborales.html', tipo:'liquidacion'},
    {icon:'🤝', name:'Convenio de Terminación',        art:'Art. 33 LFT · Ratificación JFCA',       url:'cartas-laborales.html', tipo:'finiquito'},
    {icon:'🚪', name:'Aviso de Rescisión',             art:'Art. 47 LFT · Despido justificado + escrito al Tribunal', url:'aviso-rescision.html'},
    // ── Disciplina y control ──
    {icon:'⚠️', name:'Acta Administrativa',            art:'Arts. 47 y 110 LFT',                    url:'acta-administrativa.html'},
    {icon:'📖', name:'Reglamento Interior de Trabajo', art:'Arts. 422-425 LFT',                     url:'reglamento-interior.html'},
    {icon:'🏛',  name:'Comisiones Mixtas',              art:'Integración · Sesión · Recorrido · Asistencia', url:'comisiones-mixtas.html'},
    {icon:'🧠', name:'Evaluación NOM-035',             art:'Riesgo psicosocial · Guías II y III · calificación automática', url:'nom035-evaluacion.html'},
    // ── Operativos ──
    {icon:'🗓', name:'Permisos y Ausencias',           art:'Permiso · Falta · Incapacidad',         url:'permisos-ausencias.html'},
    {icon:'🧰', name:'Resguardo de Activos',           art:'Herramientas · Uniformes · Vehículo',   url:'asignacion-recursos.html'},
    {icon:'⏰', name:'Horario y Anexos',               art:'Cambio de horario · Modificatorio',     url:'horario-anexos.html'},
    {icon:'💰', name:'Préstamos y Bonos',              art:'Préstamo sobre nómina · Bono',           url:'convenios-economicos.html'},
    {icon:'🔒', name:'Confidencialidad / Servicios',  art:'NDA · Prestación de servicios',          url:'confidencialidad-civiles.html'},
    // ── REPSE ──
    {icon:'🏭', name:'Contrato REPSE',                 art:'Art. 13 LFT · Servicios especializados · Reforma 2021',      url:'contrato-repse.html'},
    {icon:'📋', name:'Gestor de Proveedores REPSE',    art:'Documentación mensual · Vigencias · Alertas',                url:'gestor-repse.html'},
    {icon:'🔍', name:'¿Necesito REPSE?',               art:'Diagnóstico 5 preguntas · Obligación de registro',           url:'diagnostico-repse.html'},
    // ── Cobranza ──
    {icon:'🧾', name:'Cobranza y Pagarés',             art:'Pagaré LGTOC · Requerimiento · Convenio de adeudo · Recibo', url:'cobranza-pagares.html'},
    {icon:'💰', name:'Contrato de Mutuo / Poderes',    art:'Mutuo con interés · Carta poder · Beneficiarios 501 · Carta patronal', url:'cartas-poder-varios.html'},
    // ── Herramienta ──
    {icon:'🧮', name:'Calculadora Laboral',            art:'Finiquito · Liquidación · Vacaciones · Antigüedad', url:null, accion:'calculadora'},
  ];
  if (typeof menuFiltrarGeneradores === 'function') menuFiltrarGeneradores(gens);
  document.getElementById('gen-grid').innerHTML = gens.map(g=>{
    const onclick = g.accion
      ? `onclick="goPanel('${g.accion}')"`
      : `onclick="window.open('${g.url + params + (g.tipo ? '&tipo=' + g.tipo : '')}')"`;
    return `<div class="gen-tile" ${onclick}>
      <div class="gen-tile-icon">${g.icon}</div>
      <div class="gen-tile-name">${g.name}</div>
      <div class="gen-tile-art">${g.art}</div>
    </div>`;
  }).join('');
}

// ── Menú flotante de generadores por trabajador ──
var _genMenuIdx = -1;
function toggleGenMenu(event, idx) {
  event.stopPropagation();
  var menu = document.getElementById('gen-menu');
  if (_genMenuIdx === idx && menu.style.display !== 'none') { cerrarGenMenu(); return; }
  _genMenuIdx = idx;
  var rect = event.currentTarget.getBoundingClientRect();
  var sy = window.pageYOffset || document.documentElement.scrollTop;
  var sx = window.pageXOffset || document.documentElement.scrollLeft;
  menu.style.top  = (rect.bottom + sy + 4) + 'px';
  menu.style.left = Math.min(rect.left + sx, window.innerWidth + sx - 240) + 'px';
  menu.style.display = 'block';
}
function cerrarGenMenu() {
  var menu = document.getElementById('gen-menu');
  if (menu) menu.style.display = 'none';
  _genMenuIdx = -1;
}
document.addEventListener('click', cerrarGenMenu);
document.getElementById('gen-menu').addEventListener('click', function(e) {
  var btn = e.target.closest('.gm-item');
  if (!btn || _genMenuIdx < 0) return;
  if (btn.getAttribute('data-action') === 'baja') {
    abrirBajaWizard(_genMenuIdx);
  } else {
    abrirGenTrabajador(btn.getAttribute('data-gen'), _genMenuIdx);
  }
  cerrarGenMenu();
});

