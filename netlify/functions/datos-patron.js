// netlify/functions/datos-patron.js — datos del patrón de una empresa o sucursal.
//
//   GET  ?rfc=<clave>
//        Cualquier sesión que pueda operar ese RFC (el cliente, su despacho o
//        matriz, o un admin). Devuelve lo guardado y, para lo que falte, lo que
//        ya existe en otros lados (registro STPS del checador, cartera de la
//        matriz, cuenta del cliente).
//        → { datos, origen: {campo: 'guardado'|'checador'|'cartera'|'cuenta'|'clave'},
//            guardado, version, actualizado_en, faltan_recibo: [...] }
//
//   POST { accion:'guardar', rfc, datos }   mismo permiso que el GET
//   POST { accion:'historial', rfc }        últimas 50 versiones
//
// Tabla cliente_datos_patron (migración 20261218110000_datos_patron.sql):
// RLS sin políticas, solo esta función la lee y escribe con service_role.
// Catálogo y validación en assets/js/datos-patron.js.

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno, maskRfc, logSecurityEvent } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { verificarSesion, puedeAccederRFC } = require('./_admin-auth');
const DP = require('../../assets/js/datos-patron');

const RFC_VALIDO = /^[A-ZÑ&0-9-]{10,20}$/;
const FALTA_MIGRACION = 'Falta aplicar la migración 20261218110000_datos_patron.sql en Supabase.';
const tablaFaltante = e => /42P01|PGRST205|cliente_datos_patron/i.test(`${(e && e.code) || ''} ${(e && e.message) || ''}`);
const baseDe = clave => clave.replace(/-S\d{2,3}$/, '');

// Lecturas de respaldo: cada una puede fallar (tabla o columna que no existe)
// sin romper la respuesta.
async function intentar(fn) {
  try { const r = await fn(); return (r && !r.error) ? r.data : null; } catch (_) { return null; }
}

async function respaldos(sb, user, clave) {
  const base = baseDe(clave);
  const [checador, cartera, cliente, billing] = await Promise.all([
    intentar(() => sb.from('checador_config').select('cliente_rfc, razon_social, registro_patronal').in('cliente_rfc', [...new Set([clave, base])])),
    intentar(() => sb.from('despacho_clientes').select('empresa, rfc_fiscal, registro_patronal, ciudad, estado').eq('cliente_rfc', clave).eq('activo', true).limit(1)),
    intentar(() => sb.from('clientes').select('empresa').eq('rfc', clave).maybeSingle()),
    intentar(() => sb.from('clientes_billing').select('auth_user_id').eq('rfc', clave).maybeSingle()),
  ]);

  const lista = [];
  const filasCh = checador || [];
  const ch = filasCh.find(f => f.cliente_rfc === clave) || filasCh[0];
  if (ch) lista.push({ origen: 'checador', datos: { razon_social: ch.razon_social, registro_patronal: ch.registro_patronal } });
  const ca = (cartera || [])[0];
  if (ca) lista.push({ origen: 'cartera', datos: { razon_social: ca.empresa, rfc: ca.rfc_fiscal, registro_patronal: ca.registro_patronal, municipio: ca.ciudad, estado: ca.estado } });

  // Cuenta del cliente: la propia si quien llama es el cliente; si no, la del
  // dueño del RFC (clientes_billing).
  let metaCuenta = null;
  const metaPropia = (user && user.user_metadata) || {};
  if (String(metaPropia.rfc || '').toUpperCase() === clave) metaCuenta = metaPropia;
  else if (billing && billing.auth_user_id) {
    const u = await intentar(() => sb.auth.admin.getUserById(billing.auth_user_id));
    if (u && u.user && String((u.user.user_metadata || {}).rfc || '').toUpperCase() === clave) metaCuenta = u.user.user_metadata;
  }
  if (metaCuenta) {
    lista.push({ origen: 'cuenta', datos: {
      razon_social: metaCuenta.empresa,
      telefono: metaCuenta.tel,
      email: metaCuenta.email_contacto,
    } });
  }
  if (cliente && cliente.empresa) lista.push({ origen: 'cuenta', datos: { razon_social: cliente.empresa } });
  if (DP.RFC_PM_PF.test(base)) lista.push({ origen: 'clave', datos: { rfc: base } });
  return lista;
}

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = { ...corsResult._corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });

  const ip = clientIp(event);
  const rl = await checkRateLimit(ip, 'datos-patron', 120, 60);
  if (rl.limited) return responder(429, { error: 'Demasiadas solicitudes. Intente en un minuto.' });

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  try {
    const user = await verificarSesion(event, sb);
    if (!user) return responder(401, { error: 'Sesión no válida. Vuelva a iniciar sesión.' });

    let body = {};
    if (event.httpMethod === 'POST') {
      const { data, error: parseError } = safeJson(event);
      if (parseError || !data || typeof data !== 'object') return responder(400, { error: 'Cuerpo inválido.' });
      body = data;
    }
    const q = event.queryStringParameters || {};
    const rfc = String((event.httpMethod === 'GET' ? q.rfc : body.rfc) || '').toUpperCase().trim();
    if (!RFC_VALIDO.test(rfc)) return responder(400, { error: 'RFC inválido.' });
    if (!await puedeAccederRFC(sb, user, rfc)) {
      logSecurityEvent('datos_patron_sin_acceso', { usuario: user.id, rfc: maskRfc(rfc), ip });
      return responder(403, { error: 'Sin acceso a ese RFC.' });
    }

    if (event.httpMethod === 'GET') {
      const { data: fila, error } = await sb.from('cliente_datos_patron')
        .select('datos, version, actualizado_en').eq('cliente_rfc', rfc).maybeSingle();
      const faltaMigracion = !!(error && tablaFaltante(error));
      if (error && !faltaMigracion) throw error;
      const r = DP.combinar(fila ? fila.datos : null, await respaldos(sb, user, rfc));
      return responder(200, {
        datos: r.datos, origen: r.origen,
        guardado: !!fila, version: fila ? fila.version : null, actualizado_en: fila ? fila.actualizado_en : null,
        faltan_recibo: DP.faltantes(r.datos),
        ...(faltaMigracion ? { falta_migracion: true } : {}),
      });
    }

    // Escrituras: además del límite por IP, 20 cada 10 minutos por usuario
    const rlu = await checkRateLimit('u:' + user.id, 'datos-patron-escritura', 20, 600);
    if (rlu.limited) return responder(429, { error: 'Demasiados cambios seguidos. Intente en unos minutos.' });

    if (body.accion === 'guardar') {
      const { datos, errores } = DP.validar(body.datos);
      if (errores.length) return responder(400, { error: errores.join(' '), errores });
      if (!datos.razon_social) return responder(400, { error: 'La razón social es obligatoria.' });
      const { data: res, error } = await sb.from('cliente_datos_patron')
        .upsert({ cliente_rfc: rfc, datos, actualizado_por: user.id }, { onConflict: 'cliente_rfc' })
        .select('version, actualizado_en').single();
      if (error) {
        if (tablaFaltante(error)) return responder(503, { error: FALTA_MIGRACION });
        throw error;
      }
      // El registro de jornada STPS lee razón social y registro patronal de
      // checador_config: se mantienen iguales. Si falla (sin esa migración), no importa.
      if (datos.razon_social || datos.registro_patronal) {
        await intentar(() => sb.from('checador_config').upsert({
          cliente_rfc: rfc,
          ...(datos.razon_social ? { razon_social: datos.razon_social } : {}),
          ...(datos.registro_patronal ? { registro_patronal: datos.registro_patronal } : {}),
          actualizado_por_uid: user.id,
          actualizado_ts: new Date().toISOString(),
        }, { onConflict: 'cliente_rfc' }));
      }
      logSecurityEvent('datos_patron_guardado', { usuario: user.id, rfc: maskRfc(rfc), campos: Object.keys(datos).length, version: res.version });
      return responder(200, { ok: true, datos, version: res.version, actualizado_en: res.actualizado_en, faltan_recibo: DP.faltantes(datos) });
    }

    if (body.accion === 'historial') {
      const { data, error } = await sb.from('cliente_datos_patron_bitacora')
        .select('version, operacion, datos, hecho_por, hecho_en').eq('cliente_rfc', rfc)
        .order('hecho_en', { ascending: false }).limit(50);
      if (error) {
        if (tablaFaltante(error)) return responder(200, { historial: [], falta_migracion: true });
        throw error;
      }
      return responder(200, { historial: (data || []).map(h => ({ ...h, hecho_por_mi: h.hecho_por === user.id, hecho_por: undefined })) });
    }

    return responder(400, { error: 'Acción no reconocida.' });
  } catch (e) {
    return responder(500, { error: errorInterno('datos-patron', e, 'No se pudieron procesar los datos del patrón.').mensaje });
  }
};
