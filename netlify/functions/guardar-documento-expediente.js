// netlify/functions/guardar-documento-expediente.js
//
// Guarda un registro en documentos_expediente usando la service_role,
// evitando el bloqueo de RLS cuando quien escribe es un usuario despacho
// (que tiene un RFC distinto al cliente_rfc del documento).
//
// Requiere sesión válida de Supabase (cliente normal O despacho autorizado).
// Para despachos, verifica que el cliente_rfc esté en su despacho_clientes.
//
// POST { cliente_rfc, tipo, nombre, generador, metadata?, fecha?, trabajador_id? }
// Authorization: Bearer <access_token>
//
// Variables de entorno: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { handleCors, clientIp, errorInterno } = require('./_security');
const { checkRateLimit, rateLimitResponse } = require('./_rate-limiter');
const { createClient } = require('@supabase/supabase-js');
const { puedeAccederRFC } = require('./_admin-auth');

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = corsResult._corsHeaders;
  if (event.httpMethod !== 'POST')    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Método no permitido' }) };
  const rl = await checkRateLimit(clientIp(event), 'guardar-documento', 30, 60);
  if (rl.limited) return rateLimitResponse(headers, rl.resetAt);
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Faltan variables de entorno.' }) };
  }

  const token = (event.headers?.authorization || event.headers?.Authorization || '').replace(/^Bearer\s+/i,'').trim();
  if (!token) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Token de sesión requerido.' }) };

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  // Verificar identidad del llamante
  const { data: uData, error: uErr } = await sb.auth.getUser(token);
  if (uErr || !uData?.user) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Sesión no válida.' }) };
  const user = uData.user;

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: 'JSON inválido' }) }; }

  const { cliente_rfc, tipo, generador, metadata, fecha, trabajador_id } = body;
  // documentos_identidad usa nombre_archivo; antes solo se aceptaba `nombre` y
  // esa llamada siempre respondía 400 (la página caía al INSERT directo).
  const nombre = body.nombre || body.nombre_archivo;
  if (!cliente_rfc || !tipo || !nombre) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Faltan campos: cliente_rfc, tipo y nombre son obligatorios.' }) };
  }

  const rfcU = String(cliente_rfc).toUpperCase().trim();
  if (!await puedeAccederRFC(sb, user, rfcU)) {
    return { statusCode: 403, headers, body: JSON.stringify({ error: 'No autorizado para guardar documentos de este cliente.' }) };
  }

  // tabla puede ser 'documentos_expediente' (default) o 'documentos_identidad'
  const tabla = body.tabla === 'documentos_identidad' ? 'documentos_identidad' : 'documentos_expediente';

  // El trabajador tiene que ser de ese cliente, y el archivo estar en su carpeta.
  // Si no, un documento podía quedar colgado del expediente de otro trabajador.
  if (tabla === 'documentos_identidad' && (!trabajador_id || !body.storage_path)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Faltan campos: trabajador_id y storage_path son obligatorios.' }) };
  }
  if (trabajador_id) {
    if (typeof trabajador_id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(trabajador_id)) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'trabajador_id no válido.' }) };
    }
    const { data: trab, error: tErr } = await sb.from('trabajadores').select('id, cliente_rfc').eq('id', trabajador_id).maybeSingle();
    if (tErr) {
      return { statusCode: 500, headers, body: JSON.stringify({ error: errorInterno('guardar-documento-expediente', tErr, 'No se pudo verificar al trabajador.').mensaje }) };
    }
    if (!trab || String(trab.cliente_rfc || '').toUpperCase().trim() !== rfcU) {
      return { statusCode: 403, headers, body: JSON.stringify({ error: 'El trabajador no pertenece a este cliente.' }) };
    }
  }
  if (tabla === 'documentos_identidad') {
    const prefijo = rfcU + '/' + trabajador_id + '/';
    const ruta = String(body.storage_path);
    if (!ruta.startsWith(prefijo) || ruta.split('/').some(p => p === '..' || p === '.' || p === '')) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'La ruta del archivo no corresponde a este trabajador.' }) };
    }
  }

  let registro;
  if (tabla === 'documentos_identidad') {
    // Esquema de documentos_identidad (constancias y firmas del expediente)
    registro = {
      trabajador_id: body.trabajador_id,
      cliente_rfc:   rfcU,
      tipo,
      nombre_archivo: nombre,
      storage_path:  body.storage_path || null,
    };
  } else {
    registro = {
      cliente_rfc:    rfcU,
      tipo,
      nombre,
      generador:      generador       || null,
      metadata:       metadata        || null,
      fecha:          fecha           || new Date().toISOString().split('T')[0],
      generado_en:    new Date().toISOString(),
      contenido_html: body.contenido_html || null,
    };
    if (trabajador_id) registro.trabajador_id = trabajador_id;
  }


  const { error: insErr } = await sb.from(tabla).insert(registro);
  if (insErr) {
    console.error('guardar-documento-expediente:', insErr.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: errorInterno('guardar-documento-expediente', insErr, 'No se pudo guardar el documento.').mensaje }) };
  }

  return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
};
