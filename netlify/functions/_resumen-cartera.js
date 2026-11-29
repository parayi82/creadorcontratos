// netlify/functions/_resumen-cartera.js
//
// Cálculos puros del resumen consolidado de una cartera (despacho) o de un
// grupo empresarial (matriz con sucursales). No toca la base de datos: recibe
// los renglones ya leídos y devuelve números. Así se puede probar sin Supabase
// (tests/resumen-cartera.test.js).
//
// Convenciones (las mismas que el resto de la app):
//   · Trabajador activo  = activo !== false && !fecha_baja
//   · Cobertura de contratos = activos con ≥1 documentos_expediente cuyo tipo
//     contiene "contrato" ÷ activos (igual que portal-app.js → "Contratos")
//   · Estado de una firma = allsign_estado || estado (igual que "Mis firmas")
//
// Forma de cada sucursal en la respuesta (igual venga de SQL o del respaldo JS):
//   { rfc, rfc_fiscal, empresa, sucursal, estado, ciudad, registro_patronal, num_trabajadores,
//     serie: [{ mes, plantilla, plantilla_inicio, altas, bajas, asist:{status:n}|null }],
//     actual: { activos, con_contrato, con_salario, suma_sd, antiguedad:{a0_1,a1_3,a3_5,a5_10,a10} },
//     contratos: { con, total }, puestos:[{puesto,n}], motivos:[{motivo,n}],
//     docs_periodo, alertas:{total,alta}, actas_provisionales, firmas_pendientes,
//     vacaciones: { [estado]: {n, dias} } | null }

const ESTATUS = ['presente', 'retraso', 'falta_injustificada', 'falta_justificada', 'sin_registro',
  'vacaciones', 'permiso', 'incapacidad', 'festivo', 'descanso'];
// Los que se cuentan en el respaldo JS (cada uno es una consulta)
const ESTATUS_JS = ['presente', 'retraso', 'falta_injustificada', 'falta_justificada', 'sin_registro'];
const SIN_SUFIJO = /-S\d{2,3}$/;

// Fecha local de Ciudad de México en formato YYYY-MM-DD
function hoyCDMX(ahora = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const p = {};
  fmt.formatToParts(ahora).forEach(x => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day}`;
}

function ultimoDia(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

// Meses calendario que toca el rango [desde, hasta], recortando el primero y el
// último al rango. → [{ mes:'2026-06', desde:'2026-06-01', hasta:'2026-06-30' }, ...]
function mesesEntre(desde, hasta) {
  const out = [];
  let [y, m] = desde.split('-').map(Number);
  const [yh, mh] = hasta.split('-').map(Number);
  while (y < yh || (y === yh && m <= mh)) {
    const mes = `${y}-${String(m).padStart(2, '0')}`;
    const ini = `${mes}-01`, fin = `${mes}-${String(ultimoDia(y, m)).padStart(2, '0')}`;
    out.push({ mes, desde: ini < desde ? desde : ini, hasta: fin > hasta ? hasta : fin });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

// Últimos `n` meses calendario terminando en el mes de `hoy` (el último va de día 1 a hoy).
function ventanaMeses(hoy, n = 6) {
  const [y, m] = hoy.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - (n - 1), 1));
  return mesesEntre(d.toISOString().slice(0, 10), hoy);
}

const esActivo = t => t.activo !== false && !t.fecha_baja;

// ¿El trabajador estaba en plantilla al cierre del día `fecha`?
// Un registro con activo=false y sin fecha_baja no dice cuándo salió: no se
// cuenta en ningún mes (no se puede reconstruir su historia).
function enPlantillaAl(t, fecha) {
  if (!t.fecha_ingreso || t.fecha_ingreso > fecha) return false;
  if (t.fecha_baja) return t.fecha_baja > fecha;
  return t.activo !== false;
}

function vispera(fecha) {
  const d = new Date(fecha + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Plantilla, altas y bajas por mes a partir de los trabajadores
// (columnas: fecha_ingreso, fecha_baja, activo)
function serieTrabajadores(trabajadores, meses) {
  return meses.map(({ mes, desde, hasta }) => {
    let plantilla = 0, altas = 0, bajas = 0, inicio = 0;
    const antes = vispera(desde);
    for (const t of trabajadores) {
      if (enPlantillaAl(t, hasta)) plantilla++;
      if (enPlantillaAl(t, antes)) inicio++;
      if (t.fecha_ingreso && t.fecha_ingreso >= desde && t.fecha_ingreso <= hasta) altas++;
      if (t.fecha_baja && t.fecha_baja >= desde && t.fecha_baja <= hasta) bajas++;
    }
    return { mes, plantilla, plantilla_inicio: inicio, altas, bajas };
  });
}

// Cobertura de contratos de una sucursal
function coberturaContratos(trabajadores, docsContrato) {
  const activos = trabajadores.filter(esActivo);
  const conContrato = new Set(docsContrato.map(d => d.trabajador_id).filter(Boolean));
  const con = activos.filter(t => conContrato.has(t.id)).length;
  return { con, total: activos.length };
}

// Restar años a una fecha YYYY-MM-DD
function menosAnios(fecha, n) { return `${Number(fecha.slice(0, 4)) - n}${fecha.slice(4)}`; }

// Foto "hoy" de una sucursal desde sus trabajadores (respaldo JS)
function fotoActual(trabajadores, docsContrato, hasta) {
  const activos = trabajadores.filter(esActivo);
  const conContrato = new Set(docsContrato.map(d => d.trabajador_id).filter(Boolean));
  const ant = { a0_1: 0, a1_3: 0, a3_5: 0, a5_10: 0, a10: 0 };
  let con_salario = 0, suma_sd = 0;
  const lim = [1, 3, 5, 10].map(n => menosAnios(hasta, n));
  for (const t of activos) {
    const sd = Number(t.salario_diario);
    if (sd > 0) { con_salario++; suma_sd += sd; }
    const f = t.fecha_ingreso;
    if (!f) continue;
    if (f > lim[0]) ant.a0_1++; else if (f > lim[1]) ant.a1_3++; else if (f > lim[2]) ant.a3_5++;
    else if (f > lim[3]) ant.a5_10++; else ant.a10++;
  }
  return {
    activos: activos.length,
    con_contrato: activos.filter(t => conContrato.has(t.id)).length,
    con_salario, suma_sd: Math.round(suma_sd * 100) / 100, antiguedad: ant,
  };
}

// Orden estable: mayor cantidad primero; empates por nombre
const porCantidad = k => (a, b) => (b.n - a.n) || String(a[k]).localeCompare(String(b[k]), 'es');

function contarPor(rows, campo, vacio) {
  const m = new Map();
  for (const r of rows) {
    const k = String(r[campo] ?? '').trim() || vacio;
    m.set(k, (m.get(k) || 0) + 1);
  }
  const nombre = campo === 'motivo_baja' ? 'motivo' : campo;
  return [...m].map(([k, n]) => ({ [nombre]: k, n })).sort(porCantidad(nombre));
}

// Agrupa renglones por cliente_rfc (o por `rfc`)
function porRfc(rows, campo = 'cliente_rfc') {
  const m = new Map();
  for (const r of rows || []) {
    const k = String(r[campo] || '').toUpperCase();
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

function estadoFirma(r) { return r.allsign_estado || r.estado || 'pendiente'; }

// Datos de identificación de cada sucursal (despacho_clientes)
function ficha(c) {
  const rfc = String(c.cliente_rfc).toUpperCase();
  return {
    rfc,
    rfc_fiscal: c.rfc_fiscal || rfc.replace(SIN_SUFIJO, ''),
    empresa: c.empresa || rfc,
    sucursal: c.sucursal || null,
    estado: c.estado || null,
    ciudad: c.ciudad || null,
    registro_patronal: c.registro_patronal || null,
    num_trabajadores: c.num_trabajadores || null,
  };
}

function sumarAsist(a, b) {
  if (!a && !b) return null;
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b || {})) out[k] = (out[k] || 0) + (Number(v) || 0);
  return out;
}

// Serie consolidada sumando las sucursales mes a mes
function consolidar(sucursales, meses) {
  return meses.map((m, i) => {
    const acc = { mes: m.mes, plantilla: 0, plantilla_inicio: 0, altas: 0, bajas: 0, asist: null };
    for (const s of sucursales) {
      const x = s.serie[i];
      acc.plantilla += x.plantilla; acc.plantilla_inicio += x.plantilla_inicio;
      acc.altas += x.altas; acc.bajas += x.bajas;
      acc.asist = sumarAsist(acc.asist, x.asist);
    }
    return acc;
  });
}

// ── Respuesta a partir de fn_resumen_matriz (SQL) ───────────────────────────
function armarDesdeRPC(j, cartera, meses) {
  const n = v => Number(v) || 0;
  const idx = new Map(cartera.map(c => [String(c.cliente_rfc).toUpperCase(), c]));
  const porMes = new Map(); // rfc|mes → objeto
  const clave = (r, m) => `${String(r).toUpperCase()}|${m}`;
  for (const t of j.trab || []) porMes.set(clave(t.rfc, t.mes), { plantilla: n(t.plantilla), plantilla_inicio: n(t.plantilla_inicio), altas: n(t.altas), bajas: n(t.bajas), asist: null });
  for (const a of j.asist || []) {
    const k = clave(a.rfc, a.mes);
    if (!porMes.has(k)) porMes.set(k, { plantilla: 0, plantilla_inicio: 0, altas: 0, bajas: 0, asist: null });
    const o = porMes.get(k);
    o.asist = o.asist || {};
    o.asist[a.status] = (o.asist[a.status] || 0) + n(a.n);
  }
  const mapa = (arr, f) => { const m = new Map(); for (const r of arr || []) m.set(String(r.rfc).toUpperCase(), f(r)); return m; };
  const actual = mapa(j.actual, r => ({
    activos: n(r.activos), con_contrato: n(r.con_contrato), con_salario: n(r.con_salario), suma_sd: n(r.suma_sd),
    antiguedad: { a0_1: n(r.ant_0_1), a1_3: n(r.ant_1_3), a3_5: n(r.ant_3_5), a5_10: n(r.ant_5_10), a10: n(r.ant_10) },
  }));
  const docs = mapa(j.docs, r => n(r.n));
  const alertas = mapa(j.alertas, r => ({ total: n(r.total), alta: n(r.alta) }));
  const actas = mapa(j.actas, r => n(r.n));
  const firmas = mapa(j.firmas, r => n(r.n));
  const lista = (arr, campo) => { const m = new Map(); for (const r of arr || []) { const k = String(r.rfc).toUpperCase(); if (!m.has(k)) m.set(k, []); m.get(k).push({ [campo]: r[campo], n: n(r.n) }); } m.forEach(v => v.sort(porCantidad(campo))); return m; };
  const puestos = lista(j.puestos, 'puesto');
  const motivos = lista(j.motivos, 'motivo');
  const vac = new Map();
  for (const r of j.vacaciones || []) {
    const k = String(r.rfc).toUpperCase();
    if (!vac.has(k)) vac.set(k, {});
    vac.get(k)[r.estado] = { n: n(r.n), dias: n(r.dias) };
  }
  const vacioActual = { activos: 0, con_contrato: 0, con_salario: 0, suma_sd: 0, antiguedad: { a0_1: 0, a1_3: 0, a3_5: 0, a5_10: 0, a10: 0 } };
  const sucursales = [...idx.keys()].map(rfc => {
    const act = actual.get(rfc) || vacioActual;
    return {
      ...ficha(idx.get(rfc)),
      serie: meses.map(m => ({ mes: m.mes, ...(porMes.get(clave(rfc, m.mes)) || { plantilla: 0, plantilla_inicio: 0, altas: 0, bajas: 0, asist: null }) })),
      actual: act,
      contratos: { con: act.con_contrato, total: act.activos },
      puestos: puestos.get(rfc) || [],
      motivos: motivos.get(rfc) || [],
      docs_periodo: docs.get(rfc) || 0,
      alertas: alertas.get(rfc) || { total: 0, alta: 0 },
      actas_provisionales: actas.get(rfc) || 0,
      firmas_pendientes: firmas.get(rfc) || 0,
      vacaciones: vac.get(rfc) || {},
    };
  });
  return { sucursales, serie: consolidar(sucursales, meses) };
}

// ── Respuesta a partir de renglones (respaldo JS, sin la migración) ─────────
// asistSuc: Map rfc → conteos del ÚLTIMO mes · asistMes: [conteos consolidados por mes]
function armarDesdeFilas(f, cartera, meses) {
  const hasta = meses[meses.length - 1].hasta, desde = meses[0].desde;
  const trabPor = porRfc(f.trabajadores), contrPor = porRfc(f.contratos), docsPor = porRfc(f.docs);
  const alerPor = porRfc(f.alertas), actasPor = porRfc(f.actas), firmPor = porRfc(f.firmas);
  const sucursales = cartera.map(c => {
    const fi = ficha(c);
    const t = trabPor.get(fi.rfc) || [];
    const ctr = contrPor.get(fi.rfc) || [];
    const al = alerPor.get(fi.rfc) || [];
    const serie = serieTrabajadores(t, meses).map((x, i) => ({
      ...x, asist: i === meses.length - 1 && f.asistSuc ? (f.asistSuc.get(fi.rfc) || null) : null,
    }));
    const act = fotoActual(t, ctr, hasta);
    return {
      ...fi, serie, actual: act,
      contratos: { con: act.con_contrato, total: act.activos },
      puestos: contarPor(t.filter(esActivo), 'puesto', 'Sin puesto'),
      motivos: contarPor(t.filter(x => x.fecha_baja && x.fecha_baja >= desde && x.fecha_baja <= hasta), 'motivo_baja', 'Sin motivo'),
      docs_periodo: (docsPor.get(fi.rfc) || []).length,
      alertas: { total: al.length, alta: al.filter(a => a.urgencia === 'alta').length },
      actas_provisionales: (actasPor.get(fi.rfc) || []).length,
      firmas_pendientes: (firmPor.get(fi.rfc) || []).filter(x => estadoFirma(x) === 'pendiente').length,
      vacaciones: null,
    };
  });
  const serie = consolidar(sucursales, meses);
  if (f.asistMes) serie.forEach((s, i) => { s.asist = f.asistMes[i] || null; });
  return { sucursales, serie };
}

module.exports = {
  ESTATUS, ESTATUS_JS, hoyCDMX, mesesEntre, ventanaMeses, esActivo, enPlantillaAl, serieTrabajadores,
  coberturaContratos, fotoActual, porRfc, estadoFirma, ficha, consolidar, armarDesdeRPC, armarDesdeFilas,
};
