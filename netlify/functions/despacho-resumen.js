// netlify/functions/despacho-resumen.js
//
// Resumen consolidado (solo lectura) para el panel de despacho / matriz:
// junta en UNA llamada las métricas de todas las empresas (RFC) de la cuenta,
// para ver el panorama del grupo y el comparativo por sucursal.
//
// POST {}  (Authorization: Bearer <access_token> de una cuenta tipo despacho)
//
// Devuelve:
//   despacho:   { nombre, color, tipo }      tipo: contador|abogado|rrhh|otro|empresa
//   periodo:    { hoy, meses:[{mes,desde,hasta}] }   últimos 6 meses, el último = mes en curso
//   serie:      [{ mes, plantilla, plantilla_inicio, altas, bajas, asist:{...} }]  consolidado
//   sucursales: [{ rfc, empresa, num_trabajadores, serie:[...], asist:{...}, contratos:{con,total},
//                  docs_mes, alertas:{total,alta}, actas_provisionales, firmas_pendientes }]
//   avisos:     [texto]  secciones que no se pudieron leer o quedaron incompletas
//
// Por qué existe: antes el panel pedía 3 consultas por empresa vía
// mutar-datos-cliente (con límite de 60/min por IP) y contaba renglones
// devueltos, así que una empresa con más de 1,000 asistencias al mes se
// quedaba en 1,000. Aquí los conteos son exactos (count + head) y se calcula
// todo del lado del servidor, filtrando SIEMPRE por los RFC de la cartera.
//
// Variables de entorno: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { handleCors, clientIp, reportError } = require('./_security');
const { checkRateLimit, rateLimitResponse } = require('./_rate-limiter');
const { createClient } = require('@supabase/supabase-js');
const R = require('./_resumen-cartera');

const ESTATUS = ['presente', 'retraso', 'falta_injustificada', 'falta_justificada', 'sin_registro'];
const PAGINA = 1000;
const MAX_PAGINAS = 30; // 30,000 renglones por sección como tope de seguridad

// Ejecuta tareas async con un máximo de `n` en paralelo
async function enParalelo(tareas, n = 10) {
  const res = new Array(tareas.length);
  let i = 0;
  const trabajador = async () => {
    while (i < tareas.length) { const k = i++; res[k] = await tareas[k](); }
  };
  await Promise.all(Array.from({ length: Math.min(n, tareas.length) }, trabajador));
  return res;
}

// Lee todas las páginas de una consulta. `crear` devuelve un query builder nuevo.
async function leerTodo(crear) {
  const rows = [];
  for (let p = 0; p < MAX_PAGINAS; p++) {
    const { data, error } = await crear().range(p * PAGINA, p * PAGINA + PAGINA - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGINA) return { rows, completo: true };
  }
  return { rows, completo: false };
}

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = corsResult._corsHeaders;

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Método no permitido' }) };
  }
  const rl = await checkRateLimit(clientIp(event), 'despacho-resumen', 20, 60);
  if (rl.limited) return rateLimitResponse(headers, rl.resetAt);

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Faltan variables de entorno.' }) };
  }
  const token = (event.headers?.authorization || event.headers?.Authorization || '')
    .replace(/^Bearer\s+/i, '').trim();
  if (!token) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Token de sesión requerido.' }) };

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    global: {
      fetch: (url, options = {}) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
      },
    },
  });
  const ok  = (obj)       => ({ statusCode: 200, headers, body: JSON.stringify(obj) });
  const err = (code, msg) => ({ statusCode: code, headers, body: JSON.stringify({ error: msg }) });

  try {
    const { data: uData, error: uErr } = await sb.auth.getUser(token);
    if (uErr || !uData?.user) return err(401, 'Sesión no válida.');
    const meta = uData.user.user_metadata || {};
    if (meta.tipo !== 'despacho') return err(403, 'Esta función es solo para cuentas de despacho o matriz.');

    const { data: desp, error: dErr } = await sb
      .from('despachos').select('id, nombre, color, tipo')
      .eq('auth_user_id', uData.user.id).eq('activo', true).maybeSingle();
    if (dErr) return err(500, 'Error al buscar el perfil: ' + dErr.message);
    if (!desp) return err(404, 'No se encontró un perfil activo. Contacte a su asesor.');

    const { data: cartera, error: cErr } = await sb
      .from('despacho_clientes').select('cliente_rfc, empresa, num_trabajadores')
      .eq('despacho_id', desp.id).eq('activo', true).order('empresa');
    if (cErr) throw cErr;

    const hoy = R.hoyCDMX();
    const meses = R.ventanaMeses(hoy, 6);
    const mesActual = meses[meses.length - 1];
    const base = {
      despacho: { nombre: desp.nombre, color: desp.color, tipo: desp.tipo || 'otro' },
      periodo: { hoy, meses },
    };
    const rfcs = (cartera || []).map(c => String(c.cliente_rfc).toUpperCase());
    if (!rfcs.length) return ok({ ...base, serie: [], sucursales: [], avisos: [] });

    const avisos = [];
    const seccion = async (nombre, fn, vacio) => {
      try {
        const r = await fn();
        if (r && r.completo === false) avisos.push([nombre, 'se leyó solo una parte de los registros.'].join(': '));
        return r;
      } catch (e) {
        avisos.push([nombre, 'no disponible (' + String(e?.message || e) + ').'].join(': '));
        return vacio;
      }
    };

    // ── Lecturas por renglón (columnas mínimas, todas las páginas) ──
    const [trab, contratos, docsMes, alertas, actas, firmas] = await Promise.all([
      seccion('Plantilla', () => leerTodo(() => sb.from('trabajadores')
        .select('id, cliente_rfc, activo, fecha_ingreso, fecha_baja')
        .in('cliente_rfc', rfcs).order('id')), { rows: [] }),
      seccion('Contratos', () => leerTodo(() => sb.from('documentos_expediente')
        .select('cliente_rfc, trabajador_id').in('cliente_rfc', rfcs)
        .ilike('tipo', '%contrato%').not('trabajador_id', 'is', null).order('id')), { rows: [] }),
      seccion('Documentos del mes', () => leerTodo(() => sb.from('documentos_expediente')
        .select('cliente_rfc').in('cliente_rfc', rfcs)
        .gte('fecha', mesActual.desde).lte('fecha', mesActual.hasta).order('id')), { rows: [] }),
      seccion('Alertas', async () => {
        try {
          return await leerTodo(() => sb.from('alertas_laborales').select('cliente_rfc, urgencia')
            .in('cliente_rfc', rfcs).or('resuelta.is.null,resuelta.eq.false').order('id'));
        } catch {
          // Producción sin la columna `resuelta` (antes del motor de asistencias)
          return await leerTodo(() => sb.from('alertas_laborales').select('cliente_rfc, urgencia')
            .in('cliente_rfc', rfcs).eq('leida', false).order('id'));
        }
      }, { rows: [] }),
      seccion('Actas de inasistencia', () => leerTodo(() => sb.from('actas_inasistencia')
        .select('cliente_rfc').in('cliente_rfc', rfcs).eq('estado', 'provisional').order('id')), { rows: [] }),
      seccion('Firmas electrónicas', () => leerTodo(() => sb.from('firmas_electronicas')
        .select('cliente_rfc, estado, allsign_estado').in('cliente_rfc', rfcs).order('id')), { rows: [] }),
    ]);

    // ── Conteos exactos de asistencias ──
    const contar = (filtro) => async () => {
      const { count, error } = await filtro(sb.from('asistencias').select('*', { count: 'exact', head: true }));
      if (error) throw error;
      return count || 0;
    };
    // Por sucursal, mes en curso
    const tareasSuc = [];
    for (const rfc of rfcs) for (const st of ESTATUS) {
      tareasSuc.push(contar(q => q.eq('cliente_rfc', rfc).eq('status', st)
        .gte('fecha', mesActual.desde).lte('fecha', mesActual.hasta)));
    }
    // Consolidado, cada mes de la ventana
    const tareasMes = [];
    for (const m of meses) for (const st of ESTATUS) {
      tareasMes.push(contar(q => q.in('cliente_rfc', rfcs).eq('status', st)
        .gte('fecha', m.desde).lte('fecha', m.hasta)));
    }
    const conteos = await seccion('Asistencias', async () => {
      const todos = await enParalelo([...tareasSuc, ...tareasMes], 12);
      return { suc: todos.slice(0, tareasSuc.length), mes: todos.slice(tareasSuc.length) };
    }, null);
    const asistDe = (arr, k) => arr
      ? Object.fromEntries(ESTATUS.map((st, j) => [st, arr[k * ESTATUS.length + j]]))
      : null;

    // ── Armado ──
    const trabPor = R.porRfc(trab.rows);
    const contrPor = R.porRfc(contratos.rows);
    const docsPor = R.porRfc(docsMes.rows);
    const alerPor = R.porRfc(alertas.rows);
    const actasPor = R.porRfc(actas.rows);
    const firmPor = R.porRfc(firmas.rows);

    const sucursales = (cartera || []).map((c, k) => {
      const rfc = rfcs[k];
      const t = trabPor.get(rfc) || [];
      const al = alerPor.get(rfc) || [];
      return {
        rfc,
        empresa: c.empresa || rfc,
        num_trabajadores: c.num_trabajadores || null,
        serie: R.serieTrabajadores(t, meses),
        asist: asistDe(conteos?.suc, k),
        contratos: R.coberturaContratos(t, contrPor.get(rfc) || []),
        docs_mes: (docsPor.get(rfc) || []).length,
        alertas: { total: al.length, alta: al.filter(a => a.urgencia === 'alta').length },
        actas_provisionales: (actasPor.get(rfc) || []).length,
        firmas_pendientes: (firmPor.get(rfc) || []).filter(f => R.estadoFirma(f) === 'pendiente').length,
      };
    });

    const serieTrab = R.serieTrabajadores(trab.rows, meses);
    const serie = serieTrab.map((s, k) => ({ ...s, asist: asistDe(conteos?.mes, k) }));

    return ok({ ...base, serie, sucursales, avisos });
  } catch (e) {
    console.error('despacho-resumen:', e?.message || e);
    reportError('despacho-resumen', e).catch(() => {});
    return err(500, e?.message || 'Error interno.');
  }
};
