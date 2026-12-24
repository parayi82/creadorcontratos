// netlify/functions/modulos-cliente.js
//
// Módulos del portal encendidos/apagados por cliente (o por sucursal).
//
//   GET  ?rfc=<clave>                      → { modulos: { clave: bool } }
//        Cualquier sesión que pueda ver ese RFC (el cliente, su despacho o
//        matriz, o el admin). La usa portal-cliente para armar el menú.
//
//   POST { accion:'leer', rfcs:[...] }     → { catalogo, secciones, paquetes, porRfc: { rfc: {clave: bool} } }   (solo admin)
//   POST { accion:'guardar', rfcs:[...], cambios:{ clave: bool } }                          (solo admin)
//        Aplica los mismos cambios a todas las claves de rfcs (p. ej. todas
//        las sucursales de una matriz). Las claves que no vienen en
//        `cambios` no se tocan.
//
// Catálogo y valores por omisión: _modulos.js. Tabla: cliente_modulos
// (migración 20261209000000_cliente_modulos.sql). Si la migración aún no se
// aplica, el GET regresa los valores por omisión para no romper el portal.

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno, maskRfc, logSecurityEvent } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { verificarSesion, verificarAdmin, puedeAccederRFC } = require('./_admin-auth');
const { leerTodo } = require('./_paginar');
const { MODULOS, SECCIONES, PAQUETES, modulosEfectivos, validarCambios } = require('./_modulos');

const MAX_RFCS = 200;
const RFC_VALIDO = /^[A-ZÑ&0-9-]{10,20}$/;
const tablaFaltante = e => /42P01|PGRST205|cliente_modulos/i.test(`${e?.code || ''} ${e?.message || ''}`);

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = { ...corsResult._corsHeaders, 'Content-Type': 'application/json' };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });

  const rl = await checkRateLimit(clientIp(event), 'modulos-cliente', 120, 60);
  if (rl.limited) return responder(429, { error: 'Demasiadas solicitudes. Intente en un minuto.' });

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  try {
    // ── Portal: módulos de un RFC ─────────────────────────────────────────────
    if (event.httpMethod === 'GET') {
      const user = await verificarSesion(event, sb);
      if (!user) return responder(401, { error: 'Sesión no válida.' });
      const rfc = String((event.queryStringParameters || {}).rfc || '').toUpperCase().trim();
      if (!RFC_VALIDO.test(rfc)) return responder(400, { error: 'RFC inválido.' });
      if (!await puedeAccederRFC(sb, user, rfc)) return responder(403, { error: 'Sin acceso a ese RFC.' });

      const { data, error } = await sb.from('cliente_modulos').select('modulo, habilitado').eq('cliente_rfc', rfc);
      if (error) {
        if (tablaFaltante(error)) return responder(200, { modulos: modulosEfectivos([]), fuente: 'default' });
        throw error;
      }
      return responder(200, { modulos: modulosEfectivos(data) });
    }

    // ── Admin: leer y guardar ────────────────────────────────────────────────
    const admin = await verificarAdmin(event, sb);
    if (!admin) return responder(403, { error: 'Solo el administrador puede cambiar módulos.' });

    const { data: body, error: parseError } = safeJson(event);
    if (parseError || !body) return responder(400, { error: 'JSON inválido.' });

    const rfcs = [...new Set((Array.isArray(body.rfcs) ? body.rfcs : []).map(r => String(r || '').toUpperCase().trim()))];
    if (!rfcs.length) return responder(400, { error: 'Indique al menos un RFC.' });
    if (rfcs.length > MAX_RFCS) return responder(400, { error: `Máximo ${MAX_RFCS} RFC por operación.` });
    const malo = rfcs.find(r => !RFC_VALIDO.test(r));
    if (malo) return responder(400, { error: 'RFC inválido: ' + malo });

    if (body.accion === 'leer') {
      let filas = [];
      try {
        filas = await leerTodo(() => sb.from('cliente_modulos').select('cliente_rfc, modulo, habilitado')
          .in('cliente_rfc', rfcs).order('cliente_rfc').order('modulo'));
      } catch (e) {
        if (!tablaFaltante(e)) throw e;
        return responder(200, { catalogo: MODULOS, secciones: SECCIONES, paquetes: PAQUETES, porRfc: Object.fromEntries(rfcs.map(r => [r, modulosEfectivos([])])), falta_migracion: true });
      }
      const porRfc = {};
      for (const r of rfcs) porRfc[r] = modulosEfectivos(filas.filter(f => f.cliente_rfc === r));
      return responder(200, { catalogo: MODULOS, secciones: SECCIONES, paquetes: PAQUETES, porRfc });
    }

    if (body.accion === 'guardar') {
      let cambios;
      try { cambios = validarCambios(body.cambios); }
      catch (e) { return responder(400, { error: e.message }); }

      const ahora = new Date().toISOString();
      const renglones = [];
      for (const r of rfcs) {
        for (const [modulo, habilitado] of Object.entries(cambios)) {
          renglones.push({ cliente_rfc: r, modulo, habilitado, actualizado_por: admin.id, actualizado_en: ahora });
        }
      }
      for (let i = 0; i < renglones.length; i += 500) {
        const { error } = await sb.from('cliente_modulos').upsert(renglones.slice(i, i + 500), { onConflict: 'cliente_rfc,modulo' });
        if (error) {
          if (tablaFaltante(error)) return responder(503, { error: 'Falta aplicar la migración 20261209000000_cliente_modulos.sql en Supabase.' });
          throw error;
        }
      }
      // Rastro en logs (sin RFC completos); en la tabla quedan actualizado_por/actualizado_en
      logSecurityEvent('modulos_cambiados', { admin: admin.id, rfcs: rfcs.length, ejemplo: maskRfc(rfcs[0]), cambios });
      return responder(200, { ok: true, rfcs: rfcs.length, cambios });
    }

    return responder(400, { error: 'Acción inválida.' });
  } catch (e) {
    return responder(500, { error: errorInterno('modulos-cliente', e).mensaje });
  }
};
