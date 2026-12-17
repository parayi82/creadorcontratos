// tests/registro-jornada.test.js
//
// Registro electrónico de jornada (Disposiciones STPS, DOF 16-12-2026) y bot
// de Telegram del trabajador:
//   • assets/js/jornada-stps.js: horas ordinarias/extra, pausas, tope semanal,
//     exportación CSV/JSON y plazo de corrección.
//   • netlify/functions/_telegram.js: códigos, comandos, vacaciones y aguinaldo.
//   • netlify/functions/telegram-bot.js: comandos con Supabase simulado (cada
//     trabajador ve solo lo suyo, códigos de un solo uso, correcciones).
//   • La migración 20261217000000: piezas que no deben faltar.
//   node tests/registro-jornada.test.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const J = require(path.join(RAIZ, 'assets/js/jornada-stps.js'));
const T = require(path.join(RAIZ, 'netlify/functions/_telegram.js'));

let fallos = 0, pasaron = 0;
const pendientes = [];
function test(nombre, fn) { pendientes.push([nombre, fn]); }

// ── jornada-stps.js ─────────────────────────────────────────────────────────
test('tope semanal de la reforma: 48 → 40 h', () => {
  assert.deepStrictEqual([2026, 2027, 2028, 2029, 2030, 2031].map(J.topeSemanal), [48, 46, 44, 42, 40, 40]);
});

test('jornada con pausa: descuenta la pausa y separa extra del horario pactado', () => {
  const marcs = [
    { id: 1, tipo: 'entrada', hora_dispositivo: '2026-12-14 08:00:00' },
    { id: 2, tipo: 'inicio_pausa', hora_dispositivo: '2026-12-14 13:00:00' },
    { id: 3, tipo: 'fin_pausa', hora_dispositivo: '2026-12-14 14:00:00' },
    { id: 4, tipo: 'salida', hora_dispositivo: '2026-12-14 19:00:00' },
  ];
  const j = J.jornadaDelDia({ status: 'presente' }, marcs, { hora_entrada_habitual: '08:00', hora_salida_habitual: '16:00' });
  assert.strictEqual(j.min_pausa, 60);
  assert.strictEqual(j.min_trabajados, 600);
  assert.strictEqual(j.min_ordinarios, 480);
  assert.strictEqual(j.min_extra, 120);
  assert.strictEqual(J.hhmm(j.entrada), '08:00');
});

test('anulaciones: la marcación anulada no cuenta y la corrección sí', () => {
  const marcs = [
    { id: 1, tipo: 'entrada', hora_dispositivo: '2026-12-14 09:30:00' },
    { id: 2, tipo: 'anulacion', anula_id: 1, motivo: 'Checó tarde por falla del kiosco' },
    { id: 3, tipo: 'entrada', fuente: 'correccion', hora_dispositivo: '2026-12-14 08:00:00', motivo: 'Solicitud del trabajador #4' },
    { id: 4, tipo: 'salida', hora_dispositivo: '2026-12-14 16:00:00' },
  ];
  const j = J.jornadaDelDia(null, marcs, null);
  assert.strictEqual(J.hhmm(j.entrada), '08:00');
  assert.strictEqual(j.min_trabajados, 480);
  assert.deepStrictEqual(j.correcciones, ['Solicitud del trabajador #4']);
});

test('turno que cruza la medianoche', () => {
  const j = J.jornadaDelDia({ hora_entrada: '22:00:00', hora_salida: '06:00:00', status: 'presente' }, [], null);
  assert.strictEqual(j.min_trabajados, 480);
});

test('sin conexión se marca en el día', () => {
  const j = J.jornadaDelDia(null, [{ id: 1, tipo: 'entrada', hora_dispositivo: '2026-12-14 08:00:00', sin_conexion: true }], null);
  assert.strictEqual(j.sin_conexion, true);
});

test('las horas extra capturadas por RH mandan sobre el cálculo', () => {
  const j = J.jornadaDelDia({ hora_entrada: '08:00', hora_salida: '17:00', horas_extra_dobles: 2, horas_extra_triples: 0.5 }, [], null);
  assert.strictEqual(j.min_extra, 150);
});

test('semanas: suma por lunes y avisa si las horas ordinarias pasan el tope del año', () => {
  const filas = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']
    .map(f => ({ trabajador_id: 't1', trabajador: 'Ana', fecha: f, _min_trabajados: 540, _min_extra: 0 }));
  const s = J.semanas(filas);
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].horas_trabajadas, 54);
  assert.strictEqual(s[0].excede_tope, true);
  assert.strictEqual(J.lunesDe('2026-12-20'), '2026-12-14');
});

test('filas del registro: descanso, días fuera de la relación y futuros', () => {
  const rep = {
    dias: ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'],
    trabajadores: [{ id: 't1', nombre: 'Ana', curp: 'X', fecha_ingreso: '2026-12-12', dias_descanso: [0] }],
    registros: { t1: {
      '2026-12-11': { status: 'sin_registro' },                // antes del ingreso
      '2026-12-12': { status: 'presente', hora_entrada: '08:00', hora_salida: '16:00', fuente: 'checador' },
      '2026-12-13': { status: 'sin_registro' },                // domingo, su descanso
      '2026-12-14': { status: 'sin_registro' },                // lunes sin checar
      '2026-12-15': { status: 'vacaciones' },
      '2026-12-16': { status: 'sin_registro' },
      '2026-12-17': { status: 'sin_registro' },
      '2026-12-18': { status: 'sin_registro' },                // mañana
    } },
    marcaciones: {},
  };
  const f = J.filasRegistro(rep, { rfc: 'AAA010101AAA' }, '2026-12-17');
  assert.deepStrictEqual(f.map(x => x.fecha), ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
  assert.strictEqual(f[1].incidencia, 'Día de descanso');
  assert.strictEqual(f[2].incidencia, 'Sin registro');
  assert.strictEqual(f[0].horas_ordinarias, 8);
  assert.strictEqual(f[0].origen, 'Checador digital');
  assert.strictEqual(f[0].patron_rfc, 'AAA010101AAA');
});

test('CSV: BOM, encabezados y sin inyección de fórmulas', () => {
  const fila = Object.fromEntries(J.COLUMNAS.map(([k]) => [k, '']));
  fila[J.COLUMNAS[3][0]] = '=HYPERLINK("x")';
  const csv = J.aCSV([fila]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes(J.COLUMNAS[0][1]));
  assert.ok(!/(^|,)"?=HYPERLINK/m.test(csv.replace(/^\uFEFF/, '')), 'la celda empieza con =');
});

test('JSON: trae la versión del formato y los metadatos', () => {
  const o = J.aJSON([], { patron: { rfc: 'ABC' } });
  assert.strictEqual(o.version, J.VERSION_FORMATO);
  assert.strictEqual(o.patron.rfc, 'ABC');
  assert.ok(Array.isArray(o.registros));
});

test('plazo de corrección: 15 días hacia atrás, nunca a futuro', () => {
  assert.strictEqual(J.dentroPlazoCorreccion('2026-12-02', '2026-12-17'), true);
  assert.strictEqual(J.dentroPlazoCorreccion('2026-12-01', '2026-12-17'), false);
  assert.strictEqual(J.dentroPlazoCorreccion('2026-12-18', '2026-12-17'), false);
});

// ── _telegram.js ────────────────────────────────────────────────────────────
test('códigos: 8 caracteres sin 0/O/1/I; el hash ignora espacios y minúsculas', () => {
  for (let i = 0; i < 200; i++) assert.ok(/^[A-HJ-NP-Z2-9]{8}$/.test(T.generarCodigo()));
  assert.strictEqual(T.hashCodigo('abcd 2345'), T.hashCodigo('ABCD-2345'));
});

test('secreto del webhook en tiempo constante', () => {
  assert.strictEqual(T.secretoValido('abc', 'abc'), true);
  assert.strictEqual(T.secretoValido('abd', 'abc'), false);
  assert.strictEqual(T.secretoValido(undefined, 'abc'), false);
  assert.strictEqual(T.secretoValido('abc', ''), false);
});

test('comandos y fechas', () => {
  assert.deepStrictEqual(T.parsearComando('/corregir@MiBot 15/12 texto'), { cmd: 'corregir', args: '15/12 texto' });
  assert.strictEqual(T.parsearFecha('15/12', '2026-12-17'), '2026-12-15');
  assert.strictEqual(T.parsearFecha('ayer', '2026-12-01'), '2026-11-30');
  assert.strictEqual(T.parsearFecha('31/02', '2026-12-17'), null);
});

test('vacaciones (Art. 76 reformado): 12, 14… 20, luego +2 cada 5 años', () => {
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6, 10, 11, 16].map(T.diasVacacionesPorAnio), [12, 14, 16, 18, 20, 22, 22, 24, 26]);
  const v = T.calcVacaciones('2023-03-10', '2026-12-17', 4, 2);
  assert.strictEqual(v.anios, 3);
  assert.strictEqual(v.corresponden, 16);
  assert.strictEqual(v.disponibles, 10);
  assert.strictEqual(T.calcVacaciones('2026-06-01', '2026-12-17', 0).derecho, false);
});

test('aguinaldo: 15 días proporcionales, límite 20 de diciembre', () => {
  const a = T.calcAguinaldo(500, '2020-01-01', '2026-12-17');
  assert.strictEqual(a.dias_aguinaldo, 15);
  assert.strictEqual(a.monto, 7500);
  assert.strictEqual(a.fecha_limite, '2026-12-20');
  const b = T.calcAguinaldo(null, '2026-07-02', '2026-12-17');
  assert.ok(b.dias_aguinaldo > 7 && b.dias_aguinaldo < 8, String(b.dias_aguinaldo));
  assert.strictEqual(b.monto, null);
});

test('los textos escapan HTML (nombre o descripción del trabajador)', () => {
  const t = T.textoChecadas([{ fecha: '2026-12-14', asis: { status: 'presente', hora_entrada: '08:00' },
    marcs: [{ id: 1, tipo: 'entrada', fuente: 'correccion', hora_dispositivo: '2026-12-14 08:00:00', motivo: '<b>x</b>' }] }], null);
  assert.ok(!t.includes('<b>x</b>') && t.includes('&lt;b&gt;x'));
});

// ── telegram-bot.js con Supabase simulado ───────────────────────────────────
function sbFalso(db) {
  const rpcs = [];
  function q(tabla) {
    const filtros = []; let unico = false, cuenta = false, op = null, valores = null, conflict = null, devolver = false;
    const b = {
      select(_c, o) { if (o && o.head) cuenta = true; if (op) devolver = true; return b; },
      eq(c, v) { filtros.push(r => r[c] === v); return b; },
      is(c, v) { filtros.push(r => (r[c] ?? null) === v); return b; },
      gte(c, v) { filtros.push(r => r[c] >= v); return b; },
      lte(c, v) { filtros.push(r => r[c] <= v); return b; },
      gt(c, v) { filtros.push(r => r[c] > v); return b; },
      order() { return b; }, limit() { return b; }, range() { return b; },
      maybeSingle() { unico = true; return b; },
      update(v) { op = 'update'; valores = v; return b; },
      upsert(v, o) { op = 'upsert'; valores = v; conflict = o && o.onConflict; return b; },
      then(ok, mal) {
        const t = db[tabla] || (db[tabla] = []);
        let res;
        if (op === 'update') {
          const filas = t.filter(r => filtros.every(f => f(r)));
          filas.forEach(r => Object.assign(r, valores));
          res = { data: devolver ? filas : null, error: null };
        } else if (op === 'upsert') {
          const i = t.findIndex(r => r[conflict] === valores[conflict]);
          if (i >= 0) t[i] = { ...t[i], ...valores }; else t.push({ ...valores });
          res = { data: null, error: null };
        } else {
          const filas = t.filter(r => filtros.every(f => f(r)));
          res = cuenta ? { count: filas.length, data: null, error: null } : { data: unico ? (filas[0] || null) : filas, error: null };
        }
        return Promise.resolve(res).then(ok, mal);
      },
    };
    return b;
  }
  return {
    rpcs,
    from: q,
    rpc: async (fn, args) => {
      rpcs.push({ fn, args });
      if (fn === 'solicitar_correccion_jornada') {
        db.solicitudes_correccion_jornada.push({ id: 7, trabajador_id: args.p_trabajador_id, fecha: args.p_fecha, estado: 'pendiente' });
        return { data: { id: 7, fecha: args.p_fecha }, error: null };
      }
      return { data: null, error: null };
    },
  };
}

function dbBase() {
  const manana = new Date(Date.now() + 86400e3).toISOString();
  return {
    trabajadores: [
      { id: 't1', nombre: 'Ana López', cliente_rfc: 'AAA010101AAA', fecha_ingreso: '2022-01-10', salario_diario: 400 },
      { id: 't2', nombre: 'Beto Ruiz', cliente_rfc: 'BBB010101BBB', fecha_ingreso: '2020-01-10', salario_diario: 900 },
    ],
    telegram_codigos: [{ codigo_hash: T.hashCodigo('ABCD2345'), trabajador_id: 't1', cliente_rfc: 'AAA010101AAA', expira_ts: manana, usado_ts: null }],
    telegram_vinculos: [{ chat_id: 222, trabajador_id: 't2', cliente_rfc: 'BBB010101BBB', activo: true }],
    asistencias: [
      { trabajador_id: 't1', fecha: '2026-12-01', status: 'presente', hora_entrada: '08:00', hora_salida: '16:00' },
      { trabajador_id: 't2', fecha: '2026-12-01', status: 'presente', hora_entrada: '07:00', hora_salida: '19:00' },
    ],
    marcaciones: [], vacaciones_programadas: [], solicitudes_correccion_jornada: [],
  };
}

const { _atender } = require(path.join(RAIZ, 'netlify/functions/telegram-bot.js'));
const bot = (db, chat, texto) => { const sb = sbFalso(db); return _atender(sb, chat, texto).then(r => ({ r, sb })); };

test('bot: un chat sin vincular solo recibe la bienvenida', async () => {
  const { r } = await bot(dbBase(), 111, '/checadas');
  assert.strictEqual(r, T.BIENVENIDA);
});

test('bot: el código liga el chat una sola vez', async () => {
  const db = dbBase();
  const { r } = await bot(db, 111, '/start abcd-2345');
  assert.ok(/Listo, Ana/.test(r), r);
  assert.ok(db.telegram_vinculos.some(v => v.chat_id === 111 && v.trabajador_id === 't1' && v.activo));
  assert.ok(db.telegram_codigos[0].usado_ts);
  const { r: r2 } = await bot(db, 333, '/vincular ABCD2345');
  assert.ok(/no es válido|ya fue usado/.test(r2), r2);
  assert.ok(!db.telegram_vinculos.some(v => v.chat_id === 333));
});

test('bot: código vencido o inexistente no liga', async () => {
  const db = dbBase();
  db.telegram_codigos[0].expira_ts = new Date(Date.now() - 1000).toISOString();
  const { r } = await bot(db, 111, '/vincular ABCD2345');
  assert.ok(/no es válido/.test(r));
  const { r: r2 } = await bot(db, 111, '/vincular ZZZZ9999');
  assert.ok(/no es válido/.test(r2));
});

test('bot: el trabajador ve solo sus propios registros', async () => {
  const db = dbBase();
  await bot(db, 111, '/vincular ABCD2345');
  // Si la ventana incluye el 1 de diciembre, debe salir el de Ana y no el de Beto
  const { r } = await bot(db, 111, '/checadas 31');
  assert.ok(!/07:00|19:00/.test(r), 'salió el registro de otro trabajador: ' + r);
});

test('bot: /aguinaldo y /vacaciones con su expediente', async () => {
  const db = dbBase();
  await bot(db, 111, '/vincular ABCD2345');
  const { r } = await bot(db, 111, '/aguinaldo');
  assert.ok(/Aguinaldo \d{4}/.test(r) && /\$6,000\.00/.test(r), r);
  const { r: v } = await bot(db, 111, '/vacaciones');
  assert.ok(/te corresponden/.test(v), v);
});

test('bot: /corregir crea la solicitud por RPC; fuera de plazo no', async () => {
  const db = dbBase();
  await bot(db, 111, '/vincular ABCD2345');
  const { r, sb } = await bot(db, 111, '/corregir ayer olvidé checar la salida, salí 18:00');
  assert.ok(/Solicitud #7/.test(r), r);
  assert.strictEqual(sb.rpcs[0].fn, 'solicitar_correccion_jornada');
  assert.strictEqual(sb.rpcs[0].args.p_trabajador_id, 't1');
  assert.strictEqual(sb.rpcs[0].args.p_origen, 'telegram');
  const { r: r2, sb: sb2 } = await bot(db, 111, '/corregir 2020-01-01 algo pasó ese día');
  assert.ok(/últimos 15 días/.test(r2), r2);
  assert.strictEqual(sb2.rpcs.length, 0);
});

test('bot: /desvincular corta el acceso', async () => {
  const db = dbBase();
  await bot(db, 111, '/vincular ABCD2345');
  await bot(db, 111, '/desvincular');
  const { r } = await bot(db, 111, '/hoy');
  assert.strictEqual(r, T.BIENVENIDA);
});

test('webhook: sin el secreto correcto responde 401 y no procesa', async () => {
  const { handler } = require(path.join(RAIZ, 'netlify/functions/telegram-bot.js'));
  const prev = process.env.TELEGRAM_WEBHOOK_SECRET;
  process.env.TELEGRAM_WEBHOOK_SECRET = 'secreto-de-prueba';
  try {
    const r = await handler({ httpMethod: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'otro' }, body: '{}' });
    assert.strictEqual(r.statusCode, 401);
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const r2 = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    assert.strictEqual(r2.statusCode, 401);
  } finally {
    if (prev === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prev;
  }
});

// ── Migración ───────────────────────────────────────────────────────────────
const MIG = fs.readFileSync(path.join(RAIZ, 'supabase/migrations/20261217000000_registro_jornada_stps.sql'), 'utf8');
test('migración: faltas futuras bloqueadas y alertas programadas fuera del resumen', () => {
  assert.ok(/CREATE TRIGGER trg_asistencias_sin_faltas_futuras/.test(MIG));
  assert.ok(/fecha_alerta <= \(now\(\) AT TIME ZONE 'America\/Mexico_City'\)::date/.test(MIG));
});
test('migración: registrar_marcacion con p_sin_conexion y sin la firma de 11', () => {
  assert.ok(/DROP FUNCTION IF EXISTS registrar_marcacion\(UUID,TEXT,DATE,TIMESTAMP,TEXT,NUMERIC,NUMERIC,TEXT,TEXT,TEXT,TEXT\)/.test(MIG));
  assert.ok(/p_sin_conexion\s+BOOLEAN\s+DEFAULT false/.test(MIG));
  assert.ok(/'sin_conexion'\)\s*\n\);/.test(MIG), 'falta el estado de foto sin_conexion');
});
test('migración: tablas de Telegram cerradas al navegador', () => {
  assert.ok(/REVOKE ALL ON telegram_vinculos, telegram_codigos FROM anon, authenticated/.test(MIG));
  assert.ok(/GRANT EXECUTE ON FUNCTION solicitar_correccion_jornada\([^)]*\) TO service_role/.test(MIG));
});
test('las funciones de Telegram tienen ruta /api', () => {
  const toml = fs.readFileSync(path.join(RAIZ, 'netlify.toml'), 'utf8');
  assert.ok(toml.includes('from = "/api/telegram-bot"') && toml.includes('from = "/api/telegram-vincular"'));
  assert.ok(/included_files = \[[^\]]*"assets\/js\/jornada-stps\.js"/.test(toml));
});

(async () => {
  console.log('\nregistro de jornada STPS y bot de Telegram');
  for (const [nombre, fn] of pendientes) {
    try { await fn(); pasaron++; console.log('  ✓', nombre); }
    catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
  }
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
