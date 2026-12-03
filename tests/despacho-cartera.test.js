// tests/despacho-cartera.test.js
//
// Alta de sucursales desde el panel de matriz (netlify/functions/despacho-cartera.js)
// contra un Supabase simulado. No requiere red ni credenciales:
//   node tests/despacho-cartera.test.js

'use strict';

const assert = require('assert');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

(async () => {
  console.log('despacho-cartera.js (Supabase simulado)');
  const DB = {
    despachos: [
      { id: 'dM', auth_user_id: 'uM', rango: '3-9', tipo: 'empresa', activo: true, max_clientes: null },
      { id: 'dD', auth_user_id: 'uD', rango: '3-9', tipo: 'contador', activo: true, max_clientes: null },
    ],
    despacho_clientes: [],
    trabajadores: [{ id: 'x1', cliente_rfc: 'OTR010101AA1' }],   // RFC de otra empresa con datos
  };
  function q(tabla) {
    const filtros = []; let cuenta = false, unico = false, op = null, payload = null, devolver = false;
    const fila = r => filtros.every(f => f(r));
    const o = {
      select(_c, opts) { if (op) devolver = true; if (opts?.head) cuenta = true; return o; },
      eq(c, v) { filtros.push(r => r[c] === v); return o; },
      like(c, v) { const re = new RegExp('^' + v.replace(/%/g, '.*') + '$'); filtros.push(r => re.test(r[c] || '')); return o; },
      order() { return o; },
      maybeSingle() { unico = true; return o; },
      upsert(row, opts) {
        const keys = opts.onConflict.split(',');
        const ex = DB[tabla].find(r => keys.every(k => r[k] === row[k]));
        if (ex) Object.assign(ex, row); else DB[tabla].push({ ...row });
        return Promise.resolve({ error: null });
      },
      update(p) { op = 'update'; payload = p; return o; },
      then(res, rej) {
        const t = DB[tabla].filter(fila);
        let out;
        if (op === 'update') { t.forEach(r => Object.assign(r, payload)); out = { data: devolver ? t : null, error: null }; }
        else if (cuenta) out = { count: t.length, error: null };
        else if (unico) out = { data: t[0] || null, error: null };
        else out = { data: t, error: null };
        return Promise.resolve(out).then(res, rej);
      },
    };
    return o;
  }
  const usuarios = { tM: { id: 'uM', user_metadata: { tipo: 'despacho' } }, tD: { id: 'uD', user_metadata: { tipo: 'despacho' } } };
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === '@supabase/supabase-js') return { createClient: () => ({ from: q, auth: { getUser: async t => ({ data: { user: usuarios[t] }, error: usuarios[t] ? null : { message: 'x' } }) } }) };
    if (req === './_rate-limiter') return { checkRateLimit: async () => ({ limited: false }), rateLimitResponse: () => ({ statusCode: 429 }) };
    return origLoad.call(this, req, ...rest);
  };
  process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
  const { handler } = require('../netlify/functions/despacho-cartera.js');
  const api = async (tok, b) => { const r = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer ' + tok }, body: JSON.stringify(b) }); return { code: r.statusCode, ...JSON.parse(r.body) }; };

  await test('matriz: la primera sucursal usa el RFC tal cual', async () => {
    const r = await api('tM', { accion: 'agregar', rfc: 'gno-150301-ab1', empresa: 'Grupo Norte SA de CV', sucursal: 'Matriz Monterrey', estado: 'Nuevo León' });
    assert.strictEqual(r.code, 200, JSON.stringify(r));
    assert.strictEqual(r.rfc, 'GNO150301AB1');
    const f = DB.despacho_clientes.find(x => x.cliente_rfc === 'GNO150301AB1');
    assert.strictEqual(f.rfc_fiscal, 'GNO150301AB1');
    assert.strictEqual(f.estado, 'Nuevo León');
  });

  await test('matriz: mismo RFC → clave interna -S02, luego -S03', async () => {
    const a = await api('tM', { accion: 'agregar', rfc: 'GNO150301AB1', empresa: 'Grupo Norte SA de CV', sucursal: 'Guadalajara' });
    const b = await api('tM', { accion: 'agregar', rfc: 'GNO150301AB1', empresa: 'Grupo Norte SA de CV', sucursal: 'Puebla' });
    assert.strictEqual(a.rfc, 'GNO150301AB1-S02');
    assert.strictEqual(b.rfc, 'GNO150301AB1-S03');
    assert.ok(a.clave_interna);
    assert.strictEqual(DB.despacho_clientes.find(x => x.cliente_rfc === 'GNO150301AB1-S03').rfc_fiscal, 'GNO150301AB1');
  });

  await test('matriz: con RFC repetido exige el nombre de la sucursal', async () => {
    const r = await api('tM', { accion: 'agregar', rfc: 'GNO150301AB1', empresa: 'Grupo Norte' });
    assert.strictEqual(r.code, 400);
  });

  await test('matriz: sin tope por plan (rango 3-9 no limita); 17 sucursales', async () => {
    for (let i = 4; i <= 17; i++) {
      const r = await api('tM', { accion: 'agregar', rfc: 'GNO150301AB1', empresa: 'Grupo Norte', sucursal: 'Sucursal ' + i });
      assert.strictEqual(r.code, 200, JSON.stringify(r));
    }
    assert.strictEqual(DB.despacho_clientes.filter(x => x.despacho_id === 'dM' && x.activo).length, 17);
  });

  await test('max_clientes fijado por el admin sí limita', async () => {
    DB.despachos[0].max_clientes = 17;
    const r = await api('tM', { accion: 'agregar', rfc: 'GNO150301AB1', empresa: 'Grupo Norte', sucursal: 'Dieciocho' });
    assert.strictEqual(r.code, 403);
    DB.despachos[0].max_clientes = null;
  });

  await test('despacho (no matriz): mismo RFC → 409 y el rango 3-9 sigue limitando', async () => {
    assert.strictEqual((await api('tD', { accion: 'agregar', rfc: 'AAA010101AA1', empresa: 'A' })).code, 200);
    assert.strictEqual((await api('tD', { accion: 'agregar', rfc: 'AAA010101AA1', empresa: 'A', sucursal: 'X' })).code, 409);
    for (let i = 2; i <= 9; i++) await api('tD', { accion: 'agregar', rfc: `AA${String.fromCharCode(64 + i)}010101AA1`, empresa: 'E' + i });
    assert.strictEqual((await api('tD', { accion: 'agregar', rfc: 'ZZZ010101AA1', empresa: 'Diez' })).code, 403);
  });

  await test('RFC de otra empresa con datos → 409 (lo vincula el asesor)', async () => {
    assert.strictEqual((await api('tM', { accion: 'agregar', rfc: 'OTR010101AA1', empresa: 'Otra' })).code, 409);
  });

  await test('reactivar una sucursal propia que ya tiene trabajadores sí se permite', async () => {
    DB.trabajadores.push({ id: 't9', cliente_rfc: 'GNO150301AB1' });
    await api('tM', { accion: 'quitar', rfc: 'GNO150301AB1' });
    const r = await api('tM', { accion: 'agregar', rfc: 'GNO150301AB1', empresa: 'Grupo Norte', sucursal: 'Matriz Monterrey' });
    assert.strictEqual(r.code, 200, JSON.stringify(r));
    assert.strictEqual(r.rfc, 'GNO150301AB1');
  });

  await test('actualizar: corrige datos de una sucursal propia y rechaza ajenas', async () => {
    const r = await api('tM', { accion: 'actualizar', rfc: 'GNO150301AB1-S02', estado: 'Jalisco', ciudad: 'Guadalajara', registro_patronal: 'y1234567890' });
    assert.strictEqual(r.code, 200, JSON.stringify(r));
    const f = DB.despacho_clientes.find(x => x.cliente_rfc === 'GNO150301AB1-S02');
    assert.strictEqual(f.estado, 'Jalisco');
    assert.strictEqual(f.registro_patronal, 'Y1234567890');
    assert.strictEqual((await api('tM', { accion: 'actualizar', rfc: 'AAA010101AA1', estado: 'X' })).code, 404);
  });

  await test('listar devuelve el tipo de cuenta y las columnas de sucursal', async () => {
    const r = await api('tM', { accion: 'listar' });
    assert.strictEqual(r.tipo, 'empresa');
    assert.strictEqual(r.clientes.length, 17);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
