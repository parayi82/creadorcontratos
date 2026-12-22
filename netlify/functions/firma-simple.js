// netlify/functions/firma-simple.js — firma en pantalla, lado del cliente (portal).
//
// POST { accion, rfc, ... } con sesión (Authorization: Bearer). Quien llama debe
// poder operar ese RFC (el cliente, su despacho o matriz, o un admin).
//
//   crear       { titulo, pdf_base64, nivel?:'simple'|'identidad', firmantes:[{nombre, rol?, email?, telefono?}] }
//               → { documento, firmantes:[{ id, nombre, ..., token }] }
//               El token (liga) solo se regresa aquí y en nueva_liga: en la base
//               se guarda su SHA-256.
//   listar      → { documentos:[{ ..., firmantes:[...] }] } (últimos 300)
//   detalle     { id } → { documento, firmantes, eventos }
//   nueva_liga  { id, firmante_id } → { token } (la anterior deja de servir)
//   cancelar    { id, motivo } → { documento }
//   descargar   { id, cual:'original'|'firmado' } → { url } (5 minutos)
//   archivar_expediente { id } → { expediente:{guardados, ya_estaban, sin_trabajador, errores} }
//               Copia el PDF firmado al expediente de cada trabajador que firmó
//               (también se hace solo al completarse y al abrir el detalle).
//   ver_identidad { id, firmante_id } → { fotos:[{tipo, origen, sha256, ts, url}] } (ligas de 5 minutos;
//               deja el evento «identidad_consultada» con quién las vio)
//
// Tablas de la migración 20261221000000_firma_simple.sql (RLS sin políticas:
// solo service_role). Reglas compartidas en assets/js/firma-simple.js.

'use strict';

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno, maskRfc, logSecurityEvent } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const { verificarSesion, puedeAccederRFC } = require('./_admin-auth');
const FS = require('../../assets/js/firma-simple');
const C = require('./_firma-simple-core');

const RFC_VALIDO = /^[A-ZÑ&0-9-]{10,20}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ESCRITURAS = new Set(['crear', 'nueva_liga', 'cancelar', 'ver_identidad', 'archivar_expediente']);
const UUID_O_ID = /^[A-Za-z0-9-]{1,64}$/;
// Resumen del archivado para el navegador (sin errores internos ni rutas)
const resumenExpediente = (ex) => ({
  guardados: ex.guardados.map((x) => x.nombre),
  ya_estaban: ex.ya_estaban.map((x) => x.nombre),
  sin_trabajador: ex.sin_trabajador.map((x) => x.nombre),
  errores: ex.errores.map((x) => x.nombre),
});
const FALTA_IDENTIDAD = 'Falta aplicar la migración 20261222000000_firma_simple_identidad.sql en Supabase.';
const columnaFaltante = (e) => /42703|PGRST204|column/i.test(`${(e && e.code) || ''} ${(e && e.message) || ''}`);
// Lo que nunca sale al navegador
// Firmante para el navegador: sin la huella de la liga ni la ruta del archivo
const publicoFirmante = ({ token_sha256: _h, expediente_path, ...f }) => ({ ...f, en_expediente: !!expediente_path });
const sinRutas = ({ final_path, archivo_path: _ruta, creado_por: _quien, ...d }) => ({ ...d, nivel: d.nivel || 'simple', tiene_final: !!final_path });

function decodificarPdf(b64) {
  const limpio = String(b64 || '').replace(/^data:application\/pdf;base64,/, '');
  if (!limpio || !/^[A-Za-z0-9+/=\s]+$/.test(limpio)) return { error: 'El archivo no es válido.' };
  const buf = Buffer.from(limpio, 'base64');
  if (buf.length > FS.MAX_PDF_BYTES) return { error: `El PDF pesa más de ${Math.round(FS.MAX_PDF_BYTES / 1048576)} MB.` };
  if (buf.length < 100 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return { error: 'El archivo no es un PDF.' };
  return { buf };
}

async function contarPaginas(buf) {
  try {
    const { PDFDocument } = require('pdf-lib');
    const pdf = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });
    return pdf.getPageCount();
  } catch (_) { return null; }
}

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = { ...corsResult._corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });

  const ip = clientIp(event);
  const rl = await checkRateLimit(ip, 'firma-simple', 120, 60);
  if (rl.limited) return responder(429, { error: 'Demasiadas solicitudes. Intente en un minuto.' });

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  try {
    const user = await verificarSesion(event, sb);
    if (!user) return responder(401, { error: 'Sesión no válida. Vuelva a iniciar sesión.' });

    const { data: body, error: parseError } = safeJson(event);
    if (parseError || !body || typeof body !== 'object') return responder(400, { error: 'Cuerpo inválido.' });

    const rfc = String(body.rfc || '').toUpperCase().trim();
    if (!RFC_VALIDO.test(rfc)) return responder(400, { error: 'RFC inválido.' });
    if (!await puedeAccederRFC(sb, user, rfc)) {
      logSecurityEvent('firma_simple_sin_acceso', { usuario: user.id, rfc: maskRfc(rfc), ip });
      return responder(403, { error: 'Sin acceso a ese RFC.' });
    }

    const accion = String(body.accion || '');
    if (ESCRITURAS.has(accion)) {
      const rlu = await checkRateLimit('u:' + user.id, 'firma-simple-escritura', 40, 600);
      if (rlu.limited) return responder(429, { error: 'Demasiados cambios seguidos. Intente en unos minutos.' });
    }

    // Documento de este RFC (nunca de otro, aunque se conozca el id)
    const docDe = async (id) => {
      if (!UUID.test(String(id || ''))) return null;
      const { data, error } = await sb.from('firma_simple_documentos').select('*').eq('id', id).eq('cliente_rfc', rfc).maybeSingle();
      if (error) throw error;
      return data;
    };

    if (accion === 'crear') {
      const { titulo, error: errTitulo } = FS.validarTitulo(body.titulo);
      const { nivel, error: errNivel } = FS.validarNivel(body.nivel);
      const { firmantes, errores } = FS.validarFirmantes(body.firmantes);
      const pdf = decodificarPdf(body.pdf_base64);
      const errs = [errTitulo, errNivel, ...errores, pdf.error].filter(Boolean);
      if (errs.length) return responder(400, { error: errs.join(' '), errores: errs });

      // Trabajadores elegidos de la plantilla: deben ser de esta empresa
      const entrada = Array.isArray(body.firmantes) ? body.firmantes : [];
      const tids = firmantes.map((f, i) => {
        const v = entrada[i] && entrada[i].trabajador_id;
        return v === null || v === undefined || v === '' ? null : String(v);
      });
      if (tids.some((t) => t && !UUID_O_ID.test(t))) return responder(400, { error: 'Trabajador no válido.' });
      const pedidos = [...new Set(tids.filter(Boolean))];
      if (pedidos.length) {
        const { data: suyos, error: eT } = await sb.from('trabajadores').select('id').eq('cliente_rfc', rfc).in('id', pedidos);
        if (eT) throw eT;
        const validos = new Set((suyos || []).map((t) => String(t.id)));
        if (pedidos.some((t) => !validos.has(t))) return responder(403, { error: 'Un firmante no es trabajador de esta empresa.' });
      }

      const id = crypto.randomUUID();
      const path = [rfc, id, 'original.pdf'].join('/');
      const huella = C.sha256(pdf.buf);
      const up = await sb.storage.from(C.BUCKET).upload(path, pdf.buf, { contentType: 'application/pdf', upsert: false });
      if (up.error) {
        if (/bucket/i.test(up.error.message || '')) return responder(503, { error: C.FALTA_MIGRACION });
        throw up.error;
      }
      const fila = {
        id, cliente_rfc: rfc, titulo, archivo_path: path, archivo_sha256: huella,
        archivo_bytes: pdf.buf.length, paginas: await contarPaginas(pdf.buf), creado_por: user.id,
      };
      // «nivel» solo se manda cuando no es el de siempre: sin la migración 20261222 la firma simple sigue igual
      if (nivel !== 'simple') fila.nivel = nivel;
      const { data: doc, error: eDoc } = await sb.from('firma_simple_documentos').insert(fila).select('*').single();
      if (eDoc) {
        if (nivel !== 'simple' && columnaFaltante(eDoc)) return responder(503, { error: FALTA_IDENTIDAD });
        if (C.tablaFaltante(eDoc)) return responder(503, { error: C.FALTA_MIGRACION });
        throw eDoc;
      }
      const expira = new Date(Date.now() + FS.DIAS_LIGA * 864e5).toISOString();
      const conToken = firmantes.map((f) => ({ ...f, token: C.nuevoToken() }));
      const filasFirmantes = conToken.map((f, i) => {
        const fila = {
          documento_id: id, orden: f.orden, nombre: f.nombre, rol: f.rol, email: f.email, telefono: f.telefono,
          token_sha256: C.hashToken(f.token), token_expira: expira,
        };
        if (tids[i]) fila.trabajador_id = tids[i];
        return fila;
      });
      const insertarFirmantes = (lista) => sb.from('firma_simple_firmantes').insert(lista).select('id, orden, nombre, rol, email, telefono, estado, token_expira');
      let { data: filas, error: eF } = await insertarFirmantes(filasFirmantes);
      // Sin la migración 20261222 no existe trabajador_id: se guarda sin él (al archivar se busca por nombre)
      if (eF && pedidos.length && columnaFaltante(eF)) {
        ({ data: filas, error: eF } = await insertarFirmantes(filasFirmantes.map(({ trabajador_id: _t, ...f }) => f)));
      }
      if (eF) throw eF;
      await sb.from('firma_simple_eventos').insert({
        documento_id: id, tipo: 'creado', ip: ip.slice(0, 64), hecho_por: user.id, documento_sha256: huella,
        user_agent: String((event.headers || {})['user-agent'] || '').slice(0, 400) || null,
      });
      const salida = filas.sort((a, b) => a.orden - b.orden).map((f) => ({ ...f, token: conToken.find((x) => x.orden === f.orden).token }));
      return responder(200, { documento: sinRutas(doc), firmantes: salida });
    }

    if (accion === 'listar') {
      const { data: docs, error } = await sb.from('firma_simple_documentos')
        .select('*')
        .eq('cliente_rfc', rfc).order('creado_en', { ascending: false }).order('id').limit(300);
      if (error) {
        if (C.tablaFaltante(error)) return responder(200, { documentos: [], falta_migracion: true });
        throw error;
      }
      const ids = docs.map((d) => d.id);
      let firmantes = [];
      for (let i = 0; i < ids.length; i += 150) {
        const { data, error: eF } = await sb.from('firma_simple_firmantes')
          .select('*').in('documento_id', ids.slice(i, i + 150)).order('orden');
        if (eF) throw eF;
        firmantes = firmantes.concat((data || []).map(publicoFirmante));
      }
      return responder(200, {
        documentos: docs.map((d) => ({ ...sinRutas(d), firmantes: firmantes.filter((f) => f.documento_id === d.id) })),
      });
    }

    const doc = await docDe(body.id);
    if (!doc) return responder(404, { error: 'Documento no encontrado.' });

    if (accion === 'archivar_expediente') {
      if (doc.estado !== 'completo') return responder(409, { error: 'Todavía no firman todos.' });
      await C.generarFinal(sb, doc.id);
      const ex = await C.archivarEnExpedientes(sb, doc.id);
      if (ex.errores.length) errorInterno('firma-simple', ex.errores[0].error, undefined, { documento: doc.id, paso: 'expediente' });
      return responder(200, { expediente: resumenExpediente(ex) });
    }

    if (accion === 'detalle') {
      // Firmado por todos: se asegura la copia en los expedientes antes de mostrar el detalle
      let expediente = null;
      if (doc.estado === 'completo') {
        try {
          await C.generarFinal(sb, doc.id);
          const ex = await C.archivarEnExpedientes(sb, doc.id);
          if (ex.errores.length) errorInterno('firma-simple', ex.errores[0].error, undefined, { documento: doc.id, paso: 'expediente' });
          expediente = resumenExpediente(ex);
        } catch (e) {
          errorInterno('firma-simple', e, undefined, { documento: doc.id, paso: 'expediente' });
        }
      }
      const [{ data: firmantesBD, error: e1 }, { data: eventos, error: e2 }] = await Promise.all([
        sb.from('firma_simple_firmantes').select('*').eq('documento_id', doc.id).order('orden'),
        sb.from('firma_simple_eventos').select('id, firmante_id, tipo, ts, ip, user_agent, nombre_escrito, texto_version, motivo, documento_sha256, firma_sha256').eq('documento_id', doc.id).order('id'),
      ]);
      if (e1) throw e1;
      if (e2) throw e2;
      // Fotos de identidad: aquí solo qué se tomó (sin ligas); para verlas, ver_identidad
      let evidencias = [];
      if (doc.nivel === 'identidad') {
        const { data, error: e3 } = await sb.from('firma_simple_evidencias')
          .select('firmante_id, tipo, origen, sha256, bytes, ts').eq('documento_id', doc.id).order('id');
        if (e3 && !C.tablaFaltante(e3)) throw e3;
        evidencias = data || [];
      }
      const firmantes = (firmantesBD || []).map(publicoFirmante);
      return responder(200, { documento: sinRutas(doc), firmantes, eventos, evidencias, expediente });
    }

    if (accion === 'ver_identidad') {
      if (doc.nivel !== 'identidad') return responder(400, { error: 'Este documento no lleva fotos de identidad.' });
      if (!UUID.test(String(body.firmante_id || ''))) return responder(400, { error: 'Firmante inválido.' });
      const { data: fotos, error } = await sb.from('firma_simple_evidencias')
        .select('id, firmante_id, tipo, origen, path, sha256, ts').eq('documento_id', doc.id).eq('firmante_id', body.firmante_id).order('id');
      if (error) throw error;
      if (!fotos || !fotos.length) return responder(404, { error: 'Esa persona todavía no tiene fotos de identidad.' });
      await sb.from('firma_simple_eventos').insert({
        documento_id: doc.id, firmante_id: body.firmante_id, tipo: 'identidad_consultada', ip: ip.slice(0, 64), hecho_por: user.id,
        user_agent: String((event.headers || {})['user-agent'] || '').slice(0, 400) || null,
      });
      const salida = [];
      for (const f of fotos) {
        salida.push({ tipo: f.tipo, origen: f.origen, sha256: f.sha256, ts: f.ts, url: await C.ligaFirmada(sb, f.path, 300) });
      }
      return responder(200, { fotos: salida });
    }

    if (accion === 'nueva_liga') {
      if (doc.estado !== 'pendiente') return responder(409, { error: 'El documento ya no está pendiente de firma.' });
      if (!UUID.test(String(body.firmante_id || ''))) return responder(400, { error: 'Firmante inválido.' });
      const token = C.nuevoToken();
      const { data: f, error } = await sb.from('firma_simple_firmantes')
        .update({ token_sha256: C.hashToken(token), token_expira: new Date(Date.now() + FS.DIAS_LIGA * 864e5).toISOString() })
        .eq('id', body.firmante_id).eq('documento_id', doc.id).eq('estado', 'pendiente')
        .select('id, nombre, rol, email, telefono, estado, token_expira').maybeSingle();
      if (error) throw error;
      if (!f) return responder(409, { error: 'Esa persona ya firmó o rechazó: su liga no se puede cambiar.' });
      await sb.from('firma_simple_eventos').insert({ documento_id: doc.id, firmante_id: f.id, tipo: 'liga_generada', ip: ip.slice(0, 64), hecho_por: user.id });
      return responder(200, { firmante: { ...f, token } });
    }

    if (accion === 'cancelar') {
      const motivo = FS.limpiar(body.motivo, 500);
      if (motivo.length < 5) return responder(400, { error: 'Escriba el motivo de la cancelación.' });
      if (doc.estado !== 'pendiente') return responder(409, { error: 'Solo se cancela un documento pendiente de firma.' });
      const { data: act, error } = await sb.from('firma_simple_documentos')
        .update({ estado: 'cancelado', motivo_cierre: motivo }).eq('id', doc.id).eq('estado', 'pendiente').select('id, estado, cerrado_en, motivo_cierre').maybeSingle();
      if (error) throw error;
      if (!act) return responder(409, { error: 'El documento cambió mientras tanto. Actualice la lista.' });
      await sb.from('firma_simple_eventos').insert({ documento_id: doc.id, tipo: 'cancelado', ip: ip.slice(0, 64), hecho_por: user.id, motivo });
      return responder(200, { documento: act });
    }

    if (accion === 'descargar') {
      if (body.cual === 'firmado') {
        if (doc.estado !== 'completo') return responder(409, { error: 'Todavía no firman todos.' });
        const fin = await C.generarFinal(sb, doc.id);
        return responder(200, { url: await C.ligaFirmada(sb, fin.final_path, 300, C.nombreArchivo(doc.titulo, 'firmado')) });
      }
      return responder(200, { url: await C.ligaFirmada(sb, doc.archivo_path, 300, C.nombreArchivo(doc.titulo)) });
    }

    return responder(400, { error: 'Acción no válida.' });
  } catch (err) {
    return responder(500, { error: errorInterno('firma-simple', err, 'No se pudo procesar la firma.').mensaje });
  }
};
