// tests/_pagos-transferencia-backend.js
//
// netlify/functions/pago-transferencia.js con Supabase simulado en memoria:
// pagos_transferencia (con las reglas del trigger de la migración
// 20261222100000_pagos_transferencia.sql), clientes_billing, Storage y
// auth.admin. Lo usan tests/pago-transferencia.test.js y
// tests/pago-transferencia-navegador.test.js.

'use strict';

const Module = require('module');
const crypto = require('crypto');

const DB = { pagos_transferencia: [], pagos_transferencia_bitacora: [], clientes_billing: [], despacho_clientes: [], despachos: [] };
const STORAGE = new Map();
const USUARIOS = new Map(); // id → user
const CORREOS = [];
const estado = { usuario: null, sinTabla: false, refs: [] };
const err = (m, code = '42501') => ({ code, message: m });
const errTabla = { code: 'PGRST205', message: "Could not find the table 'public.pagos_transferencia' in the schema cache" };

const FIJOS = ['id', 'referencia', 'tipo', 'cliente_rfc', 'monto', 'plan', 'empresa', 'email', 'contacto', 'codigo_referido', 'registrado_por', 'ip', 'creado_en'];
function guardPago(viejo, nuevo) {
  for (const c of FIJOS) if (nuevo[c] !== viejo[c]) return err('Los datos del pago no se cambian');
  if (viejo.auth_user_id && nuevo.auth_user_id !== viejo.auth_user_id) return err('La cuenta del pago ya quedó anotada');
  if (viejo.estado !== 'pendiente') {
    const a = { ...viejo, auth_user_id: null }, b = { ...nuevo, auth_user_id: null };
    if (JSON.stringify(a) !== JSON.stringify(b)) return err('Este pago ya quedó como ' + viejo.estado + ' y no se puede cambiar');
    return null;
  }
  if (viejo.comprobante_path && nuevo.comprobante_path !== viejo.comprobante_path) return err('El comprobante ya se subió');
  if (!viejo.comprobante_path && nuevo.comprobante_path) nuevo.comprobante_en = new Date().toISOString();
  if (nuevo.estado !== 'pendiente') {
    if (!nuevo.resuelto_por) return err('Falta quién resolvió el pago', '23514');
    if (nuevo.estado === 'confirmado' && !(nuevo.monto_recibido > 0 && nuevo.fecha_pago)) return err('Para confirmar hacen falta el monto recibido y la fecha del pago', '23514');
    if (nuevo.estado === 'rechazado' && String(nuevo.motivo_rechazo || '').trim().length < 5) return err('Para rechazar hace falta el motivo', '23514');
    nuevo.resuelto_en = new Date().toISOString();
  }
  return null;
}

function insertar(tabla, fila) {
  const f = { ...fila };
  if (tabla === 'pagos_transferencia') {
    if (!/^\d{7}$/.test(f.referencia)) return err('violates check constraint "pagos_transferencia_referencia_valida"', '23514');
    if (DB.pagos_transferencia.some((x) => x.referencia === f.referencia)) return err('duplicate key value violates unique constraint "pagos_transferencia_referencia_key"', '23505');
    if (f.tipo === 'alta' && DB.pagos_transferencia.some((x) => x.tipo === 'alta' && x.estado === 'pendiente' && x.cliente_rfc === f.cliente_rfc)) {
      return err('duplicate key value violates unique constraint "ux_pagos_transferencia_alta_pendiente"', '23505');
    }
    if (f.estado && f.estado !== 'pendiente') return err('Un pago nuevo entra como pendiente');
    Object.assign(f, {
      id: crypto.randomUUID(), estado: 'pendiente', comprobante_path: null, comprobante_sha256: null, comprobante_en: null,
      monto_recibido: null, fecha_pago: null, clave_rastreo: null, nota: null, motivo_rechazo: null, resuelto_por: null,
      resuelto_en: null, auth_user_id: null, registrado_por: null, ip: null, codigo_referido: null, contacto: null,
    }, fila, { creado_en: new Date(Date.now() + DB.pagos_transferencia.length).toISOString() });
  }
  DB[tabla].push(f);
  return f;
}

function q(tabla) {
  const filtros = []; let op = 'select', valores = null, unico = false, estricto = false, limite = Infinity, orden = [], devolver = false, contar = false, cabeza = false;
  const o = {
    select(cols, opts) {
      if (op !== 'select') devolver = true;
      if (opts && opts.count) { contar = true; cabeza = !!opts.head; }
      return o;
    },
    order(c, opts) { orden.push([c, !(opts && opts.ascending === false)]); return o; },
    limit(n) { limite = n; return o; },
    eq(c, v) { filtros.push((r) => r[c] === v); return o; },
    is(c, v) { filtros.push((r) => (r[c] === null || r[c] === undefined) === (v === null)); return o; },
    in(c, v) { filtros.push((r) => v.includes(r[c])); return o; },
    single() { unico = true; estricto = true; return o; },
    maybeSingle() { unico = true; return o; },
    insert(v) { op = 'insert'; valores = v; return o; },
    update(v) { op = 'update'; valores = v; return o; },
    upsert(v) { op = 'upsert'; valores = v; return o; },
    delete() { op = 'delete'; return o; },
    then(res, rej) {
      const fin = (data, error, extra) => Promise.resolve({ data: error ? null : data, error: error || null, ...(extra || {}) }).then(res, rej);
      if (estado.sinTabla && /^pagos_transferencia/.test(tabla)) return fin(null, errTabla);
      const t = DB[tabla] || (DB[tabla] = []);
      if (op === 'insert') {
        const r = insertar(tabla, valores);
        if (r.code) return fin(null, r);
        return fin(unico ? { ...r } : (devolver ? [{ ...r }] : null));
      }
      if (op === 'upsert') {
        const i = t.findIndex((x) => x.rfc === valores.rfc);
        if (i >= 0) t[i] = { ...t[i], ...valores }; else t.push({ ...valores });
        return fin(null);
      }
      if (op === 'delete') return fin(null, err('Los pagos por transferencia no se borran'));
      let filas = t.filter((r) => filtros.every((fn) => fn(r)));
      if (op === 'update') {
        const hechos = [];
        for (const r of filas) {
          const nuevo = { ...r, ...valores };
          const e = tabla === 'pagos_transferencia' ? guardPago(r, nuevo) : null;
          if (e) return fin(null, e);
          DB.pagos_transferencia_bitacora.push({ pago_id: r.id, antes: { ...r }, estado: nuevo.estado });
          Object.assign(r, nuevo); hechos.push(r);
        }
        if (!devolver) return fin(null);
        filas = hechos;
      }
      if (contar && cabeza) return fin(null, null, { count: filas.length });
      for (const [c, asc] of orden.slice().reverse()) filas = filas.slice().sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
      filas = filas.slice(0, limite).map((r) => ({ ...r }));
      if (unico) {
        if (estricto && filas.length !== 1) return fin(null, { code: 'PGRST116', message: 'no rows' });
        return fin(filas[0] || null);
      }
      return fin(filas);
    },
  };
  return o;
}

const storage = {
  from: (bucket) => ({
    upload: async (path, buf, opts) => {
      if (bucket !== 'comprobantes-pago') return { error: { message: 'Bucket not found' } };
      if (STORAGE.has(path) && !(opts && opts.upsert)) return { error: { message: 'The resource already exists' } };
      STORAGE.set(path, { buf: Buffer.from(buf), tipo: opts && opts.contentType });
      return { data: { path }, error: null };
    },
    remove: async (paths) => { paths.forEach((p) => STORAGE.delete(p)); return { data: null, error: null }; },
    createSignedUrl: async (path, segundos) => {
      if (!STORAGE.has(path)) return { data: null, error: { message: 'Object not found' } };
      return { data: { signedUrl: (process.env.PT_STORAGE_ORIGEN || 'http://storage.test') + '/comprobante/' + path + '?exp=' + segundos }, error: null };
    },
  }),
};

const auth = {
  getUser: async () => (estado.usuario ? { data: { user: estado.usuario }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }),
  admin: {
    getUserById: async (id) => ({ data: { user: USUARIOS.get(id) || null }, error: null }),
    createUser: async (attrs) => {
      if ([...USUARIOS.values()].some((u) => u.email === attrs.email)) return { data: { user: null }, error: { message: 'A user with this email address has already been registered' } };
      const u = { id: crypto.randomUUID(), email: attrs.email, user_metadata: { ...attrs.user_metadata }, app_metadata: { ...(attrs.app_metadata || {}) }, password: attrs.password };
      USUARIOS.set(u.id, u);
      return { data: { user: u }, error: null };
    },
    updateUserById: async (id, attrs) => {
      const u = USUARIOS.get(id);
      if (!u) return { data: { user: null }, error: { message: 'not found' } };
      if (attrs.user_metadata) u.user_metadata = { ...attrs.user_metadata };
      if (attrs.app_metadata) u.app_metadata = { ...u.app_metadata, ...attrs.app_metadata };
      return { data: { user: u }, error: null };
    },
  },
};

const fake = { createClient: () => ({ from: q, storage, auth, rpc: async () => ({ data: null, error: err('no existe', '42883') }) }) };

// Resend simulado: guarda los correos
const fetchOriginal = global.fetch;
global.fetch = async (url, opts) => {
  if (String(url).startsWith('https://api.resend.com/')) {
    CORREOS.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ id: 'x' }) };
  }
  return fetchOriginal(url, opts);
};

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@supabase/supabase-js') return fake;
  if (req === './_rate-limiter') return { checkRateLimit: async (clave, nombre) => ({ limited: (estado.limitar || []).includes(nombre) }), rateLimitResponse: () => ({ statusCode: 429 }) };
  return origLoad.call(this, req, ...rest);
};
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
const handler = require('../netlify/functions/pago-transferencia.js').handler;
Module._load = origLoad;

function reiniciar() {
  for (const k of Object.keys(DB)) DB[k].length = 0;
  STORAGE.clear(); USUARIOS.clear(); CORREOS.length = 0;
  estado.usuario = null; estado.sinTabla = false; estado.limitar = [];
}

async function silencio(fn) {
  const l = console.log, e = console.error, w = console.warn, i = console.info;
  console.log = console.error = console.warn = console.info = () => {};
  try { return await fn(); } finally { console.log = l; console.error = e; console.warn = w; console.info = i; }
}

async function llamar(usuario, body, extra) {
  estado.usuario = usuario || null;
  const r = await silencio(() => handler({
    httpMethod: 'POST',
    headers: { origin: 'https://clicklaboral.mx', authorization: usuario ? 'Bearer t' : '', 'x-forwarded-for': '10.0.0.9' },
    queryStringParameters: {}, body: typeof body === 'string' ? body : JSON.stringify(body), ...(extra || {}),
  }));
  return { status: r.statusCode, body: JSON.parse(r.body) };
}

// Un PDF mínimo que pasa la revisión de bytes
function pdfFalso(bytes = 2048) {
  const b = Buffer.alloc(bytes, 0x20);
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
}

module.exports = { DB, STORAGE, USUARIOS, CORREOS, estado, reiniciar, llamar, handler, pdfFalso, silencio };
