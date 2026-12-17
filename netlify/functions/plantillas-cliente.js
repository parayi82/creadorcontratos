// netlify/functions/plantillas-cliente.js
//
// Contratos personalizados por cliente: valores predeterminados y cláusulas
// propias (agregar, reemplazar u ocultar). Catálogos y validación en
// assets/js/plantillas-cliente.js; tablas en la migración
// 20261218000000_plantillas_cliente.sql (RLS sin políticas: solo service_role).
//
//   GET  ?rfc=<clave>&documento=<página>
//        Cualquier sesión que pueda ver ese RFC. Une lo del RFC base (sin
//        -Snn) y lo de la clave, de 'contratos' y del documento.
//        → { valores, clausulas, referencia }
//
//   POST (solo admin)
//     { accion:'leer', rfc }                               → todo lo del RFC (incluye inactivas)
//     { accion:'guardar_valores', rfc, documento, valores }
//     { accion:'guardar_clausula', rfc, documento, clausula:{ id?, accion, clausula_base, titulo, texto, orden, activo } }
//     { accion:'historial', rfc, documento? }              → últimas 200 versiones guardadas
//
// Si la migración no se ha aplicado, el GET responde vacío para no romper
// los contratos.

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno, maskRfc, logSecurityEvent } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { verificarSesion, verificarAdmin, puedeAccederRFC } = require('./_admin-auth');
const P = require('../../assets/js/plantillas-cliente');

const RFC_VALIDO = /^[A-ZÑ&0-9-]{10,20}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALTA_MIGRACION = 'Falta aplicar la migración 20261218000000_plantillas_cliente.sql en Supabase.';
const tablaFaltante = e => /42P01|PGRST205|plantillas_cliente/i.test(`${(e && e.code) || ''} ${(e && e.message) || ''}`);
const COLS_CLAUSULA = 'id, cliente_rfc, documento, accion, clausula_base, titulo, texto, orden, activo, version, creado_en, actualizado_en';
const baseDe = clave => clave.replace(/-S\d{2,3}$/, '');

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = { ...corsResult._corsHeaders, 'Content-Type': 'application/json' };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });

  const rl = await checkRateLimit(clientIp(event), 'plantillas-cliente', 120, 60);
  if (rl.limited) return responder(429, { error: 'Demasiadas solicitudes. Intente en un minuto.' });

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  try {
    // ── Página de contrato: lo que aplica a un cliente y documento ──────────
    if (event.httpMethod === 'GET') {
      const user = await verificarSesion(event, sb);
      if (!user) return responder(401, { error: 'Sesión no válida.' });
      const q = event.queryStringParameters || {};
      const rfc = String(q.rfc || '').toUpperCase().trim();
      const documento = String(q.documento || '');
      if (!RFC_VALIDO.test(rfc)) return responder(400, { error: 'RFC inválido.' });
      try { P.validarDocumento(documento); } catch (e) { return responder(400, { error: 'Documento inválido.' }); }
      if (documento === 'contratos') return responder(400, { error: 'Indique el contrato.' });
      if (!await puedeAccederRFC(sb, user, rfc)) return responder(403, { error: 'Sin acceso a ese RFC.' });

      const rfcs = [...new Set([rfc, baseDe(rfc)])];
      const docs = ['contratos', documento];
      const [v, c] = await Promise.all([
        sb.from('plantillas_cliente_valores').select('cliente_rfc, documento, valores').in('cliente_rfc', rfcs).in('documento', docs),
        sb.from('plantillas_cliente_clausulas').select(COLS_CLAUSULA).in('cliente_rfc', rfcs).in('documento', docs).eq('activo', true),
      ]);
      const err = v.error || c.error;
      if (err) {
        if (tablaFaltante(err)) return responder(200, { valores: {}, clausulas: [], referencia: null, falta_migracion: true });
        throw err;
      }
      const r = P.combinar(v.data, c.data, rfc, documento);
      return responder(200, {
        valores: r.valores,
        clausulas: r.clausulas.map(x => ({ id: x.id, accion: x.accion, clausula_base: x.clausula_base, titulo: x.titulo,
          texto: x.texto, orden: x.orden, version: x.version, actualizado_en: x.actualizado_en })),
        referencia: r.referencia,
      });
    }

    // ── Admin ────────────────────────────────────────────────────────────────
    const admin = await verificarAdmin(event, sb);
    if (!admin) return responder(403, { error: 'Solo el administrador puede cambiar plantillas.' });

    const { data: body, error: parseError } = safeJson(event);
    if (parseError || !body) return responder(400, { error: 'JSON inválido.' });
    const rfc = String(body.rfc || '').toUpperCase().trim();
    if (!RFC_VALIDO.test(rfc)) return responder(400, { error: 'RFC inválido.' });

    if (body.accion === 'leer') {
      const [v, c] = await Promise.all([
        sb.from('plantillas_cliente_valores').select('documento, valores, version, actualizado_en').eq('cliente_rfc', rfc),
        sb.from('plantillas_cliente_clausulas').select(COLS_CLAUSULA).eq('cliente_rfc', rfc).order('documento').order('orden').order('creado_en'),
      ]);
      const err = v.error || c.error;
      if (err) {
        if (tablaFaltante(err)) return responder(200, { valores: {}, clausulas: [], falta_migracion: true });
        throw err;
      }
      const valores = {};
      for (const f of v.data || []) valores[f.documento] = { valores: f.valores || {}, version: f.version, actualizado_en: f.actualizado_en };
      const base = baseDe(rfc);
      return responder(200, { valores, clausulas: c.data || [], rfc_base: base !== rfc ? base : null });
    }

    let documento;
    try { documento = P.validarDocumento(String(body.documento || '')); }
    catch (e) { return responder(400, { error: 'Documento inválido.' }); }

    if (body.accion === 'guardar_valores') {
      let valores;
      try { valores = P.validarValores(body.valores, documento); }
      catch (e) { return responder(400, { error: e.message }); }
      const { data, error } = await sb.from('plantillas_cliente_valores')
        .upsert({ cliente_rfc: rfc, documento, valores, actualizado_por: admin.id }, { onConflict: 'cliente_rfc,documento' })
        .select('version, actualizado_en').single();
      if (error) {
        if (tablaFaltante(error)) return responder(503, { error: FALTA_MIGRACION });
        throw error;
      }
      logSecurityEvent('plantilla_valores', { admin: admin.id, rfc: maskRfc(rfc), documento, campos: Object.keys(valores).length });
      return responder(200, { ok: true, valores, version: data.version, actualizado_en: data.actualizado_en });
    }

    if (body.accion === 'guardar_clausula') {
      const entrada = body.clausula || {};
      let c;
      try { c = P.validarClausula(entrada, documento); }
      catch (e) { return responder(400, { error: e.message }); }
      let res;
      if (entrada.id) {
        if (!UUID.test(String(entrada.id))) return responder(400, { error: 'Cláusula inválida.' });
        // Solo dentro del mismo cliente y documento (el trigger tampoco deja moverla)
        res = await sb.from('plantillas_cliente_clausulas').update({ ...c, actualizado_por: admin.id })
          .eq('id', entrada.id).eq('cliente_rfc', rfc).eq('documento', documento).select(COLS_CLAUSULA).maybeSingle();
        if (!res.error && !res.data) return responder(404, { error: 'No se encontró esa cláusula para este cliente y documento.' });
      } else {
        res = await sb.from('plantillas_cliente_clausulas')
          .insert({ ...c, cliente_rfc: rfc, documento, creado_por: admin.id, actualizado_por: admin.id })
          .select(COLS_CLAUSULA).single();
      }
      if (res.error) {
        if (tablaFaltante(res.error)) return responder(503, { error: FALTA_MIGRACION });
        throw res.error;
      }
      logSecurityEvent('plantilla_clausula', { admin: admin.id, rfc: maskRfc(rfc), documento, accion: c.accion, activo: c.activo, version: res.data.version });
      return responder(200, { ok: true, clausula: res.data });
    }

    if (body.accion === 'historial') {
      let q = sb.from('plantillas_cliente_bitacora')
        .select('id, tabla, operacion, documento, registro_id, version, datos, hecho_por, hecho_en')
        .eq('cliente_rfc', rfc).order('hecho_en', { ascending: false }).order('id', { ascending: false }).limit(200);
      if (body.documento && body.documento !== 'todos') q = q.eq('documento', documento);
      const { data, error } = await q;
      if (error) {
        if (tablaFaltante(error)) return responder(200, { historial: [], falta_migracion: true });
        throw error;
      }
      return responder(200, { historial: data || [] });
    }

    return responder(400, { error: 'Acción inválida.' });
  } catch (e) {
    return responder(500, { error: errorInterno('plantillas-cliente', e).mensaje });
  }
};
