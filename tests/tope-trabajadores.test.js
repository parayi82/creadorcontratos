// tests/tope-trabajadores.test.js
//
// Tope de trabajadores activos de asistencias-vacaciones.html (topeDePlan).
// Antes solo conocía {basico:8, estandar:50, pro:500}: «estándar mensual»,
// «plan pyme», «micro»… no coincidían y todos los clientes quedaban en 8.
//   node tests/tope-trabajadores.test.js
// Con AV_PATH=<archivo.html> corre contra otra versión de la página.

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let fallos = 0, pasaron = 0;
function test(nombre, fn) {
  try { fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message); }
}

const PAGINA = process.env.AV_PATH || path.join(__dirname, '..', 'asistencias-vacaciones.html');
const html = fs.readFileSync(PAGINA, 'utf8');

console.log('\ntope de trabajadores (asistencias-vacaciones)');

let topeDePlan = null;
test('la página define TOPE_PLAN y topeDePlan', () => {
  const ini = html.indexOf('const TOPE_PLAN');
  const fin = html.indexOf('async function topeTrabajadoresCliente');
  assert.ok(ini > 0 && fin > ini, 'no se encontró topeDePlan');
  const ctx = {};
  vm.runInNewContext(html.slice(ini, fin) + '\nthis.topeDePlan = topeDePlan;', ctx);
  topeDePlan = ctx.topeDePlan;
});

const t = meta => (topeDePlan ? topeDePlan(meta) : undefined);

test('planes vigentes: rango de _planes.js', () => {
  assert.strictEqual(t({ plan: 'micro' }), 15);
  assert.strictEqual(t({ plan: 'pyme' }), 50);
  assert.strictEqual(t({ plan: 'mediana' }), 150);
  assert.strictEqual(t({ plan: 'empresa' }), 500);
});

test('como los guarda Stripe («plan pyme») y con mayúsculas', () => {
  assert.strictEqual(t({ plan: 'plan pyme' }), 50);
  assert.strictEqual(t({ plan: 'Plan Mediana' }), 150);
});

test('planes anteriores, también con «mensual/anual»', () => {
  assert.strictEqual(t({ plan: 'estándar mensual' }), 50);
  assert.strictEqual(t({ plan: 'Estándar Anual' }), 50);
  assert.strictEqual(t({ plan: 'pro mensual' }), 500);
  assert.strictEqual(t({ plan: 'básico (legacy)' }), 8);
  assert.strictEqual(t({ plan: 'basico' }), 8);
  assert.strictEqual(t({}), 8);   // cuenta antigua sin plan: como antes
});

test('los trabajadores contratados que fija el admin mandan', () => {
  assert.strictEqual(t({ plan: 'estándar mensual', trabajadores_contratados: 50 }), 50);
  assert.strictEqual(t({ plan: 'micro', trabajadores_contratados: 30 }), 30);
  assert.strictEqual(t({ plan: 'pyme', trabajadores_contratados: null }), 50);
  assert.strictEqual(t({ plan: 'pyme', trabajadores_contratados: 0 }), 50);
});

test('plan personalizado, corporativo, REPSE o trial: sin tope automático', () => {
  assert.strictEqual(t({ plan: 'corporativo' }), null);
  assert.strictEqual(t({ plan: 'repse / especializado' }), null);
  assert.strictEqual(t({ plan: 'trial' }), null);
  assert.strictEqual(t({ plan: 'acuerdo especial 2027' }), null);
});

test('ya no queda el mapa viejo de límites', () => {
  assert.ok(!/LIMITES\s*=\s*\{\s*basico\s*:\s*8/.test(html), 'sigue el mapa {basico:8, estandar:50, pro:500}');
});

console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
process.exit(fallos ? 1 : 0);
