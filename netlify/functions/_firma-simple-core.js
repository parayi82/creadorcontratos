// netlify/functions/_firma-simple-core.js — piezas compartidas de la firma en pantalla.
// Lo usan firma-simple.js (panel del cliente) y firma-simple-publico.js (liga del firmante).

'use strict';

const crypto = require('crypto');
const { generarPdfFirmado } = require('./_firma-simple-pdf');

const BUCKET = 'firma-simple';
const FALTA_MIGRACION = 'Falta aplicar la migración 20261221000000_firma_simple.sql en Supabase.';
const TOKEN_VALIDO = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const nuevoToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = (t) => sha256(Buffer.from(String(t), 'utf8'));
const tablaFaltante = (e) => /42P01|42883|PGRST20[25]|firma_simple/i.test(`${(e && e.code) || ''} ${(e && e.message) || ''}`);
const baseDe = (clave) => String(clave || '').replace(/-S\d{2,3}$/, '');

async function intentar(fn) {
  try { const r = await fn(); return (r && !r.error) ? r.data : null; } catch (_) { return null; }
}

// Razón social y RFC impreso del patrón: datos del patrón, luego cartera de la
// matriz, luego la tabla de clientes. El RFC impreso nunca lleva -Snn.
async function datosEmpresa(sb, clave) {
  const [dp, cartera, cliente] = await Promise.all([
    intentar(() => sb.from('cliente_datos_patron').select('datos').eq('cliente_rfc', clave).maybeSingle()),
    intentar(() => sb.from('despacho_clientes').select('empresa, rfc_fiscal').eq('cliente_rfc', clave).limit(1)),
    intentar(() => sb.from('clientes').select('empresa').eq('rfc', clave).maybeSingle()),
  ]);
  const d = (dp && dp.datos) || {};
  const ca = (cartera || [])[0] || {};
  return {
    empresa: d.razon_social || ca.empresa || (cliente && cliente.empresa) || '',
    rfc: d.rfc || ca.rfc_fiscal || baseDe(clave),
  };
}

async function descargar(sb, path) {
  const { data, error } = await sb.storage.from(BUCKET).download(path);
  if (error || !data) throw error || new Error('No se pudo leer el archivo');
  return Buffer.from(await data.arrayBuffer());
}

// Genera y guarda el PDF firmado de un documento completo (si aún no existe).
// Se puede llamar más de una vez: si ya hay final_path, no hace nada.
async function generarFinal(sb, documentoId) {
  const { data: doc, error } = await sb.from('firma_simple_documentos').select('*').eq('id', documentoId).single();
  if (error) throw error;
  if (doc.estado !== 'completo') return doc;
  if (doc.final_path) return doc;

  const [{ data: firmantes, error: e1 }, { data: eventos, error: e2 }] = await Promise.all([
    sb.from('firma_simple_firmantes').select('id, nombre, rol, orden').eq('documento_id', documentoId).order('orden'),
    sb.from('firma_simple_eventos').select('*').eq('documento_id', documentoId).eq('tipo', 'firmado').order('id'),
  ]);
  if (e1) throw e1;
  if (e2) throw e2;

  // Fotos de identidad: en la constancia solo van sus huellas, nunca la imagen
  let evidencias = [];
  if (doc.nivel === 'identidad') {
    const { data, error: e4 } = await sb.from('firma_simple_evidencias')
      .select('firmante_id, tipo, origen, sha256, ts').eq('documento_id', documentoId).order('id');
    if (e4) throw e4;
    evidencias = data || [];
  }

  const original = await descargar(sb, doc.archivo_path);
  if (sha256(original) !== doc.archivo_sha256) throw new Error('La huella del original no coincide');

  const firmas = [];
  for (const f of firmantes) {
    const ev = eventos.find((e) => e.firmante_id === f.id);
    if (!ev) continue;
    let png = null;
    if (ev.firma_path) {
      try {
        png = await descargar(sb, ev.firma_path);
        if (ev.firma_sha256 && sha256(png) !== ev.firma_sha256) png = null;
      } catch (_) { png = null; }
    }
    firmas.push({ ...ev, nombre: f.nombre, rol: f.rol, firma_png: png, evidencias: evidencias.filter((x) => x.firmante_id === f.id) });
  }

  const emp = await datosEmpresa(sb, doc.cliente_rfc);
  const bytes = Buffer.from(await generarPdfFirmado({ original, documento: doc, empresa: emp.empresa, rfc: emp.rfc, firmas }));
  const finalPath = `${doc.cliente_rfc}/${doc.id}/firmado-${Date.now()}.pdf`;
  const up = await sb.storage.from(BUCKET).upload(finalPath, bytes, { contentType: 'application/pdf', upsert: false });
  if (up.error) throw up.error;
  const { data: act, error: e3 } = await sb.from('firma_simple_documentos')
    .update({ final_path: finalPath, final_sha256: sha256(bytes) })
    .eq('id', doc.id).is('final_path', null)
    .select('*').maybeSingle();
  if (e3) throw e3;
  if (act) return act;
  // Otra petición lo generó al mismo tiempo: se usa el suyo.
  const { data: otro } = await sb.from('firma_simple_documentos').select('*').eq('id', doc.id).single();
  return otro;
}

async function ligaFirmada(sb, path, segundos, nombreDescarga) {
  const opts = nombreDescarga ? { download: nombreDescarga } : undefined;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, segundos, opts);
  if (error || !data) throw error || new Error('No se pudo generar la liga');
  return data.signedUrl;
}

function nombreArchivo(titulo, sufijo) {
  const base = String(titulo || 'documento').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'documento';
  return `${base}${sufijo ? '-' + sufijo : ''}.pdf`;
}

module.exports = {
  BUCKET, FALTA_MIGRACION, TOKEN_VALIDO,
  sha256, nuevoToken, hashToken, tablaFaltante, baseDe, datosEmpresa, descargar, generarFinal, ligaFirmada, nombreArchivo,
};
