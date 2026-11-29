// tests/deteccion-faltas.test.js
//
// Cierre diario de jornada con más de 1,000 trabajadores en la plataforma.
// Antes, la lectura de trabajadores no se paginaba: PostgREST regresa máximo
// 1,000 renglones, así que los trabajadores 1,001+ nunca recibían su registro
// del día (ni falta, ni descanso, ni vacaciones).
// No requiere red ni credenciales. Ejecutar con:
//   node tests/deteccion-faltas.test.js
// Con FALTAS_PATH=<ruta> corre contra otra versión del handler.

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
  console.log('deteccion-faltas.js (Supabase simulado, máx. 1,000 renglones por respuesta)');
  const N = 2500;
  const DB = { trabajadores: [], asistencias: [], vacaciones_programadas: [], alertas_laborales: [] };
  for (let i = 0; i < N; i++) {
    DB.trabajadores.push({ id: 't' + String(i).padStart(5, '0'), nombre: 'Trabajador ' + i, cliente_rfc: i < 1200 ? 'AAA010101AA1' : 'BBB010101BB2',
      fecha_ingreso: '2025-01-01', created_at: '2025-01-01T12:00:00Z', dias_descanso: [], activo: true });
  }
  let maxIn = 0, llamadasAlertas = 0;
  function q(tabla) {
    const filtros = []; let rango = null, orden = [];
    const o = {
      select() { return o; },
      eq(c, v) { filtros.push(r => r[c] === v); return o; },
      in(c, v) { maxIn = Math.max(maxIn, v.length); filtros.push(r => v.includes(r[c])); return o; },
      lte(c, v) { filtros.push(r => r[c] <= v); return o; },
      gte(c, v) { filtros.push(r => r[c] >= v); return o; },
      not(c, op, v) { filtros.push(r => r[c] != null); return o; },
      order(c) { orden.push(c); return o; },
      range(a, b) { rango = [a, b]; return o; },
      upsert(rows, opts) {
        rows = Array.isArray(rows) ? rows : [rows];
        if (tabla === 'alertas_laborales') llamadasAlertas++;
        for (const r of rows) {
          const k = tabla === 'asistencias' ? (x => x.trabajador_id === r.trabajador_id && x.fecha === r.fecha)
            : (x => x.cliente_rfc === r.cliente_rfc && x.tipo === r.tipo && x.trabajador_nombre === r.trabajador_nombre && x.fecha_alerta === r.fecha_alerta);
          const ex = DB[tabla].find(k);
          if (ex) { if (!opts?.ignoreDuplicates) Object.assign(ex, r); } else DB[tabla].push({ ...r });
        }
        return Promise.resolve({ error: null });
      },
      then(res, rej) {
        let t = DB[tabla].filter(r => filtros.every(f => f(r)));
        if (orden.length) t = [...t].sort((a, b) => { for (const c of orden) { if (a[c] < b[c]) return -1; if (a[c] > b[c]) return 1; } return 0; });
        const ini = rango ? rango[0] : 0;
        const fin = Math.min(rango ? rango[1] : Infinity, ini + 999);   // tope de PostgREST
        return Promise.resolve({ data: t.slice(ini, fin + 1), error: null }).then(res, rej);
      },
    };
    return o;
  }
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === '@supabase/supabase-js') return { createClient: () => ({ from: q }) };
    return origLoad.call(this, req, ...rest);
  };
  process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k'; process.env.CRON_SECRET = 's';
  const { handler } = require(process.env.FALTAS_PATH ? path.resolve(process.env.FALTAS_PATH) : '../netlify/functions/deteccion-faltas.js');

  // "Ayer" según CDMX, igual que la función
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = {}; fmt.formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  const b = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`); b.setUTCDate(b.getUTCDate() - 1);
  const ayer = b.toISOString().slice(0, 10);
  // 300 trabajadores (incluidos algunos después del 1,000) ya checaron ayer con retardo
  for (let i = 900; i < 1200; i++) DB.asistencias.push({ trabajador_id: 't' + String(i).padStart(5, '0'), cliente_rfc: 'AAA010101AA1', fecha: ayer, status: 'retraso' });

  const silenciar = console.log; console.log = () => {};
  let res;
  try { res = await handler({ httpMethod: 'GET', queryStringParameters: { secret: 's' }, headers: {} }); }
  finally { console.log = silenciar; }
  const body = JSON.parse(res.body);

  await test('responde 200 sin errores', () => {
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.deepStrictEqual(body.errores, []);
  });

  await test(`los ${N.toLocaleString('es-MX')} trabajadores quedan con registro de ayer (no solo los primeros 1,000)`, () => {
    const conRegistro = new Set(DB.asistencias.filter(a => a.fecha === ayer).map(a => a.trabajador_id));
    assert.strictEqual(conRegistro.size, N);
  });

  await test('no sobrescribe los registros que ya existían (los retardos siguen como retardo)', () => {
    const r = DB.asistencias.filter(a => a.fecha === ayer && a.status === 'retraso');
    assert.strictEqual(r.length, 300);
  });

  await test('alertas de retardo en lotes, una por trabajador', () => {
    assert.strictEqual(DB.alertas_laborales.length, 300);
    assert.ok(llamadasAlertas <= 1, `hizo ${llamadasAlertas} llamadas para 300 alertas`);
  });

  await test('ningún .in() lleva más de 150 ids (cabe en la URL)', () => {
    assert.ok(maxIn <= 150, `un .in() llevó ${maxIn} ids`);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
