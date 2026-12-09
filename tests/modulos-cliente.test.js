// tests/modulos-cliente.test.js
//
// Módulos del portal por cliente o sucursal (modulos-cliente.js + _modulos.js).
//   node tests/modulos-cliente.test.js

'use strict';

const assert = require('assert');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

const DB = { cliente_modulos: [] };
const estado = { usuario: null, sinTabla: false };
const errTabla = { code: 'PGRST205', message: "Could not find the table 'public.cliente_modulos'" };
function q(tabla) {
  const filtros = []; const orden = []; let rango = null;
  const o = {
    select() { return o; },
    eq(c, v) { filtros.push(r => r[c] === v); return o; },
    in(c, v) { filtros.push(r => v.includes(r[c])); return o; },
    order(c) { orden.push(c); return o; },
    range(a, b) { rango = [a, b]; return o; },
    async upsert(rows) {
      if (estado.sinTabla) return { error: errTabla };
      for (const r of rows) {
        const i = DB[tabla].findIndex(x => x.cliente_rfc === r.cliente_rfc && x.modulo === r.modulo);
        if (i >= 0) DB[tabla][i] = r; else DB[tabla].push(r);
      }
      return { error: null };
    },
    then(res, rej) {
      if (estado.sinTabla) return Promise.resolve({ data: null, error: errTabla }).then(res, rej);
      let t = (DB[tabla] || []).filter(r => filtros.every(f => f(r)));
      if (orden.length) t = [...t].sort((a, b) => { for (const c of orden) { if (a[c] < b[c]) return -1; if (a[c] > b[c]) return 1; } return 0; });
      const ini = rango ? rango[0] : 0, fin = Math.min(rango ? rango[1] : Infinity, ini + 999);
      return Promise.resolve({ data: t.slice(ini, fin + 1), error: null }).then(res, rej);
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
const { handler } = require('../netlify/functions/modulos-cliente.js');
const { MODULOS } = require('../netlify/functions/_modulos.js');
const silencio = async p => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return await p; } finally { console.log = l; console.error = e; } };
const H = { origin: 'https://clicklaboral.mx', authorization: 'Bearer t' };
const get = async rfc => { const r = await silencio(handler({ httpMethod: 'GET', headers: H, queryStringParameters: { rfc } })); return { code: r.statusCode, ...JSON.parse(r.body) }; };
const post = async b => { const r = await silencio(handler({ httpMethod: 'POST', headers: H, body: JSON.stringify(b) })); return { code: r.statusCode, ...JSON.parse(r.body) }; };
const CLIENTE = { id: 'u1', user_metadata: { rfc: 'GNO150301AB1' } };
const ADMIN = { id: 'a1', user_metadata: { role: 'admin' } };

(async () => {
  console.log('modulos-cliente.js');

  await test('sin sesión → 401', async () => {
    estado.usuario = null;
    assert.strictEqual((await get('GNO150301AB1')).code, 401);
  });
  await test('sin renglones: módulos de siempre encendidos y NOM transporte apagado', async () => {
    estado.usuario = CLIENTE;
    const r = await get('GNO150301AB1');
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.modulos.nomtransporte, false);
    assert.strictEqual(r.modulos.checador, true);
    assert.strictEqual(Object.keys(r.modulos).length, MODULOS.length);
  });
  await test('un cliente no puede leer los módulos de otro RFC', async () => {
    estado.usuario = CLIENTE;
    assert.strictEqual((await get('OTR150301AB1')).code, 403);
  });
  await test('un cliente no puede cambiar módulos', async () => {
    estado.usuario = CLIENTE;
    const r = await post({ accion: 'guardar', rfcs: ['GNO150301AB1'], cambios: { nomtransporte: true } });
    assert.strictEqual(r.code, 403);
    assert.strictEqual(DB.cliente_modulos.length, 0);
  });
  await test('admin: módulo desconocido o valor no booleano → 400', async () => {
    estado.usuario = ADMIN;
    assert.strictEqual((await post({ accion: 'guardar', rfcs: ['GNO150301AB1'], cambios: { inventado: true } })).code, 400);
    assert.strictEqual((await post({ accion: 'guardar', rfcs: ['GNO150301AB1'], cambios: { checador: 'si' } })).code, 400);
    assert.strictEqual((await post({ accion: 'guardar', rfcs: ['GNO 1;drop'], cambios: { checador: true } })).code, 400);
  });
  await test('admin enciende NOM transporte en 2 sucursales: solo esas lo ven', async () => {
    estado.usuario = ADMIN;
    const r = await post({ accion: 'guardar', rfcs: ['GNO150301AB1', 'gno150301ab1-s02'], cambios: { nomtransporte: true } });
    assert.strictEqual(r.code, 200, JSON.stringify(r));
    estado.usuario = CLIENTE;
    assert.strictEqual((await get('GNO150301AB1')).modulos.nomtransporte, true);
    estado.usuario = { id: 'u3', user_metadata: { rfc: 'GNO150301AB1-S03' } };
    assert.strictEqual((await get('GNO150301AB1-S03')).modulos.nomtransporte, false);
    estado.usuario = { id: 'u2', user_metadata: { rfc: 'GNO150301AB1-S02' } };
    assert.strictEqual((await get('GNO150301AB1-S02')).modulos.nomtransporte, true);
  });
  await test('admin apaga el checador a una sucursal sin tocar lo demás', async () => {
    estado.usuario = ADMIN;
    await post({ accion: 'guardar', rfcs: ['GNO150301AB1-S02'], cambios: { checador: false } });
    const r = await post({ accion: 'leer', rfcs: ['GNO150301AB1', 'GNO150301AB1-S02', 'GNO150301AB1-S03'] });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.catalogo.length, MODULOS.length);
    assert.deepStrictEqual([r.porRfc['GNO150301AB1'].checador, r.porRfc['GNO150301AB1-S02'].checador, r.porRfc['GNO150301AB1-S03'].checador], [true, false, true]);
    assert.strictEqual(r.porRfc['GNO150301AB1-S02'].nomtransporte, true);
  });
  await test('más de 200 claves en una operación → 400', async () => {
    estado.usuario = ADMIN;
    const rfcs = Array.from({ length: 201 }, (_, i) => 'GNO150301AB1-S' + String(i + 2).padStart(3, '0'));
    assert.strictEqual((await post({ accion: 'leer', rfcs })).code, 400);
  });
  await test('sin la migración: el portal recibe los valores por omisión y guardar avisa', async () => {
    estado.sinTabla = true;
    estado.usuario = CLIENTE;
    const g = await get('GNO150301AB1');
    assert.strictEqual(g.code, 200);
    assert.strictEqual(g.fuente, 'default');
    assert.strictEqual(g.modulos.nomtransporte, false);
    estado.usuario = ADMIN;
    const l = await post({ accion: 'leer', rfcs: ['GNO150301AB1'] });
    assert.strictEqual(l.falta_migracion, true);
    const s = await post({ accion: 'guardar', rfcs: ['GNO150301AB1'], cambios: { nomtransporte: true } });
    assert.strictEqual(s.code, 503);
    assert.ok(/migraci/.test(s.error));
    estado.sinTabla = false;
  });

  await test('el menú del portal y el catálogo tienen los mismos módulos, con el mismo valor por omisión', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'portal-cliente.html'), 'utf8');
    const enMenu = {};
    for (const m of html.matchAll(/<div class="nav-item" data-modulo="([a-z0-9_]+)"( hidden)?/g)) enMenu[m[1]] = !m[2];
    assert.deepStrictEqual(Object.keys(enMenu).sort(), MODULOS.map(m => m.clave).sort());
    for (const m of MODULOS) assert.strictEqual(enMenu[m.clave], m.default, m.clave);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
