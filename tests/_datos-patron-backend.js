// tests/_datos-patron-backend.js
//
// netlify/functions/datos-patron.js con Supabase simulado en memoria (con las
// reglas de versión y bitácora de la migración 20261218110000_datos_patron.sql).
// Lo usan tests/datos-patron.test.js y tests/recibos-navegador.test.js.

'use strict';

const Module = require('module');

const DB = {
  cliente_datos_patron: [], cliente_datos_patron_bitacora: [],
  checador_config: [], despacho_clientes: [], clientes: [], clientes_billing: [], despachos: [],
};
const USUARIOS_AUTH = {}; // id → user (para auth.admin.getUserById)
const estado = { usuario: null, sinTabla: false };
const errTabla = { code: 'PGRST205', message: "Could not find the table 'public.cliente_datos_patron'" };
let seq = 0;
const ahora = () => new Date(Date.UTC(2026, 11, 18, 16, 0, seq++)).toISOString();

function q(tabla) {
  const filtros = []; let op = null, valores = null, unico = false, limite = Infinity, conteo = false;
  const o = {
    select(_c, opts) { if (opts && opts.count) conteo = true; return o; }, order() { return o; }, limit(n) { limite = n; return o; },
    eq(c, v) { filtros.push(r => r[c] === v); return o; },
    in(c, v) { filtros.push(r => v.includes(r[c])); return o; },
    single() { unico = true; return o; }, maybeSingle() { unico = true; return o; },
    upsert(v) { op = 'upsert'; valores = v; return o; },
    then(res, rej) {
      const esNueva = /cliente_datos_patron/.test(tabla);
      if (estado.sinTabla && esNueva) return Promise.resolve({ data: null, error: errTabla }).then(res, rej);
      const t = DB[tabla];
      let data;
      if (op === 'upsert') {
        const i = t.findIndex(x => x.cliente_rfc === valores.cliente_rfc);
        if (tabla === 'cliente_datos_patron') {
          if (i >= 0) {
            const cambio = JSON.stringify(t[i].datos) !== JSON.stringify(valores.datos);
            t[i] = { ...t[i], ...valores, version: t[i].version + (cambio ? 1 : 0), actualizado_en: ahora() };
            if (cambio) DB.cliente_datos_patron_bitacora.push({ operacion: 'UPDATE', cliente_rfc: t[i].cliente_rfc, version: t[i].version, datos: t[i].datos, hecho_por: t[i].actualizado_por, hecho_en: t[i].actualizado_en });
            data = t[i];
          } else {
            data = { ...valores, version: 1, actualizado_en: ahora() }; t.push(data);
            DB.cliente_datos_patron_bitacora.push({ operacion: 'INSERT', cliente_rfc: data.cliente_rfc, version: 1, datos: data.datos, hecho_por: data.actualizado_por, hecho_en: data.actualizado_en });
          }
        } else {
          if (i >= 0) t[i] = { ...t[i], ...valores }; else t.push({ ...valores });
          data = valores;
        }
      } else {
        let filas = t.filter(r => filtros.every(fn => fn(r)));
        if (tabla === 'cliente_datos_patron_bitacora') filas = filas.slice().reverse();
        filas = filas.slice(0, limite);
        if (conteo) return Promise.resolve({ data: null, count: filas.length, error: null }).then(res, rej);
        data = unico ? (filas[0] || null) : filas;
      }
      return Promise.resolve({ data, error: null }).then(res, rej);
    },
  };
  return o;
}
const fake = {
  createClient: () => ({
    from: q,
    auth: {
      getUser: async () => (estado.usuario ? { data: { user: estado.usuario }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }),
      admin: { getUserById: async id => ({ data: { user: USUARIOS_AUTH[id] || null }, error: null }) },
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
const { handler } = require('../netlify/functions/datos-patron.js');
Module._load = origLoad;

function reiniciar() {
  for (const k of Object.keys(DB)) DB[k].length = 0;
  for (const k of Object.keys(USUARIOS_AUTH)) delete USUARIOS_AUTH[k];
  estado.usuario = null; estado.sinTabla = false;
}

async function llamar(metodo, { usuario, rfc, body } = {}) {
  estado.usuario = usuario || null;
  const l = console.log, e = console.error, w = console.warn, i = console.info;
  console.log = console.error = console.warn = console.info = () => {};
  try {
    const r = await handler({
      httpMethod: metodo, headers: { origin: 'https://clicklaboral.mx', authorization: usuario ? 'Bearer t' : '' },
      queryStringParameters: metodo === 'GET' ? { rfc } : {}, body: body ? JSON.stringify(body) : null,
    });
    return { status: r.statusCode, body: JSON.parse(r.body) };
  } finally { console.log = l; console.error = e; console.warn = w; console.info = i; }
}

module.exports = { DB, USUARIOS_AUTH, estado, handler, reiniciar, llamar };
