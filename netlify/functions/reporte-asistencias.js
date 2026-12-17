// netlify/functions/reporte-asistencias.js
//
// Genera un reporte COMPLETO de asistencias para el cliente autenticado.
// Garantiza cobertura día a día: si falta un registro lo rellena como 'sin_registro'.
// Soporta clientes directos y despachos (acceso a su cartera).
//
// POST { desde, hasta, trabajador_id? }         → cliente normal
// POST { desde, hasta, cliente_rfc, trabajador_id? } → despacho
//
// Plantillas grandes: { offset_trabajadores, limite_trabajadores } procesa un
// bloque de los trabajadores activos (ordenados por nombre). La respuesta trae
// total_trabajadores y siguiente_offset (null en el último bloque). Sin estos
// parámetros procesa a todos, como antes. Todas las lecturas se paginan: PostgREST
// regresa máximo 1,000 renglones y antes el reporte se cortaba y rellenaba los
// días no leídos como 'sin_registro' (faltas falsas).
//
// Respuesta:
// {
//   trabajadores: [{ id, nombre, puesto, hora_entrada_habitual, hora_salida_habitual }]
//   dias: ['YYYY-MM-DD', ...]
//   dias_laborales: ['YYYY-MM-DD', ...]   ← lunes a viernes, vista general de la empresa
//                                            (el % de asistencia por trabajador usa
//                                            dias_laborales_propios, que sí respeta el
//                                            dias_descanso individual de cada uno y los
//                                            días de descanso obligatorio — Art. 74 LFT)
//   registros: { [trabajador_id]: { [fecha]: { status, hora_entrada, hora_salida, notas, fuente, registrado_ts, entrada_ts, salida_ts, geo_lat, geo_lng } } }
//   marcaciones: { [trabajador_id]: { [fecha]: [ { id, tipo, hora_dispositivo, ts_servidor, fuente, anula_id, motivo, foto_path, foto_sha256, foto_estado } ] } }
//   consentimientos: { [trabajador_id]: [ { id, finalidad, acepta, version, con_nip, ts_servidor } ] }   ({} si la tabla no existe)
//     (registro inmutable de checadas, incluye pausas y contra-asientos; {} si la tabla no existe)
//   resumen: [{ trabajador_id, nombre, presentes, retrasos, faltas_injustificadas, ... descansos, pct_asistencia }]
//   meta_nom: { generado_en, periodo_desde, periodo_hasta, articulo_804_lft, ... }
// }
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { handleCors, clientIp, errorInterno } = require('./_security');
const { checkRateLimit, rateLimitResponse } = require('./_rate-limiter');
const { createClient } = require('@supabase/supabase-js');
const { leerTodo, porLotes } = require('./_paginar');

// Columna que todavía no existe (migración pendiente)
const esColumnaFaltante = e => /42703|PGRST204|does not exist|column/i.test(`${e?.code || ''} ${e?.message || ''}`);

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = corsResult._corsHeaders;

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Método no permitido' }) };
  }

  const rl = await checkRateLimit(clientIp(event), 'reporte-asistencias', 30, 60);
  if (rl.limited) return rateLimitResponse(headers, rl.resetAt);

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Variables de entorno faltantes.' }) };
  }

  const token = (event.headers?.authorization || event.headers?.Authorization || '')
    .replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: 'Token de sesión requerido.' }) };
  }

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const { data: uData, error: uErr } = await sb.auth.getUser(token);
  if (uErr || !uData?.user) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: 'Sesión no válida.' }) };
  }

  const user = uData.user;
  const meta = user.user_metadata || {};
  const esDespacho = meta.tipo === 'despacho';

  const ok  = (obj)       => ({ statusCode: 200, headers, body: JSON.stringify(obj) });
  const err = (code, msg) => ({ statusCode: code, headers, body: JSON.stringify({ error: msg }) });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return err(400, 'JSON inválido.'); }

  const { desde, hasta, trabajador_id, cliente_rfc: rfcBody } = body;
  const offsetTrab = Math.max(0, parseInt(body.offset_trabajadores, 10) || 0);
  const limiteTrab = parseInt(body.limite_trabajadores, 10) > 0 ? Math.min(parseInt(body.limite_trabajadores, 10), 500) : null;

  if (!desde || !hasta) return err(400, 'Faltan parámetros: desde, hasta.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
    return err(400, 'Formato de fecha inválido (YYYY-MM-DD).');
  }
  if (hasta < desde) return err(400, '"hasta" debe ser igual o posterior a "desde".');

  const diasRango = (new Date(hasta + 'T12:00:00Z') - new Date(desde + 'T12:00:00Z')) / 86400000;
  if (diasRango > 366) return err(400, 'El rango máximo es 1 año (366 días).');

  // ── Determinar RFC del cliente ──────────────────────────────────────────────
  let clienteRFC;
  try {
    if (esDespacho) {
      if (!rfcBody) return err(400, 'Falta cliente_rfc para operaciones de despacho.');
      clienteRFC = String(rfcBody).toUpperCase().trim();

      const { data: desp } = await sb.from('despachos').select('id').eq('auth_user_id', user.id).eq('activo', true).maybeSingle();
      if (!desp) return err(403, 'No se encontró perfil de despacho activo.');

      const { count } = await sb.from('despacho_clientes')
        .select('*', { count: 'exact', head: true })
        .eq('despacho_id', desp.id).eq('cliente_rfc', clienteRFC).eq('activo', true);
      if (!count) return err(403, 'El cliente no pertenece a su cartera.');
    } else {
      clienteRFC = String(meta.rfc || '').toUpperCase().trim();
      if (!clienteRFC) return err(401, 'Sin RFC en sesión.');
    }
  } catch (e) {
    return err(500, errorInterno('reporte-asistencias', e, 'Error verificando acceso.').mensaje);
  }

  try {
    // ── 1. Trabajadores activos (paginado) ─────────────────────────────────────
    // incluir_bajas: el registro electrónico de jornada se conserva hasta un
    // año después de terminada la relación, así que la exportación STPS
    // incluye a quienes causaron baja dentro del periodo.
    const incluirBajas = body.incluir_bajas === true;
    const TRAB_BASE = 'id,nombre,puesto,fecha_ingreso,hora_entrada_habitual,hora_salida_habitual,nss,dias_descanso';
    // CURP, modalidad y exención: migración 20261217000000; turno 2: sql-turno-mixto.sql
    const TRAB_STPS = ',curp,modalidad,registro_exento,fecha_baja';
    const TRAB_T2 = ',hora_entrada_habitual_2,hora_salida_habitual_2';
    const qTrab = cols => leerTodo(() => {
      let q = sb.from('trabajadores')
        .select(cols)
        .eq('cliente_rfc', clienteRFC);
      q = incluirBajas ? q.or('activo.eq.true,fecha_baja.gte.' + desde) : q.eq('activo', true);
      q = q.order('nombre').order('id');
      if (trabajador_id) q = q.eq('id', trabajador_id);
      return q;
    });
    let todosTrab = null;
    for (const cols of [TRAB_BASE + TRAB_STPS + TRAB_T2, TRAB_BASE + TRAB_STPS, TRAB_BASE + TRAB_T2, TRAB_BASE]) {
      try { todosTrab = await qTrab(cols); break; }
      catch (tErr) { if (!esColumnaFaltante(tErr)) throw tErr; }
    }
    const totalTrabajadores = todosTrab.length;
    const trabajadores = limiteTrab ? todosTrab.slice(offsetTrab, offsetTrab + limiteTrab) : todosTrab;
    const siguienteOffset = limiteTrab && offsetTrab + limiteTrab < totalTrabajadores ? offsetTrab + limiteTrab : null;

    if (!trabajadores.length) {
      return ok({ trabajadores: [], dias: [], dias_laborales: [], registros: {}, marcaciones: {}, consentimientos: {}, resumen: [], meta_nom: {},
        total_trabajadores: totalTrabajadores, siguiente_offset: null });
    }

    // ── 2. Registros de asistencia en el rango (paginado, por lotes de ids) ────
    const trabIds = trabajadores.map(t => t.id);
    const COLS_BASE = 'trabajador_id,fecha,status,hora_entrada,hora_salida,notas,fuente,registrado_ts,geo_lat,geo_lng';
    const qAsis = cols => porLotes(trabIds, lote => leerTodo(() => sb.from('asistencias')
      .select(cols)
      .eq('cliente_rfc', clienteRFC)
      .gte('fecha', desde).lte('fecha', hasta)
      .in('trabajador_id', lote)
      .order('trabajador_id').order('fecha')));
    // Sellos por marcación (20261101000000), horas extra (20260804000700) y
    // segundo turno (sql-turno-mixto.sql): se piden si existen.
    let asistencias = null;
    for (const cols of [
      COLS_BASE + ',entrada_ts,salida_ts,horas_extra_dobles,horas_extra_triples,hora_entrada_2,hora_salida_2',
      COLS_BASE + ',entrada_ts,salida_ts,horas_extra_dobles,horas_extra_triples',
      COLS_BASE + ',entrada_ts,salida_ts',
      COLS_BASE,
    ]) {
      try { asistencias = await qAsis(cols); break; }
      catch (aErr) { if (!esColumnaFaltante(aErr)) throw aErr; }
    }

    // ── 2b. Marcaciones inmutables (entrada, pausas, salida, correcciones) ────
    // Tabla de la migración 20261102000000; si aún no existe se omite.
    const marcaciones = {};
    {
      const MARC_BASE = 'id,trabajador_id,fecha,tipo,hora_dispositivo,ts_servidor,fuente,anula_id,motivo';
      const qMarc = async cols => {
        try {
          const data = await porLotes(trabIds, lote => leerTodo(() => sb.from('marcaciones')
            .select(cols)
            .eq('cliente_rfc', clienteRFC)
            .gte('fecha', desde).lte('fecha', hasta)
            .in('trabajador_id', lote)
            .order('ts_servidor').order('id')));
          // Orden cronológico global (los lotes llegan por separado)
          data.sort((a, b) => String(a.ts_servidor).localeCompare(String(b.ts_servidor)) || (a.id - b.id));
          return { data, error: null };
        } catch (error) { return { data: null, error }; }
      };
      // Columnas de foto: migración 20261103000000 (si no existe, sin ellas)
      // sin_conexion: registro alternativo (migración 20261217000000)
      let { data: marcs, error: mErr } = await qMarc(MARC_BASE + ',foto_path,foto_sha256,foto_estado,sin_conexion');
      if (mErr && /sin_conexion|42703/i.test(`${mErr.message} ${mErr.code}`)) {
        ({ data: marcs, error: mErr } = await qMarc(MARC_BASE + ',foto_path,foto_sha256,foto_estado'));
      }
      if (mErr && /foto_|42703/i.test(`${mErr.message} ${mErr.code}`)) {
        ({ data: marcs, error: mErr } = await qMarc(MARC_BASE));
      }
      if (mErr) {
        if (!/marcaciones|42P01|PGRST205/i.test(`${mErr.message} ${mErr.code}`)) throw mErr;
      } else {
        for (const m of (marcs || [])) {
          const { trabajador_id, ...resto } = m;
          ((marcaciones[trabajador_id] ||= {})[m.fecha] ||= []).push(resto);
        }
      }
    }

    // ── 2c. Consentimientos del trabajador (foto al checar) ──────────────────
    const consentimientos = {};
    {
      let cons = null, cErr = null;
      try {
        cons = await porLotes(trabIds, lote => leerTodo(() => sb.from('consentimientos_trabajador')
          .select('id,trabajador_id,finalidad,acepta,version,con_nip,ts_servidor')
          .eq('cliente_rfc', clienteRFC)
          .in('trabajador_id', lote)
          .order('id')));
        cons.sort((a, b) => a.id - b.id);
      } catch (e) { cErr = e; }
      if (cErr) {
        if (!/consentimientos|42P01|PGRST205/i.test(`${cErr.message} ${cErr.code}`)) throw cErr;
      } else {
        for (const c of (cons || [])) {
          const { trabajador_id, ...resto } = c;
          (consentimientos[trabajador_id] ||= []).push(resto);
        }
      }
    }

    // ── 3. Mapa de registros: trabId → fecha → datos ─────────────────────────
    const regMap = {};
    for (const t of trabajadores) regMap[t.id] = {};
    for (const a of (asistencias || [])) {
      if (regMap[a.trabajador_id]) {
        regMap[a.trabajador_id][a.fecha] = {
          status:        a.status,
          hora_entrada:  a.hora_entrada,
          hora_salida:   a.hora_salida,
          notas:         a.notas,
          fuente:        a.fuente,
          // Sello de tiempo del servidor (no depende del reloj del dispositivo) y
          // geolocalización capturados por el checador digital — evidencia de mayor
          // fuerza probatoria que hora_entrada/hora_salida ante la STPS o un tribunal.
          registrado_ts: a.registrado_ts,
          // Sello de servidor por marcación (trigger trg_sellar_marcaciones):
          // cuándo recibió Postgres la entrada y la salida, sin importar el
          // reloj de la tablet/reloj checador.
          entrada_ts:    a.entrada_ts ?? null,
          salida_ts:     a.salida_ts ?? null,
          geo_lat:       a.geo_lat,
          geo_lng:       a.geo_lng,
          horas_extra_dobles:  a.horas_extra_dobles ?? 0,
          horas_extra_triples: a.horas_extra_triples ?? 0,
          hora_entrada_2: a.hora_entrada_2 ?? null,
          hora_salida_2:  a.hora_salida_2 ?? null,
        };
      }
    }

    // ── 4. Generar lista de días en el rango ──────────────────────────────────
    const dias = [];
    const cur = new Date(desde + 'T12:00:00Z');
    const fin = new Date(hasta + 'T12:00:00Z');
    while (cur <= fin) {
      dias.push(cur.toISOString().split('T')[0]);
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    const diasLaborales = dias.filter(d => {
      const dow = new Date(d + 'T12:00:00Z').getUTCDay();
      return dow >= 1 && dow <= 5; // lunes-viernes — vista general de la empresa
    });

    // Días de la semana en que descansa cada trabajador (0=domingo..6=sábado).
    // Si no tiene dias_descanso configurado, usa el default sábado/domingo
    // (mismo comportamiento que antes de existir esta columna).
    const esDiaDescanso = (t, dow) =>
      t.dias_descanso?.length ? t.dias_descanso.includes(dow) : (dow === 0 || dow === 6);

    // ── 5. Completar registros — llenar gaps con 'sin_registro' ──────────────
    const registros = {};
    for (const t of trabajadores) {
      registros[t.id] = {};
      for (const dia of dias) {
        registros[t.id][dia] = regMap[t.id][dia] || { status: 'sin_registro' };
      }
    }

    // ── 6. Resumen por trabajador ─────────────────────────────────────────────
    const resumen = trabajadores.map(t => {
      const regs = Object.values(registros[t.id]);
      const cnt = (st) => regs.filter(r => r.status === st).length;
      const presentes        = cnt('presente');
      const retrasos         = cnt('retraso');
      const faltasInj        = cnt('falta_injustificada');
      const faltasJus        = cnt('falta_justificada');
      const vacaciones       = cnt('vacaciones');
      const permisos         = cnt('permiso');
      const incapacidades    = cnt('incapacidad');
      const festivos         = cnt('festivo');
      const sinRegistro      = cnt('sin_registro');
      const descansos        = cnt('descanso');

      // Días laborales PROPIOS del trabajador: todo el rango desde su ingreso,
      // excluyendo sus días de descanso configurados (no necesariamente
      // sábado/domingo — un trabajador con descanso entre semana no debe
      // contar esos días como jornada esperada).
      const ingreso = t.fecha_ingreso && t.fecha_ingreso > desde ? t.fecha_ingreso : desde;
      const diasLabTrab = dias.filter(d => {
        if (d < ingreso) return false;
        if (esDiaFeriado(d)) return false; // día de descanso obligatorio — Art. 74 LFT
        const dow = new Date(d + 'T12:00:00Z').getUTCDay();
        return !esDiaDescanso(t, dow);
      }).length;

      // % asistencia = (presentes + retrasos) / días laborales propios desde su ingreso
      const pctAsistencia = diasLabTrab > 0
        ? Math.round((presentes + retrasos) / diasLabTrab * 100)
        : null;

      return {
        trabajador_id: t.id,
        nombre:        t.nombre,
        puesto:        t.puesto,
        nss:           t.nss,
        dias_laborales:        diasLaborales.length,
        dias_laborales_propios: diasLabTrab,
        presentes,
        retrasos,
        faltas_injustificadas: faltasInj,
        faltas_justificadas:   faltasJus,
        vacaciones,
        permisos,
        incapacidades,
        festivos,
        sin_registro:  sinRegistro,
        descansos,
        pct_asistencia: pctAsistencia,
      };
    });

    // ── 6b. Datos del patrón para el registro electrónico de jornada ─────────
    //        (razón social y registro patronal se capturan en el panel; tabla
    //        checador_config, migración 20261217000000)
    const patron = { rfc: clienteRFC.replace(/-S\d{2,3}$/, ''), razon_social: null, registro_patronal: null };
    try {
      const { data: cfg, error: cfgErr } = await sb.from('checador_config')
        .select('razon_social,registro_patronal').eq('cliente_rfc', clienteRFC).maybeSingle();
      if (!cfgErr && cfg) { patron.razon_social = cfg.razon_social || null; patron.registro_patronal = cfg.registro_patronal || null; }
    } catch { /* tabla o columnas aún no creadas */ }
    if (!patron.registro_patronal || !patron.razon_social) {
      // Sucursal de una matriz: su registro patronal y razón social viven en la cartera
      try {
        const { data: dc } = await sb.from('despacho_clientes')
          .select('empresa,registro_patronal,rfc_fiscal').eq('cliente_rfc', clienteRFC).eq('activo', true).limit(1);
        const d0 = (dc || [])[0];
        if (d0) {
          patron.registro_patronal ||= d0.registro_patronal || null;
          patron.razon_social ||= d0.empresa || null;
          if (d0.rfc_fiscal) patron.rfc = d0.rfc_fiscal;
        }
      } catch { /* sin cartera */ }
    }

    // ── 7. Metadatos NOM / Art. 804 LFT ──────────────────────────────────────
    const meta_nom = {
      generado_en:           new Date().toISOString(),
      sistema:               'ClickLaboral.mx',
      version_reglamentaria: '2026',
      cliente_rfc:           clienteRFC,
      periodo_desde:         desde,
      periodo_hasta:         hasta,
      dias_calendario:       dias.length,
      dias_laborales:        diasLaborales.length,
      trabajadores_incluidos: trabajadores.length,
      trabajadores_activos:   totalTrabajadores,
      articulo_804_lft:      'Art. 804 LFT — El patrón está obligado a conservar y exhibir en juicio las listas de asistencia, nóminas y recibos de salarios (fracción IV).',
      nom_035_stps:          'NOM-035-STPS-2018 — Factores de riesgo psicosocial en el trabajo — Identificación, análisis y prevención.',
      nom_019_stps:          'NOM-019-STPS-2023 — Comisiones de seguridad e higiene.',
      nota_trazabilidad:     'Este reporte fue generado digitalmente y cada registro de asistencia queda respaldado en la bitácora de la plataforma con sello de tiempo inmutable.',
    };

    return ok({
      trabajadores: trabajadores.map(t => ({
        id:                    t.id,
        nombre:                t.nombre,
        puesto:                t.puesto,
        nss:                   t.nss,
        fecha_ingreso:         t.fecha_ingreso,
        hora_entrada_habitual: t.hora_entrada_habitual,
        hora_salida_habitual:  t.hora_salida_habitual,
        hora_entrada_habitual_2: t.hora_entrada_habitual_2 ?? null,
        hora_salida_habitual_2:  t.hora_salida_habitual_2 ?? null,
        curp:                  t.curp ?? null,
        modalidad:             t.modalidad ?? 'presencial',
        registro_exento:       t.registro_exento ?? false,
        fecha_baja:            t.fecha_baja ?? null,
        dias_descanso:         t.dias_descanso ?? null,
      })),
      patron,
      dias,
      dias_laborales: diasLaborales,
      registros,
      marcaciones,
      consentimientos,
      resumen,
      meta_nom,
      total_trabajadores: totalTrabajadores,
      siguiente_offset:   siguienteOffset,
    });

  } catch (e) {
    if (e?.code === 'DEMASIADOS') {
      return err(413, 'El periodo tiene demasiados registros para un solo reporte. Reduzca el rango de fechas o genérelo por trabajador.');
    }
    console.error('reporte-asistencias:', e?.message || e);
    return err(500, errorInterno('reporte-asistencias', e).mensaje);
  }
};

// ── Días de descanso obligatorio — Art. 74 LFT (fracciones I-VIII) ──────────
// No incluye la fracción IX (jornada electoral): esa fecha la determina el INE
// o el organismo electoral local caso por caso y no sigue una fórmula fija.
// A diferencia de calendarios genéricos tipo banking-holiday, la LFT NO recorre
// estos días al viernes/lunes más cercano cuando caen en fin de semana.
function feriadosObligatoriosMx(year) {
  const pad = n => String(n).padStart(2, '0');
  const fmt = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const nEsimoDiaSemana = (y, mes, diaSemana, n) => {
    const d = new Date(y, mes - 1, 1);
    let cuenta = 0;
    while (d.getMonth() === mes - 1) {
      if (d.getDay() === diaSemana) {
        cuenta++;
        if (cuenta === n) return fmt(d.getFullYear(), d.getMonth() + 1, d.getDate());
      }
      d.setDate(d.getDate() + 1);
    }
    return null;
  };
  const dias = [
    fmt(year, 1, 1),                  // I.   Año nuevo
    nEsimoDiaSemana(year, 2, 1, 1),    // II.  Primer lunes de febrero (Día de la Constitución)
    nEsimoDiaSemana(year, 3, 1, 3),    // III. Tercer lunes de marzo (Natalicio de Benito Juárez)
    fmt(year, 5, 1),                  // IV.  Día del Trabajo
    fmt(year, 9, 16),                 // V.   Día de la Independencia
    nEsimoDiaSemana(year, 11, 1, 3),   // VI.  Tercer lunes de noviembre (Día de la Revolución)
    fmt(year, 12, 25),                // VIII. Navidad
  ];
  // VII. Transmisión del Poder Ejecutivo Federal — 1 de octubre cada 6 años desde 2024
  if (year >= 2024 && (year - 2024) % 6 === 0) dias.push(fmt(year, 10, 1));
  return dias.filter(Boolean);
}

const _feriadosCache = {};
function esDiaFeriado(fechaStr) {
  const year = parseInt(fechaStr.slice(0, 4), 10);
  if (!_feriadosCache[year]) _feriadosCache[year] = feriadosObligatoriosMx(year);
  return _feriadosCache[year].includes(fechaStr);
}
