// tests/_plantillas-backend.js
//
// netlify/functions/plantillas-cliente.js con Supabase simulado en memoria
// (con las reglas de versión y bitácora de la migración). Lo usan
// tests/plantillas-cliente.test.js y tests/plantillas-cliente-navegador.test.js.

'use strict';

const Module = require('module');

// ── Supabase simulado (con las reglas de versión de la migración) ───────────
const DB = { plantillas_cliente_valores: [], plantillas_cliente_clausulas: [], plantillas_cliente_bitacora: [] };
const estado = { usuario: null, sinTabla: false };
const errTabla = { code: 'PGRST205', message: "Could not find the table 'public.plantillas_cliente_valores'" };
let seq = 0;
const ahora = () => new Date(Date.UTC(2026, 11, 18, 16, 0, seq++)).toISOString();
function bitacora(tabla, op, fila) {
  DB.plantillas_cliente_bitacora.push({ id: DB.plantillas_cliente_bitacora.length + 1, tabla, operacion: op, cliente_rfc: fila.cliente_rfc,
    documento: fila.documento, version: fila.version, datos: { ...fila }, hecho_en: fila.actualizado_en });
}
function q(tabla) {
  const filtros = []; let op = null, valores = null, unico = false, limite = Infinity;
  const o = {
    select() { return o; }, order() { return o; }, limit(n) { limite = n; return o; },
    eq(c, v) { filtros.push(r => r[c] === v); return o; },
    in(c, v) { filtros.push(r => v.includes(r[c])); return o; },
    single() { unico = true; return o; }, maybeSingle() { unico = true; return o; },
    upsert(v) { op = 'upsert'; valores = v; return o; },
    insert(v) { op = 'insert'; valores = v; return o; },
    update(v) { op = 'update'; valores = v; return o; },
    then(res, rej) {
      if (estado.sinTabla) return Promise.resolve({ data: null, error: errTabla }).then(res, rej);
      const t = DB[tabla];
      let data;
      if (op === 'upsert') {
        const i = t.findIndex(x => x.cliente_rfc === valores.cliente_rfc && x.documento === valores.documento);
        if (i >= 0) {
          const cambio = JSON.stringify(t[i].valores) !== JSON.stringify(valores.valores);
          t[i] = { ...t[i], ...valores, version: t[i].version + (cambio ? 1 : 0), actualizado_en: ahora() };
          if (cambio) bitacora(tabla, 'UPDATE', t[i]);
          data = t[i];
        } else { data = { ...valores, version: 1, actualizado_en: ahora() }; t.push(data); bitacora(tabla, 'INSERT', data); }
      } else if (op === 'insert') {
        const tt = ahora();
        data = { id: '00000000-0000-4000-8000-' + String(t.length + 1).padStart(12, '0'), orden: 100, activo: true, ...valores, version: 1, creado_en: tt, actualizado_en: tt };
        t.push(data); bitacora(tabla, 'INSERT', data);
      } else if (op === 'update') {
        const f = t.find(r => filtros.every(fn => fn(r)));
        if (f) { Object.assign(f, valores, { version: f.version + 1, actualizado_en: ahora() }); bitacora(tabla, 'UPDATE', f); }
        data = f || null;
      } else {
        const filas = t.filter(r => filtros.every(fn => fn(r))).slice(0, limite);
        data = unico ? (filas[0] || null) : filas;
      }
      return Promise.resolve({ data, error: null }).then(res, rej);
    },
  };
  return o;
}
const fake = { createClient: () => ({ from: q, auth: { getUser: async () => (estado.usuario ? { data: { user: estado.usuario }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }) } }) };
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@supabase/supabase-js') return fake;
  if (req === './_rate-limiter') return { checkRateLimit: async () => ({ limited: false }) };
  return origLoad.call(this, req, ...rest);
};
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
const { handler } = require('../netlify/functions/plantillas-cliente.js');
Module._load = origLoad;

module.exports = { DB, estado, handler };
