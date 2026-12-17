// tests/resumen-cartera.test.js
//
// Tests del Panorama consolidado del panel de despacho / matriz.
// No requieren red, credenciales ni node_modules. Ejecutar con:
//   node tests/resumen-cartera.test.js
//
// Parte 1: cálculos puros (netlify/functions/_resumen-cartera.js)
// Parte 2: netlify/functions/despacho-resumen.js completo contra un Supabase
//          simulado: autorización, que nunca lea RFC fuera de la cartera,
//          conteos exactos (más de 1,000 renglones) y paginación.

'use strict';

const assert = require('assert');
const Module = require('module');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

(async () => {
  // ── Parte 1 ────────────────────────────────────────────────────────────────
  console.log('_resumen-cartera');
  const R = require('../netlify/functions/_resumen-cartera');

  await test('mesesEntre recorta el primer y último mes al rango', () => {
    const m = R.mesesEntre('2026-01-15', '2026-03-10');
    assert.deepStrictEqual(m, [
      { mes: '2026-01', desde: '2026-01-15', hasta: '2026-01-31' },
      { mes: '2026-02', desde: '2026-02-01', hasta: '2026-02-28' },
      { mes: '2026-03', desde: '2026-03-01', hasta: '2026-03-10' },
    ]);
  });

  await test('ficha: el RFC fiscal sale de rfc_fiscal o quitando la clave interna -Snn', () => {
    assert.strictEqual(R.ficha({ cliente_rfc: 'gno150301ab1-s03', empresa: 'Grupo' }).rfc_fiscal, 'GNO150301AB1');
    assert.strictEqual(R.ficha({ cliente_rfc: 'GNO150301AB1-S03', rfc_fiscal: 'GNO150301AB1' }).rfc, 'GNO150301AB1-S03');
    assert.strictEqual(R.ficha({ cliente_rfc: 'AAA010101AA1' }).rfc_fiscal, 'AAA010101AA1');
  });

  await test('armarDesdeRPC: arma sucursales y consolida por mes', () => {
    const meses = R.mesesEntre('2026-10-01', '2026-11-15');
    const j = {
      asist: [{ rfc: 'A', mes: '2026-11', status: 'presente', n: 10 }, { rfc: 'B', mes: '2026-11', status: 'presente', n: 5 },
              { rfc: 'B', mes: '2026-10', status: 'retraso', n: 2 }],
      trab: [{ rfc: 'A', mes: '2026-10', plantilla: 3, plantilla_inicio: 3, altas: 0, bajas: 0 },
             { rfc: 'A', mes: '2026-11', plantilla: 4, plantilla_inicio: 3, altas: 1, bajas: 0 },
             { rfc: 'B', mes: '2026-10', plantilla: 2, plantilla_inicio: 2, altas: 0, bajas: 0 },
             { rfc: 'B', mes: '2026-11', plantilla: 1, plantilla_inicio: 2, altas: 0, bajas: 1 }],
      actual: [{ rfc: 'A', activos: 4, con_contrato: 3, con_salario: 2, suma_sd: 900, ant_0_1: 1, ant_1_3: 3, ant_3_5: 0, ant_5_10: 0, ant_10: 0 }],
      puestos: [{ rfc: 'A', puesto: 'Cajero', n: 1 }, { rfc: 'A', puesto: 'Almacén', n: 3 }],
      motivos: [{ rfc: 'B', motivo: 'Renuncia', n: 1 }],
      docs: [{ rfc: 'A', n: 7 }], alertas: [{ rfc: 'B', total: 2, alta: 1 }], actas: [], firmas: [{ rfc: 'A', n: 1 }],
      vacaciones: [{ rfc: 'A', estado: 'autorizada', n: 2, dias: 9 }],
    };
    const { sucursales, serie } = R.armarDesdeRPC(j, [{ cliente_rfc: 'A', empresa: 'Uno' }, { cliente_rfc: 'B', empresa: 'Dos', sucursal: 'Sur' }], meses);
    assert.deepStrictEqual(serie.map(x => x.plantilla), [5, 5]);
    assert.deepStrictEqual(serie[1].asist, { presente: 15 });
    assert.deepStrictEqual(serie[0].asist, { retraso: 2 });
    const [a, b] = sucursales;
    assert.deepStrictEqual(a.contratos, { con: 3, total: 4 });
    assert.strictEqual(a.puestos[0].puesto, 'Almacén');
    assert.strictEqual(a.docs_periodo, 7);
    assert.deepStrictEqual(a.vacaciones, { autorizada: { n: 2, dias: 9 } });
    assert.deepStrictEqual(b.alertas, { total: 2, alta: 1 });
    assert.strictEqual(b.sucursal, 'Sur');
    assert.deepStrictEqual(b.contratos, { con: 0, total: 0 });
    assert.strictEqual(b.serie[1].bajas, 1);
  });

  await test('ventanaMeses: 6 meses, el último termina hoy y cruza el año', () => {
    const m = R.ventanaMeses('2027-02-10', 6);
    assert.deepStrictEqual(m.map(x => x.mes), ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
    assert.strictEqual(m[0].hasta, '2026-09-30');
    assert.strictEqual(m[3].hasta, '2026-12-31');
    assert.strictEqual(m[5].desde, '2027-02-01');
    assert.strictEqual(m[5].hasta, '2027-02-10');
  });

  await test('hoyCDMX usa la hora de Ciudad de México, no UTC', () => {
    // 2026-11-30 03:00 UTC = 29 nov 21:00 en CDMX
    assert.strictEqual(R.hoyCDMX(new Date('2026-11-30T03:00:00Z')), '2026-11-29');
  });

  await test('serieTrabajadores: plantilla al cierre, altas y bajas por mes', () => {
    const meses = R.ventanaMeses('2026-11-15', 3); // sep, oct, nov
    const t = [
      { activo: true,  fecha_ingreso: '2025-01-10', fecha_baja: null },          // siempre
      { activo: true,  fecha_ingreso: '2026-10-05', fecha_baja: null },          // alta en oct
      { activo: false, fecha_ingreso: '2025-03-01', fecha_baja: '2026-11-03' },  // baja en nov
      { activo: false, fecha_ingreso: '2025-03-01', fecha_baja: null },          // sin fecha de baja: no cuenta
    ];
    const s = R.serieTrabajadores(t, meses);
    assert.deepStrictEqual(s.map(x => x.plantilla), [2, 3, 2]);
    assert.deepStrictEqual(s.map(x => x.altas), [0, 1, 0]);
    assert.deepStrictEqual(s.map(x => x.bajas), [0, 0, 1]);
    assert.strictEqual(s[2].plantilla_inicio, 3);
  });

  await test('coberturaContratos solo cuenta activos y cada trabajador una vez', () => {
    const t = [{ id: 'a', activo: true }, { id: 'b', activo: true }, { id: 'c', activo: true, fecha_baja: '2026-01-01' }];
    const docs = [{ trabajador_id: 'a' }, { trabajador_id: 'a' }, { trabajador_id: 'c' }];
    assert.deepStrictEqual(R.coberturaContratos(t, docs), { con: 1, total: 2 });
  });

  await test('estadoFirma: allsign_estado manda sobre estado (igual que "Mis firmas")', () => {
    assert.strictEqual(R.estadoFirma({ allsign_estado: 'firmado', estado: 'pendiente' }), 'firmado');
    assert.strictEqual(R.estadoFirma({ estado: 'rechazado' }), 'rechazado');
    assert.strictEqual(R.estadoFirma({}), 'pendiente');
  });

  // ── Parte 2 ────────────────────────────────────────────────────────────────
  console.log('despacho-resumen.js (handler completo, Supabase simulado)');
  const hoy = R.hoyCDMX();
  const mesAct = hoy.slice(0, 7);
  const DB = {
    despachos: [{ id: 'd1', auth_user_id: 'u1', nombre: 'Grupo Norte', color: '#0f766e', tipo: 'empresa', activo: true }],
    despacho_clientes: [
      { despacho_id: 'd1', cliente_rfc: 'AAA010101AA1', empresa: 'Sucursal Centro', activo: true },
      { despacho_id: 'd1', cliente_rfc: 'BBB010101BB2', empresa: 'Sucursal Sur', activo: true },
      { despacho_id: 'd1', cliente_rfc: 'ZZZ010101ZZ9', empresa: 'Dada de baja', activo: false },
    ],
    trabajadores: [], asistencias: [], documentos_expediente: [], alertas_laborales: [],
    actas_inasistencia: [], firmas_electronicas: [],
  };
  // Sucursal Centro: 1,200 trabajadores (más de una página) — Sur: 2 — ZZZ (fuera de cartera): 50
  for (let i = 0; i < 1200; i++) DB.trabajadores.push({ id: 'c' + String(i).padStart(5, '0'), cliente_rfc: 'AAA010101AA1', activo: true, fecha_ingreso: '2024-01-01', fecha_baja: null });
  DB.trabajadores.push({ id: 's1', cliente_rfc: 'BBB010101BB2', activo: true, fecha_ingreso: '2024-01-01', fecha_baja: null });
  DB.trabajadores.push({ id: 's2', cliente_rfc: 'BBB010101BB2', activo: false, fecha_ingreso: '2024-01-01', fecha_baja: hoy });
  for (let i = 0; i < 50; i++) DB.trabajadores.push({ id: 'z' + i, cliente_rfc: 'ZZZ010101ZZ9', activo: true, fecha_ingreso: '2024-01-01', fecha_baja: null });
  // 1,500 asistencias "presente" en el mes en Centro (antes el panel se topaba en 1,000)
  for (let i = 0; i < 1500; i++) DB.asistencias.push({ id: 'a' + i, cliente_rfc: 'AAA010101AA1', status: 'presente', fecha: mesAct + '-01' });
  DB.asistencias.push({ id: 'b1', cliente_rfc: 'BBB010101BB2', status: 'falta_injustificada', fecha: mesAct + '-01' });
  DB.asistencias.push({ id: 'b2', cliente_rfc: 'BBB010101BB2', status: 'retraso', fecha: mesAct + '-01' });
  DB.asistencias.push({ id: 'z1', cliente_rfc: 'ZZZ010101ZZ9', status: 'falta_injustificada', fecha: mesAct + '-01' });
  DB.documentos_expediente.push({ id: 'x1', cliente_rfc: 'BBB010101BB2', trabajador_id: 's1', tipo: 'contrato_indeterminado', fecha: mesAct + '-02' });
  DB.documentos_expediente.push({ id: 'x2', cliente_rfc: 'BBB010101BB2', trabajador_id: 's1', tipo: 'carta_recomendacion', fecha: mesAct + '-02' });
  DB.alertas_laborales.push({ id: 'l1', cliente_rfc: 'BBB010101BB2', urgencia: 'alta', resuelta: false, leida: false, fecha_alerta: '2026-01-05' });
  DB.alertas_laborales.push({ id: 'l2', cliente_rfc: 'BBB010101BB2', urgencia: 'media', resuelta: true, leida: false, fecha_alerta: '2026-01-05' });
  // Programada a futuro (p. ej. aviso de fin de contrato de prueba): todavía no cuenta
  DB.alertas_laborales.push({ id: 'l3', cliente_rfc: 'BBB010101BB2', urgencia: 'alta', resuelta: false, leida: false, fecha_alerta: '2999-01-01' });
  DB.actas_inasistencia.push({ id: 'k1', cliente_rfc: 'BBB010101BB2', estado: 'provisional' });
  DB.firmas_electronicas.push({ id: 'f1', cliente_rfc: 'AAA010101AA1', estado: 'pendiente', allsign_estado: 'pendiente' });
  DB.firmas_electronicas.push({ id: 'f2', cliente_rfc: 'AAA010101AA1', estado: 'firmado', allsign_estado: 'firmado' });

  const consultados = new Set(); // RFC que el handler pidió alguna vez
  function q(tabla) {
    const filtros = []; let cuenta = false, rango = null, unico = false;
    const fila = r => filtros.every(f => f(r));
    const o = {
      select(_c, opts) { if (opts?.head) cuenta = true; return o; },
      eq(c, v) { if (c === 'cliente_rfc') consultados.add(v); filtros.push(r => r[c] === v); return o; },
      in(c, v) { if (c === 'cliente_rfc') v.forEach(x => consultados.add(x)); filtros.push(r => v.includes(r[c])); return o; },
      gte(c, v) { filtros.push(r => r[c] >= v); return o; },
      lte(c, v) { filtros.push(r => r[c] <= v); return o; },
      ilike(c, v) { const re = new RegExp('^' + v.replace(/%/g, '.*') + '$', 'i'); filtros.push(r => re.test(r[c] || '')); return o; },
      not(c, op, v) { if (op === 'is' && v === null) filtros.push(r => r[c] != null); return o; },
      or(expr) { if (expr === 'resuelta.is.null,resuelta.eq.false') filtros.push(r => r.resuelta == null || r.resuelta === false); return o; },
      order() { return o; },
      range(a, b) { rango = [a, b]; return o; },
      maybeSingle() { unico = true; return o; },
      then(res, rej) {
        const todas = (DB[tabla] || []).filter(fila);
        let out;
        if (cuenta) out = { data: null, count: todas.length, error: null };
        else if (unico) out = { data: todas[0] || null, error: null };
        else {
          // PostgREST real: máximo 1,000 renglones por respuesta
          const ini = rango ? rango[0] : 0, fin = rango ? Math.min(rango[1], ini + 999) : 999;
          out = { data: todas.slice(ini, fin + 1), error: null };
        }
        return Promise.resolve(out).then(res, rej);
      },
    };
    return o;
  }
  const usuarios = {
    'tok-matriz':  { id: 'u1', user_metadata: { tipo: 'despacho' } },
    'tok-cliente': { id: 'u2', user_metadata: { rfc: 'AAA010101AA1' } },
  };
  let rpcLlamado = null;
  const fakeSupabase = { createClient: () => ({
    from: q,
    // Sin la migración: PostgREST responde PGRST202 (función inexistente) → respaldo JS
    rpc: async (fn, args) => { rpcLlamado = { fn, args }; return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.fn_resumen_matriz' } }; },
    auth: { getUser: async t => usuarios[t] ? { data: { user: usuarios[t] }, error: null } : { data: null, error: { message: 'x' } } },
  }) };
  const fakeRL = { checkRateLimit: async () => ({ limited: false }), rateLimitResponse: () => ({ statusCode: 429 }) };
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === '@supabase/supabase-js') return fakeSupabase;
    if (req === './_rate-limiter') return fakeRL;
    return origLoad.call(this, req, ...rest);
  };
  process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
  const { handler } = require('../netlify/functions/despacho-resumen.js');
  const llamar = (tok, b = {}) => handler({ httpMethod: 'POST', headers: tok ? { authorization: 'Bearer ' + tok } : {}, body: JSON.stringify(b) });

  await test('sin token → 401; cuenta de cliente (no despacho) → 403', async () => {
    assert.strictEqual((await llamar(null)).statusCode, 401);
    assert.strictEqual((await llamar('tok-cliente')).statusCode, 403);
  });

  const res = await llamar('tok-matriz');
  const body = JSON.parse(res.body);

  await test('responde 200 con el tipo de la tabla despachos (empresa = matriz)', () => {
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(body.despacho.tipo, 'empresa');
    assert.deepStrictEqual(body.sucursales.map(s => s.rfc), ['AAA010101AA1', 'BBB010101BB2']);
    assert.strictEqual(body.fuente, 'js');
    assert.strictEqual(body.avisos.length, 1, 'debe avisar que falta la migración');
  });

  await test('intenta primero fn_resumen_matriz solo con los RFC de la cartera', () => {
    assert.strictEqual(rpcLlamado.fn, 'fn_resumen_matriz');
    assert.deepStrictEqual(rpcLlamado.args.p_rfcs, ['AAA010101AA1', 'BBB010101BB2']);
  });

  await test('nunca consulta un RFC fuera de la cartera activa', () => {
    assert.ok(!consultados.has('ZZZ010101ZZ9'), 'consultó ZZZ010101ZZ9');
  });

  await test('plantilla con paginación: 1,200 + 1 (no se topa en 1,000)', () => {
    const [c, s] = body.sucursales;
    assert.strictEqual(c.serie.at(-1).plantilla, 1200);
    assert.strictEqual(s.serie.at(-1).plantilla, 1);
    assert.strictEqual(body.serie.at(-1).plantilla, 1201);
    assert.strictEqual(s.serie.at(-1).bajas, 1);
  });

  await test('asistencias con conteo exacto: 1,500 presentes en Centro', () => {
    assert.strictEqual(body.sucursales[0].serie.at(-1).asist.presente, 1500);
    assert.strictEqual(body.serie.at(-1).asist.presente, 1500);
    assert.strictEqual(body.serie.at(-1).asist.falta_injustificada, 1, 'sumó la falta de un RFC ajeno');
    assert.strictEqual(body.sucursales[1].serie.at(-1).asist.retraso, 1);
  });

  await test('contratos, alertas sin resolver, actas abiertas y firmas pendientes por sucursal', () => {
    const [c, s] = body.sucursales;
    assert.deepStrictEqual(s.contratos, { con: 1, total: 1 });
    assert.deepStrictEqual(c.contratos, { con: 0, total: 1200 });
    assert.deepStrictEqual(s.alertas, { total: 1, alta: 1 });
    assert.strictEqual(s.actas_provisionales, 1);
    assert.strictEqual(c.firmas_pendientes, 1);
    assert.strictEqual(s.docs_periodo, 2);
  });

  await test('rfcs: filtra a las sucursales pedidas e ignora las ajenas', async () => {
    const r = JSON.parse((await llamar('tok-matriz', { rfcs: ['bbb010101bb2', 'ZZZ010101ZZ9'] })).body);
    assert.deepStrictEqual(r.sucursales.map(s => s.rfc), ['BBB010101BB2']);
    assert.ok(!consultados.has('ZZZ010101ZZ9'));
  });

  await test('periodo: valida fechas y limita a 24 meses', async () => {
    assert.strictEqual((await llamar('tok-matriz', { desde: 'x', hasta: hoy })).statusCode, 400);
    assert.strictEqual((await llamar('tok-matriz', { desde: '2020-01-01', hasta: hoy })).statusCode, 400);
    const r = JSON.parse((await llamar('tok-matriz', { desde: mesAct + '-01', hasta: hoy })).body);
    assert.strictEqual(r.periodo.meses.length, 1);
  });

  Module._load = origLoad;
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
