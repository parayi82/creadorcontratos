// netlify/functions/firma-simple-publico.js — firma en pantalla, lado del firmante.
//
// Sin sesión: la liga personal trae un token aleatorio (?t=), y en la base solo
// está su SHA-256. Lo usa firmar.html.
//
//   GET  ?t=<token>
//        → { documento:{titulo, estado, paginas, creado_en}, empresa, firmante:{nombre, rol, estado, firmado_en},
//            avance:{firmados, total}, pdf_url (30 min), firmado_url? , texto, texto_version }
//        Deja el evento «abierto» (con IP y aparato).
//   POST { t, accion:'firmar', nombre_escrito, firma_png (data URL), acepta:true,
//          evidencias?: { identificacion_frente, identificacion_reverso?, selfie (data URL JPEG/PNG),
//                         selfie_origen:'camara'|'archivo' } }   ← obligatorias en nivel «identidad»
//   POST { t, accion:'rechazar', motivo }
//        Registra con firma_simple_registrar (una transacción: estado del
//        firmante + evento + cierre del documento si ya firmaron todos). Al
//        completarse arma el PDF firmado con la hoja de constancia.

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { handleCors, clientIp, safeJson, errorInterno } = require('./_security');
const { checkRateLimit } = require('./_rate-limiter');
const FS = require('../../assets/js/firma-simple');
const C = require('./_firma-simple-core');

function decodificarFirma(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { error: 'Dibuje su firma.' };
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > FS.MAX_FIRMA_BYTES) return { error: 'La imagen de la firma es demasiado grande.' };
  if (buf.length < 200 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return { error: 'La firma no es válida. Dibújela de nuevo.' };
  return { buf };
}

// Foto de identificación o selfie: JPEG o PNG, entre 4 KB y 1.5 MB.
function decodificarFoto(dataUrl, nombre) {
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { error: 'Falta la foto: ' + nombre + '.' };
  const buf = Buffer.from(m[2], 'base64');
  const jpeg = buf.subarray(0, 3).toString('hex') === 'ffd8ff';
  const png = buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (!(m[1] === 'image/jpeg' ? jpeg : png)) return { error: 'La foto «' + nombre + '» no es válida. Tómela de nuevo.' };
  if (buf.length > FS.MAX_FOTO_BYTES) return { error: 'La foto «' + nombre + '» es demasiado grande.' };
  if (buf.length < FS.MIN_FOTO_BYTES) return { error: 'La foto «' + nombre + '» salió vacía. Tómela de nuevo.' };
  return { buf, mime: m[1] };
}

// Valida y sube las fotos del nivel «identidad». Regresa p_evidencias para la RPC.
async function subirEvidencias(sb, doc, firmante, entrada) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const fotos = [];
  for (const [tipo, def] of Object.entries(FS.EVIDENCIAS)) {
    if (!e[tipo]) {
      if (def.obligatoria) return { error: 'Falta la foto: ' + def.nombre.toLowerCase() + '.' };
      continue;
    }
    const f = decodificarFoto(e[tipo], def.nombre.toLowerCase());
    if (f.error) return { error: f.error };
    fotos.push({ tipo, ...f });
  }
  const ts = Date.now();
  const salida = [];
  for (const f of fotos) {
    const path = [doc.cliente_rfc, doc.id, 'identidad', `${firmante.id}-${f.tipo}-${ts}.${f.mime === 'image/png' ? 'png' : 'jpg'}`].join('/');
    const up = await sb.storage.from(C.BUCKET).upload(path, f.buf, { contentType: f.mime, upsert: false });
    if (up.error) throw up.error;
    salida.push({
      tipo: f.tipo, path, sha256: C.sha256(f.buf), bytes: f.buf.length, mime: f.mime,
      // La selfie dice si salió de la cámara en vivo; la identificación siempre se toma como archivo/foto
      origen: f.tipo === 'selfie' && e.selfie_origen === 'camara' ? 'camara' : 'archivo',
    });
  }
  return { evidencias: salida };
}

exports.handler = async (event) => {
  const corsResult = handleCors(event);
  if (corsResult.body !== undefined) return corsResult;
  const headers = {
    ...corsResult._corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex',
  };
  const responder = (code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return responder(405, { error: 'Método no permitido' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return responder(503, { error: 'Servicio no configurado.' });

  const ip = clientIp(event);
  const esGet = event.httpMethod === 'GET';
  const rl = await checkRateLimit(ip, esGet ? 'firma-simple-ver' : 'firma-simple-firmar', esGet ? 60 : 15, 60);
  if (rl.limited) return responder(429, { error: 'Demasiados intentos. Espere un minuto.' });

  let body = {};
  if (!esGet) {
    // Firma + hasta tres fotos de identidad en base64 (Netlify corta en ~6 MB)
    if (String(event.body || '').length > 5.5 * 1024 * 1024) return responder(413, { error: 'Las fotos pesan demasiado. Tómelas de nuevo.' });
    const { data, error } = safeJson(event);
    if (error || !data || typeof data !== 'object') return responder(400, { error: 'Cuerpo inválido.' });
    body = data;
  }
  const token = String(esGet ? (event.queryStringParameters || {}).t || '' : body.t || '');
  if (!C.TOKEN_VALIDO.test(token)) return responder(404, { error: 'La liga no es válida. Pida una nueva a quien se la envió.' });

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const ua = String((event.headers || {})['user-agent'] || '').slice(0, 400) || null;

  try {
    const { data: firmante, error: eF } = await sb.from('firma_simple_firmantes')
      .select('id, documento_id, nombre, rol, estado, firmado_en, token_expira').eq('token_sha256', C.hashToken(token)).maybeSingle();
    if (eF) {
      if (C.tablaFaltante(eF)) return responder(503, { error: 'La firma en pantalla todavía no está disponible.' });
      throw eF;
    }
    if (!firmante) return responder(404, { error: 'La liga no es válida o ya fue reemplazada. Pida una nueva a quien se la envió.' });

    const { data: doc, error: eD } = await sb.from('firma_simple_documentos').select('*').eq('id', firmante.documento_id).single();
    if (eD) throw eD;
    const vencida = firmante.estado === 'pendiente' && new Date(firmante.token_expira) < new Date();

    if (esGet) {
      const [{ data: todos }, emp] = await Promise.all([
        sb.from('firma_simple_firmantes').select('estado').eq('documento_id', doc.id),
        C.datosEmpresa(sb, doc.cliente_rfc),
      ]);
      await sb.from('firma_simple_eventos').insert({ documento_id: doc.id, firmante_id: firmante.id, tipo: 'abierto', ip: ip.slice(0, 64), user_agent: ua });
      let firmadoUrl = null;
      if (doc.estado === 'completo') {
        try {
          const fin = await C.generarFinal(sb, doc.id);
          if (fin && fin.final_path) firmadoUrl = await C.ligaFirmada(sb, fin.final_path, 1800, C.nombreArchivo(doc.titulo, 'firmado'));
        } catch (_) { firmadoUrl = null; }
      }
      const nivel = doc.nivel === 'identidad' ? 'identidad' : 'simple';
      return responder(200, {
        documento: { titulo: doc.titulo, estado: doc.estado, paginas: doc.paginas, creado_en: doc.creado_en, archivo_sha256: doc.archivo_sha256, nivel },
        empresa: emp.empresa || null,
        firmante: { nombre: firmante.nombre, rol: firmante.rol, estado: firmante.estado, firmado_en: firmante.firmado_en },
        vencida,
        avance: { firmados: (todos || []).filter((f) => f.estado === 'firmado').length, total: (todos || []).length },
        pdf_url: await C.ligaFirmada(sb, doc.archivo_path, 1800),
        firmado_url: firmadoUrl,
        texto: FS.textoConformidad(doc.titulo, firmante.nombre, nivel),
        texto_version: FS.versionTexto(nivel),
      });
    }

    // Por liga: no más de 20 intentos por hora
    const rlt = await checkRateLimit('t:' + C.hashToken(token).slice(0, 16), 'firma-simple-liga', 20, 3600);
    if (rlt.limited) return responder(429, { error: 'Demasiados intentos con esta liga. Intente más tarde.' });

    if (firmante.estado !== 'pendiente') return responder(409, { error: firmante.estado === 'firmado' ? 'Usted ya firmó este documento.' : 'Usted ya rechazó este documento.' });
    if (doc.estado !== 'pendiente') return responder(409, { error: 'Este documento ya no está disponible para firma (' + (FS.ESTADOS[doc.estado] || doc.estado).toLowerCase() + ').' });
    if (vencida) return responder(410, { error: 'La liga venció. Pida una nueva a quien se la envió.' });

    // El original debe seguir siendo el mismo que se registró.
    const original = await C.descargar(sb, doc.archivo_path);
    if (C.sha256(original) !== doc.archivo_sha256) {
      errorInterno('firma-simple-publico', new Error('huella del original distinta'), undefined, { documento: doc.id });
      return responder(409, { error: 'El documento no coincide con el registrado. Avise a quien se lo envió.' });
    }

    let params;
    if (body.accion === 'firmar') {
      if (body.acepta !== true) return responder(400, { error: 'Debe aceptar el texto de conformidad.' });
      const escrito = FS.limpiar(body.nombre_escrito, 150);
      if (FS.normalizarNombre(escrito) !== FS.normalizarNombre(firmante.nombre)) {
        return responder(400, { error: 'Escriba su nombre tal como aparece: ' + firmante.nombre + '.' });
      }
      const firma = decodificarFirma(body.firma_png);
      if (firma.error) return responder(400, { error: firma.error });
      const nivel = doc.nivel === 'identidad' ? 'identidad' : 'simple';
      let evidencias = null;
      if (nivel === 'identidad') {
        const ev = await subirEvidencias(sb, doc, firmante, body.evidencias);
        if (ev.error) return responder(400, { error: ev.error });
        evidencias = ev.evidencias;
      }
      const firmaPath = `${doc.cliente_rfc}/${doc.id}/firmas/${firmante.id}-${Date.now()}.png`;
      const up = await sb.storage.from(C.BUCKET).upload(firmaPath, firma.buf, { contentType: 'image/png', upsert: false });
      if (up.error) throw up.error;
      params = {
        p_firmante: firmante.id, p_tipo: 'firmado', p_ip: ip.slice(0, 64), p_user_agent: ua, p_documento_sha256: doc.archivo_sha256,
        p_firma_path: firmaPath, p_firma_sha256: C.sha256(firma.buf), p_nombre_escrito: escrito,
        p_texto: FS.textoConformidad(doc.titulo, firmante.nombre, nivel), p_texto_version: FS.versionTexto(nivel), p_motivo: null,
      };
      // Solo en «identidad»: así un documento simple funciona también sin la migración 20261222.
      if (evidencias) params.p_evidencias = evidencias;
    } else if (body.accion === 'rechazar') {
      const motivo = FS.limpiar(body.motivo, 500);
      if (motivo.length < 5) return responder(400, { error: 'Escriba por qué no firma (al menos 5 letras).' });
      params = {
        p_firmante: firmante.id, p_tipo: 'rechazado', p_ip: ip.slice(0, 64), p_user_agent: ua, p_documento_sha256: doc.archivo_sha256,
        p_firma_path: null, p_firma_sha256: null, p_nombre_escrito: null, p_texto: null, p_texto_version: null, p_motivo: motivo,
      };
    } else {
      return responder(400, { error: 'Acción no válida.' });
    }

    const { data: r, error: eR } = await sb.rpc('firma_simple_registrar', params);
    if (eR) throw eR;
    if (!r || r.resultado !== 'ok') return responder(409, { error: 'Este documento ya no está disponible para firma.' });

    let firmadoUrl = null;
    if (r.completo) {
      try {
        const fin = await C.generarFinal(sb, doc.id);
        if (fin && fin.final_path) firmadoUrl = await C.ligaFirmada(sb, fin.final_path, 1800, C.nombreArchivo(doc.titulo, 'firmado'));
      } catch (e) {
        // El PDF firmado se puede volver a generar desde el portal; la firma ya quedó registrada.
        errorInterno('firma-simple-publico', e, undefined, { documento: doc.id, paso: 'pdf_final' });
      }
      // Copia al expediente de cada trabajador que firmó (si falla, se repite al abrir el detalle en el portal)
      try {
        const ex = await C.archivarEnExpedientes(sb, doc.id);
        if (ex.errores.length) errorInterno('firma-simple-publico', ex.errores[0].error, undefined, { documento: doc.id, paso: 'expediente' });
      } catch (e) {
        errorInterno('firma-simple-publico', e, undefined, { documento: doc.id, paso: 'expediente' });
      }
    }
    return responder(200, { ok: true, estado: params.p_tipo, completo: !!r.completo, firmado_url: firmadoUrl });
  } catch (err) {
    return responder(500, { error: errorInterno('firma-simple-publico', err, 'No se pudo registrar. Intente de nuevo.').mensaje });
  }
};
