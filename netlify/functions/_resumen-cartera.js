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

// Fecha local de Ciudad de México en formato YYYY-MM-DD
function hoyCDMX(ahora = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const p = {};
  fmt.formatToParts(ahora).forEach(x => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day}`;
}

// Últimos `n` meses calendario terminando en el mes de `hoy` (el último va de
// día 1 a hoy). Devuelve [{ mes:'2026-06', desde:'2026-06-01', hasta:'2026-06-30' }, ...]
function ventanaMeses(hoy, n = 6) {
  const [y, m] = hoy.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const yy = d.getUTCFullYear();
    const mm = d.getUTCMonth() + 1;
    const ultimo = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const mes = `${yy}-${String(mm).padStart(2, '0')}`;
    const hasta = i === 0 ? hoy : `${mes}-${String(ultimo).padStart(2, '0')}`;
    out.push({ mes, desde: `${mes}-01`, hasta });
  }
  return out;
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

// Plantilla, altas y bajas por mes a partir de los trabajadores
// (columnas: fecha_ingreso, fecha_baja, activo)
function serieTrabajadores(trabajadores, meses) {
  return meses.map(({ mes, desde, hasta }) => {
    let plantilla = 0, altas = 0, bajas = 0, inicio = 0;
    // Día anterior al inicio del mes, para la plantilla inicial
    const d = new Date(desde + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
    const vispera = d.toISOString().slice(0, 10);
    for (const t of trabajadores) {
      if (enPlantillaAl(t, hasta)) plantilla++;
      if (enPlantillaAl(t, vispera)) inicio++;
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

// Agrupa renglones por cliente_rfc
function porRfc(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const k = String(r.cliente_rfc || '').toUpperCase();
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

function estadoFirma(r) { return r.allsign_estado || r.estado || 'pendiente'; }

module.exports = {
  hoyCDMX, ventanaMeses, esActivo, enPlantillaAl, serieTrabajadores,
  coberturaContratos, porRfc, estadoFirma,
};
