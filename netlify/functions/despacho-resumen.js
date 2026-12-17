// netlify/functions/despacho-resumen.js
//
// Resumen consolidado (solo lectura) para el panel de matriz / despacho:
// junta en UNA llamada las métricas de todas las sucursales (o empresas) de la
// cuenta, para el panorama del grupo, el comparativo y los reportes.
//
// POST { desde?, hasta?, rfcs? }   (Authorization: Bearer <token> de una cuenta tipo despacho)
//   desde/hasta  YYYY-MM-DD. Default: los últimos 6 meses (el último, el mes en curso).
//                Máximo 24 meses.
//   rfcs         subconjunto de claves de sucursal (cliente_rfc). Default: todas.
//                Las que no son de la cuenta se ignoran.
//
// Devuelve:
//   despacho:   { nombre, color, tipo }      tipo: contador|abogado|rrhh|otro|empresa
//   periodo:    { hoy, desde, hasta, meses:[{mes,desde,hasta}] }
//   fuente:     'sql' (fn_resumen_matriz) | 'js' (respaldo sin la migración)
//   serie:      consolidado por mes [{ mes, plantilla, plantilla_inicio, altas, bajas, asist }]
//   sucursales: ver la forma en _resumen-cartera.js
//   avisos:     secciones que no se pudieron leer o quedaron incompletas
//
// Ruta principal: la función SQL fn_resumen_matriz (migración
// 20261129000000_matriz_sucursales.sql) agrupa en la base de datos. Con 17
// sucursales × 1,000 trabajadores y 6 meses (~2.6 millones de asistencias) tarda
// ~1 s; el respaldo JS (paginado + conteos) no cabe en los 10 s de Netlify a esa
// escala y solo da el detalle de asistencias por sucursal del último mes.
// Siempre filtra por los RFC activos de la cartera de quien llama.
//
// Variables de entorno: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { handleCors, clientIp, errorInterno } = require('./_security');
const { checkRateLimit, rateLimitResponse } = require('./_rate-limiter');
const { createClient } = require('@supabase/supabase-js');
const R = require('./_resumen-cartera');

const PAGINA = 1000;
const MAX_PAGINAS = 30; // 30,000 renglones por sección como tope de seguridad (respaldo JS)
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const COLS_BASE = 'cliente_rfc, empresa, num_trabajadores';
const COLS_SUCURSAL = COLS_BASE + ', rfc_fiscal, sucursal, estado, ciudad, registro_patronal';
const esColumnaFaltante = e => /42703|does not exist|rfc_fiscal|sucursal|registro_patronal|salario_diario|motivo_baja/i.test(`${e?.code || ''} ${e?.message || ''}`);
const esFuncionFaltante = e => /PGRST202|42883|fn_resumen_matriz|Could not find the function/i.test(`${e?.code || ''} ${e?.message || ''}`);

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
  const rl = await checkRateLimit(clientIp(event), 'despacho-resumen', 30, 60);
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
        const timer = setTimeout(() => ctrl.abort(), 8000);
        return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
      },
    },
  });
  const ok  = (obj)       => ({ statusCode: 200, headers, body: JSON.stringify(obj) });
  const err = (code, msg) => ({ statusCode: code, headers, body: JSON.stringify({ error: msg }) });

  let body = {};
  try { body = JSON.parse(event.body || '{}') || {}; } catch { return err(400, 'JSON inválido'); }

  try {
    const { data: uData, error: uErr } = await sb.auth.getUser(token);
    if (uErr || !uData?.user) return err(401, 'Sesión no válida.');
    const meta = uData.user.user_metadata || {};
    if (meta.tipo !== 'despacho') return err(403, 'Esta función es solo para cuentas de matriz o despacho.');

    const { data: desp, error: dErr } = await sb
      .from('despachos').select('id, nombre, color, tipo')
      .eq('auth_user_id', uData.user.id).eq('activo', true).maybeSingle();
    if (dErr) return err(500, errorInterno('despacho-resumen', dErr, 'Error al buscar el perfil.').mensaje);
    if (!desp) return err(404, 'No se encontró un perfil activo. Contacte a su asesor.');

    const leerCartera = cols => sb.from('despacho_clientes').select(cols)
      .eq('despacho_id', desp.id).eq('activo', true).order('empresa').order('cliente_rfc');
    let { data: cartera, error: cErr } = await leerCartera(COLS_SUCURSAL);
    if (cErr && esColumnaFaltante(cErr)) ({ data: cartera, error: cErr } = await leerCartera(COLS_BASE));
    if (cErr) throw cErr;
    cartera = cartera || [];

    // ── Periodo ──
    const hoy = R.hoyCDMX();
    let meses;
    if (body.desde || body.hasta) {
      const desde = String(body.desde || ''), hasta = String(body.hasta || '');
      if (!FECHA.test(desde) || !FECHA.test(hasta)) return err(400, 'Fechas inválidas (YYYY-MM-DD).');
      if (hasta < desde) return err(400, '"hasta" debe ser igual o posterior a "desde".');
      meses = R.mesesEntre(desde, hasta > hoy ? hoy : hasta);
      if (!meses.length) return err(400, 'El periodo está en el futuro.');
      if (meses.length > 24) return err(400, 'El periodo máximo es de 24 meses.');
    } else {
      meses = R.ventanaMeses(hoy, 6);
    }
    const periodo = { hoy, desde: meses[0].desde, hasta: meses[meses.length - 1].hasta, meses };

    // ── Sucursales pedidas (siempre dentro de la cartera) ──
    if (Array.isArray(body.rfcs) && body.rfcs.length) {
      const pedidas = new Set(body.rfcs.map(r => String(r).toUpperCase().trim()));
      cartera = cartera.filter(c => pedidas.has(String(c.cliente_rfc).toUpperCase()));
    }
    const base = { despacho: { nombre: desp.nombre, color: desp.color, tipo: desp.tipo || 'otro' }, periodo };
    const rfcs = cartera.map(c => String(c.cliente_rfc).toUpperCase());
    if (!rfcs.length) return ok({ ...base, fuente: 'sql', serie: [], sucursales: [], avisos: [] });

    // ── Ruta principal: fn_resumen_matriz ──
    const { data: rpc, error: rpcErr } = await sb.rpc('fn_resumen_matriz', { p_rfcs: rfcs, p_desde: periodo.desde, p_hasta: periodo.hasta });
    if (!rpcErr && rpc) {
      return ok({ ...base, fuente: 'sql', ...R.armarDesdeRPC(rpc, cartera, meses), avisos: [] });
    }
    if (rpcErr && !esFuncionFaltante(rpcErr)) console.warn('fn_resumen_matriz:', rpcErr.message);

    // ── Respaldo: lecturas paginadas y conteos (sin la migración) ──
    const avisos = [];
    if (rpcErr && esFuncionFaltante(rpcErr)) avisos.push('Cálculo básico: falta aplicar la actualización de base de datos de sucursales (los reportes detallados por mes y la escala de miles de trabajadores la requieren).');
    const seccion = async (nombre, fn, vacio) => {
      try {
        const r = await fn();
        if (r && r.completo === false) avisos.push([nombre, 'se leyó solo una parte de los registros.'].join(': '));
        return r;
      } catch (e) {
        avisos.push([nombre, 'no disponible (' + errorInterno('despacho-resumen:' + nombre, e, 'error al leer').mensaje + ').'].join(': '));
        return vacio;
      }
    };
    const { desde, hasta } = periodo;
    const mesAct = meses[meses.length - 1];

    const [trab, contratos, docs, alertas, actas, firmas] = await Promise.all([
      seccion('Plantilla', async () => {
        const q = cols => leerTodo(() => sb.from('trabajadores').select(cols).in('cliente_rfc', rfcs).order('id'));
        try { return await q('id, cliente_rfc, activo, fecha_ingreso, fecha_baja, puesto, motivo_baja, salario_diario'); }
        catch (e) { if (!esColumnaFaltante(e)) throw e; return await q('id, cliente_rfc, activo, fecha_ingreso, fecha_baja, puesto'); }
      }, { rows: [] }),
      seccion('Contratos', () => leerTodo(() => sb.from('documentos_expediente')
        .select('cliente_rfc, trabajador_id').in('cliente_rfc', rfcs)
        .ilike('tipo', '%contrato%').not('trabajador_id', 'is', null).order('id')), { rows: [] }),
      seccion('Documentos del periodo', () => leerTodo(() => sb.from('documentos_expediente')
        .select('cliente_rfc').in('cliente_rfc', rfcs)
        .gte('fecha', desde).lte('fecha', hasta).order('id')), { rows: [] }),
      seccion('Alertas', async () => {
        try {
          // Sin las programadas a futuro (fecha_alerta > hoy): aún no aplican.
          return await leerTodo(() => sb.from('alertas_laborales').select('cliente_rfc, urgencia')
            .in('cliente_rfc', rfcs).lte('fecha_alerta', hoy).or('resuelta.is.null,resuelta.eq.false').order('id'));
        } catch {
          return await leerTodo(() => sb.from('alertas_laborales').select('cliente_rfc, urgencia')
            .in('cliente_rfc', rfcs).lte('fecha_alerta', hoy).eq('leida', false).order('id'));
        }
      }, { rows: [] }),
      seccion('Actas de inasistencia', () => leerTodo(() => sb.from('actas_inasistencia')
        .select('cliente_rfc').in('cliente_rfc', rfcs).eq('estado', 'provisional').order('id')), { rows: [] }),
      seccion('Firmas electrónicas', () => leerTodo(() => sb.from('firmas_electronicas')
        .select('cliente_rfc, estado, allsign_estado').in('cliente_rfc', rfcs).order('id')), { rows: [] }),
    ]);

    const contar = (filtro) => async () => {
      const { count, error } = await filtro(sb.from('asistencias').select('*', { count: 'exact', head: true }));
      if (error) throw error;
      return count || 0;
    };
    const ES = R.ESTATUS_JS;
    const tareasSuc = [];
    for (const rfc of rfcs) for (const st of ES) {
      tareasSuc.push(contar(q => q.eq('cliente_rfc', rfc).eq('status', st).gte('fecha', mesAct.desde).lte('fecha', mesAct.hasta)));
    }
    const tareasMes = [];
    for (const m of meses) for (const st of ES) {
      tareasMes.push(contar(q => q.in('cliente_rfc', rfcs).eq('status', st).gte('fecha', m.desde).lte('fecha', m.hasta)));
    }
    const conteos = await seccion('Asistencias', async () => {
      const todos = await enParalelo([...tareasSuc, ...tareasMes], 12);
      return { suc: todos.slice(0, tareasSuc.length), mes: todos.slice(tareasSuc.length) };
    }, null);
    const asistDe = (arr, k) => Object.fromEntries(ES.map((st, j) => [st, arr[k * ES.length + j]]));

    const armado = R.armarDesdeFilas({
      trabajadores: trab.rows, contratos: contratos.rows, docs: docs.rows,
      alertas: alertas.rows, actas: actas.rows, firmas: firmas.rows,
      asistSuc: conteos ? new Map(rfcs.map((r, k) => [r, asistDe(conteos.suc, k)])) : null,
      asistMes: conteos ? meses.map((_, k) => asistDe(conteos.mes, k)) : null,
    }, cartera, meses);
    return ok({ ...base, fuente: 'js', ...armado, avisos });
  } catch (e) {
    console.error('despacho-resumen:', e?.message || e);
    return err(500, errorInterno('despacho-resumen', e).mensaje);
  }
};
