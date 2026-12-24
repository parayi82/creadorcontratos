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

  // Menú agrupado por módulo (dic 2026): cada entrada lleva data-modulo y va
  // dentro del bloque data-seccion de su sección del catálogo.
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'portal-cliente.html'), 'utf8');
  const nav = html.slice(html.indexOf('<div class="sb-nav">'), html.indexOf('<div class="sb-scroll-hint"'));
  const C = require('../assets/js/modulos-catalogo.js');
  const entradas = [];   // { clave, oculta, seccion }
  for (const bloque of nav.split('<div class="sb-grupo').slice(1)) {
    const seccion = (bloque.match(/data-seccion="([a-z0-9_]+)"/) || [])[1];
    for (const m of bloque.matchAll(/<div class="nav-item"( [^>]*)?>/g)) {
      const attrs = m[1] || '';
      const clave = (attrs.match(/data-modulo="([a-z0-9_]+)"/) || [])[1];
      if (clave) entradas.push({ clave, oculta: / hidden[ >]/.test(attrs + '>'), seccion });
    }
  }

  await test('el menú del portal y el catálogo tienen los mismos módulos, con el mismo valor por omisión', () => {
    assert.deepStrictEqual([...new Set(entradas.map(e => e.clave))].sort(), MODULOS.map(m => m.clave).sort());
    for (const e of entradas) assert.strictEqual(!e.oculta, C.MODULO[e.clave].default, e.clave);
  });

  await test('cada entrada del menú está en el bloque de su sección y cada sección del catálogo tiene bloque', () => {
    for (const e of entradas) assert.strictEqual(e.seccion, C.MODULO[e.clave].seccion, e.clave);
    const bloques = [...nav.matchAll(/<div class="sb-grupo[^"]*" data-seccion="([a-z0-9_]+)"/g)].map(m => m[1]);
    assert.deepStrictEqual([...bloques].sort(), C.SECCIONES.map(s => s.clave).sort());
    // Las entradas que no son módulo (Inicio, catálogo, Mi cuenta) no llevan data-modulo
    assert.ok(/onclick="goPanel\('inicio'\)"/.test(nav) && /onclick="goPanel\('catalogo'\)"/.test(nav));
  });

  await test('las claves que ya existían no cambian ni cambian su valor por omisión', () => {
    const antes = { simulador: true, contratos_sector: true, reportes: true, firmas: true, compliance: true, alertas: true, comisiones: true, nom035: true, nomtransporte: false, corporativo: false, historial: true, generadores: true, firma_simple: true, solicitudes: true, expedientes: true, checador: true, psicometricas: true, auditor: true, calculadora: true, asistente: true };
    for (const [k, v] of Object.entries(antes)) {
      assert.ok(C.MODULO[k], 'falta la clave ' + k);
      assert.strictEqual(C.MODULO[k].default, v, k);
    }
  });

  await test('catálogo: claves únicas, secciones válidas y lo nuevo sin usar (IA o en desarrollo) apagado', () => {
    assert.strictEqual(new Set(C.MODULOS.map(m => m.clave)).size, C.MODULOS.length);
    assert.strictEqual(new Set(C.SECCIONES.map(s => s.clave)).size, C.SECCIONES.length);
    for (const m of C.MODULOS) {
      assert.ok(C.SECCION[m.seccion], m.clave + ': sección ' + m.seccion);
      assert.ok(['disponible', 'desarrollo'].includes(m.estado), m.clave);
      if (m.estado === 'desarrollo' || m.ia) assert.strictEqual(m.default, false, m.clave);
    }
    for (const s of C.SECCIONES) {
      assert.ok(C.modulosDeSeccion(s.clave).length, 'sección sin módulos: ' + s.clave);
      assert.ok(s.resumen && Array.isArray(s.incluye) && s.incluye.length, 'sección sin descripción: ' + s.clave);
      if (s.estado === 'desarrollo') assert.ok(C.modulosDeSeccion(s.clave).every(m => m.estado === 'desarrollo'), s.clave);
    }
    // Una entrada en desarrollo dentro de una sección que ya se usa explica qué traerá
    for (const m of C.MODULOS) if (m.estado === 'desarrollo' && C.SECCION[m.seccion].estado !== 'desarrollo') assert.ok(m.detalle && m.detalle.length, m.clave);
  });

  await test('paquetes: cada uno incluye al anterior, empieza por el reloj checador y el último lo tiene todo', () => {
    let prev = [];
    for (const p of C.PAQUETES) {
      for (const s of p.secciones) assert.ok(C.SECCION[s], p.clave + ': ' + s);
      for (const s of prev) assert.ok(p.secciones.includes(s), p.clave + ' debería incluir ' + s);
      prev = p.secciones;
    }
    assert.deepStrictEqual(C.PAQUETES[0].secciones, ['panel', 'checador']);
    assert.deepStrictEqual([...prev].sort(), C.SECCIONES.map(s => s.clave).sort());
    const j40 = C.modulosDePaquete('jornada40');
    assert.strictEqual(j40.checador, true);
    assert.strictEqual(j40.reforma40, true);
    assert.strictEqual(j40.expedientes, false);
    assert.ok(!('pld' in j40) && !('roi' in j40), 'los módulos en desarrollo no los toca un paquete');
    assert.ok(!('analisis_jornada' in j40) && !('nomtransporte' in C.modulosDePaquete('compliance360')), 'los extra (IA, NOM transporte) tampoco');
    // Un cliente con los valores por omisión tiene completo «Cumplimiento laboral», no «Empresa integral» (corporativo apagado)
    const omision = Object.fromEntries(C.MODULOS.map(m => [m.clave, m.default]));
    const cubre = k => Object.entries(C.modulosDePaquete(k)).every(([c, v]) => !v || omision[c]);
    assert.deepStrictEqual(C.PAQUETES.map(p => cubre(p.clave)), [true, true, true, false, false]);
    assert.throws(() => C.modulosDePaquete('nada'));
  });

  await test('admin: «leer» regresa también secciones y paquetes; guardar acepta las claves nuevas', async () => {
    estado.usuario = ADMIN;
    const r = await post({ accion: 'leer', rfcs: ['GNO150301AB1'] });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.secciones.length, C.SECCIONES.length);
    assert.strictEqual(r.paquetes.length, C.PAQUETES.length);
    assert.ok(r.catalogo.every(m => m.grupo && m.seccion && m.estado));
    const g = await post({ accion: 'guardar', rfcs: ['GNO150301AB1'], cambios: { pld: true, reforma40: false } });
    assert.strictEqual(g.code, 200);
    estado.usuario = CLIENTE;
    const m = (await get('GNO150301AB1')).modulos;
    assert.strictEqual(m.pld, true);
    assert.strictEqual(m.reforma40, false);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
