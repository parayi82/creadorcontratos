// tests/mutar-datos-select.test.js
//
// Lectura paginada por el proxy mutar-datos-cliente (lo usan las cuentas de
// despacho/matriz). PostgREST regresa máximo 1,000 renglones; el proxy acepta
// limit + offset + count y desempata por id para que las páginas no se
// traslapen cuando hay nombres repetidos.
//   node tests/mutar-datos-select.test.js

'use strict';

const assert = require('assert');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

(async () => {
  console.log('mutar-datos-cliente select (Supabase simulado, máx. 1,000 por respuesta)');
  const RFC = 'GNO150301AB1-S02';
  const DB = { trabajadores: [], despachos: [{ id: 'd1', auth_user_id: 'u1', activo: true }], despacho_clientes: [{ despacho_id: 'd1', cliente_rfc: RFC, activo: true }] };
  // 2,500 trabajadores con nombres repetidos de 5 en 5
  for (let i = 0; i < 2500; i++) DB.trabajadores.push({ id: 'id' + String(i).padStart(5, '0'), cliente_rfc: RFC, nombre: 'N' + String(Math.floor(i / 5)).padStart(4, '0'), activo: true, fecha_baja: null });
  function q(tabla) {
    const filtros = []; const orden = []; let rango = null, lim = null, cuenta = false, unico = false;
    const o = {
      select(_c, opts) { if (opts?.count) cuenta = true; return o; },
      eq(c, v) { filtros.push(r => r[c] === v); return o; },
      is(c, v) { filtros.push(r => (r[c] ?? null) === v); return o; },
      order(c, opt) { orden.push([c, opt?.ascending === false ? -1 : 1]); return o; },
      range(a, b) { rango = [a, b]; return o; },
      limit(n) { lim = n; return o; },
      maybeSingle() { unico = true; return o; },
      then(res, rej) {
        let t = (DB[tabla] || []).filter(r => filtros.every(f => f(r)));
        const total = t.length;
        if (orden.length) t = [...t].sort((a, b) => { for (const [c, d] of orden) { if (a[c] < b[c]) return -d; if (a[c] > b[c]) return d; } return 0; });
        // Sin orden total, PostgreSQL no garantiza el orden: se simula barajando empates
        if (!orden.some(([c]) => c === 'id')) t = t.map((r, i) => [r, i % 7]).sort((a, b) => (a[0].nombre < b[0].nombre ? -1 : a[0].nombre > b[0].nombre ? 1 : a[1] - b[1])).map(x => x[0]);
        const ini = rango ? rango[0] : 0;
        const fin = Math.min(rango ? rango[1] : (lim ? lim - 1 : Infinity), ini + 999);
        if (unico) return Promise.resolve({ data: t[0] || null, error: null }).then(res, rej);
        return Promise.resolve({ data: t.slice(ini, fin + 1), error: null, count: cuenta ? total : null }).then(res, rej);
      },
    };
    return o;
  }
  const fake = { createClient: () => ({ from: q, auth: { getUser: async () => ({ data: { user: { id: 'u1', user_metadata: { tipo: 'despacho' } } }, error: null }) } }) };
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === '@supabase/supabase-js') return fake;
    if (req === './_rate-limiter') return { checkRateLimit: async () => ({ limited: false }), rateLimitResponse: () => ({ statusCode: 429 }) };
    return origLoad.call(this, req, ...rest);
  };
  process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
  const { handler } = require('../netlify/functions/mutar-datos-cliente.js');
  const pedir = async extra => {
    const r = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ tabla: 'trabajadores', accion: 'select', cliente_rfc: RFC, columnas: 'id,nombre', filtros: { activo: true }, order: { campo: 'nombre', asc: true }, ...extra }) });
    return JSON.parse(r.body);
  };

  await test('por páginas de 1,000 (offset) se leen los 2,500, sin repetidos', async () => {
    const vistos = new Set(); let total = 0;
    for (let off = 0; off < 10000; off += 1000) {
      const r = await pedir({ limit: 1000, offset: off });
      assert.ok(r.ok, JSON.stringify(r));
      r.data.forEach(t => { assert.ok(!vistos.has(t.id), 'repetido ' + t.id); vistos.add(t.id); });
      total += r.data.length;
      if (r.data.length < 1000) break;
    }
    assert.strictEqual(total, 2500);
    assert.strictEqual(vistos.size, 2500);
  });

  await test('count:true regresa el total real', async () => {
    const r = await pedir({ limit: 100, offset: 0, count: true });
    assert.strictEqual(r.count, 2500);
    assert.strictEqual(r.data.length, 100);
  });

  await test('sin limit se comporta como antes (una sola respuesta)', async () => {
    const r = await pedir({});
    assert.strictEqual(r.data.length, 1000);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
