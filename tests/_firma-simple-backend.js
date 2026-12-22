// tests/_firma-simple-backend.js
//
// netlify/functions/firma-simple.js y firma-simple-publico.js con Supabase
// simulado en memoria: tablas, Storage y la función firma_simple_registrar,
// con las mismas reglas que las migraciones 20261221000000_firma_simple.sql y
// 20261222000000_firma_simple_identidad.sql (lo que se firmó no cambia, una
// firma no se deshace, eventos y fotos solo-agregar, hora de servidor, un
// documento «identidad» no se firma sin identificación y selfie).
// estado.sinIdentidad = true simula la base solo con la primera migración. Lo usan tests/firma-simple.test.js y
// tests/firma-simple-navegador.test.js.

'use strict';

const Module = require('module');
const crypto = require('crypto');

const DB = { firma_simple_documentos: [], firma_simple_firmantes: [], firma_simple_eventos: [], firma_simple_evidencias: [], cliente_datos_patron: [], despacho_clientes: [], clientes: [], despachos: [], trabajadores: [], documentos_identidad: [] };
const STORAGE = new Map(); // path → Buffer (bucket firma-simple)
const EXPEDIENTES = new Map(); // path → Buffer (bucket expedientes)
const estado = { usuario: null, sinTabla: false, sinIdentidad: false, reloj: null };
let seqEvento = 0;
const ahora = () => (estado.reloj ? new Date(estado.reloj) : new Date()).toISOString();
const errTabla = { code: 'PGRST205', message: "Could not find the table 'public.firma_simple_documentos'" };
const err = (m, code = '42501') => ({ code, message: m });

// Reglas de los triggers de la migración
function guardDocumento(viejo, nuevo) {
  for (const c of ['id', 'cliente_rfc', 'archivo_path', 'archivo_sha256', 'creado_por', 'creado_en', 'nivel']) {
    if (nuevo[c] !== viejo[c]) return err('No se puede cambiar el archivo, la huella, el nivel ni el cliente de un documento de firma');
  }
  if (viejo.estado !== 'pendiente' && nuevo.estado !== viejo.estado) return err('Un documento ' + viejo.estado + ' ya no cambia de estado');
  if (viejo.final_path && (nuevo.final_path !== viejo.final_path || nuevo.final_sha256 !== viejo.final_sha256)) return err('El PDF firmado ya se generó y no se reemplaza');
  if (nuevo.estado !== 'pendiente' && viejo.estado === 'pendiente') nuevo.cerrado_en = ahora();
  return null;
}
function guardFirmante(viejo, nuevo) {
  for (const c of ['id', 'documento_id', 'nombre']) if (nuevo[c] !== viejo[c]) return err('No se puede cambiar el documento ni el nombre de un firmante');
  if (estado.sinIdentidad && ('trabajador_id' in nuevo || 'expediente_path' in nuevo)) return err("Could not find the 'trabajador_id' column of 'firma_simple_firmantes' in the schema cache", 'PGRST204');
  if ((viejo.trabajador_id && nuevo.trabajador_id !== viejo.trabajador_id) || (viejo.expediente_path && nuevo.expediente_path !== viejo.expediente_path)) {
    return err('El trabajador y la copia en su expediente no se cambian');
  }
  if (viejo.estado !== 'pendiente' && (nuevo.estado !== viejo.estado || nuevo.token_sha256 !== viejo.token_sha256 || nuevo.firmado_en !== viejo.firmado_en)) {
    return err('Este firmante ya quedó como ' + viejo.estado + ' y no se puede cambiar');
  }
  if (nuevo.estado === 'firmado' && viejo.estado === 'pendiente') nuevo.firmado_en = ahora();
  return null;
}

function insertar(tabla, fila) {
  const f = { ...fila };
  if (tabla === 'firma_simple_documentos') {
    if (!f.archivo_path.startsWith(f.cliente_rfc + '/')) return err('violates check constraint "firma_simple_archivo_en_su_carpeta"', '23514');
    if (estado.sinIdentidad && 'nivel' in f) return err("Could not find the 'nivel' column of 'firma_simple_documentos' in the schema cache", 'PGRST204');
    if ('nivel' in f && !['simple', 'identidad'].includes(f.nivel)) return err('violates check constraint "firma_simple_nivel_valido"', '23514');
    Object.assign(f, { id: f.id || crypto.randomUUID(), estado: 'pendiente', creado_en: ahora(), cerrado_en: null, motivo_cierre: null, final_path: null, final_sha256: null }, estado.sinIdentidad ? {} : { nivel: 'simple' }, fila);
  } else if (tabla === 'firma_simple_firmantes') {
    if (DB.firma_simple_firmantes.some((x) => x.token_sha256 === f.token_sha256)) return err('duplicate key', '23505');
    if (estado.sinIdentidad && 'trabajador_id' in f) return err("Could not find the 'trabajador_id' column of 'firma_simple_firmantes' in the schema cache", 'PGRST204');
    Object.assign(f, { id: f.id || crypto.randomUUID(), estado: 'pendiente', firmado_en: null }, estado.sinIdentidad ? {} : { trabajador_id: null, expediente_path: null }, fila);
  } else if (tabla === 'documentos_identidad') {
    if (estado.fallaExpediente) return err('falla simulada al guardar en el expediente', '500');
    Object.assign(f, { id: crypto.randomUUID(), created_at: ahora() });
  } else if (tabla === 'firma_simple_eventos') {
    Object.assign(f, { id: ++seqEvento, ts: ahora() }); // la hora la pone el servidor
  } else if (tabla === 'firma_simple_evidencias') {
    if (estado.sinIdentidad) return errTabla;
    if (DB.firma_simple_evidencias.some((x) => x.firmante_id === f.firmante_id && x.tipo === f.tipo)) return err('duplicate key firma_simple_evidencia_unica', '23505');
    Object.assign(f, { id: ++seqEvento, ts: ahora() });
  }
  DB[tabla].push(f);
  return f;
}

function q(tabla) {
  const filtros = []; let op = 'select', valores = null, unico = false, estricto = false, limite = Infinity, orden = [], devolver = false, columnas = null, desde = 0;
  const o = {
    select(cols) {
      if (op !== 'select') devolver = true;
      columnas = !cols || cols.trim() === '*' ? null : cols.split(',').map((c) => c.trim()).filter(Boolean);
      return o;
    },
    order(c, opts) { orden.push([c, !(opts && opts.ascending === false)]); return o; }, limit(n) { limite = n; return o; },
    range(a, b) { desde = a; limite = b - a + 1; return o; },
    eq(c, v) { filtros.push((r) => r[c] === v); return o; },
    is(c, v) { filtros.push((r) => (r[c] == null) === (v === null)); return o; },
    in(c, v) { filtros.push((r) => v.includes(r[c])); return o; },
    single() { unico = true; estricto = true; return o; }, maybeSingle() { unico = true; return o; },
    insert(v) { op = 'insert'; valores = v; return o; },
    update(v) { op = 'update'; valores = v; return o; },
    upsert(v) { op = 'upsert'; valores = v; return o; },
    then(res, rej) {
      // Como PostgREST: solo regresa las columnas pedidas
      const recortar = (r) => (columnas ? Object.fromEntries(columnas.filter((c) => c in r).map((c) => [c, r[c]])) : { ...r });
      const fin = (data, error) => Promise.resolve({ data: error ? null : data, error: error || null }).then(res, rej);
      if (estado.sinTabla && /^firma_simple/.test(tabla)) return fin(null, errTabla);
      if (estado.sinIdentidad && tabla === 'firma_simple_evidencias') return fin(null, errTabla);
      const t = DB[tabla] || [];
      if (op === 'insert') {
        const lista = Array.isArray(valores) ? valores : [valores];
        const hechos = [];
        for (const v of lista) { const r = insertar(tabla, v); if (r.code) return fin(null, r); hechos.push(r); }
        const sal = hechos.map(recortar);
        return fin(unico ? sal[0] : (devolver ? sal : null));
      }
      let filas = t.filter((r) => filtros.every((fn) => fn(r)));
      if (op === 'update') {
        const hechos = [];
        for (const r of filas) {
          const nuevo = { ...r, ...valores };
          const e = tabla === 'firma_simple_documentos' ? guardDocumento(r, nuevo) : tabla === 'firma_simple_firmantes' ? guardFirmante(r, nuevo) : (/^firma_simple_(eventos|evidencias)$/.test(tabla) ? err('El registro de firmas no se modifica') : null);
          if (e) return fin(null, e);
          Object.assign(r, nuevo); hechos.push(r);
        }
        filas = hechos;
        if (!devolver) return fin(null);
      }
      for (const [c, asc] of orden.slice().reverse()) filas = filas.slice().sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
      filas = filas.slice(desde, desde + limite).map(recortar);
      if (unico) {
        if (estricto && filas.length !== 1) return fin(null, { code: 'PGRST116', message: 'no rows' });
        return fin(filas[0] || null);
      }
      return fin(filas);
    },
  };
  return o;
}

// firma_simple_registrar (una transacción en la base real)
function registrar(p) {
  estado.llamadasRpc = (estado.llamadasRpc || []).concat([Object.keys(p).length]);
  if (estado.sinIdentidad && 'p_evidencias' in p) return { error: err('Could not find the function public.firma_simple_registrar', 'PGRST202') };
  const f = DB.firma_simple_firmantes.find((x) => x.id === p.p_firmante);
  if (!f) return { error: err('Firmante no encontrado', 'P0002') };
  const d = DB.firma_simple_documentos.find((x) => x.id === f.documento_id);
  if (f.estado !== 'pendiente') return { data: { resultado: 'ya_cerrado', estado: f.estado, completo: d.estado === 'completo' } };
  if (d.estado !== 'pendiente') return { data: { resultado: 'documento_cerrado', estado: d.estado, completo: d.estado === 'completo' } };
  const ev = p.p_evidencias;
  if (p.p_tipo === 'firmado' && d.nivel === 'identidad') {
    if (!Array.isArray(ev)) return { error: err('Este documento pide foto de la identificación y selfie', '22023') };
    const tipos = [];
    for (const e of ev) {
      if (!e.tipo || tipos.includes(e.tipo)) return { error: err('Evidencia repetida o sin tipo', '22023') };
      if (!String(e.path || '').startsWith(d.cliente_rfc + '/' + d.id + '/identidad/')) return { error: err('La foto no está en la carpeta del documento', '22023') };
      tipos.push(e.tipo);
    }
    if (!tipos.includes('identificacion_frente') || !tipos.includes('selfie')) return { error: err('Faltan la foto de la identificación o la selfie', '22023') };
  } else if (Array.isArray(ev) && ev.length) {
    return { error: err('Este documento no lleva fotos de identidad', '22023') };
  }
  guardFirmante({ ...f }, Object.assign(f, { estado: p.p_tipo }));
  if (p.p_tipo === 'firmado') f.firmado_en = ahora();
  insertar('firma_simple_eventos', {
    documento_id: d.id, firmante_id: f.id, tipo: p.p_tipo, ip: p.p_ip, user_agent: p.p_user_agent, documento_sha256: p.p_documento_sha256,
    firma_path: p.p_firma_path, firma_sha256: p.p_firma_sha256, nombre_escrito: p.p_nombre_escrito, texto_conformidad: p.p_texto, texto_version: p.p_texto_version, motivo: p.p_motivo,
  });
  if (p.p_tipo === 'firmado' && d.nivel === 'identidad') {
    for (const e of ev) insertar('firma_simple_evidencias', { documento_id: d.id, firmante_id: f.id, tipo: e.tipo, origen: e.origen, path: e.path, sha256: e.sha256, bytes: e.bytes, mime: e.mime });
  }
  if (p.p_tipo === 'rechazado') { Object.assign(d, { estado: 'rechazado', motivo_cierre: p.p_motivo, cerrado_en: ahora() }); return { data: { resultado: 'ok', completo: false } }; }
  const faltan = DB.firma_simple_firmantes.filter((x) => x.documento_id === d.id && x.estado !== 'firmado').length;
  if (!faltan) {
    Object.assign(d, { estado: 'completo', cerrado_en: ahora() });
    insertar('firma_simple_eventos', { documento_id: d.id, tipo: 'completado', documento_sha256: p.p_documento_sha256 });
    return { data: { resultado: 'ok', completo: true } };
  }
  return { data: { resultado: 'ok', completo: false } };
}

const storage = {
  from: (bucket) => (bucket === 'expedientes' ? {
    upload: async (path, buf, opts) => {
      if (estado.fallaExpediente) return { error: { message: 'falla simulada' } };
      if (EXPEDIENTES.has(path) && !(opts && opts.upsert)) return { error: { message: 'The resource already exists', statusCode: '409' } };
      EXPEDIENTES.set(path, Buffer.from(buf));
      return { data: { path }, error: null };
    },
  } : {
    upload: async (path, buf, opts) => {
      if (bucket !== 'firma-simple') return { error: { message: 'Bucket not found' } };
      if (STORAGE.has(path) && !(opts && opts.upsert)) return { error: { message: 'The resource already exists' } };
      STORAGE.set(path, Buffer.from(buf));
      return { data: { path }, error: null };
    },
    download: async (path) => {
      if (!STORAGE.has(path)) return { data: null, error: { message: 'Object not found' } };
      const b = STORAGE.get(path);
      return { data: { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }, error: null };
    },
    createSignedUrl: async (path, segundos, opts) => {
      if (!STORAGE.has(path)) return { data: null, error: { message: 'Object not found' } };
      const base = process.env.FS_STORAGE_ORIGEN || 'http://storage.test';
      return { data: { signedUrl: `${base}/storage/v1/object/sign/firma-simple/${path.split('/').map(encodeURIComponent).join('/')}?token=x&exp=${segundos}${opts && opts.download ? '&download=' + encodeURIComponent(opts.download) : ''}` }, error: null };
    },
  }),
};

const fake = {
  createClient: () => ({
    from: q,
    rpc: async (nombre, params) => (nombre === 'firma_simple_registrar' ? registrar(params) : { data: null, error: err('no existe', '42883') }),
    storage,
    auth: {
      getUser: async () => (estado.usuario ? { data: { user: estado.usuario }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }),
      admin: { getUserById: async () => ({ data: { user: null }, error: null }) },
    },
  }),
};

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@supabase/supabase-js') return fake;
  if (req === './_rate-limiter') return { checkRateLimit: async () => ({ limited: false }) };
  return origLoad.call(this, req, ...rest);
};
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
const privado = require('../netlify/functions/firma-simple.js').handler;
const publico = require('../netlify/functions/firma-simple-publico.js').handler;
Module._load = origLoad;

function reiniciar() {
  for (const k of Object.keys(DB)) DB[k].length = 0;
  STORAGE.clear(); EXPEDIENTES.clear();
  estado.fallaExpediente = false;
  estado.usuario = null; estado.sinTabla = false; estado.sinIdentidad = false; estado.reloj = null; estado.llamadasRpc = [];
}

async function silencio(fn) {
  const l = console.log, e = console.error, w = console.warn, i = console.info;
  console.log = console.error = console.warn = console.info = () => {};
  try { return await fn(); } finally { console.log = l; console.error = e; console.warn = w; console.info = i; }
}

async function llamarPrivado(usuario, body) {
  estado.usuario = usuario || null;
  const r = await silencio(() => privado({
    httpMethod: 'POST', headers: { origin: 'https://clicklaboral.mx', authorization: usuario ? 'Bearer t' : '', 'x-forwarded-for': '10.0.0.1', 'user-agent': 'Prueba RH' },
    queryStringParameters: {}, body: JSON.stringify(body),
  }));
  return { status: r.statusCode, body: JSON.parse(r.body) };
}

async function llamarPublico(metodo, { t, body, ip = '200.1.2.3', ua = 'Mozilla/5.0 (iPhone) Prueba' } = {}) {
  const r = await silencio(() => publico({
    httpMethod: metodo, headers: { origin: 'https://clicklaboral.mx', 'x-forwarded-for': ip, 'user-agent': ua },
    queryStringParameters: metodo === 'GET' ? { t } : {}, body: metodo === 'POST' ? JSON.stringify({ t, ...body }) : null,
  }));
  return { status: r.statusCode, body: JSON.parse(r.body) };
}

module.exports = { DB, STORAGE, EXPEDIENTES, estado, reiniciar, llamarPrivado, llamarPublico, privado, publico };
