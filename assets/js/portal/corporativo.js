//! Portal del cliente · compliance corporativo (módulo 'corporativo', apagado por omisión):
//! datos de la sociedad, socios y beneficiario controlador, órganos y poderes, asambleas con
//! quórum y formatos (convocatoria, lista, acta, resoluciones), escrituras con archivo en el
//! bucket privado 'corporativo', libro de registro solo-agregar y calendario de obligaciones.
//! Lee y escribe directo en Supabase con la sesión del portal (RLS: fn_puede_operar_cliente).
//! Las reglas puras viven en corporativo-reglas.js. Script clásico: todo lleva prefijo corp.

let _corp = null;

const CORP_TABS = [
  ['resumen', '📋 Resumen y calendario'], ['sociedad', '🏢 Sociedad'], ['socios', '👥 Socios y capital'],
  ['organos', '🏛 Órganos y poderes'], ['asambleas', '🗳 Asambleas y actas'], ['escrituras', '📜 Escrituras'],
  ['libro', '📒 Libro de registro'],
];
const CORP_TABLAS = {
  sociedad: 'corp_sociedad', socios: 'corp_socios', cargos: 'corp_cargos', poderes: 'corp_poderes',
  asambleas: 'corp_asambleas', documentos: 'corp_documentos', movimientos: 'corp_movimientos', cumplimiento: 'corp_cumplimiento',
};
// Orden de lectura con desempate único (sbTodo pagina de 1,000 en 1,000).
const CORP_ORDEN = {
  socios: ['nombre', 'id'], cargos: ['fecha_nombramiento', 'id'], poderes: ['fecha_otorgamiento', 'id'], asambleas: ['fecha', 'id'],
  documentos: ['fecha', 'id'], movimientos: ['id'], cumplimiento: ['clave'], sociedad: ['cliente_rfc'],
};
const CORP_DOC_TIPOS = {
  constitutiva: 'Escritura constitutiva', reforma_estatutos: 'Reforma de estatutos', protocolizacion: 'Protocolización de acta',
  poder: 'Otorgamiento de poder', revocacion_poder: 'Revocación de poder', aumento_capital: 'Aumento de capital',
  disminucion_capital: 'Disminución de capital', transmision_acciones: 'Transmisión de acciones', fusion: 'Fusión', escision: 'Escisión',
  transformacion: 'Transformación', disolucion: 'Disolución / liquidación', titulo_accion: 'Título de acciones', acta_libro: 'Acta en libro', otro: 'Otro',
};

function corpRfcClave() { return _rfcReal || (clienteActual && clienteActual.rfc) || ''; }
function corpRfcFiscal() {
  return (typeof _modoDespacho !== 'undefined' && _modoDespacho && _modoDespacho.rfc_fiscal) || corpRfcImpreso(corpRfcClave());
}
function corpDb() { return _sbAuth || sbAuth; }
function corpHoy() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function corpFaltaTabla(error) {
  const t = ((error && (error.code || '')) + ' ' + (error && error.message || '')).toLowerCase();
  return /42p01|pgrst205|does not exist|schema cache|could not find the table/.test(t);
}

// ── Carga ───────────────────────────────────────────────────────────────────
async function corpCargar() {
  const rfc = corpRfcClave();
  const db = corpDb();
  const datos = { rfc, sociedad: null, falta: false, error: false };
  const claves = Object.keys(CORP_TABLAS);
  const res = await Promise.all(claves.map(k => sbTodo(() => {
    let q = db.from(CORP_TABLAS[k]).select('*').eq('cliente_rfc', rfc);
    for (const col of CORP_ORDEN[k]) q = q.order(col, { ascending: true });
    return q;
  })));
  claves.forEach((k, i) => {
    const r = res[i];
    if (r.error) { if (corpFaltaTabla(r.error)) datos.falta = true; else datos.error = true; console.warn('corporativo: no se pudo leer', k, r.error && r.error.code); }
    datos[k] = r.data || [];
  });
  datos.sociedad = datos.sociedad[0] || { cliente_rfc: rfc, capital_variable: true, cierre_ejercicio_mes: 12 };
  if (!datos.sociedad.razon_social && clienteActual && clienteActual.empresa && clienteActual.empresa !== rfc) {
    datos.sociedad = Object.assign({}, datos.sociedad, { _razonSugerida: clienteActual.empresa });
  }
  return datos;
}

async function renderCorporativo(tab) {
  const el = document.getElementById('corp-contenido');
  if (!el) return;
  corpEstilos();
  const pestaña = tab || (_corp && _corp.tab) || 'resumen';
  if (!_corp || _corp.rfc !== corpRfcClave() || !tab) {
    el.innerHTML = '<div style="text-align:center;padding:60px;color:var(--ink3);">⏳ Cargando…</div>';
    try { _corp = await corpCargar(); } catch (e) { console.warn('corporativo:', e && e.message); _corp = { falta: false, error: true, rfc: corpRfcClave() }; }
  }
  _corp.tab = pestaña;
  corpPintar();
}

function corpTab(t) { if (!_corp) return renderCorporativo(); _corp.tab = t; corpPintar(); }

function corpPintar() {
  const el = document.getElementById('corp-contenido');
  if (!el || !_corp) return;
  if (_corp.falta) {
    el.innerHTML = `<div class="card corp-vacio"><div style="font-size:34px">🏢</div><div class="card-title">Compliance corporativo aún no está listo en su cuenta</div>
      <div class="card-sub">Falta terminar la configuración en el servidor. Avise a soporte de ClickLaboral y lo activamos.</div></div>`;
    return;
  }
  if (_corp.error) {
    el.innerHTML = `<div class="card corp-vacio"><div class="card-title">No se pudo cargar la información corporativa</div>
      <div class="card-sub">Revise su conexión e intente de nuevo.</div><button class="btn btn-primary" onclick="renderCorporativo()">Reintentar</button></div>`;
    return;
  }
  const obligaciones = corpObligacionesActuales();
  const sem = corpSemaforo(obligaciones);
  const tabs = CORP_TABS.map(([k, n]) => `<button class="corp-tab${_corp.tab === k ? ' on' : ''}" onclick="corpTab('${k}')">${n}${k === 'resumen' && (sem.vencida + sem.proxima) ? ` <span class="corp-pill rojo">${sem.vencida + sem.proxima}</span>` : ''}</button>`).join('');
  const sufijo = /-S\d{2,3}$/.test(_corp.rfc) ? `<div class="corp-nota">Esta sucursal comparte RFC (${corpEsc(corpRfcFiscal())}) con otras. Los datos corporativos son de la sociedad: si ya los capturó en otra sucursal con el mismo RFC, no necesita repetirlos aquí.</div>` : '';
  const cuerpo = {
    resumen: corpVistaResumen, sociedad: corpVistaSociedad, socios: corpVistaSocios, organos: corpVistaOrganos,
    asambleas: corpVistaAsambleas, escrituras: corpVistaEscrituras, libro: corpVistaLibro,
  }[_corp.tab] || corpVistaResumen;
  el.innerHTML = `${sufijo}<div class="corp-tabs">${tabs}</div><div class="corp-cuerpo">${cuerpo(obligaciones, sem)}</div>
    <p class="corp-legal">${corpEsc(CORP_AVISO_LEGAL)}</p><div id="corp-modal" class="corp-modal" hidden></div>`;
}

function corpObligacionesActuales() {
  return corpObligaciones(Object.assign({}, _corp, { hoy: corpHoy() }));
}

// ── Vistas ──────────────────────────────────────────────────────────────────
const CORP_ESTADOS = {
  vencida: ['Vencida', 'rojo'], proxima: ['Próxima', 'ambar'], pendiente: ['Pendiente', 'gris'], info: ['Aviso', 'azul'], cumplida: ['Cumplida', 'verde'],
};
function corpBadge(estado) { const [t, c] = CORP_ESTADOS[estado] || [estado, 'gris']; return `<span class="corp-pill ${c}">${t}</span>`; }
function corpF(s) { return s ? corpEsc(new Date(String(s).slice(0, 10) + 'T12:00:00').toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })) : '—'; }

function corpVistaResumen(obligaciones, sem) {
  const s = _corp.sociedad;
  const cap = corpCapital(_corp.socios, s);
  const prox = _corp.asambleas.filter(a => a.estado !== 'cancelada' && a.estado !== 'celebrada' && a.fecha >= corpHoy()).sort((a, b) => a.fecha.localeCompare(b.fecha))[0];
  const color = { rojo: 'var(--red)', amarillo: 'var(--amber)', verde: 'var(--green)' }[sem.color];
  _corp._obs = obligaciones;
  const filas = obligaciones.map((o, i) => {
    const marcada = (_corp.cumplimiento || []).some(c => c.clave === o.clave);
    const btn = o.marcable ? (marcada ? `<button class="btn btn-ghost btn-sm" onclick="corpDesmarcar(${i})">Quitar marca</button>`
      : o.estado !== 'cumplida' ? `<button class="btn btn-ghost btn-sm" onclick="corpMarcar(${i})">✓ Marcar cumplida</button>` : '') : '';
    return `<div class="corp-ob ${o.estado}"><div class="corp-ob-main"><div class="corp-ob-tit">${corpBadge(o.estado)} ${corpEsc(o.titulo)}</div>
      <div class="corp-ob-det">${corpEsc(o.detalle || '')}${o.cumplidoFecha ? ' · Marcada el ' + corpF(o.cumplidoFecha) : ''}</div>
      ${o.fundamento ? `<div class="corp-ob-fund">${corpEsc(o.fundamento)}</div>` : ''}</div>
      <div class="corp-ob-lado">${o.vence ? `<div class="corp-ob-vence">${o.estado === 'cumplida' ? 'Vencía' : 'Vence'} ${corpF(o.vence)}</div>` : ''}${btn}</div></div>`;
  }).join('');
  return `<div class="stats-row corp-stats">
    <div class="stat-card"><div class="stat-label">Cumplimiento</div><div class="stat-value" style="color:${color}">${sem.pct}%</div><div class="stat-sub">${sem.cumplida} cumplidas de ${sem.cumplida + sem.pendiente + sem.proxima + sem.vencida}</div></div>
    <div class="stat-card"><div class="stat-label">Vencidas</div><div class="stat-value" style="color:var(--red)">${sem.vencida}</div><div class="stat-sub">Próximas (≤ 45 días): ${sem.proxima}</div></div>
    <div class="stat-card"><div class="stat-label">Socios</div><div class="stat-value">${cap.filas.length}</div><div class="stat-sub">${cap.beneficiarios.length} beneficiario(s) controlador(es)</div></div>
    <div class="stat-card"><div class="stat-label">Próxima asamblea</div><div class="stat-value" style="font-size:16px">${prox ? corpF(prox.fecha) : '—'}</div><div class="stat-sub">${prox ? corpEsc(CORP_TIPOS_ASAMBLEA[prox.tipo] || '') : 'Sin asambleas programadas'}</div></div>
  </div>
  <div class="card"><div class="card-title">${corpEsc(s.razon_social || 'Sociedad sin capturar')} ${s.tipo_sociedad ? '· ' + corpEsc(CORP_TIPOS_SOCIEDAD[s.tipo_sociedad].nombre) : ''}</div>
    <div class="card-sub">RFC ${corpEsc(corpRfcFiscal())}${s.folio_mercantil ? ' · Folio mercantil ' + corpEsc(s.folio_mercantil) : ''}${cap.capital ? ' · Capital social ' + corpFmtMoneda(cap.capital) : ''}</div>
    <div class="corp-acciones">
      <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('asamblea')">＋ Nueva asamblea</button>
      <button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('documento')">＋ Escritura</button>
      <button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('poder')">＋ Poder</button>
      <button class="btn btn-ghost btn-sm" onclick="corpImprimir('expediente')">🖨 Expediente corporativo</button>
    </div></div>
  <div class="card" style="margin-top:14px"><div class="card-title">Calendario de obligaciones corporativas</div>
    <div class="card-sub">Se calcula con lo que captura en cada pestaña. Lo que no puede saber el sistema (publicaciones, avisos al SAT) márquelo como cumplido.</div>
    ${filas || '<div class="corp-vacio-mini">Sin obligaciones pendientes. 🎉</div>'}</div>`;
}

function corpVistaSociedad() {
  const s = _corp.sociedad;
  const fila = (l, v) => `<div class="corp-dato"><span>${l}</span><strong>${v || '—'}</strong></div>`;
  const libro = (v, n) => `<span class="corp-pill ${v ? 'verde' : 'gris'}">${v ? '✓' : '✗'} ${n}</span>`;
  const conv = corpReglaConvocatoria(s, 'ordinaria');
  return `<div class="card"><div class="corp-card-head"><div><div class="card-title">Datos de la sociedad</div><div class="card-sub">Según la escritura constitutiva y sus reformas.</div></div>
    <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('sociedad')">✏️ Editar</button></div>
    <div class="corp-datos">
      ${fila('Razón social', corpEsc(s.razon_social || s._razonSugerida))}
      ${fila('Tipo', s.tipo_sociedad ? corpEsc(CORP_TIPOS_SOCIEDAD[s.tipo_sociedad].nombre) + (s.capital_variable ? ' de capital variable' : '') : '')}
      ${fila('RFC', corpEsc(corpRfcFiscal()))}
      ${fila('Constitución', s.fecha_constitucion ? corpF(s.fecha_constitucion) + (s.escritura_numero ? ' · Escritura ' + corpEsc(s.escritura_numero) : '') : '')}
      ${fila('Notario', [s.notario, s.notaria_numero ? 'Notaría ' + s.notaria_numero : '', s.notaria_lugar].filter(Boolean).map(corpEsc).join(' · '))}
      ${fila('Folio mercantil electrónico', corpEsc(s.folio_mercantil))}
      ${fila('Domicilio social', corpEsc(s.domicilio_social))}
      ${fila('Duración', corpEsc(s.duracion))}
      ${fila('Capital fijo / variable', s.capital_fijo != null || s.capital_variable_monto != null ? corpFmtMoneda(s.capital_fijo) + ' / ' + corpFmtMoneda(s.capital_variable_monto) : '')}
      ${fila('Valor nominal', s.valor_nominal != null ? corpFmtMoneda(s.valor_nominal) : '')}
      ${fila('Cierre del ejercicio', CORP_MESES[(s.cierre_ejercicio_mes || 12) - 1])}
      ${fila('Administración', corpEsc({ administrador_unico: 'Administrador único', consejo: 'Consejo de administración', gerente_unico: 'Gerente único', consejo_gerentes: 'Consejo de gerentes' }[s.organo_administracion] || ''))}
      ${fila('Extranjeros', corpEsc({ exclusion: 'Cláusula de exclusión', admision: 'Cláusula de admisión' }[s.clausula_extranjeros] || ''))}
      ${fila('Convocatoria', conv.dias != null ? `${conv.dias} días${conv.habiles ? ' hábiles' : ''} · ${conv.certeza === 'estatutos' ? 'según estatutos' : conv.certeza === 'ley' ? 'regla supletoria' : 'referencia: confírmelo en sus estatutos'}` : 'Según estatutos')}
    </div>
    ${s.objeto_social ? `<div class="corp-objeto"><span>Objeto social</span><p>${corpEsc(s.objeto_social)}</p></div>` : ''}
    <div class="corp-libros"><span>Libros corporativos al corriente:</span>
      ${libro(s.libro_actas_asambleas, 'Actas de asambleas')} ${libro(s.libro_registro_acciones, s.tipo_sociedad === 'srl' ? 'Especial de socios' : 'Registro de acciones')}
      ${s.capital_variable ? libro(s.libro_variaciones_capital, 'Variaciones de capital') : ''} ${s.organo_administracion === 'consejo' ? libro(s.libro_actas_consejo, 'Actas de consejo') : ''}
      ${libro(s.inscrita_rnie, 'Inscrita en RNIE')}</div></div>`;
}

function corpVistaSocios() {
  const cap = corpCapital(_corp.socios, _corp.sociedad);
  const inactivos = _corp.socios.filter(s => s.activo === false);
  const bc = { marcado: '<span class="corp-pill morado">Beneficiario controlador</span>', posible: `<span class="corp-pill ambar">Posible B.C. (≥${cap.umbral}%)</span>`, cadena: '<span class="corp-pill azul">Revisar cadena</span>' };
  const filas = cap.filas.map(f => `<tr><td><strong>${corpEsc(f.nombre)}</strong><div class="corp-mini">${corpEsc(f.rfc_socio || 'Sin RFC')} · ${f.tipo_persona === 'moral' ? 'Persona moral' : 'Persona física'}${f.nacionalidad ? ' · ' + corpEsc(f.nacionalidad) : ''}</div></td>
    <td class="num">${corpFmtNum(cap.porAcciones ? f.acciones : f.participacion)}${f.serie ? ' <span class="corp-mini">Serie ' + corpEsc(f.serie) + '</span>' : ''}</td>
    <td class="num">${f.aportacion != null ? corpFmtMoneda(f.aportacion) : '—'}</td>
    <td><div class="corp-barra"><div style="width:${Math.min(100, f.pct).toFixed(2)}%"></div></div><span class="corp-mini">${f.pct.toFixed(2)}%</span></td>
    <td>${bc[f.bc] || ''}</td>
    <td class="corp-acc"><button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('socio','${f.id}')">Editar</button></td></tr>`).join('');
  return `<div class="card"><div class="corp-card-head"><div><div class="card-title">Socios y estructura de capital</div>
    <div class="card-sub">${cap.porAcciones ? 'Participación por número de acciones' : 'Participación por aportación (partes sociales)'} · Total: ${corpFmtNum(cap.total)}</div></div>
    <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('socio')">＋ Agregar socio</button></div>
    ${cap.avisos.map(a => `<div class="corp-nota ambar">⚠️ ${corpEsc(a)}</div>`).join('')}
    <div class="corp-tabla-wrap"><table class="corp-tabla"><thead><tr><th>Socio</th><th class="num">${cap.porAcciones ? 'Acciones' : 'Partes'}</th><th class="num">Aportación</th><th>Participación</th><th></th><th></th></tr></thead>
    <tbody>${filas || '<tr><td colspan="6" class="corp-vacio-mini">Agregue a los socios o accionistas.</td></tr>'}</tbody></table></div>
    ${inactivos.length ? `<div class="corp-mini" style="margin-top:8px">Socios dados de baja: ${inactivos.map(s => `<a href="#" onclick="corpAbrirForm('socio','${s.id}');return false">${corpEsc(s.nombre)}</a>`).join(', ')}</div>` : ''}
  </div>
  <div class="card" style="margin-top:14px"><div class="card-title">Beneficiario controlador</div>
    <div class="card-sub">CFF Arts. 32-B Ter a 32-B Quinquies. El sistema marca como posible a quien tiene ${cap.umbral}% o más (umbral de la RMF; confírmelo con su contador). También califica quien controla por otros medios (contrato, derechos de voto, poder de decisión): márquelo a mano en su ficha. Si nadie califica, se considera al administrador único o a los consejeros.</div>
    ${cap.beneficiarios.length ? cap.beneficiarios.map(b => `<div class="corp-dato"><span>${corpEsc(b.nombre)}</span><strong>${b.pct.toFixed(2)}% · ${b.bc === 'marcado' ? 'identificado' : 'por confirmar'}</strong></div>`).join('') : '<div class="corp-vacio-mini">Ningún beneficiario identificado.</div>'}
    ${cap.cadenas.length ? `<div class="corp-nota azul">Socios persona moral con ${cap.umbral}% o más: ${cap.cadenas.map(c => corpEsc(c.nombre)).join(', ')}. Identifique a las personas físicas que los controlan (cadena de titularidad).</div>` : ''}
  </div>`;
}

function corpVistaOrganos() {
  const cargos = _corp.cargos.slice().sort((a, b) => (b.vigente !== false) - (a.vigente !== false));
  const hoy = corpHoy();
  const fCargo = cargos.map(c => `<tr class="${c.vigente === false ? 'corp-inactivo' : ''}"><td><strong>${corpEsc(c.nombre)}</strong></td><td>${corpEsc(corpCargoNombre(c.cargo))}</td>
    <td>${corpF(c.fecha_nombramiento)}</td><td>${c.fecha_termino ? corpF(c.fecha_termino) + (c.fecha_termino < hoy && c.vigente !== false ? ' <span class="corp-pill rojo">Vencido</span>' : '') : 'Indefinido'}</td>
    <td>${c.vigente === false ? '<span class="corp-pill gris">Concluido</span>' : '<span class="corp-pill verde">Vigente</span>'}</td>
    <td class="corp-acc"><button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('cargo','${c.id}')">Editar</button></td></tr>`).join('');
  const fPoder = _corp.poderes.map(p => {
    const estado = p.revocado ? '<span class="corp-pill gris">Revocado</span>' : p.vigencia_hasta && p.vigencia_hasta < hoy ? '<span class="corp-pill rojo">Vencido</span>'
      : p.vigencia_hasta && corpDiasEntre(hoy, p.vigencia_hasta) <= 60 ? '<span class="corp-pill ambar">Por vencer</span>' : '<span class="corp-pill verde">Vigente</span>';
    return `<tr class="${p.revocado ? 'corp-inactivo' : ''}"><td><strong>${corpEsc(p.apoderado)}</strong>${p.mancomunado ? ' <span class="corp-mini">mancomunado</span>' : ''}</td>
      <td>${(p.facultades || []).map(f => `<span class="corp-chip">${corpEsc(CORP_FACULTADES[f] || f)}</span>`).join(' ') || '—'}</td>
      <td>${p.escritura_numero ? 'Esc. ' + corpEsc(p.escritura_numero) + '<br>' : ''}<span class="corp-mini">${corpF(p.fecha_otorgamiento)}</span></td>
      <td>${p.vigencia_hasta ? corpF(p.vigencia_hasta) : 'Sin vencimiento'}</td><td>${estado} ${p.inscrito_rpc ? '<span class="corp-pill azul">RPC</span>' : ''}</td>
      <td class="corp-acc"><button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('poder','${p.id}')">Editar</button></td></tr>`;
  }).join('');
  return `<div class="card"><div class="corp-card-head"><div><div class="card-title">Administración, consejo y vigilancia</div><div class="card-sub">Administrador único o consejo, comisarios, gerentes y directivos.</div></div>
    <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('cargo')">＋ Nombramiento</button></div>
    <div class="corp-tabla-wrap"><table class="corp-tabla"><thead><tr><th>Nombre</th><th>Cargo</th><th>Nombramiento</th><th>Término</th><th>Estado</th><th></th></tr></thead>
    <tbody>${fCargo || '<tr><td colspan="6" class="corp-vacio-mini">Sin nombramientos capturados.</td></tr>'}</tbody></table></div></div>
  <div class="card" style="margin-top:14px"><div class="corp-card-head"><div><div class="card-title">Poderes</div><div class="card-sub">Quién puede representar a la sociedad, con qué facultades y hasta cuándo.</div></div>
    <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('poder')">＋ Poder</button></div>
    <div class="corp-tabla-wrap"><table class="corp-tabla"><thead><tr><th>Apoderado</th><th>Facultades</th><th>Instrumento</th><th>Vigencia</th><th>Estado</th><th></th></tr></thead>
    <tbody>${fPoder || '<tr><td colspan="6" class="corp-vacio-mini">Sin poderes capturados.</td></tr>'}</tbody></table></div></div>`;
}

function corpVistaAsambleas() {
  const s = _corp.sociedad;
  const lista = _corp.asambleas.slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const tarjetas = lista.map(a => {
    const q = corpQuorum({ tipoSociedad: corpTipo(s), tipoAsamblea: a.tipo, convocatoria: a.convocatoria, presentes: a.acciones_presentes, total: a.acciones_totales });
    const conv = corpRevisarConvocatoria(s, a);
    const estado = { planeada: ['Planeada', 'gris'], convocada: ['Convocada', 'azul'], celebrada: ['Celebrada', 'verde'], cancelada: ['Cancelada', 'gris'] }[a.estado] || ['', 'gris'];
    const marcas = a.estado === 'celebrada' ? [
      [a.en_libro, 'En libro'], ...(a.requiere_protocolizacion || a.tipo === 'extraordinaria' ? [[a.protocolizada, 'Protocolizada'], [a.inscrita_rpc, 'Inscrita RPC']] : []),
    ].map(([v, t]) => `<span class="corp-pill ${v ? 'verde' : 'ambar'}">${v ? '✓' : '⏳'} ${t}</span>`).join(' ') : '';
    const quorum = a.acciones_totales ? `<span class="corp-pill ${q.instalada === true ? 'verde' : q.instalada === false ? 'rojo' : 'gris'}">Quórum ${q.pct.toFixed(1)}%${q.instalada === false ? ' — insuficiente' : ''}</span>` : '';
    const convAviso = conv.aplica && conv.ok === false && a.estado !== 'cancelada' ? `<div class="corp-nota ambar">⚠️ ${corpEsc(conv.texto)}</div>` : conv.aplica && a.estado === 'planeada' && conv.fechaLimite ? `<div class="corp-mini">📣 ${corpEsc(conv.texto)}</div>` : '';
    const unanime = a.convocatoria === 'unanime_fuera';
    return `<div class="corp-asamblea"><div class="corp-asamblea-head"><div><div class="corp-ob-tit">${corpEsc(CORP_TIPOS_ASAMBLEA[a.tipo] || a.tipo)}${a.ejercicio ? ' · ejercicio ' + corpEsc(a.ejercicio) : ''}</div>
      <div class="corp-mini">${corpF(a.fecha)}${a.hora ? ' · ' + corpEsc(a.hora) : ''}${a.lugar ? ' · ' + corpEsc(a.lugar) : ''} · ${corpEsc({ primera: '1ª convocatoria', segunda: '2ª convocatoria', totalitaria: 'Totalitaria (100%)', unanime_fuera: 'Resoluciones unánimes fuera de asamblea' }[a.convocatoria] || '')}</div></div>
      <div><span class="corp-pill ${estado[1]}">${estado[0]}</span> ${quorum}</div></div>
      ${a.orden_del_dia ? `<div class="corp-orden">${corpListaOrden(a.orden_del_dia).map((o, i) => `<div>${corpRomano(i + 1)}. ${corpEsc(o)}</div>`).join('')}</div>` : ''}
      ${convAviso}${marcas ? `<div style="margin-top:6px">${marcas}</div>` : ''}
      <div class="corp-acciones">
        <button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('asamblea','${a.id}')">✏️ Editar</button>
        ${unanime ? `<button class="btn btn-ghost btn-sm" onclick="corpImprimir('resoluciones','${a.id}')">🖨 Resoluciones unánimes</button>`
        : `${a.convocatoria === 'totalitaria' || a.tipo === 'consejo' ? '' : `<button class="btn btn-ghost btn-sm" onclick="corpImprimir('convocatoria','${a.id}')">🖨 Convocatoria</button>`}
        ${a.tipo === 'consejo' ? '' : `<button class="btn btn-ghost btn-sm" onclick="corpImprimir('lista','${a.id}')">🖨 Lista de asistencia</button>`}
        <button class="btn btn-ghost btn-sm" onclick="corpImprimir('acta','${a.id}')">🖨 Acta</button>`}
      </div></div>`;
  }).join('');
  return `<div class="card"><div class="corp-card-head"><div><div class="card-title">Asambleas y sesiones de consejo</div>
    <div class="card-sub">Planee, convoque y documente. El sistema revisa el plazo de la convocatoria y el quórum con las reglas supletorias de la LGSM; sus estatutos mandan.</div></div>
    <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('asamblea')">＋ Nueva asamblea</button></div>
    ${tarjetas || '<div class="corp-vacio-mini">Sin asambleas registradas. Empiece por la asamblea ordinaria anual.</div>'}</div>`;
}

function corpVistaEscrituras() {
  const docs = _corp.documentos.slice().sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
  const filas = docs.map(d => `<tr><td><strong>${corpEsc(d.titulo)}</strong><div class="corp-mini">${corpEsc(CORP_DOC_TIPOS[d.tipo] || d.tipo)}</div></td>
    <td>${d.numero_instrumento ? corpEsc(d.numero_instrumento) : '—'}<div class="corp-mini">${corpF(d.fecha)}</div></td>
    <td>${[d.notario, d.notaria_numero ? 'Notaría ' + d.notaria_numero : '', d.notaria_lugar].filter(Boolean).map(corpEsc).join(' · ') || '—'}</td>
    <td>${d.inscrito_rpc ? `<span class="corp-pill verde">Inscrita</span><div class="corp-mini">${corpEsc(d.folio_mercantil || '')} ${d.fecha_inscripcion ? corpF(d.fecha_inscripcion) : ''}</div>` : CORP_DOCS_INSCRIBIBLES.includes(d.tipo) ? '<span class="corp-pill ambar">Sin inscribir</span>' : '—'}</td>
    <td>${d.archivo_path ? `<button class="btn btn-ghost btn-sm" onclick="corpVerArchivo('${d.id}')">📄 Ver</button>` : '<span class="corp-mini">Sin archivo</span>'}</td>
    <td class="corp-acc"><button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('documento','${d.id}')">Editar</button></td></tr>`).join('');
  return `<div class="card"><div class="corp-card-head"><div><div class="card-title">Escrituras e instrumentos notariales</div>
    <div class="card-sub">Constitutiva, reformas, protocolizaciones, poderes, aumentos de capital… Suba el PDF: queda en un almacén privado y no se puede sobrescribir ni borrar desde el portal.</div></div>
    <button class="btn btn-primary btn-sm" onclick="corpAbrirForm('documento')">＋ Escritura o documento</button></div>
    <div class="corp-tabla-wrap"><table class="corp-tabla"><thead><tr><th>Documento</th><th>Instrumento</th><th>Notario</th><th>Registro Público</th><th>Archivo</th><th></th></tr></thead>
    <tbody>${filas || '<tr><td colspan="6" class="corp-vacio-mini">Empiece por la escritura constitutiva.</td></tr>'}</tbody></table></div></div>`;
}

function corpVistaLibro() {
  const movs = _corp.movimientos.slice().sort((a, b) => a.id - b.id);
  const anulados = new Set(movs.filter(m => m.tipo === 'anulacion').map(m => m.anula_id));
  const filas = movs.map(m => `<tr class="${anulados.has(m.id) ? 'corp-anulado' : ''}"><td>#${corpEsc(m.id)}</td><td>${corpF(m.fecha)}</td>
    <td>${corpEsc(corpMovNombre(m.tipo))}${m.anula_id ? ' de #' + corpEsc(m.anula_id) : ''}</td><td>${corpEsc(m.socio_origen || '')}</td><td>${corpEsc(m.socio_destino || '')}</td>
    <td class="num">${m.acciones != null ? corpFmtNum(m.acciones) : ''}</td><td class="num">${m.monto != null ? corpFmtMoneda(m.monto) : ''}</td>
    <td><span class="corp-mini">${corpEsc(m.notas || '')}</span></td>
    <td class="corp-acc">${m.tipo !== 'anulacion' && !anulados.has(m.id) ? `<button class="btn btn-ghost btn-sm" onclick="corpAbrirForm('anulacion','${m.id}')">Anular</button>` : ''}</td></tr>`).join('');
  return `<div class="card"><div class="corp-card-head"><div><div class="card-title">${_corp.sociedad.tipo_sociedad === 'srl' ? 'Libro especial de socios' : 'Libro de registro de acciones'} y variaciones de capital</div>
    <div class="card-sub">Registro solo-agregar con sello de tiempo del servidor: nada se edita ni se borra. Para corregir, anule el asiento con un motivo y capture el correcto. Cada asiento genera el aviso al SAT y la actualización del beneficiario controlador en el calendario.</div></div>
    <div class="corp-acciones" style="margin:0"><button class="btn btn-ghost btn-sm" onclick="corpImprimir('libro')">🖨 Imprimir</button><button class="btn btn-primary btn-sm" onclick="corpAbrirForm('movimiento')">＋ Asiento</button></div></div>
    <div class="corp-tabla-wrap"><table class="corp-tabla"><thead><tr><th>#</th><th>Fecha</th><th>Movimiento</th><th>De</th><th>A</th><th class="num">Acciones</th><th class="num">Monto</th><th>Notas</th><th></th></tr></thead>
    <tbody>${filas || '<tr><td colspan="9" class="corp-vacio-mini">Sin asientos. Registre la suscripción inicial de cada socio.</td></tr>'}</tbody></table></div>
    <div class="corp-mini" style="margin-top:8px">Los asientos no cambian la tabla de socios: actualice también la participación en "Socios y capital".</div></div>`;
}

// ── Formularios ────────────────────────────────────────────────────────────
const CORP_OP_SOCIEDAD = Object.entries(CORP_TIPOS_SOCIEDAD).map(([k, v]) => [k, v.nombre + (v.siglas ? ' (' + v.siglas + ')' : '')]);
const CORP_FORMS = {
  sociedad: { titulo: 'Datos de la sociedad', tabla: 'corp_sociedad', campos: [
    ['razon_social', 'Razón social', 'text', { req: true, ancho: 2 }], ['tipo_sociedad', 'Tipo de sociedad', 'select', { op: CORP_OP_SOCIEDAD, req: true }],
    ['capital_variable', 'De capital variable', 'check'], ['fecha_constitucion', 'Fecha de constitución', 'date'], ['escritura_numero', 'Escritura constitutiva (número)', 'text'],
    ['notario', 'Notario', 'text'], ['notaria_numero', 'Notaría número', 'text'], ['notaria_lugar', 'Ciudad de la notaría', 'text'],
    ['folio_mercantil', 'Folio mercantil electrónico', 'text'], ['domicilio_social', 'Domicilio social (ciudad, estado)', 'text', { ancho: 2 }],
    ['objeto_social', 'Objeto social (resumen)', 'textarea', { ancho: 2 }], ['duracion', 'Duración', 'text'],
    ['capital_fijo', 'Capital mínimo fijo ($)', 'number'], ['capital_variable_monto', 'Capital variable ($)', 'number'], ['valor_nominal', 'Valor nominal por acción ($)', 'number'],
    ['cierre_ejercicio_mes', 'Mes de cierre del ejercicio', 'select', { op: CORP_MESES.map((m, i) => [String(i + 1), m]) }],
    ['organo_administracion', 'Órgano de administración', 'select', { op: [['administrador_unico', 'Administrador único'], ['consejo', 'Consejo de administración'], ['gerente_unico', 'Gerente único'], ['consejo_gerentes', 'Consejo de gerentes']] }],
    ['clausula_extranjeros', 'Cláusula de extranjeros', 'select', { op: [['exclusion', 'Exclusión de extranjeros'], ['admision', 'Admisión de extranjeros']] }],
    ['dias_convocatoria', 'Días de anticipación de la convocatoria según estatutos (vacío = ley)', 'number'],
    ['libro_actas_asambleas', 'Libro de actas de asambleas al corriente', 'check'], ['libro_registro_acciones', 'Libro de registro de acciones / especial de socios al corriente', 'check'],
    ['libro_variaciones_capital', 'Libro de variaciones de capital al corriente', 'check'], ['libro_actas_consejo', 'Libro de actas de consejo al corriente', 'check'],
    ['inscrita_rnie', 'Inscrita en el Registro Nacional de Inversiones Extranjeras', 'check'], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  socio: { titulo: 'Socio o accionista', tabla: 'corp_socios', lista: 'socios', campos: [
    ['nombre', 'Nombre o razón social', 'text', { req: true, ancho: 2 }], ['tipo_persona', 'Tipo de persona', 'select', { op: [['fisica', 'Persona física'], ['moral', 'Persona moral']], req: true }],
    ['rfc_socio', 'RFC', 'text'], ['nacionalidad', 'Nacionalidad', 'text', { ph: 'Mexicana' }], ['domicilio', 'Domicilio', 'text'],
    ['acciones', 'Acciones (o partes sociales)', 'number'], ['serie', 'Serie / clase', 'text'], ['aportacion', 'Aportación ($)', 'number'],
    ['fecha_ingreso', 'Fecha de ingreso', 'date'], ['beneficiario_controlador', 'Es beneficiario controlador (control directo o por otros medios)', 'check', { ancho: 2 }],
    ['activo', 'Socio activo (desmarque si vendió o salió)', 'check', { def: true, ancho: 2 }], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  cargo: { titulo: 'Nombramiento', tabla: 'corp_cargos', lista: 'cargos', campos: [
    ['nombre', 'Nombre', 'text', { req: true }], ['cargo', 'Cargo', 'select', { op: Object.entries(CORP_CARGOS), req: true }],
    ['fecha_nombramiento', 'Fecha de nombramiento', 'date'], ['fecha_termino', 'Fecha de término (si tiene)', 'date'],
    ['asamblea_id', 'Asamblea que lo nombró', 'asamblea'], ['vigente', 'Vigente', 'check', { def: true }], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  poder: { titulo: 'Poder', tabla: 'corp_poderes', lista: 'poderes', campos: [
    ['apoderado', 'Apoderado', 'text', { req: true, ancho: 2 }], ['facultades', 'Facultades', 'multi', { op: Object.entries(CORP_FACULTADES), ancho: 2 }],
    ['mancomunado', 'Debe ejercerse en forma mancomunada', 'check', { ancho: 2 }], ['escritura_numero', 'Escritura (número)', 'text'], ['notario', 'Notario', 'text'],
    ['fecha_otorgamiento', 'Fecha de otorgamiento', 'date'], ['vigencia_hasta', 'Vigente hasta (vacío = sin vencimiento)', 'date'],
    ['inscrito_rpc', 'Inscrito en el Registro Público de Comercio', 'check'], ['documento_id', 'Escritura en el expediente', 'documento'],
    ['revocado', 'Revocado', 'check'], ['fecha_revocacion', 'Fecha de revocación', 'date'], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  asamblea: { titulo: 'Asamblea', tabla: 'corp_asambleas', lista: 'asambleas', campos: [
    ['tipo', 'Tipo', 'select', { op: Object.entries(CORP_TIPOS_ASAMBLEA), req: true }], ['ejercicio', 'Ejercicio que aprueba (anual)', 'number'],
    ['fecha', 'Fecha', 'date', { req: true }], ['hora', 'Hora', 'text', { ph: '10:00' }], ['lugar', 'Lugar', 'text', { ancho: 2 }],
    ['convocatoria', 'Forma', 'select', { op: [['primera', 'Primera convocatoria'], ['segunda', 'Segunda convocatoria'], ['totalitaria', 'Totalitaria (100% presente, sin convocatoria)'], ['unanime_fuera', 'Resoluciones unánimes fuera de asamblea']] }],
    ['convocatoria_fecha', 'Fecha de publicación de la convocatoria', 'date'],
    ['convocatoria_medio', 'Medio', 'select', { op: [['psm', 'Sistema electrónico de la SE (PSM)'], ['carta_certificada', 'Carta certificada'], ['correo', 'Correo electrónico'], ['otro', 'Otro (estatutos)']] }],
    ['convocatoria_folio', 'Folio de publicación', 'text'],
    ['orden_del_dia', 'Orden del día (un punto por renglón)', 'textarea', { ancho: 2 }],
    ['_asistentes', 'Asistencia', 'asistentes', { ancho: 2 }],
    ['acciones_presentes', 'Acciones (o consejeros) presentes', 'number'], ['acciones_totales', 'Total de acciones (o consejeros)', 'number'],
    ['_quorum', '', 'quorum', { ancho: 2 }],
    ['presidente', 'Presidente', 'text'], ['secretario', 'Secretario', 'text'], ['escrutador', 'Escrutador', 'text'],
    ['estado', 'Estado', 'select', { op: [['planeada', 'Planeada'], ['convocada', 'Convocada'], ['celebrada', 'Celebrada'], ['cancelada', 'Cancelada']] }],
    ['resoluciones', 'Resoluciones (separe cada una con un renglón en blanco)', 'textarea', { ancho: 2, filas: 6 }],
    ['en_libro', 'Acta asentada en el libro', 'check'], ['requiere_protocolizacion', 'Requiere protocolización', 'check'],
    ['protocolizada', 'Protocolizada ante notario', 'check'], ['inscrita_rpc', 'Inscrita en el Registro Público de Comercio', 'check'],
    ['documento_id', 'Escritura de protocolización', 'documento'], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  documento: { titulo: 'Escritura o documento', tabla: 'corp_documentos', lista: 'documentos', campos: [
    ['titulo', 'Título', 'text', { req: true, ancho: 2 }], ['tipo', 'Tipo', 'select', { op: Object.entries(CORP_DOC_TIPOS), req: true }],
    ['numero_instrumento', 'Número de escritura / instrumento', 'text'], ['fecha', 'Fecha', 'date'], ['notario', 'Notario', 'text'],
    ['notaria_numero', 'Notaría número', 'text'], ['notaria_lugar', 'Ciudad', 'text'], ['inscrito_rpc', 'Inscrito en el Registro Público de Comercio', 'check'],
    ['folio_mercantil', 'Folio mercantil', 'text'], ['fecha_inscripcion', 'Fecha de inscripción', 'date'], ['asamblea_id', 'Asamblea relacionada', 'asamblea'],
    ['_archivo', 'Archivo (PDF, JPG o PNG, máx. 20 MB)', 'archivo', { ancho: 2 }], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  movimiento: { titulo: 'Asiento en el libro de registro', tabla: 'corp_movimientos', lista: 'movimientos', soloAgregar: true, campos: [
    ['fecha', 'Fecha', 'date', { req: true }], ['tipo', 'Movimiento', 'select', { op: Object.entries(CORP_MOVIMIENTOS).filter(([k]) => k !== 'anulacion'), req: true }],
    ['socio_origen', 'De (cedente)', 'socio'], ['socio_destino', 'A (adquirente / suscriptor)', 'socio'], ['acciones', 'Acciones / partes', 'number'],
    ['serie', 'Serie', 'text'], ['titulos', 'Títulos (números)', 'text'], ['monto', 'Monto ($)', 'number'],
    ['asamblea_id', 'Asamblea que lo aprobó', 'asamblea'], ['notas', 'Notas', 'textarea', { ancho: 2 }],
  ] },
  anulacion: { titulo: 'Anular asiento', tabla: 'corp_movimientos', lista: 'movimientos', soloAgregar: true, campos: [
    ['fecha', 'Fecha de la anulación', 'date', { req: true }], ['notas', 'Motivo (obligatorio)', 'textarea', { req: true, ancho: 2 }],
  ] },
};

function corpCampoHtml(campo, valor) {
  const [k, l, t, o = {}] = campo;
  const id = 'corpf-' + k;
  const req = o.req ? ' <span style="color:var(--red)">*</span>' : '';
  const cls = 'corp-campo' + (o.ancho === 2 ? ' ancho' : '');
  const v = valor === undefined || valor === null ? (o.def !== undefined ? o.def : '') : valor;
  const opciones = (lista, sel) => '<option value="">—</option>' + lista.map(([val, txt]) => `<option value="${corpEsc(val)}"${String(sel) === String(val) ? ' selected' : ''}>${corpEsc(txt)}</option>`).join('');
  switch (t) {
    case 'check': return `<label class="${cls} corp-check"><input type="checkbox" id="${id}"${v === true || v === 'true' ? ' checked' : ''}> ${corpEsc(l)}</label>`;
    case 'textarea': return `<label class="${cls}"><span>${corpEsc(l)}${req}</span><textarea id="${id}" rows="${o.filas || 3}">${corpEsc(v)}</textarea></label>`;
    case 'select': return `<label class="${cls}"><span>${corpEsc(l)}${req}</span><select id="${id}">${opciones(o.op, v)}</select></label>`;
    case 'multi': return `<div class="${cls}"><span>${corpEsc(l)}</span><div class="corp-multi">${o.op.map(([val, txt]) => `<label><input type="checkbox" data-multi="${k}" value="${corpEsc(val)}"${(v || []).includes(val) ? ' checked' : ''}> ${corpEsc(txt)}</label>`).join('')}</div></div>`;
    case 'asamblea': return `<label class="${cls}"><span>${corpEsc(l)}</span><select id="${id}">${opciones(_corp.asambleas.map(a => [a.id, corpFechaLarga(a.fecha) + ' · ' + (CORP_TIPOS_ASAMBLEA[a.tipo] || '')]), v)}</select></label>`;
    case 'documento': return `<label class="${cls}"><span>${corpEsc(l)}</span><select id="${id}">${opciones(_corp.documentos.map(d => [d.id, d.titulo + (d.numero_instrumento ? ' · ' + d.numero_instrumento : '')]), v)}</select></label>`;
    case 'socio': return `<label class="${cls}"><span>${corpEsc(l)}</span><input id="${id}" list="corp-socios-lista" value="${corpEsc(v)}" autocomplete="off"></label>`;
    case 'archivo': return `<label class="${cls}"><span>${corpEsc(l)}</span>${v ? `<div class="corp-mini">Archivo actual: ${corpEsc(v)} (uno nuevo lo reemplaza en la ficha; el anterior se conserva en el almacén)</div>` : ''}<input type="file" id="${id}" accept="application/pdf,image/jpeg,image/png"></label>`;
    case 'quorum': return `<div class="${cls}" id="corp-quorum-vista"></div>`;
    case 'asistentes': return `<div class="${cls}" id="corp-asistentes"></div>`;
    default: return `<label class="${cls}"><span>${corpEsc(l)}${req}</span><input id="${id}" type="${t === 'number' ? 'number' : t === 'date' ? 'date' : 'text'}"${t === 'number' ? ' step="any" min="0"' : ''} value="${corpEsc(v)}"${o.ph ? ` placeholder="${corpEsc(o.ph)}"` : ''}></label>`;
  }
}

function corpRegistro(tipo, id) {
  const f = CORP_FORMS[tipo];
  if (tipo === 'sociedad') return _corp.sociedad;
  if (!id || tipo === 'anulacion') return null;
  return (_corp[f.lista] || []).find(x => String(x.id) === String(id)) || null;
}

function corpAbrirForm(tipo, id) {
  const f = CORP_FORMS[tipo];
  const modal = document.getElementById('corp-modal');
  if (!f || !modal) return;
  let reg = corpRegistro(tipo, id) || {};
  if (tipo === 'sociedad' && !reg.razon_social && reg._razonSugerida) reg = Object.assign({}, reg, { razon_social: reg._razonSugerida });
  if (!id && tipo === 'asamblea') reg = { tipo: 'ordinaria_anual', convocatoria: 'primera', estado: 'planeada', convocatoria_medio: 'psm', ejercicio: new Date().getFullYear() - 1 };
  if (tipo === 'anulacion') reg = { fecha: corpHoy() };
  if (!id && tipo === 'movimiento') reg = { fecha: corpHoy() };
  const orig = tipo === 'anulacion' ? corpRegistro('movimiento', id) : null;
  const borrar = id && !f.soloAgregar && tipo !== 'sociedad'
    ? `<button class="btn btn-ghost btn-sm corp-borrar" onclick="corpBorrar('${tipo}','${corpEsc(id)}')">🗑 Borrar</button>` : '<span></span>';
  modal.innerHTML = `<div class="corp-modal-caja" role="dialog" aria-modal="true" aria-label="${corpEsc(f.titulo)}">
    <div class="corp-modal-head"><strong>${id && tipo !== 'anulacion' ? 'Editar' : tipo === 'anulacion' ? '' : 'Nuevo:'} ${corpEsc(f.titulo.toLowerCase())}</strong><button class="corp-x" onclick="corpCerrarForm()" aria-label="Cerrar">✕</button></div>
    ${orig ? `<div class="corp-nota">Se anulará el asiento #${corpEsc(orig.id)} (${corpEsc(corpMovNombre(orig.tipo))} del ${corpF(orig.fecha)}). Queda visible y tachado en el libro.</div>` : ''}
    ${f.soloAgregar && tipo === 'movimiento' ? '<div class="corp-nota">Los asientos no se pueden editar ni borrar después de guardarlos. Revise antes de guardar.</div>' : ''}
    <div class="corp-form">${f.campos.map(c => corpCampoHtml(c, c[2] === 'archivo' ? reg.archivo_nombre : reg[c[0]])).join('')}</div>
    <datalist id="corp-socios-lista">${_corp.socios.map(s => `<option value="${corpEsc(s.nombre)}">`).join('')}</datalist>
    <div id="corp-form-error" class="corp-error" hidden></div>
    <div class="corp-modal-pie">${borrar}<div><button class="btn btn-ghost" onclick="corpCerrarForm()">Cancelar</button>
      <button class="btn btn-primary" id="corp-guardar" onclick="corpGuardarForm('${tipo}','${id ? corpEsc(id) : ''}')">Guardar</button></div></div></div>`;
  modal.hidden = false;
  if (tipo === 'asamblea') corpPrepararAsamblea(reg);
  const primero = modal.querySelector('input,select,textarea');
  if (primero) primero.focus();
}
function corpCerrarForm() { const m = document.getElementById('corp-modal'); if (m) { m.hidden = true; m.innerHTML = ''; } }

// Asistencia: casillas por socio; suma las acciones presentes y muestra el quórum en vivo.
function corpPrepararAsamblea(reg) {
  const caja = document.getElementById('corp-asistentes');
  const activos = _corp.socios.filter(s => s.activo !== false);
  const prev = Array.isArray(reg.asistentes) ? reg.asistentes : [];
  if (caja) {
    caja.innerHTML = activos.length ? `<span>Asistencia (marque a quienes asisten)</span><div class="corp-asist">${activos.map((s, i) => {
      const p = prev.find(x => x.socio_id === s.id || x.nombre === s.nombre);
      return `<div class="corp-asist-fila"><label><input type="checkbox" data-asist="${i}"${p ? ' checked' : ''}> ${corpEsc(s.nombre)}</label>
        <input type="number" step="any" min="0" data-asist-acc="${i}" value="${corpEsc(p ? p.acciones : s.acciones)}" title="Acciones con que asiste">
        <input type="text" data-asist-rep="${i}" value="${corpEsc(p ? p.representante || '' : '')}" placeholder="Representado por (opcional)"></div>`;
    }).join('')}</div><button type="button" class="btn btn-ghost btn-sm" style="align-self:flex-start" onclick="corpTodosPresentes()">Todos presentes</button>`
      : '<span class="corp-mini">Capture a los socios en "Socios y capital" para llevar la lista de asistencia.</span>';
  }
  const modal = document.getElementById('corp-modal');
  modal.querySelectorAll('input,select,textarea').forEach(el => el.addEventListener('input', corpActualizarQuorum));
  modal.querySelectorAll('select,input[type=checkbox]').forEach(el => el.addEventListener('change', corpActualizarQuorum));
  if (!reg.acciones_totales && activos.length) {
    const tot = document.getElementById('corpf-acciones_totales');
    if (tot && !tot.value) tot.value = corpCapital(_corp.socios, _corp.sociedad).total || '';
  }
  corpActualizarQuorum({ target: null });
}
function corpTodosPresentes() {
  document.querySelectorAll('#corp-asistentes input[data-asist]').forEach(c => { c.checked = true; });
  corpActualizarQuorum({ target: document.querySelector('#corp-asistentes input[data-asist]') });
}
function corpLeerAsistentes() {
  const activos = _corp.socios.filter(s => s.activo !== false);
  return [...document.querySelectorAll('#corp-asistentes input[data-asist]')].filter(c => c.checked).map(c => {
    const i = +c.dataset.asist, s = activos[i];
    return { socio_id: s.id, nombre: s.nombre, acciones: corpNum(document.querySelector(`[data-asist-acc="${i}"]`).value),
      representante: document.querySelector(`[data-asist-rep="${i}"]`).value.trim() };
  });
}
function corpActualizarQuorum(ev) {
  const val = (k) => { const el = document.getElementById('corpf-' + k); return el ? el.value : ''; };
  const tipo = val('tipo');
  const t = ev && ev.target;
  if (t && t.closest && t.closest('#corp-asistentes') && tipo !== 'consejo') {
    const pres = document.getElementById('corpf-acciones_presentes');
    if (pres) pres.value = corpLeerAsistentes().reduce((a, x) => a + x.acciones, 0) || '';
  }
  const vista = document.getElementById('corp-quorum-vista');
  if (!vista) return;
  const q = corpQuorum({ tipoSociedad: corpTipo(_corp.sociedad), tipoAsamblea: tipo, convocatoria: val('convocatoria'), presentes: val('acciones_presentes'), total: val('acciones_totales') });
  const conv = corpRevisarConvocatoria(_corp.sociedad, { tipo, fecha: val('fecha'), convocatoria: val('convocatoria'), convocatoria_fecha: val('convocatoria_fecha') });
  const color = q.instalada === true ? 'verde' : q.instalada === false ? 'rojo' : 'gris';
  vista.innerHTML = `<div class="corp-quorum ${color}"><strong>${q.instalada === true ? '✅ Quórum suficiente' : q.instalada === false ? '⛔ Quórum insuficiente' : 'ℹ️ Quórum según estatutos'}</strong>
    ${corpNum(val('acciones_totales')) ? ` · ${q.pct.toFixed(2)}% presente${q.requeridoPct != null ? ' (requiere ' + q.requeridoPct + '%)' : ''}` : ''}${q.votosNecesarios ? ` · Para aprobar: ${corpFmtNum(q.votosNecesarios)} votos` : ''}
    <div class="corp-mini">${corpEsc(q.regla)} — ${corpEsc(q.fundamento)}${q.nota ? '. ' + corpEsc(q.nota) : ''}</div>
    ${conv.aplica && tipo !== 'consejo' ? `<div class="corp-mini">📣 ${corpEsc(conv.texto)}${conv.certeza === 'referencia' ? ' (plazo de referencia: confírmelo en sus estatutos y capture el suyo en Datos de la sociedad)' : ''}</div>` : ''}</div>`;
}

function corpLeerForm(tipo) {
  const f = CORP_FORMS[tipo];
  const out = {};
  for (const [k, l, t, o = {}] of f.campos) {
    if (k.startsWith('_') || t === 'quorum') continue;
    if (t === 'multi') { out[k] = [...document.querySelectorAll(`[data-multi="${k}"]`)].filter(c => c.checked).map(c => c.value); continue; }
    const el = document.getElementById('corpf-' + k);
    if (!el) continue;
    if (t === 'check') { out[k] = el.checked; continue; }
    let v = el.value.trim();
    if (o.req && !v) throw new Error(`Falta: ${l}`);
    if (t === 'number') { if (v === '') v = null; else { v = Number(v); if (!Number.isFinite(v) || v < 0) throw new Error(`${l}: número no válido`); } }
    else if (v === '') v = null;
    out[k] = v;
  }
  if (tipo === 'sociedad' && out.cierre_ejercicio_mes == null) out.cierre_ejercicio_mes = '12';
  if (tipo === 'sociedad') out.cierre_ejercicio_mes = Number(out.cierre_ejercicio_mes);
  if (tipo === 'asamblea') {
    out.asistentes = corpLeerAsistentes();
    out.ejercicio = out.tipo === 'ordinaria_anual' && out.ejercicio != null ? Math.trunc(out.ejercicio) : null;
    if (out.convocatoria === 'totalitaria' && out.acciones_totales && out.acciones_presentes != null && out.acciones_presentes < out.acciones_totales) {
      throw new Error('Una asamblea totalitaria necesita el 100% del capital presente.');
    }
  }
  if (tipo === 'anulacion' && (out.notas || '').length < 5) throw new Error('Escriba el motivo de la anulación (mínimo 5 caracteres).');
  if (tipo === 'poder' && out.revocado && !out.fecha_revocacion) throw new Error('Indique la fecha de revocación.');
  return out;
}

async function corpSha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function corpNombreArchivo(n) {
  const limpio = String(n || 'documento').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').slice(-80);
  return limpio || 'documento';
}
async function corpSubirArchivo(file) {
  if (!file) return null;
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) throw new Error('El archivo debe ser PDF, JPG o PNG.');
  if (file.size > 20 * 1024 * 1024) throw new Error('El archivo pesa más de 20 MB.');
  const rfc = corpRfcClave();
  const uuid = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const ruta = `${rfc}/${uuid}-${corpNombreArchivo(file.name)}`;
  const buf = await file.arrayBuffer();
  const sha = crypto.subtle ? await corpSha256(buf) : null;
  const { error } = await corpDb().storage.from('corporativo').upload(ruta, file, { upsert: false, contentType: file.type });
  if (error) { console.warn('corporativo: subida', error.message); throw new Error('No se pudo subir el archivo. Intente de nuevo.'); }
  return { archivo_path: ruta, archivo_nombre: file.name.slice(0, 200), archivo_sha256: sha };
}

async function corpGuardarForm(tipo, id) {
  const f = CORP_FORMS[tipo];
  const errEl = document.getElementById('corp-form-error');
  const btn = document.getElementById('corp-guardar');
  const mostrar = (m) => { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
  let datos;
  try { datos = corpLeerForm(tipo); } catch (e) { return mostrar(e.message); }
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando…'; }
  try {
    const db = corpDb();
    const rfc = corpRfcClave();
    if (tipo === 'documento') {
      const input = document.getElementById('corpf-_archivo');
      const arch = await corpSubirArchivo(input && input.files && input.files[0]);
      if (arch) Object.assign(datos, arch);
    }
    let r;
    if (tipo === 'sociedad') r = await db.from(f.tabla).upsert(Object.assign(datos, { cliente_rfc: rfc }), { onConflict: 'cliente_rfc' });
    else if (tipo === 'anulacion') {
      const orig = corpRegistro('movimiento', id);
      r = await db.from(f.tabla).insert({ cliente_rfc: rfc, tipo: 'anulacion', anula_id: orig.id, fecha: datos.fecha, notas: datos.notas });
    } else if (id && !f.soloAgregar) r = await db.from(f.tabla).update(datos).eq('id', id).eq('cliente_rfc', rfc);
    else r = await db.from(f.tabla).insert(Object.assign(datos, { cliente_rfc: rfc }));
    if (r && r.error) { console.warn('corporativo: guardar', tipo, r.error.code, r.error.message); throw new Error('No se pudo guardar. Revise los datos e intente de nuevo.'); }
    corpCerrarForm();
    await renderCorporativo();
  } catch (e) {
    mostrar(e.message || 'No se pudo guardar.');
    if (btn) { btn.disabled = false; btn.textContent = 'Guardar'; }
  }
}

async function corpBorrar(tipo, id) {
  const f = CORP_FORMS[tipo];
  if (!f || f.soloAgregar) return;
  if (!confirm('¿Borrar este registro? Queda copia en la bitácora de cambios, pero desaparece de las listas.')) return;
  const r = await corpDb().from(f.tabla).delete().eq('id', id).eq('cliente_rfc', corpRfcClave());
  if (r && r.error) { console.warn('corporativo: borrar', r.error.code); alert('No se pudo borrar.'); return; }
  corpCerrarForm();
  await renderCorporativo();
}

// i: índice en la lista de obligaciones que se pintó (evita poner la clave en el onclick).
async function corpMarcar(i) {
  const clave = _corp && _corp._obs && _corp._obs[i] && _corp._obs[i].clave;
  if (!clave) return;
  const r = await corpDb().from('corp_cumplimiento').upsert({ cliente_rfc: corpRfcClave(), clave, cumplido_fecha: corpHoy() }, { onConflict: 'cliente_rfc,clave' });
  if (r && r.error) { console.warn('corporativo: marcar', r.error.code); alert('No se pudo guardar la marca.'); return; }
  await renderCorporativo();
}
async function corpDesmarcar(i) {
  const clave = _corp && _corp._obs && _corp._obs[i] && _corp._obs[i].clave;
  if (!clave) return;
  const r = await corpDb().from('corp_cumplimiento').delete().eq('cliente_rfc', corpRfcClave()).eq('clave', clave);
  if (r && r.error) { console.warn('corporativo: desmarcar', r.error.code); alert('No se pudo quitar la marca.'); return; }
  await renderCorporativo();
}

async function corpVerArchivo(id) {
  const d = corpRegistro('documento', id);
  if (!d || !d.archivo_path) return;
  const ventana = window.open('', '_blank');
  const { data, error } = await corpDb().storage.from('corporativo').createSignedUrl(d.archivo_path, 300);
  if (error || !data || !data.signedUrl) { if (ventana) ventana.close(); alert('No se pudo abrir el archivo.'); return; }
  if (ventana) ventana.location = data.signedUrl; else window.open(data.signedUrl, '_blank');
}

// ── Impresión ──────────────────────────────────────────────────────────────
function corpDocExpediente() {
  const s = _corp.sociedad, cap = corpCapital(_corp.socios, s);
  const obligaciones = corpObligacionesActuales().filter(o => o.estado !== 'cumplida' && o.estado !== 'info');
  const fila = (cols) => `<tr>${cols.map(c => `<td>${c}</td>`).join('')}</tr>`;
  return corpEncabezado(s, corpRfcFiscal()) + `<h1>Expediente corporativo</h1>
  <p>Constitución: ${corpEsc(corpFechaLarga(s.fecha_constitucion))}${s.escritura_numero ? ', escritura ' + corpEsc(s.escritura_numero) : ''}${s.notario ? ', ' + corpEsc(s.notario) : ''}. Folio mercantil: ${corpEsc(s.folio_mercantil || '—')}.</p>
  <h2>Socios</h2><table><thead><tr><th>Socio</th><th>RFC</th><th class="num">Participación</th><th class="num">%</th><th>B.C.</th></tr></thead><tbody>
  ${cap.filas.map(f => fila([corpEsc(f.nombre), corpEsc(f.rfc_socio || ''), `<span class="num">${corpFmtNum(f.participacion)}</span>`, f.pct.toFixed(2), f.bc === 'marcado' ? 'Sí' : f.bc === 'posible' ? 'Posible' : ''])).join('')}</tbody></table>
  <h2>Órganos</h2><table><thead><tr><th>Nombre</th><th>Cargo</th><th>Desde</th><th>Hasta</th></tr></thead><tbody>
  ${_corp.cargos.filter(c => c.vigente !== false).map(c => fila([corpEsc(c.nombre), corpEsc(corpCargoNombre(c.cargo)), corpEsc(c.fecha_nombramiento || ''), corpEsc(c.fecha_termino || 'Indefinido')])).join('')}</tbody></table>
  <h2>Poderes vigentes</h2><table><thead><tr><th>Apoderado</th><th>Facultades</th><th>Escritura</th><th>Vigencia</th></tr></thead><tbody>
  ${_corp.poderes.filter(p => !p.revocado).map(p => fila([corpEsc(p.apoderado), (p.facultades || []).map(x => corpEsc(CORP_FACULTADES[x] || x)).join(', '), corpEsc(p.escritura_numero || ''), corpEsc(p.vigencia_hasta || 'Sin vencimiento')])).join('')}</tbody></table>
  <h2>Escrituras</h2><table><thead><tr><th>Documento</th><th>Número</th><th>Fecha</th><th>RPC</th></tr></thead><tbody>
  ${_corp.documentos.map(d => fila([corpEsc(d.titulo), corpEsc(d.numero_instrumento || ''), corpEsc(d.fecha || ''), d.inscrito_rpc ? corpEsc(d.folio_mercantil || 'Inscrita') : 'No'])).join('')}</tbody></table>
  <h2>Asambleas</h2><table><thead><tr><th>Fecha</th><th>Tipo</th><th>Estado</th><th>Libro</th></tr></thead><tbody>
  ${_corp.asambleas.slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).map(a => fila([corpEsc(a.fecha), corpEsc(CORP_TIPOS_ASAMBLEA[a.tipo] || ''), corpEsc(a.estado), a.en_libro ? 'Sí' : 'No'])).join('')}</tbody></table>
  <h2>Pendientes al ${corpEsc(corpFechaLarga(corpHoy()))}</h2><table><thead><tr><th>Obligación</th><th>Vence</th><th>Fundamento</th></tr></thead><tbody>
  ${obligaciones.map(o => fila([corpEsc(o.titulo), corpEsc(o.vence || ''), corpEsc(o.fundamento || '')])).join('') || fila(['Sin pendientes', '', ''])}</tbody></table>
  <p class="aviso">${corpEsc(CORP_AVISO_LEGAL)}</p>`;
}

function corpImprimir(doc, id) {
  if (!_corp) return;
  const a = id ? corpRegistro('asamblea', id) : null;
  const rfc = corpRfcFiscal();
  const s = _corp.sociedad;
  const cuerpo = {
    convocatoria: () => corpDocConvocatoria(s, a, rfc), lista: () => corpDocListaAsistencia(s, a, _corp.socios, rfc),
    acta: () => corpDocActa(s, a, _corp.socios, rfc), resoluciones: () => corpDocResolucionesUnanimes(s, a, _corp.socios, rfc),
    libro: () => corpDocLibroRegistro(s, _corp.movimientos, rfc), expediente: () => corpDocExpediente(),
  }[doc];
  if (!cuerpo || (id && !a)) return;
  const titulo = { convocatoria: 'Convocatoria', lista: 'Lista de asistencia', acta: 'Acta', resoluciones: 'Resoluciones unánimes', libro: 'Libro de registro', expediente: 'Expediente corporativo' }[doc];
  const w = window.open('', '_blank');
  if (!w) { alert('Permita las ventanas emergentes para imprimir.'); return; }
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${corpEsc(titulo)} · ${corpEsc(s.razon_social || rfc)}</title><style>${CORP_ESTILO_IMPRESION}</style></head>
    <body><div class="no-print" style="text-align:right;margin-bottom:12px"><button onclick="window.print()">🖨 Imprimir / guardar PDF</button></div>${cuerpo()}</body></html>`);
  w.document.close();
  w.focus();
}

// ── Estilos del módulo (una sola vez) ──────────────────────────────────────
function corpEstilos() {
  if (document.getElementById('corp-estilos')) return;
  const st = document.createElement('style');
  st.id = 'corp-estilos';
  st.textContent = `
.corp-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px}
.corp-tab{border:1px solid var(--border2);background:var(--white);color:var(--ink2);border-radius:999px;padding:7px 14px;font-size:12px;font-weight:600;cursor:pointer;font-family:var(--font)}
.corp-tab.on{background:var(--navy2);color:#fff;border-color:var(--navy2)}
.corp-pill{display:inline-block;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap}
.corp-pill.rojo{background:var(--red-bg);color:var(--red)}.corp-pill.ambar{background:var(--amber-bg);color:#92400e}.corp-pill.verde{background:var(--green-bg);color:#15803d}
.corp-pill.gris{background:var(--surface2);color:var(--ink2)}.corp-pill.azul{background:var(--sky);color:var(--navy2)}.corp-pill.morado{background:var(--purple-bg);color:var(--purple)}
.corp-tab .corp-pill{margin-left:4px}
.corp-ob{display:flex;gap:12px;justify-content:space-between;padding:11px 0;border-top:1px solid var(--border)}
.corp-ob-tit{font-size:13px;font-weight:700;color:var(--ink)}.corp-ob-det{font-size:12px;color:var(--ink2);margin-top:3px;line-height:1.45}
.corp-ob-fund{font-size:11px;color:var(--ink3);margin-top:2px}.corp-ob-lado{text-align:right;display:flex;flex-direction:column;gap:6px;align-items:flex-end;min-width:130px}
.corp-ob-vence{font-size:11.5px;font-weight:600;color:var(--ink2)}.corp-ob.vencida .corp-ob-vence{color:var(--red)}
.corp-ob.cumplida{opacity:.65}
.corp-acciones{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.corp-card-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:8px}
.corp-datos{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 24px}
.corp-dato{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--border);font-size:12.5px}
.corp-dato span{color:var(--ink3)}.corp-dato strong{text-align:right;font-weight:600}
.corp-objeto{margin-top:12px;font-size:12.5px}.corp-objeto span{color:var(--ink3)}.corp-objeto p{margin-top:4px;line-height:1.5;white-space:pre-wrap}
.corp-libros{margin-top:14px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:12px;color:var(--ink3)}
.corp-tabla-wrap{overflow-x:auto}.corp-tabla{width:100%;border-collapse:collapse;font-size:12.5px}
.corp-tabla th{text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--ink3);padding:8px;border-bottom:1px solid var(--border2)}
.corp-tabla td{padding:9px 8px;border-bottom:1px solid var(--border);vertical-align:top}.corp-tabla .num{text-align:right;white-space:nowrap}
.corp-acc{text-align:right;white-space:nowrap}.corp-mini{font-size:11px;color:var(--ink3)}
.corp-inactivo td{opacity:.55}.corp-anulado td{text-decoration:line-through;color:var(--ink3)}
.corp-barra{height:6px;background:var(--surface2);border-radius:4px;overflow:hidden;width:110px;margin-bottom:3px}.corp-barra div{height:100%;background:var(--navy3)}
.corp-chip{display:inline-block;font-size:10.5px;background:var(--surface2);border-radius:6px;padding:1px 6px;margin:1px 0}
.corp-nota{font-size:12px;line-height:1.5;padding:9px 12px;border-radius:var(--r-sm);background:var(--sky);color:var(--navy2);margin:8px 0;border:1px solid var(--sky2)}
.corp-nota.ambar{background:var(--amber-bg);color:#92400e;border-color:#fcd34d}.corp-nota.azul{background:var(--sky)}
.corp-asamblea{border:1px solid var(--border);border-radius:var(--r-sm);padding:12px 14px;margin-top:10px}
.corp-asamblea-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.corp-orden{font-size:12px;color:var(--ink2);margin-top:8px;padding-left:4px;line-height:1.5}
.corp-vacio{text-align:center;padding:40px 20px}.corp-vacio-mini{font-size:12.5px;color:var(--ink3);padding:14px 0;text-align:center}
.corp-legal{font-size:11px;color:var(--ink3);margin-top:16px;line-height:1.5}
.corp-modal{position:fixed;inset:0;background:rgba(15,38,64,.45);z-index:200;display:flex;align-items:flex-start;justify-content:center;padding:24px 12px;overflow-y:auto}
.corp-modal[hidden]{display:none}
.corp-modal-caja{background:var(--white);border-radius:var(--r);width:100%;max-width:720px;padding:18px 20px;box-shadow:0 20px 60px rgba(0,0,0,.25)}
.corp-modal-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:15px}
.corp-x{border:none;background:none;font-size:18px;cursor:pointer;color:var(--ink3)}
.corp-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px}
.corp-campo{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink2)}.corp-campo.ancho{grid-column:1/-1}
.corp-campo input:not([type=checkbox]),.corp-campo select,.corp-campo textarea{border:1px solid var(--border2);border-radius:var(--r-sm);padding:8px 10px;font-size:13px;font-family:var(--font);background:var(--white);color:var(--ink);width:100%}
.corp-check{flex-direction:row;align-items:center;gap:8px;cursor:pointer}
.corp-multi{display:flex;flex-wrap:wrap;gap:6px 14px}.corp-multi label{display:flex;gap:6px;align-items:center;cursor:pointer}
.corp-asist{display:flex;flex-direction:column;gap:6px;margin:6px 0}
.corp-asist-fila{display:grid;grid-template-columns:1.3fr .6fr 1fr;gap:8px;align-items:center}
.corp-asist-fila label{display:flex;gap:6px;align-items:center}
.corp-asist-fila input:not([type=checkbox]){border:1px solid var(--border2);border-radius:var(--r-sm);padding:6px 8px;font-size:12px;width:100%}
.corp-quorum{border-radius:var(--r-sm);padding:10px 12px;font-size:12.5px;line-height:1.5}
.corp-quorum.verde{background:var(--green-bg)}.corp-quorum.rojo{background:var(--red-bg)}.corp-quorum.gris{background:var(--surface)}
.corp-error{background:var(--red-bg);color:var(--red);padding:8px 12px;border-radius:var(--r-sm);font-size:12.5px;margin-top:10px}
.corp-error[hidden]{display:none}
.corp-modal-pie{display:flex;justify-content:space-between;align-items:center;margin-top:16px;gap:8px}.corp-modal-pie>div{display:flex;gap:8px}
.corp-borrar{color:var(--red)}
@media(max-width:900px){.corp-datos,.corp-form{grid-template-columns:1fr}.corp-asist-fila{grid-template-columns:1fr}
  .corp-ob{flex-direction:column}.corp-ob-lado{align-items:flex-start;text-align:left}.corp-stats{grid-template-columns:repeat(2,1fr)}}`;
  document.head.appendChild(st);
}

document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') { const m = document.getElementById('corp-modal'); if (m && !m.hidden) corpCerrarForm(); }
});
