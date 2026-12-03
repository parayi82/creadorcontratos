// tests/reporte-asistencias.test.js
//
// Reporte de asistencias con una plantilla de más de 1,000 trabajadores.
// Antes, trabajadores y asistencias se leían sin paginar: PostgREST regresa
// máximo 1,000 renglones, así que el reporte dejaba fuera a trabajadores y
// rellenaba los días no leídos como 'sin_registro' (faltas falsas).
// No requiere red ni credenciales:
//   node tests/reporte-asistencias.test.js
// Con REPORTE_PATH=<ruta> corre contra otra versión del handler.

'use strict';

const assert = require('assert');
const path   = require('path');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

(async () => {
  console.log('reporte-asistencias.js (Supabase simulado, máx. 1,000 renglones por respuesta)');
  const RFC = 'GNO150301AB1-S02';
  const N = 1200;
  const DESDE = '2026-11-02', HASTA = '2026-11-06'; // lunes a viernes, sin festivos
  const dias = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
  const DB = { trabajadores: [], asistencias: [], marcaciones: [], consentimientos_trabajador: [] };
  for (let i = 0; i < N; i++) {
    const id = 't' + String(i).padStart(5, '0');
    DB.trabajadores.push({ id, cliente_rfc: RFC, nombre: 'Trabajador ' + String(i).padStart(5, '0'), activo: true, fecha_ingreso: '2025-01-01', dias_descanso: [0, 6] });
    for (const f of dias) DB.asistencias.push({ trabajador_id: id, cliente_rfc: RFC, fecha: f, status: 'presente' });
  }
  let maxIn = 0;
  function q(tabla) {
    const filtros = []; let rango = null; const orden = [];
    const o = {
      select() { return o; },
      eq(c, v) { filtros.push(r => r[c] === v); return o; },
      in(c, v) { maxIn = Math.max(maxIn, v.length); filtros.push(r => v.includes(r[c])); return o; },
      gte(c, v) { filtros.push(r => r[c] >= v); return o; },
      lte(c, v) { filtros.push(r => r[c] <= v); return o; },
      order(c) { orden.push(c); return o; },
      range(a, b) { rango = [a, b]; return o; },
      then(res, rej) {
        let t = (DB[tabla] || []).filter(r => filtros.every(f => f(r)));
        if (orden.length) t = [...t].sort((a, b) => { for (const c of orden) { if (a[c] < b[c]) return -1; if (a[c] > b[c]) return 1; } return 0; });
        const ini = rango ? rango[0] : 0;
        const fin = Math.min(rango ? rango[1] : Infinity, ini + 999); // tope de PostgREST
        return Promise.resolve({ data: t.slice(ini, fin + 1), error: null }).then(res, rej);
      },
    };
    return o;
  }
  const usuario = { id: 'u1', user_metadata: { rfc: RFC } };
  const fake = { createClient: () => ({ from: q, auth: { getUser: async () => ({ data: { user: usuario }, error: null }) } }) };
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === '@supabase/supabase-js') return fake;
    if (req === './_rate-limiter') return { checkRateLimit: async () => ({ limited: false }), rateLimitResponse: () => ({ statusCode: 429 }) };
    return origLoad.call(this, req, ...rest);
  };
  process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
  const { handler } = require(process.env.REPORTE_PATH ? path.resolve(process.env.REPORTE_PATH) : '../netlify/functions/reporte-asistencias.js');
  const llamar = async b => { const r = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ desde: DESDE, hasta: HASTA, ...b }) }); return { code: r.statusCode, ...JSON.parse(r.body) }; };
  const sinRegistro = j => Object.values(j.registros || {}).reduce((s, m) => s + Object.values(m).filter(r => r.status === 'sin_registro').length, 0);
  const presentes = j => Object.values(j.registros || {}).reduce((s, m) => s + Object.values(m).filter(r => r.status === 'presente').length, 0);

  const todo = await llamar({});
  await test(`una sola llamada incluye a los ${N.toLocaleString('es-MX')} trabajadores`, () => {
    assert.strictEqual(todo.code, 200, JSON.stringify(todo).slice(0, 200));
    assert.strictEqual(todo.trabajadores.length, N);
  });
  await test('ninguna asistencia registrada se convierte en "sin registro" (faltas falsas)', () => {
    assert.strictEqual(presentes(todo), N * dias.length);
    assert.strictEqual(sinRegistro(todo), 0);
  });
  await test('ningún .in() lleva más de 150 ids (cabe en la URL)', () => {
    assert.ok(maxIn <= 150, `un .in() llevó ${maxIn} ids`);
  });

  await test('por bloques: 200 + 200 + … cubren a todos, sin repetir, con siguiente_offset', async () => {
    const vistos = new Set(); let off = 0, vueltas = 0, total = 0;
    while (off !== null && vueltas < 20) {
      const j = await llamar({ offset_trabajadores: off, limite_trabajadores: 200 });
      assert.strictEqual(j.code, 200);
      total = j.total_trabajadores;
      j.trabajadores.forEach(t => { assert.ok(!vistos.has(t.id), 'repetido ' + t.id); vistos.add(t.id); });
      assert.strictEqual(sinRegistro(j), 0);
      off = j.siguiente_offset; vueltas++;
    }
    assert.strictEqual(total, N);
    assert.strictEqual(vistos.size, N);
    assert.strictEqual(vueltas, 6);
  });

  await test('un trabajador: sigue funcionando igual', async () => {
    const j = await llamar({ trabajador_id: 't00999' });
    assert.strictEqual(j.trabajadores.length, 1);
    assert.strictEqual(Object.keys(j.registros.t00999).length, dias.length);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
