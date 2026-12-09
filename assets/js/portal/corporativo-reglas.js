//! Portal del cliente · compliance corporativo, reglas: cálculos puros (capital y
//! beneficiario controlador, quórum, plazos de convocatoria, calendario de obligaciones) y
//! los formatos imprimibles (convocatoria, lista de asistencia, acta, resoluciones unánimes,
//! libro de registro). No toca el DOM ni la base: lo usa corporativo.js y lo prueba
//! tests/corporativo.test.js en node. Script clásico: todo lleva prefijo corp/CORP.
'use strict';

const CORP_TIPOS_SOCIEDAD = {
  sa:   { nombre: 'Sociedad Anónima', siglas: 'S.A.', acciones: true },
  sapi: { nombre: 'Sociedad Anónima Promotora de Inversión', siglas: 'S.A.P.I.', acciones: true },
  sas:  { nombre: 'Sociedad por Acciones Simplificada', siglas: 'S.A.S.', acciones: true },
  srl:  { nombre: 'Sociedad de Responsabilidad Limitada', siglas: 'S. de R.L.', acciones: false },
  sc:   { nombre: 'Sociedad Civil', siglas: 'S.C.', acciones: false, civil: true },
  ac:   { nombre: 'Asociación Civil', siglas: 'A.C.', acciones: false, civil: true },
  otra: { nombre: 'Otra', siglas: '', acciones: true },
};

const CORP_TIPOS_ASAMBLEA = {
  ordinaria_anual: 'Asamblea general ordinaria anual',
  ordinaria:       'Asamblea general ordinaria',
  extraordinaria:  'Asamblea general extraordinaria',
  socios:          'Asamblea de socios',
  consejo:         'Sesión del consejo de administración',
};

const CORP_AVISO_LEGAL = 'Formato de apoyo generado por ClickLaboral. Revíselo con su abogado o notario antes de firmarlo: ' +
  'los estatutos de la sociedad prevalecen sobre las reglas supletorias de la ley que se usan aquí.';

// Umbral de titularidad para identificar beneficiario controlador (RMF, regla 2.8.1.20).
// Configurable aquí si la regla cambia; el sistema solo lo marca como "posible".
const CORP_UMBRAL_BC = 15;

function corpEsc(s) {
  if (s == null) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function corpNum(v) {
  const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
function corpRfcImpreso(rfc) { return String(rfc || '').replace(/-S\d{2,3}$/, ''); }
function corpTipo(sociedad) { return CORP_TIPOS_SOCIEDAD[(sociedad && sociedad.tipo_sociedad) || ''] ? sociedad.tipo_sociedad : 'sa'; }
function corpEsPorAcciones(sociedad) { return !!CORP_TIPOS_SOCIEDAD[corpTipo(sociedad)].acciones; }

// ── Fechas (cadenas AAAA-MM-DD, sin zona horaria) ───────────────────────────
function corpFecha(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}
function corpIso(d) { return d ? d.toISOString().slice(0, 10) : null; }
function corpSumarDias(s, n) { const d = corpFecha(s); if (!d) return null; d.setUTCDate(d.getUTCDate() + n); return corpIso(d); }
function corpDiasEntre(a, b) { const x = corpFecha(a), y = corpFecha(b); return x && y ? Math.round((y - x) / 86400000) : null; }
function corpDiasHabilesEntre(a, b) {
  // Días hábiles (lunes a viernes) después de a y antes de b. No descuenta festivos.
  const x = corpFecha(a), y = corpFecha(b);
  if (!x || !y || y <= x) return 0;
  let n = 0;
  for (const d = new Date(x.getTime() + 86400000); d < y; d.setUTCDate(d.getUTCDate() + 1)) {
    const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++;
  }
  return n;
}
function corpFinDeMes(anio, mes1a12) { return corpIso(new Date(Date.UTC(anio, mes1a12, 0))); }
const CORP_MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
function corpFechaLarga(s) {
  const d = corpFecha(s); if (!d) return '____ de __________ de ______';
  return d.getUTCDate() + ' de ' + CORP_MESES[d.getUTCMonth()] + ' de ' + d.getUTCFullYear();
}

// ── Capital y beneficiario controlador ─────────────────────────────────────
// Para sociedades por acciones la participación se mide en acciones; en la
// S. de R.L. (partes sociales) y las civiles, por aportación.
function corpCapital(socios, sociedad) {
  const porAcciones = corpEsPorAcciones(sociedad);
  const activos = (socios || []).filter(s => s && s.activo !== false);
  const medida = s => corpNum(porAcciones ? s.acciones : (s.aportacion != null && s.aportacion !== '' ? s.aportacion : s.acciones));
  const total = activos.reduce((a, s) => a + medida(s), 0);
  const filas = activos.map(s => {
    const pct = total > 0 ? medida(s) / total * 100 : 0;
    const umbral = pct >= CORP_UMBRAL_BC - 1e-9;
    let bc = null;
    if (s.beneficiario_controlador) bc = 'marcado';
    else if (umbral && s.tipo_persona !== 'moral') bc = 'posible';
    else if (umbral && s.tipo_persona === 'moral') bc = 'cadena';
    return Object.assign({}, s, { participacion: medida(s), pct, bc });
  }).sort((a, b) => b.pct - a.pct);

  const avisos = [];
  const capFijo = corpNum(sociedad && sociedad.capital_fijo);
  const capVar = corpNum(sociedad && sociedad.capital_variable_monto);
  const capital = capFijo + capVar;
  const vn = corpNum(sociedad && sociedad.valor_nominal);
  if (porAcciones && capital > 0 && vn > 0 && total > 0) {
    const esperadas = capital / vn;
    if (Math.abs(esperadas - total) > 0.0001) {
      avisos.push(`Las acciones de los socios (${corpFmtNum(total)}) no cuadran con el capital social entre el valor nominal (${corpFmtNum(esperadas)}).`);
    }
  }
  const sumaAport = activos.reduce((a, s) => a + corpNum(s.aportacion), 0);
  if (capital > 0 && sumaAport > 0 && Math.abs(sumaAport - capital) > 0.009) {
    avisos.push(`La suma de aportaciones (${corpFmtMoneda(sumaAport)}) es distinta del capital social registrado (${corpFmtMoneda(capital)}).`);
  }
  if (activos.length && total <= 0) avisos.push('Ningún socio tiene acciones o aportación capturada: no se puede calcular la participación.');
  const sinRfc = activos.filter(s => !String(s.rfc_socio || '').trim()).length;
  if (sinRfc) avisos.push(`${sinRfc} socio(s) sin RFC: el SAT lo pide en el aviso de socios o accionistas.`);

  const beneficiarios = filas.filter(f => f.bc === 'marcado' || f.bc === 'posible');
  return { porAcciones, total, capital, filas, avisos, beneficiarios,
    cadenas: filas.filter(f => f.bc === 'cadena'), umbral: CORP_UMBRAL_BC };
}
function corpFmtNum(n) { return Number(n || 0).toLocaleString('es-MX', { maximumFractionDigits: 4 }); }
function corpFmtMoneda(n) { return '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

// ── Quórum y votación (reglas supletorias de la LGSM) ──────────────────────
// Devuelve { instalada: true|false|null, requeridoPct, votosNecesarios, regla, fundamento, nota }.
// instalada = null cuando la ley remite a los estatutos y no se puede decidir aquí.
function corpQuorum({ tipoSociedad, tipoAsamblea, convocatoria, presentes, total }) {
  const p = corpNum(presentes), t = corpNum(total);
  const pct = t > 0 ? p / t * 100 : 0;
  const ts = CORP_TIPOS_SOCIEDAD[tipoSociedad] ? tipoSociedad : 'sa';
  const r = { pct, instalada: null, requeridoPct: null, votosNecesarios: null, regla: '', fundamento: '', nota: '' };
  const mayoriaPresentes = () => Math.floor(p / 2) + 1;
  const mitadCapital = () => Math.ceil(t / 2 - 1e-9);

  if (convocatoria === 'totalitaria' || convocatoria === 'unanime_fuera') {
    r.requeridoPct = 100;
    r.instalada = t > 0 && p >= t - 1e-9;
    if (convocatoria === 'unanime_fuera') {
      r.regla = 'Resoluciones tomadas fuera de asamblea: por unanimidad de los socios que representen la totalidad del capital, confirmadas por escrito.';
      r.fundamento = ts === 'srl' ? 'LGSM Art. 82 y contrato social' : 'LGSM Art. 178';
      r.votosNecesarios = t;
    } else {
      r.regla = 'Sin convocatoria solo es válida si al votar está representada la totalidad del capital.';
      r.fundamento = 'LGSM Art. 188';
      r.votosNecesarios = mayoriaPresentes();
    }
    if (!r.instalada) r.nota = 'No está representado el 100% del capital.';
    return r;
  }
  if (tipoAsamblea === 'consejo') {
    r.requeridoPct = 50;
    r.instalada = t > 0 && p >= t / 2 - 1e-9 && p > 0;
    r.votosNecesarios = mayoriaPresentes();
    r.regla = 'Se instala con la mitad de los consejeros; resuelve por mayoría de los presentes (voto de calidad del presidente en empate).';
    r.fundamento = 'LGSM Art. 143';
    r.nota = 'Aquí "presentes" y "total" son consejeros, no acciones.';
    return r;
  }
  const extra = tipoAsamblea === 'extraordinaria';
  if (ts === 'sa' || ts === 'sapi' || ts === 'otra') {
    if (!extra) {
      if (convocatoria === 'segunda') {
        r.requeridoPct = 0; r.instalada = p > 0;
        r.regla = 'Segunda convocatoria: se instala con cualquier número de acciones; resuelve por mayoría de votos presentes.';
        r.fundamento = 'LGSM Art. 191';
      } else {
        r.requeridoPct = 50; r.instalada = t > 0 && pct >= 50 - 1e-9;
        r.regla = 'Primera convocatoria: se instala con al menos la mitad del capital; resuelve por mayoría de votos presentes.';
        r.fundamento = 'LGSM Art. 189';
      }
      r.votosNecesarios = mayoriaPresentes();
    } else {
      r.votosNecesarios = mitadCapital();
      if (convocatoria === 'segunda') {
        r.requeridoPct = 50; r.instalada = t > 0 && pct >= 50 - 1e-9;
        r.regla = 'Segunda convocatoria: las resoluciones requieren el voto favorable de acciones que representen al menos la mitad del capital.';
        r.fundamento = 'LGSM Art. 191';
      } else {
        r.requeridoPct = 75; r.instalada = t > 0 && pct >= 75 - 1e-9;
        r.regla = 'Primera convocatoria: se instala con al menos tres cuartas partes del capital; resuelve con el voto de al menos la mitad del capital.';
        r.fundamento = 'LGSM Art. 190';
      }
    }
    if (ts === 'sapi') r.nota = 'En la S.A.P.I. los estatutos pueden fijar otros porcentajes (Ley del Mercado de Valores): revíselos.';
    return r;
  }
  if (ts === 'srl') {
    if (extra) {
      r.requeridoPct = 75; r.instalada = t > 0 && pct >= 75 - 1e-9;
      r.votosNecesarios = Math.ceil(t * 0.75 - 1e-9);
      r.regla = 'Modificar el contrato social requiere mayoría de socios que representen al menos tres cuartas partes del capital, salvo que el contrato pida más.';
      r.fundamento = 'LGSM Art. 83';
    } else if (convocatoria === 'segunda') {
      r.requeridoPct = 0; r.instalada = p > 0; r.votosNecesarios = mayoriaPresentes();
      r.regla = 'Segunda reunión: resuelve por mayoría de votos, cualquiera que sea el capital representado.';
      r.fundamento = 'LGSM Art. 77';
    } else {
      r.requeridoPct = 50; r.instalada = t > 0 && pct >= 50 - 1e-9; r.votosNecesarios = mitadCapital();
      r.regla = 'Resuelve por mayoría de votos de socios que representen al menos la mitad del capital, salvo que el contrato pida más.';
      r.fundamento = 'LGSM Art. 77';
    }
    r.nota = 'Además del capital, cuente la mayoría de socios (por persona) cuando la ley o el contrato lo pidan.';
    return r;
  }
  if (ts === 'sas') {
    r.votosNecesarios = mayoriaPresentes();
    r.regla = 'La SAS resuelve por mayoría de votos; el quórum y los plazos los fijan sus estatutos.';
    r.fundamento = 'LGSM, capítulo de la SAS (Arts. 260 a 273) y estatutos';
    r.nota = 'Revise sus estatutos para saber si la asamblea quedó instalada.';
    return r;
  }
  r.regla = 'Las sociedades y asociaciones civiles se rigen por el Código Civil de su entidad y sus estatutos.';
  r.fundamento = 'Código Civil local y estatutos';
  r.nota = 'Revise sus estatutos para saber si la asamblea quedó instalada.';
  return r;
}

// ── Anticipación de la convocatoria ────────────────────────────────────────
// certeza: 'estatutos' (capturado por el cliente), 'ley' (regla supletoria
// clara) o 'referencia' (plazo usual: confírmelo en los estatutos).
function corpReglaConvocatoria(sociedad, tipoAsamblea) {
  const ts = corpTipo(sociedad);
  const est = sociedad && sociedad.dias_convocatoria;
  if (tipoAsamblea === 'consejo') return { dias: est != null && est !== '' ? +est : null, habiles: false, certeza: 'estatutos', medio: 'el que fijen los estatutos', fundamento: 'Estatutos' };
  if (est != null && est !== '') return { dias: +est, habiles: false, certeza: 'estatutos', medio: corpMedioConvocatoria(ts), fundamento: 'Estatutos de la sociedad' };
  if (ts === 'sa' || ts === 'sapi' || ts === 'otra') return { dias: 15, habiles: false, certeza: 'ley', medio: 'aviso en el sistema electrónico de publicaciones de sociedades mercantiles (PSM) de la Secretaría de Economía', fundamento: 'LGSM Art. 186 (a falta de plazo en los estatutos)' };
  if (ts === 'srl') return { dias: 8, habiles: false, certeza: 'referencia', medio: corpMedioConvocatoria(ts), fundamento: 'LGSM Arts. 80 y 81 y contrato social' };
  if (ts === 'sas') return { dias: 5, habiles: true, certeza: 'referencia', medio: corpMedioConvocatoria(ts), fundamento: 'LGSM, capítulo de la SAS, y estatutos' };
  return { dias: null, habiles: false, certeza: 'estatutos', medio: 'el que fijen los estatutos', fundamento: 'Código Civil local y estatutos' };
}
function corpMedioConvocatoria(ts) {
  if (ts === 'srl') return 'aviso en el sistema electrónico de la Secretaría de Economía (PSM) o el medio que fije el contrato social';
  if (ts === 'sas') return 'aviso en el sistema electrónico de la Secretaría de Economía (PSM)';
  if (ts === 'sc' || ts === 'ac') return 'el que fijen los estatutos';
  return 'aviso en el sistema electrónico de publicaciones de sociedades mercantiles (PSM) de la Secretaría de Economía';
}
// { aplica, ok, dias, diasMinimos, habiles, certeza, texto, fechaLimite }
function corpRevisarConvocatoria(sociedad, asamblea) {
  const a = asamblea || {};
  if (a.convocatoria === 'totalitaria' || a.convocatoria === 'unanime_fuera') {
    return { aplica: false, ok: true, texto: 'No requiere convocatoria (100% del capital).' };
  }
  const regla = corpReglaConvocatoria(sociedad, a.tipo);
  const fechaLimite = regla.dias == null || !a.fecha ? null
    : regla.habiles ? corpRestarHabiles(a.fecha, regla.dias) : corpSumarDias(a.fecha, -regla.dias);
  const base = Object.assign({ aplica: true, diasMinimos: regla.dias, fechaLimite }, regla);
  if (!a.convocatoria_fecha || !a.fecha) {
    return Object.assign(base, { ok: null, dias: null,
      texto: regla.dias == null ? 'Plazo según estatutos.' : `Publicar a más tardar el ${corpFechaLarga(fechaLimite)} (${regla.dias} días${regla.habiles ? ' hábiles' : ''} antes).` });
  }
  const dias = regla.habiles ? corpDiasHabilesEntre(a.convocatoria_fecha, a.fecha) : corpDiasEntre(a.convocatoria_fecha, a.fecha);
  const ok = regla.dias == null ? null : dias >= regla.dias;
  const texto = regla.dias == null ? `Convocada con ${dias} días de anticipación; el plazo lo fijan los estatutos.`
    : ok ? `Convocada con ${dias} días${regla.habiles ? ' hábiles' : ''} de anticipación (mínimo ${regla.dias}).`
    : `Convocada con solo ${dias} días${regla.habiles ? ' hábiles' : ''}; el mínimo es ${regla.dias}. Riesgo de nulidad: valore reprogramar o reunir al 100% del capital.`;
  return Object.assign(base, { ok, dias, texto });
}
// Última fecha para convocar que deja al menos n días hábiles completos entre
// la convocatoria y la asamblea (mismo conteo que corpDiasHabilesEntre).
function corpRestarHabiles(s, n) {
  if (!corpFecha(s)) return null;
  let c = corpSumarDias(s, -1);
  for (let i = 0; i < 400 && corpDiasHabilesEntre(c, s) < n; i++) c = corpSumarDias(c, -1);
  return c;
}

// ── Calendario de obligaciones ─────────────────────────────────────────────
const CORP_MOV_SOCIOS = ['suscripcion', 'transmision', 'aumento_fijo', 'aumento_variable', 'disminucion_fijo', 'disminucion_variable', 'amortizacion'];
const CORP_DOCS_INSCRIBIBLES = ['constitutiva', 'reforma_estatutos', 'protocolizacion', 'aumento_capital', 'disminucion_capital', 'fusion', 'escision', 'transformacion', 'disolucion'];

// datos: { sociedad, socios, cargos, poderes, asambleas, documentos, movimientos, cumplimiento, hoy }
// Regresa [{ clave, titulo, detalle, fundamento, vence, estado, marcable, grupo }]
// estado: 'vencida' | 'proxima' (≤ 45 días) | 'pendiente' | 'cumplida' | 'info'
function corpObligaciones(datos) {
  const d = datos || {};
  const hoy = d.hoy || corpIso(new Date());
  const soc = d.sociedad || {};
  const ts = corpTipo(soc);
  const cumplidas = new Map((d.cumplimiento || []).map(c => [c.clave, c]));
  const asambleas = (d.asambleas || []).filter(a => a.estado !== 'cancelada');
  const out = [];
  const add = (o) => {
    const c = cumplidas.get(o.clave);
    let estado = o.estado;
    if (!estado) {
      if (o.cumplida || c) estado = 'cumplida';
      else if (o.vence && o.vence < hoy) estado = 'vencida';
      else if (o.vence && corpDiasEntre(hoy, o.vence) <= 45) estado = 'proxima';
      else estado = 'pendiente';
    }
    out.push(Object.assign({ marcable: false, grupo: 'General', vence: null, fundamento: '' }, o,
      { estado, cumplidoFecha: c ? c.cumplido_fecha : null }));
  };

  // 0. Datos mínimos de la sociedad
  const faltan = [];
  if (!soc.razon_social) faltan.push('razón social');
  if (!soc.tipo_sociedad) faltan.push('tipo de sociedad');
  if (!soc.fecha_constitucion) faltan.push('fecha de constitución');
  if (!soc.folio_mercantil) faltan.push('folio mercantil');
  if (faltan.length) add({ clave: 'datos_sociedad', grupo: 'Sociedad', titulo: 'Completar los datos de la sociedad', detalle: 'Falta: ' + faltan.join(', ') + '.', estado: 'pendiente' });

  if (CORP_TIPOS_SOCIEDAD[ts].civil) {
    add({ clave: 'civil_info', grupo: 'Sociedad', titulo: 'Sociedad o asociación civil', estado: 'info',
      detalle: 'Sus asambleas y libros se rigen por el Código Civil local y sus estatutos. Las reglas de la LGSM de este módulo son solo de referencia.' });
  }

  // 1. Asamblea ordinaria anual
  const anio = +hoy.slice(0, 4);
  const mesCierre = +(soc.cierre_ejercicio_mes || 12);
  const constituida = soc.fecha_constitucion || '0000-00-00';
  const cierreDe = (ej) => corpFinDeMes(ej, mesCierre);
  const limiteDe = (ej) => { const m = mesCierre + 4; return corpFinDeMes(ej + (m > 12 ? 1 : 0), m > 12 ? m - 12 : m); };
  const celebradaAnual = (ej) => asambleas.some(a => a.estado === 'celebrada' && a.tipo === 'ordinaria_anual' &&
    (a.ejercicio != null && a.ejercicio !== '' ? +a.ejercicio === ej
      : String(a.fecha) > cierreDe(ej) && String(a.fecha) <= corpSumarDias(cierreDe(ej), 366)));
  if (ts === 'sa' || ts === 'sapi' || ts === 'otra' || ts === 'sas') {
    for (const ej of [anio - 1, anio]) {
      const limite = limiteDe(ej);
      if (cierreDe(ej) < constituida) continue;              // aún no existía al cierre
      if (limite > corpSumarDias(hoy, 200)) continue;         // demasiado lejos para mostrarla
      add({ clave: 'asamblea_anual:' + ej, grupo: 'Asambleas', titulo: `Asamblea ordinaria anual — ejercicio ${ej}`,
        detalle: 'Aprobar estados financieros e informe de los administradores, nombrar o ratificar administradores y comisarios, y fijar sus emolumentos.',
        fundamento: ts === 'sas' ? 'Estatutos de la SAS (referencia: LGSM Art. 181)' : 'LGSM Arts. 172 y 181 (dentro de los 4 meses siguientes al cierre)',
        vence: limite, cumplida: celebradaAnual(ej), marcable: true });
    }
  } else if (ts === 'srl') {
    const hubo = asambleas.some(a => a.estado === 'celebrada' && a.tipo !== 'consejo' && String(a.fecha).slice(0, 4) === String(anio));
    add({ clave: 'asamblea_socios:' + anio, grupo: 'Asambleas', titulo: `Asamblea de socios ${anio}`,
      detalle: 'La asamblea de socios debe reunirse por lo menos una vez al año, en la época que fije el contrato social.',
      fundamento: 'LGSM Art. 80', vence: anio + '-12-31', cumplida: hubo, marcable: true });
  }

  // 2. SAS: informe anual de situación financiera en el sistema de la SE
  if (ts === 'sas') {
    for (const ej of [anio - 1, anio]) {
      const limite = (ej + 1) + '-03-31';
      if (ej + '-12-31' < constituida || limite > corpSumarDias(hoy, 200)) continue;
      add({ clave: 'sas_informe:' + ej, grupo: 'Publicaciones', titulo: `Informe anual de situación financiera — ejercicio ${ej}`,
        detalle: 'Publicarlo en el sistema electrónico de la Secretaría de Economía (en marzo, según sus reglas). No presentarlo dos ejercicios seguidos es causa de disolución.',
        fundamento: 'LGSM Art. 272 y Reglas de la SAS', vence: limite, marcable: true });
    }
  }

  // 3. Actas: libro, protocolización e inscripción
  for (const a of asambleas.filter(x => x.estado === 'celebrada')) {
    const nombre = `${CORP_TIPOS_ASAMBLEA[a.tipo] || 'Asamblea'} del ${corpFechaLarga(a.fecha)}`;
    if (!a.en_libro) add({ clave: 'libro:' + a.id, grupo: 'Asambleas', titulo: 'Asentar el acta en el libro', detalle: nombre + ': el acta debe asentarse en el libro de actas y firmarse por presidente y secretario (y comisarios que asistan).',
      fundamento: a.tipo === 'consejo' ? 'Código de Comercio Art. 36' : 'LGSM Art. 194 · Código de Comercio Art. 36', estado: 'pendiente' });
    const requiere = a.requiere_protocolizacion || a.tipo === 'extraordinaria';
    if (requiere && !a.protocolizada) add({ clave: 'protocolizar:' + a.id, grupo: 'Asambleas', titulo: 'Protocolizar el acta ante notario', detalle: nombre + '.',
      fundamento: 'LGSM Art. 194', estado: corpDiasEntre(a.fecha, hoy) > 30 ? 'vencida' : 'pendiente' });
    if (requiere && !a.inscrita_rpc) add({ clave: 'rpc_acta:' + a.id, grupo: 'Asambleas', titulo: 'Inscribir el acta protocolizada en el Registro Público de Comercio', detalle: nombre + '.',
      fundamento: 'LGSM Art. 194 · Código de Comercio Art. 21', estado: 'pendiente' });
  }

  // 4. Libros corporativos
  const libros = [];
  if (ts !== 'srl' && corpEsPorAcciones(soc)) {
    if (!soc.libro_actas_asambleas) libros.push(['libro_actas', 'Libro de actas de asambleas', 'LGSM Art. 194 · Código de Comercio Art. 36']);
    if (!soc.libro_registro_acciones) libros.push(['libro_acciones', 'Libro de registro de acciones', 'LGSM Arts. 128 y 129']);
  }
  if (ts === 'srl') {
    if (!soc.libro_actas_asambleas) libros.push(['libro_actas', 'Libro de actas de asambleas de socios', 'Código de Comercio Art. 36']);
    if (!soc.libro_registro_acciones) libros.push(['libro_socios', 'Libro especial de socios', 'LGSM Art. 73']);
  }
  if (soc.capital_variable && !soc.libro_variaciones_capital && !CORP_TIPOS_SOCIEDAD[ts].civil) libros.push(['libro_variaciones', 'Libro de registro de variaciones de capital', 'LGSM Art. 219']);
  if (soc.organo_administracion === 'consejo' && !soc.libro_actas_consejo) libros.push(['libro_consejo', 'Libro de actas del consejo de administración', 'Código de Comercio Art. 36']);
  for (const [clave, titulo, fund] of libros) add({ clave, grupo: 'Libros', titulo: 'Llevar el ' + titulo.charAt(0).toLowerCase() + titulo.slice(1), detalle: 'Marque el libro en "Datos de la sociedad" cuando esté al corriente.', fundamento: fund, estado: 'pendiente' });

  // 5. Órganos
  const cargos = (d.cargos || []).filter(c => c.vigente !== false);
  if (soc.tipo_sociedad === 'sa' && !cargos.some(c => c.cargo === 'comisario')) {
    add({ clave: 'comisario', grupo: 'Órganos', titulo: 'Nombrar comisario', detalle: 'La vigilancia de la S.A. está a cargo de uno o varios comisarios.', fundamento: 'LGSM Art. 164', estado: 'pendiente' });
  }
  if (!CORP_TIPOS_SOCIEDAD[ts].civil && !cargos.some(c => ['administrador_unico', 'presidente_consejo', 'consejero', 'gerente'].includes(c.cargo))) {
    add({ clave: 'administracion', grupo: 'Órganos', titulo: 'Registrar el órgano de administración', detalle: 'No hay administrador único, consejo ni gerentes vigentes capturados.', fundamento: ts === 'srl' ? 'LGSM Art. 74' : 'LGSM Art. 142', estado: 'pendiente' });
  }
  for (const c of cargos.filter(x => x.fecha_termino && x.fecha_termino < hoy)) {
    add({ clave: 'cargo_vencido:' + c.id, grupo: 'Órganos', titulo: `Nombramiento vencido: ${c.nombre}`, detalle: `${corpCargoNombre(c.cargo)} con término el ${corpFechaLarga(c.fecha_termino)}. Sigue en funciones hasta que tome posesión quien lo sustituya, pero conviene ratificar o designar.`, fundamento: 'LGSM Art. 154', estado: 'vencida', vence: c.fecha_termino });
  }

  // 6. Poderes
  for (const p of (d.poderes || []).filter(x => !x.revocado)) {
    if (p.vigencia_hasta) {
      add({ clave: 'poder_vigencia:' + p.id, grupo: 'Poderes', titulo: `Poder de ${p.apoderado}: vigencia`,
        detalle: p.vigencia_hasta < hoy ? 'El poder ya venció: no lo use y, si se necesita, otorgue uno nuevo.' : 'Vence el ' + corpFechaLarga(p.vigencia_hasta) + '.',
        fundamento: 'Código Civil Federal Art. 2554 y poder otorgado', vence: p.vigencia_hasta,
        estado: p.vigencia_hasta < hoy ? 'vencida' : corpDiasEntre(hoy, p.vigencia_hasta) <= 60 ? 'proxima' : 'info' });
    }
    const general = (p.facultades || []).some(f => ['pleitos_cobranzas', 'administracion', 'dominio'].includes(f));
    if (general && !p.inscrito_rpc) add({ clave: 'poder_rpc:' + p.id, grupo: 'Poderes', titulo: `Inscribir el poder general de ${p.apoderado} en el Registro Público de Comercio`, detalle: 'Los poderes generales y su revocación se inscriben para que surtan efectos frente a terceros.', fundamento: 'Código de Comercio Art. 21, fr. VII', estado: 'pendiente' });
  }
  for (const p of (d.poderes || []).filter(x => x.revocado && !x.inscrito_rpc && x.fecha_revocacion)) {
    add({ clave: 'revocacion_rpc:' + p.id, grupo: 'Poderes', titulo: `Inscribir la revocación del poder de ${p.apoderado}`, detalle: 'Revocado el ' + corpFechaLarga(p.fecha_revocacion) + '. Mientras no se inscriba, terceros de buena fe pueden alegar que seguía vigente.', fundamento: 'Código de Comercio Art. 21, fr. VII', estado: 'pendiente', marcable: true });
  }

  // 7. Escrituras sin inscribir
  for (const doc of (d.documentos || []).filter(x => CORP_DOCS_INSCRIBIBLES.includes(x.tipo) && !x.inscrito_rpc)) {
    add({ clave: 'doc_rpc:' + doc.id, grupo: 'Escrituras', titulo: `Inscribir en el Registro Público de Comercio: ${doc.titulo}`, detalle: (doc.numero_instrumento ? 'Instrumento ' + doc.numero_instrumento + '. ' : '') + 'Capture el folio mercantil cuando quede inscrito.', fundamento: 'Código de Comercio Art. 21', estado: 'pendiente' });
  }

  // 8. Cambios de socios: aviso al SAT y beneficiario controlador
  const anulados = new Set((d.movimientos || []).filter(m => m.tipo === 'anulacion').map(m => m.anula_id));
  for (const m of (d.movimientos || []).filter(x => CORP_MOV_SOCIOS.includes(x.tipo) && !anulados.has(x.id))) {
    if (corpDiasEntre(m.fecha, hoy) > 365) continue;
    const desc = `${corpMovNombre(m.tipo)} del ${corpFechaLarga(m.fecha)}`;
    add({ clave: 'aviso_socios:' + m.id, grupo: 'Fiscal', titulo: 'Aviso de actualización de socios o accionistas al SAT', detalle: desc + '. Plazo de 30 días contados en días naturales (el cálculo más corto); confirme con su contador.',
      fundamento: 'CFF Art. 27, apartado B, fr. VI', vence: corpSumarDias(m.fecha, 30), marcable: true });
    add({ clave: 'bc:' + m.id, grupo: 'Fiscal', titulo: 'Actualizar el expediente de beneficiario controlador', detalle: desc + '.',
      fundamento: 'CFF Arts. 32-B Ter a 32-B Quinquies', vence: corpSumarDias(m.fecha, 15), marcable: true });
  }
  const cap = corpCapital(d.socios, soc);
  if ((d.socios || []).some(s => s.activo !== false) && !cap.beneficiarios.length && !CORP_TIPOS_SOCIEDAD[ts].civil) {
    add({ clave: 'bc_identificar', grupo: 'Fiscal', titulo: 'Identificar al beneficiario controlador', detalle: `Ningún socio persona física llega al ${CORP_UMBRAL_BC}% ni está marcado. Revise el control por otros medios y las cadenas de titularidad; si nadie califica, se considera al administrador único o a los consejeros.`, fundamento: 'CFF Art. 32-B Quáter · RMF 2.8.1.20', estado: 'pendiente' });
  }
  if (cap.cadenas.length) {
    add({ clave: 'bc_cadena', grupo: 'Fiscal', titulo: 'Revisar la cadena de titularidad de socios persona moral', detalle: cap.cadenas.map(c => c.nombre).join(', ') + ' supera(n) el umbral: identifique a las personas físicas detrás.', fundamento: 'CFF Art. 32-B Quáter', estado: 'pendiente' });
  }

  // 9. Inversión extranjera
  const extranjeros = (d.socios || []).filter(s => s.activo !== false && s.nacionalidad && !/mexic/i.test(s.nacionalidad));
  if (extranjeros.length) {
    if (soc.clausula_extranjeros === 'exclusion') add({ clave: 'clausula_exclusion', grupo: 'Inversión extranjera', titulo: 'Socios extranjeros con cláusula de exclusión', detalle: extranjeros.map(s => s.nombre).join(', ') + ': los estatutos tienen cláusula de exclusión de extranjeros. Revise con su abogado.', fundamento: 'Ley de Inversión Extranjera', estado: 'vencida' });
    if (!soc.inscrita_rnie) add({ clave: 'rnie', grupo: 'Inversión extranjera', titulo: 'Inscripción en el Registro Nacional de Inversiones Extranjeras', detalle: 'La sociedad tiene socios extranjeros y no está marcada como inscrita en el RNIE.', fundamento: 'Ley de Inversión Extranjera Arts. 32 a 35', estado: 'pendiente' });
    else add({ clave: 'rnie_anual:' + anio, grupo: 'Inversión extranjera', titulo: `Informe anual al RNIE ${anio}`, detalle: 'Las sociedades inscritas presentan informes periódicos al RNIE; confirme fechas y formato con su asesor.', fundamento: 'Ley de Inversión Extranjera Art. 35', estado: 'info', marcable: true });
  }

  for (const avisoCap of cap.avisos) add({ clave: 'capital:' + avisoCap.slice(0, 40), grupo: 'Capital', titulo: 'Revisar la tabla de socios', detalle: avisoCap, estado: 'pendiente' });

  const orden = { vencida: 0, proxima: 1, pendiente: 2, info: 3, cumplida: 4 };
  return out.sort((a, b) => (orden[a.estado] - orden[b.estado]) || String(a.vence || '9999').localeCompare(String(b.vence || '9999')));
}

function corpSemaforo(obligaciones) {
  const n = { vencida: 0, proxima: 0, pendiente: 0, cumplida: 0, info: 0 };
  for (const o of obligaciones || []) n[o.estado] = (n[o.estado] || 0) + 1;
  const evaluables = n.vencida + n.proxima + n.pendiente + n.cumplida;
  const pct = evaluables ? Math.round(n.cumplida / evaluables * 100) : 100;
  const color = n.vencida ? 'rojo' : (n.proxima || n.pendiente) ? 'amarillo' : 'verde';
  return Object.assign(n, { pct, color });
}

const CORP_CARGOS = {
  administrador_unico: 'Administrador único', presidente_consejo: 'Presidente del consejo', secretario_consejo: 'Secretario del consejo',
  tesorero: 'Tesorero', consejero: 'Consejero', comisario: 'Comisario', gerente: 'Gerente', director_general: 'Director general',
  secretario_no_miembro: 'Secretario no miembro', consejo_vigilancia: 'Consejo de vigilancia', otro: 'Otro',
};
function corpCargoNombre(c) { return CORP_CARGOS[c] || c || ''; }
const CORP_MOVIMIENTOS = {
  suscripcion: 'Suscripción', transmision: 'Transmisión', aumento_fijo: 'Aumento de capital fijo', aumento_variable: 'Aumento de capital variable',
  disminucion_fijo: 'Disminución de capital fijo', disminucion_variable: 'Disminución de capital variable', amortizacion: 'Amortización', canje: 'Canje de títulos', anulacion: 'Anulación',
};
function corpMovNombre(t) { return CORP_MOVIMIENTOS[t] || t || ''; }
const CORP_FACULTADES = {
  pleitos_cobranzas: 'Pleitos y cobranzas', administracion: 'Actos de administración', dominio: 'Actos de dominio',
  titulos_credito: 'Títulos de crédito', laboral: 'Materia laboral', sustitucion: 'Sustituir y delegar', especial: 'Especial',
};

// ── Formatos imprimibles ───────────────────────────────────────────────────
function corpEncabezado(sociedad, rfc) {
  const s = sociedad || {};
  const siglas = (CORP_TIPOS_SOCIEDAD[s.tipo_sociedad] || {}).siglas || '';
  const razon = s.razon_social || '[RAZÓN SOCIAL]';
  const conSiglas = siglas && !razon.toUpperCase().replace(/\s/g, '').includes(siglas.toUpperCase().replace(/\s/g, '')) ? razon + ', ' + siglas + (s.capital_variable && !['sc', 'ac'].includes(s.tipo_sociedad) ? ' de C.V.' : '') : razon;
  return `<div class="enc"><div class="razon">${corpEsc(conSiglas)}</div><div class="sub">RFC ${corpEsc(corpRfcImpreso(rfc))}${s.domicilio_social ? ' · ' + corpEsc(s.domicilio_social) : ''}</div></div>`;
}
function corpListaOrden(texto) {
  const items = String(texto || '').split(/\n+/).map(x => x.replace(/^\s*(\d+[.)-]|[IVXLC]+[.)-]|[-•*])\s*/, '').trim()).filter(Boolean);
  return items.length ? items : ['[Asunto a tratar]'];
}
function corpRomano(n) {
  const t = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]; let r = '';
  for (const [v, s] of t) while (n >= v) { r += s; n -= v; }
  return r;
}
function corpAsistentes(asamblea, socios) {
  const lista = Array.isArray(asamblea && asamblea.asistentes) && asamblea.asistentes.length ? asamblea.asistentes
    : (socios || []).filter(s => s.activo !== false).map(s => ({ nombre: s.nombre, acciones: s.acciones, representante: '' }));
  return lista;
}

function corpDocConvocatoria(sociedad, asamblea, rfc) {
  const s = sociedad || {}, a = asamblea || {};
  const tipo = CORP_TIPOS_ASAMBLEA[a.tipo] || 'Asamblea';
  const regla = corpReglaConvocatoria(s, a.tipo);
  const orden = corpListaOrden(a.orden_del_dia);
  return corpEncabezado(s, rfc) + `
<h1>Convocatoria</h1>
<p>Con fundamento en ${corpEsc(regla.fundamento)} y en los estatutos sociales, se convoca a los ${s.tipo_sociedad === 'srl' ? 'socios' : 'accionistas'} de <strong>${corpEsc(s.razon_social || '[RAZÓN SOCIAL]')}</strong> a la <strong>${corpEsc(tipo)}</strong>${a.convocatoria === 'segunda' ? ' en <strong>segunda convocatoria</strong>' : ''}, que se celebrará el <strong>${corpEsc(corpFechaLarga(a.fecha))}</strong>${a.hora ? ', a las <strong>' + corpEsc(a.hora) + ' horas</strong>' : ''}, en ${corpEsc(a.lugar || s.domicilio_social || '[domicilio social]')}, conforme al siguiente:</p>
<h2>Orden del día</h2>
<ol class="romano">${orden.map(o => `<li>${corpEsc(o)}</li>`).join('')}</ol>
<p>Para asistir, los ${s.tipo_sociedad === 'srl' ? 'socios' : 'accionistas'} deberán estar inscritos en el ${s.tipo_sociedad === 'srl' ? 'libro especial de socios' : 'libro de registro de acciones'} de la sociedad. Podrán hacerse representar por mandatario con carta poder o poder otorgado conforme a los estatutos.</p>
<p>Medio de publicación: ${corpEsc(regla.medio)}${regla.dias != null ? `, con al menos ${regla.dias} días${regla.habiles ? ' hábiles' : ''} de anticipación` : ''}.</p>
<p class="lugar-fecha">${corpEsc(s.domicilio_social ? s.domicilio_social.split(',').slice(-2).join(',').trim() : '[Ciudad]')}, a ${corpEsc(corpFechaLarga(a.convocatoria_fecha))}.</p>
<div class="firmas una"><div><div class="linea"></div>${corpEsc(a.presidente || '[Nombre]')}<br><span>${s.organo_administracion === 'consejo' ? 'Presidente del consejo de administración' : s.tipo_sociedad === 'srl' ? 'Gerente' : 'Administrador único'}</span></div></div>
<p class="aviso">${corpEsc(CORP_AVISO_LEGAL)}</p>`;
}

function corpDocListaAsistencia(sociedad, asamblea, socios, rfc) {
  const s = sociedad || {}, a = asamblea || {};
  const lista = corpAsistentes(a, socios);
  const total = corpNum(a.acciones_totales) || (socios || []).filter(x => x.activo !== false).reduce((t, x) => t + corpNum(x.acciones), 0);
  const presentes = lista.reduce((t, x) => t + corpNum(x.acciones), 0);
  return corpEncabezado(s, rfc) + `
<h1>Lista de asistencia</h1>
<p>${corpEsc(CORP_TIPOS_ASAMBLEA[a.tipo] || 'Asamblea')} celebrada el ${corpEsc(corpFechaLarga(a.fecha))}${a.hora ? ' a las ' + corpEsc(a.hora) + ' horas' : ''}.</p>
<table><thead><tr><th>${s.tipo_sociedad === 'srl' ? 'Socio' : 'Accionista'}</th><th>Representado por</th><th class="num">${s.tipo_sociedad === 'srl' ? 'Partes / valor' : 'Acciones'}</th><th class="num">%</th><th>Firma</th></tr></thead>
<tbody>${lista.map(x => `<tr><td>${corpEsc(x.nombre)}</td><td>${corpEsc(x.representante || '')}</td><td class="num">${corpFmtNum(corpNum(x.acciones))}</td><td class="num">${total ? (corpNum(x.acciones) / total * 100).toFixed(2) : '—'}</td><td class="firma"></td></tr>`).join('')}
<tr class="tot"><td colspan="2">Total representado</td><td class="num">${corpFmtNum(presentes)}</td><td class="num">${total ? (presentes / total * 100).toFixed(2) : '—'}</td><td></td></tr></tbody></table>
<p>Capital total: ${corpFmtNum(total)} ${s.tipo_sociedad === 'srl' ? '' : 'acciones'}.</p>
<div class="firmas"><div><div class="linea"></div>${corpEsc(a.escrutador || '[Nombre]')}<br><span>Escrutador — certifica la lista</span></div><div><div class="linea"></div>${corpEsc(a.secretario || '[Nombre]')}<br><span>Secretario</span></div></div>
<p class="aviso">${corpEsc(CORP_AVISO_LEGAL)}</p>`;
}

function corpDocActa(sociedad, asamblea, socios, rfc) {
  const s = sociedad || {}, a = asamblea || {};
  const lista = corpAsistentes(a, socios);
  const total = corpNum(a.acciones_totales) || (socios || []).filter(x => x.activo !== false).reduce((t, x) => t + corpNum(x.acciones), 0);
  const presentes = corpNum(a.acciones_presentes) || lista.reduce((t, x) => t + corpNum(x.acciones), 0);
  const q = corpQuorum({ tipoSociedad: corpTipo(s), tipoAsamblea: a.tipo, convocatoria: a.convocatoria, presentes, total });
  const conv = corpRevisarConvocatoria(s, a);
  const orden = corpListaOrden(a.orden_del_dia);
  const resol = String(a.resoluciones || '').split(/\n{2,}|\n(?=\s*(?:\d+|[IVX]+)[.)-])/).map(x => x.trim()).filter(Boolean);
  const tipo = CORP_TIPOS_ASAMBLEA[a.tipo] || 'Asamblea';
  const consejo = a.tipo === 'consejo';
  const quien = consejo ? 'consejeros' : s.tipo_sociedad === 'srl' ? 'socios' : 'accionistas';
  const instalacion = a.convocatoria === 'totalitaria' || a.convocatoria === 'unanime_fuera'
    ? `Se hace constar que se encuentra representada la totalidad del capital social, por lo que la asamblea puede celebrarse sin necesidad de convocatoria previa (${corpEsc(q.fundamento)}).`
    : `La asamblea fue convocada mediante ${corpEsc(a.convocatoria_medio === 'psm' ? 'publicación en el sistema electrónico de la Secretaría de Economía' : a.convocatoria_medio === 'carta_certificada' ? 'carta certificada con acuse de recibo' : a.convocatoria_medio === 'correo' ? 'correo electrónico' : 'el medio previsto en los estatutos')}${a.convocatoria_folio ? ' (folio ' + corpEsc(a.convocatoria_folio) + ')' : ''} el ${corpEsc(corpFechaLarga(a.convocatoria_fecha))}, en ${a.convocatoria === 'segunda' ? 'segunda' : 'primera'} convocatoria.`;
  return corpEncabezado(s, rfc) + `
<h1>Acta de ${corpEsc(tipo.charAt(0).toLowerCase() + tipo.slice(1))}</h1>
<p>En ${corpEsc(a.lugar || s.domicilio_social || '[lugar]')}, siendo las ${corpEsc(a.hora || '____')} horas del ${corpEsc(corpFechaLarga(a.fecha))}, se reunieron los ${quien} de <strong>${corpEsc(s.razon_social || '[RAZÓN SOCIAL]')}</strong> para celebrar ${consejo ? 'sesión del consejo de administración' : 'la ' + corpEsc(tipo.toLowerCase())}.</p>
<p>Presidió ${corpEsc(a.presidente || '[nombre]')} y actuó como secretario ${corpEsc(a.secretario || '[nombre]')}. ${consejo ? '' : `Se designó escrutador a ${corpEsc(a.escrutador || '[nombre]')}, quien certificó la lista de asistencia que se agrega al expediente de esta acta.`}</p>
<p>${instalacion}</p>
<p>${consejo ? 'Asistieron' : 'Según la lista de asistencia, están representadas'} <strong>${corpFmtNum(presentes)}</strong> de ${corpFmtNum(total)} ${consejo ? 'consejeros' : s.tipo_sociedad === 'srl' ? 'unidades de capital' : 'acciones'} (${q.pct.toFixed(2)}%). ${corpEsc(q.regla)} ${q.instalada === true ? 'En consecuencia, el presidente declaró legalmente instalada la ' + (consejo ? 'sesión' : 'asamblea') + '.' : q.instalada === false ? '<strong>[ATENCIÓN: no se reúne el quórum requerido; revise antes de firmar.]</strong>' : 'El presidente declaró instalada la ' + (consejo ? 'sesión' : 'asamblea') + ' conforme a los estatutos.'}</p>
${!consejo && conv.aplica && conv.ok === false ? `<p><strong>[ATENCIÓN: ${corpEsc(conv.texto)}]</strong></p>` : ''}
<p>A continuación, el secretario dio lectura al siguiente:</p>
<h2>Orden del día</h2>
<ol class="romano">${orden.map(o => `<li>${corpEsc(o)}</li>`).join('')}</ol>
<h2>Desahogo y resoluciones</h2>
${(resol.length ? resol : orden.map((o, i) => `${corpRomano(i + 1)}. En relación con "${o}", ${quien === 'consejeros' ? 'los consejeros' : 'la asamblea'}, por [unanimidad / mayoría] de votos, resolvió: [texto de la resolución].`)).map(r => `<p>${corpEsc(r)}</p>`).join('')}
${a.tipo === 'extraordinaria' || a.requiere_protocolizacion ? `<p>Se designa como delegado especial a ${corpEsc(a.secretario || '[nombre]')} para que, en caso necesario, acuda ante el notario público de su elección a protocolizar total o parcialmente la presente acta y gestione su inscripción en el Registro Público de Comercio.</p>` : ''}
<p>No habiendo otro asunto que tratar, se levantó la ${consejo ? 'sesión' : 'asamblea'}, previa redacción, lectura y aprobación de la presente acta, que firman el presidente y el secretario${consejo ? '' : ' y los comisarios que asistieron'}, y que se asienta en el libro de actas correspondiente (LGSM Art. 194).</p>
<div class="firmas"><div><div class="linea"></div>${corpEsc(a.presidente || '[Nombre]')}<br><span>Presidente</span></div><div><div class="linea"></div>${corpEsc(a.secretario || '[Nombre]')}<br><span>Secretario</span></div>${consejo ? '' : `<div><div class="linea"></div>${corpEsc(a.escrutador || '[Nombre]')}<br><span>Escrutador</span></div>`}</div>
<p class="aviso">Fundamento de quórum: ${corpEsc(q.fundamento)}.${q.nota ? ' ' + corpEsc(q.nota) : ''} ${corpEsc(CORP_AVISO_LEGAL)}</p>`;
}

function corpDocResolucionesUnanimes(sociedad, asamblea, socios, rfc) {
  const s = sociedad || {}, a = asamblea || {};
  const lista = (socios || []).filter(x => x.activo !== false);
  const resol = String(a.resoluciones || '').split(/\n{2,}/).map(x => x.trim()).filter(Boolean);
  return corpEncabezado(s, rfc) + `
<h1>Resoluciones unánimes adoptadas fuera de asamblea</h1>
<p>Los suscritos, ${s.tipo_sociedad === 'srl' ? 'socios' : 'accionistas'} que representan la totalidad del capital social de <strong>${corpEsc(s.razon_social || '[RAZÓN SOCIAL]')}</strong>, con fundamento en ${s.tipo_sociedad === 'srl' ? 'el artículo 82 de la Ley General de Sociedades Mercantiles y el contrato social' : 'el artículo 178 de la Ley General de Sociedades Mercantiles y los estatutos sociales'}, adoptamos por unanimidad, con la misma validez que si se hubieran tomado en asamblea, las siguientes resoluciones el ${corpEsc(corpFechaLarga(a.fecha))}:</p>
${(resol.length ? resol : corpListaOrden(a.orden_del_dia).map((o, i) => `${corpRomano(i + 1)}. ${o}: [texto de la resolución].`)).map(r => `<p>${corpEsc(r)}</p>`).join('')}
<table><thead><tr><th>${s.tipo_sociedad === 'srl' ? 'Socio' : 'Accionista'}</th><th class="num">Acciones / partes</th><th>Firma</th></tr></thead><tbody>
${lista.map(x => `<tr><td>${corpEsc(x.nombre)}</td><td class="num">${corpFmtNum(corpNum(x.acciones))}</td><td class="firma"></td></tr>`).join('')}</tbody></table>
<p class="aviso">Las resoluciones deben confirmarse por escrito por todos los ${s.tipo_sociedad === 'srl' ? 'socios' : 'accionistas'} y asentarse en el libro de actas. ${corpEsc(CORP_AVISO_LEGAL)}</p>`;
}

function corpDocLibroRegistro(sociedad, movimientos, rfc) {
  const s = sociedad || {};
  const movs = (movimientos || []).slice().sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || (a.id - b.id));
  const anulados = new Set(movs.filter(m => m.tipo === 'anulacion').map(m => m.anula_id));
  const titulo = s.tipo_sociedad === 'srl' ? 'Libro especial de socios' : 'Libro de registro de acciones';
  return corpEncabezado(s, rfc) + `
<h1>${titulo} y de variaciones de capital</h1>
<p>Fundamento: ${s.tipo_sociedad === 'srl' ? 'LGSM Art. 73' : 'LGSM Arts. 128 y 129'}${s.capital_variable ? ' · LGSM Art. 219' : ''}. Registro solo-agregar: las correcciones aparecen como anulación del asiento original.</p>
<table><thead><tr><th>#</th><th>Fecha</th><th>Movimiento</th><th>De</th><th>A</th><th class="num">Acciones</th><th>Serie / títulos</th><th class="num">Monto</th><th>Notas</th></tr></thead><tbody>
${movs.length ? movs.map(m => `<tr${anulados.has(m.id) ? ' class="anulado"' : ''}><td>${corpEsc(m.id)}</td><td>${corpEsc(m.fecha)}</td><td>${corpEsc(corpMovNombre(m.tipo))}${m.anula_id ? ' de #' + corpEsc(m.anula_id) : ''}</td><td>${corpEsc(m.socio_origen || '')}</td><td>${corpEsc(m.socio_destino || '')}</td><td class="num">${m.acciones != null ? corpFmtNum(corpNum(m.acciones)) : ''}</td><td>${corpEsc([m.serie, m.titulos].filter(Boolean).join(' · '))}</td><td class="num">${m.monto != null ? corpFmtMoneda(corpNum(m.monto)) : ''}</td><td>${corpEsc(m.notas || '')}</td></tr>`).join('') : '<tr><td colspan="9">Sin asientos.</td></tr>'}
</tbody></table>
<p class="aviso">Impresión del registro electrónico al ${corpEsc(corpFechaLarga(corpIso(new Date())))}. ${corpEsc(CORP_AVISO_LEGAL)}</p>`;
}

const CORP_ESTILO_IMPRESION = `body{font-family:Georgia,'Times New Roman',serif;color:#111;max-width:760px;margin:32px auto;padding:0 24px;line-height:1.55;font-size:14px}
.enc{text-align:center;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:18px}.razon{font-size:18px;font-weight:700;text-transform:uppercase}.sub{font-size:12px;color:#444}
h1{font-size:18px;text-align:center;text-transform:uppercase;margin:18px 0}h2{font-size:15px;margin:18px 0 6px}
ol.romano{list-style:upper-roman}table{width:100%;border-collapse:collapse;font-size:12px;margin:12px 0}th,td{border:1px solid #888;padding:5px 6px;text-align:left;vertical-align:top}
th{background:#eee}.num{text-align:right;white-space:nowrap}td.firma{min-width:140px;height:34px}tr.tot td{font-weight:700}tr.anulado td{text-decoration:line-through;color:#777}
.firmas{display:flex;gap:28px;justify-content:space-around;margin-top:56px;text-align:center;font-size:13px}.firmas.una{justify-content:center}.firmas>div{flex:1;max-width:230px}
.firmas .linea{border-top:1px solid #111;margin-bottom:4px}.firmas span{font-size:11px;color:#444}.lugar-fecha{text-align:right;margin-top:24px}
.aviso{margin-top:36px;font-size:10.5px;color:#555;border-top:1px dashed #aaa;padding-top:8px;font-family:Arial,sans-serif}
@media print{body{margin:0}.no-print{display:none}}`;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CORP_TIPOS_SOCIEDAD, CORP_TIPOS_ASAMBLEA, CORP_UMBRAL_BC, CORP_CARGOS, CORP_MOVIMIENTOS, CORP_FACULTADES,
    corpEsc, corpNum, corpRfcImpreso, corpFecha, corpSumarDias, corpDiasEntre, corpDiasHabilesEntre, corpFechaLarga,
    corpCapital, corpQuorum, corpReglaConvocatoria, corpRevisarConvocatoria, corpRestarHabiles, corpObligaciones, corpSemaforo,
    corpDocConvocatoria, corpDocListaAsistencia, corpDocActa, corpDocResolucionesUnanimes, corpDocLibroRegistro,
  };
}
