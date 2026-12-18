// tests/_expediente-backend.js
//
// subir-archivo-expediente.js y guardar-documento-expediente.js (los reales)
// con Supabase simulado en memoria. Lo usan tests/carga-masiva.test.js y
// tests/carga-masiva-navegador.test.js.

'use strict';

const Module = require('module');

const DB = { trabajadores: [], documentos_identidad: [], documentos_expediente: [] };
const SUBIDOS = [];            // [{ path, bytes, contentType }]
const estado = { usuarios: {} }; // token → user

function q(tabla) {
  const filtros = []; let op = null, valores = null, unico = false;
  const o = {
    select() { return o; }, order() { return o; }, limit() { return o; },
    eq(c, v) { filtros.push(r => r[c] === v); return o; },
    maybeSingle() { unico = true; return o; }, single() { unico = true; return o; },
    insert(v) { op = 'insert'; valores = v; return o; },
    then(res, rej) {
      const t = DB[tabla] || (DB[tabla] = []);
      let data = null;
      if (op === 'insert') {
        data = { id: 'doc-' + (t.length + 1), created_at: new Date().toISOString(), ...valores };
        t.push(data);
      } else {
        const filas = t.filter(r => filtros.every(f => f(r)));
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
    auth: { getUser: async (tok) => (estado.usuarios[tok] ? { data: { user: estado.usuarios[tok] }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }) },
    storage: { from: () => ({
      upload: async (path, bytes, opts) => {
        if (SUBIDOS.some(s => s.path === path)) return { error: { message: 'The resource already exists' } };
        SUBIDOS.push({ path, bytes: Buffer.from(bytes), contentType: opts && opts.contentType });
        return { error: null };
      },
    }) },
  }),
};

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@supabase/supabase-js') return fake;
  if (req === './_rate-limiter') {
    return { checkRateLimit: async () => ({ limited: false }), rateLimitResponse: () => ({ statusCode: 429, body: '{}' }) };
  }
  return origLoad.call(this, req, ...rest);
};
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
const subir = require('../netlify/functions/subir-archivo-expediente.js');
const guardar = require('../netlify/functions/guardar-documento-expediente.js');
Module._load = origLoad;

function reiniciar() {
  DB.trabajadores.length = 0; DB.documentos_identidad.length = 0; DB.documentos_expediente.length = 0;
  SUBIDOS.length = 0; estado.usuarios = {};
}

module.exports = { DB, SUBIDOS, estado, reiniciar, subir: subir.handler, guardar: guardar.handler, rutaDentroDeCliente: subir.rutaDentroDeCliente };
