// tests/portal-split.test.js
//
// División de assets/js/portal-app.js (4,194 líneas) en archivos por tema,
// sin cambiar comportamiento. Revisa que:
//   1. Cada archivo nuevo tiene exactamente las líneas originales que le
//      tocan (MANIFIESTO), sin editar ni perder ninguna. Lo que todavía no se
//      mueve sigue en portal-app.js en su orden original.
//   2. Cada archivo es JavaScript válido.
//   3. El código que corre al cargar la página solo usa nombres del mismo
//      archivo o de uno que se carga antes (son scripts clásicos que
//      comparten el ámbito global, así que el orden de carga importa).
//   4. portal-cliente.html carga los archivos en el orden del manifiesto,
//      antes de portal-app.js y con la misma versión (?v=).
// Las líneas de encabezado que empiezan con "//!" no cuentan: son la
// descripción de cada archivo nuevo.
//
//   node tests/portal-split.test.js
// Original de referencia: PORTAL_ORIGINAL_REF (por omisión 2b5a1a7, el commit
// anterior a la división).

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const espree = require('espree');

const RAIZ = path.join(__dirname, '..');
const REF = process.env.PORTAL_ORIGINAL_REF || '2b5a1a7';
const APP = 'assets/js/portal-app.js';

// Rangos de líneas del portal-app.js original (inclusivos), en orden de carga.
// portal-app.js se carga al final: restaurarSesion() corre al cargar y usa
// funciones de casi todos los demás archivos.
const MANIFIESTO = [
  ['assets/js/portal/base.js', [[1, 49]]],
  ['assets/js/portal/navegacion.js', [[1292, 1355], [2222, 2278]]],
  ['assets/js/portal/inicio-cumplimiento.js', [[990, 1105], [1356, 1423], [1705, 1735], [2106, 2221], [2793, 2920]]],
  ['assets/js/portal/graficas.js', [[1424, 1704]]],
  ['assets/js/portal/reportes.js', [[309, 846], [1106, 1225], [2642, 2656], [3493, 3552]]],
  ['assets/js/portal/calculadoras.js', [[847, 989], [2921, 3382]]],
  ['assets/js/portal/documentos.js', [[1736, 1933], [3415, 3445]]],
  ['assets/js/portal/trabajadores.js', [[3446, 3492], [3553, 3780]]],
  ['assets/js/portal/asistente.js', [[302, 308], [2279, 2641]]],
  ['assets/js/portal/suscripcion.js', [[1934, 2105]]],
  ['assets/js/portal/solicitudes.js', [[2657, 2788]]],
  ['assets/js/portal/firmas.js', [[3781, 4194]]],
  [APP, [[50, 301], [1226, 1291], [2789, 2792], [3383, 3414]]],
];

// Archivos agregados DESPUÉS de la división (no vienen del original): se cargan
// antes de portal-app.js, en este orden. Solo se revisan su sintaxis, sus nombres y
// el orden de carga.
const NUEVOS = [
  'assets/js/portal/corporativo-reglas.js',   // módulo Compliance corporativo (dic 2026)
  'assets/js/portal/corporativo.js',
  'assets/js/portal/datos-patron-panel.js',     // Configuración → datos del patrón (dic 2026)
  'assets/js/portal/firma-simple-panel.js',     // Documentos → firma en pantalla (dic 2026)
  'assets/js/portal/transferencia-panel.js',    // Suscripción → pagar por transferencia (dic 2026)
  'assets/js/portal/menu-modulos.js',           // menú agrupado por módulo y catálogo (dic 2026)
  'assets/js/portal/reforma40-panel.js',        // Reloj checador → transición a 40 horas (dic 2026)
];
// Líneas agregadas a propósito a archivos de la división; se quitan antes de comparar.
const AGREGADAS = {
  'assets/js/portal/navegacion.js': [
    "  corporativo:'Compliance corporativo — sociedad, asambleas y escrituras',",
    "  if(id==='corporativo') renderCorporativo();",
    "  if(id==='configuracion') dpCargar();",
    "  firma_simple:'Firma en pantalla — firma electrónica simple sin costo',",
    "  if(id==='firma_simple') fsCargar();",
    "  if(id==='suscripcion') trCargar();",
    "    if (typeof menuActualizarSecciones === 'function') menuActualizarSecciones();",
    "  if (typeof menuAlCambiarPanel === 'function') menuAlCambiarPanel(id);",
  ],
  // Los mosaicos de otros módulos siguen a los módulos del cliente (dic 2026)
  'assets/js/portal/documentos.js': [
    "  if (typeof menuFiltrarGeneradores === 'function') menuFiltrarGeneradores(gens);",
  ],
  // Las alertas programadas a futuro no se muestran antes de su día (dic 2026)
  'assets/js/portal-app.js': [
    "    .lte('fecha_alerta', new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()))",
  ],
};
// Líneas cambiadas a propósito: [original, nueva]. Se regresa la nueva a la
// original antes de comparar.
const FECHA_MX = "new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date())";
const REEMPLAZADAS = {
  // «Hoy» en hora de México: toISOString() da el día siguiente desde las 18:00 (dic 2026)
  'assets/js/portal/trabajadores.js': [
    ["  _baja.fecha = new Date().toISOString().split('T')[0];", `  _baja.fecha = ${FECHA_MX};`],
  ],
  'assets/js/portal/reportes.js': [
    ["    var hoyStr = new Date().toISOString().split('T')[0];", `    var hoyStr = ${FECHA_MX};`],
  ],
};

let fallos = 0, pasaron = 0;
function test(nombre, fn) {
  try { fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', e.message.split('\n').join('\n      ')); }
}

function leerOriginal() {
  try {
    return execFileSync('git', ['show', `${REF}:${APP}`], { cwd: RAIZ, encoding: 'utf8', maxBuffer: 64 << 20 });
  } catch (e) {
    return null;
  }
}
const lineas = (txt) => txt.split('\n');
const sinEncabezado = (txt) => {
  const ls = lineas(txt);
  let i = 0;
  while (i < ls.length && ls[i].startsWith('//!')) i++;
  return ls.slice(i);
};

const original = leerOriginal();
if (original == null) {
  console.log(`  - Sin el commit ${REF} (¿clon superficial?): no se puede comparar contra el original.`);
  process.exit(0);
}
const ORIG = lineas(original);
// El original termina en salto de línea: la última "línea" vacía no cuenta.
const N = ORIG[ORIG.length - 1] === '' ? ORIG.length - 1 : ORIG.length;

const existentes = MANIFIESTO.filter(([f]) => f === APP || fs.existsSync(path.join(RAIZ, f)));

test('el manifiesto cubre cada línea del original exactamente una vez', () => {
  const uso = new Array(N + 1).fill(0);
  for (const [, rangos] of MANIFIESTO) for (const [a, b] of rangos) for (let i = a; i <= b; i++) uso[i]++;
  const mal = [];
  for (let i = 1; i <= N; i++) if (uso[i] !== 1) mal.push(`${i}(${uso[i]})`);
  assert.deepStrictEqual(mal.slice(0, 20), [], `líneas sin dueño o repetidas: ${mal.slice(0, 20).join(', ')}`);
});

// Lo que cada archivo debe contener hoy: los movidos, sus rangos; portal-app.js,
// todo lo que aún no se mueve, en orden original.
const movidas = new Set();
for (const [f, rangos] of existentes) if (f !== APP) for (const [a, b] of rangos) for (let i = a; i <= b; i++) movidas.add(i);
function esperado(f, rangos) {
  if (f === APP) {
    const out = [];
    for (let i = 1; i <= N; i++) if (!movidas.has(i)) out.push(ORIG[i - 1]);
    return out;
  }
  const out = [];
  for (const [a, b] of rangos) out.push(...ORIG.slice(a - 1, b));
  return out;
}

for (const [f, rangos] of existentes) {
  test(`${f}: mismas líneas que el original (${rangos.map(r => r.join('-')).join(', ')})`, () => {
    const txt = fs.readFileSync(path.join(RAIZ, f), 'utf8');
    let real = sinEncabezado(txt);
    if (real[real.length - 1] === '') real.pop();
    for (const [orig, nueva] of REEMPLAZADAS[f] || []) {
      const n = real.filter(x => x === nueva).length;
      assert.strictEqual(n, 1, `la línea cambiada a propósito debe aparecer una vez: ${nueva}`);
      real = real.map(x => (x === nueva ? orig : x));
    }
    for (const l of AGREGADAS[f] || []) {
      const n = real.filter(x => x === l).length;
      assert.strictEqual(n, 1, `la línea agregada a propósito debe aparecer una vez: ${l}`);
      real = real.filter(x => x !== l);
    }
    const esp = esperado(f, rangos);
    const n = Math.max(real.length, esp.length);
    for (let i = 0; i < n; i++) {
      if (real[i] !== esp[i]) {
        assert.fail(`difiere en la línea ${i + 1} del cuerpo:\n  esperado: ${JSON.stringify(esp[i])}\n  real:     ${JSON.stringify(real[i])}\n  (${real.length} líneas reales, ${esp.length} esperadas)`);
      }
    }
    if (f !== APP) assert.ok(txt.startsWith('//!'), 'falta el encabezado //! que describe el archivo');
  });
}

// ── Análisis: nombres declarados y lo que corre al cargar ─────────────────────
const ORDEN = existentes.map(([f]) => f).filter(f => f !== APP).concat(NUEVOS, [APP]);
const declarados = new Map(); // nombre → índice del archivo
const repetidos = [];
const asts = [];
for (const [idx, f] of ORDEN.entries()) {
  const txt = fs.readFileSync(path.join(RAIZ, f), 'utf8');
  let ast = null;
  test(`${f}: JavaScript válido`, () => {
    ast = espree.parse(txt, { ecmaVersion: 'latest', sourceType: 'script', loc: true });
  });
  asts.push(ast);
  if (!ast) continue;
  for (const st of ast.body) {
    const nombres = st.type === 'FunctionDeclaration' ? [st.id.name]
      : st.type === 'VariableDeclaration' ? st.declarations.filter(d => d.id.type === 'Identifier').map(d => d.id.name)
      : [];
    for (const n of nombres) {
      if (declarados.has(n)) repetidos.push(`${n} (${ORDEN[declarados.get(n)]} y ${f})`);
      declarados.set(n, idx);
    }
  }
}
test(`cada nombre global se declara una sola vez (${declarados.size} nombres)`, () => {
  assert.deepStrictEqual(repetidos, []);
});

// Identificadores que se evalúan al cargar: se recorre el código fuera de
// funciones, y dentro de las funciones solo si se invocan en el acto (IIFE).
function usosAlCargar(nodo, out) {
  if (!nodo || typeof nodo.type !== 'string') return;
  if (nodo.type === 'FunctionDeclaration') return;
  if (nodo.type === 'FunctionExpression' || nodo.type === 'ArrowFunctionExpression') return;
  if (nodo.type === 'CallExpression' && /Function/.test(nodo.callee.type)) {
    usosAlCargar(nodo.callee.body, out);
    nodo.arguments.forEach(a => usosAlCargar(a, out));
    return;
  }
  if (nodo.type === 'Identifier') { out.push(nodo); return; }
  for (const [k, v] of Object.entries(nodo)) {
    if (k === 'loc' || k === 'range') continue;
    if (nodo.type === 'MemberExpression' && k === 'property' && !nodo.computed) continue;
    if (nodo.type === 'Property' && k === 'key' && !nodo.computed) continue;
    if (Array.isArray(v)) v.forEach(x => usosAlCargar(x, out));
    else if (v && typeof v === 'object') usosAlCargar(v, out);
  }
}

test('el código que corre al cargar solo usa nombres de su archivo o de uno anterior', () => {
  const malos = [];
  asts.forEach((ast, idx) => {
    if (!ast) return;
    for (const st of ast.body) {
      if (st.type === 'FunctionDeclaration') continue;
      const ids = [];
      usosAlCargar(st, ids);
      for (const id of ids) {
        if (declarados.has(id.name) && declarados.get(id.name) > idx) {
          malos.push(`${ORDEN[idx]}:${id.loc.start.line} usa ${id.name} (de ${ORDEN[declarados.get(id.name)]})`);
        }
      }
    }
  });
  assert.deepStrictEqual(malos, []);
});

test('portal-cliente.html carga los archivos en orden, con la misma versión', () => {
  const html = fs.readFileSync(path.join(RAIZ, 'portal-cliente.html'), 'utf8');
  const tags = [...html.matchAll(/<script src="(assets\/js\/portal[^"?]*)\?v=([^"]+)"><\/script>/g)];
  assert.deepStrictEqual(tags.map(t => t[1]), ORDEN, 'orden de los <script> distinto al del manifiesto');
  const versiones = new Set(tags.map(t => t[2]));
  assert.strictEqual(versiones.size, 1, `versiones distintas: ${[...versiones].join(', ')}`);
  // Seguidos, sin nada entre ellos, y antes del script en línea que escucha portalListo
  const ini = html.indexOf(tags[0][0]);
  const fin = html.indexOf(tags[tags.length - 1][0]) + tags[tags.length - 1][0].length;
  assert.ok(!/<script>/.test(html.slice(ini, fin)), 'hay otro script entre los del portal');
  assert.ok(html.indexOf('portalListo') > fin, 'el script que espera portalListo debe ir después');
});

console.log(`\n${pasaron} pasaron, ${fallos} fallaron (${existentes.length - 1} de ${MANIFIESTO.length - 1} archivos movidos)`);
process.exit(fallos ? 1 : 0);
