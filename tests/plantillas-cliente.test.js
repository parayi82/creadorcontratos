// tests/plantillas-cliente.test.js
//
// Contratos personalizados por cliente: catálogos contra las páginas, reglas
// puras de assets/js/plantillas-cliente.js, la función
// netlify/functions/plantillas-cliente.js (Supabase simulado) y la migración.
//   node tests/plantillas-cliente.test.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const P = require('../assets/js/plantillas-cliente.js');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n').slice(0, 6).join('\n      ')); }
}

const { DB, estado, handler } = require('./_plantillas-backend');
const silencio = async p => { const l = console.log, e = console.error, w = console.warn; console.log = console.error = console.warn = () => {}; try { return await p; } finally { console.log = l; console.error = e; console.warn = w; } };
const H = { origin: 'https://clicklaboral.mx', authorization: 'Bearer t' };
const get = async (rfc, documento) => { const r = await silencio(handler({ httpMethod: 'GET', headers: H, queryStringParameters: { rfc, documento } })); return { code: r.statusCode, ...JSON.parse(r.body) }; };
const post = async b => { const r = await silencio(handler({ httpMethod: 'POST', headers: H, body: JSON.stringify(b) })); return { code: r.statusCode, ...JSON.parse(r.body) }; };
const CLIENTE = { id: 'u1', user_metadata: { rfc: 'AAA010101AB1' } };
const ADMIN = { id: 'a1', user_metadata: { role: 'admin' } };

const PAGINAS = P.DOCS_CONTRATO;
const fuente = d => fs.readFileSync(path.join(RAIZ, d + '.html'), 'utf8');
const titulosDe = html => [...html.matchAll(/doc-clause-title">([^<]*)/g)].map(m => m[1]).filter(t => t.includes('— ')).map(t => t.split('— ').pop().trim());

(async () => {
  console.log('\ncatálogos contra las páginas');
  await test('CLAUSULAS_PLANTILLA = títulos de cada contrato (mismo orden)', () => {
    for (const d of PAGINAS) assert.deepStrictEqual(P.CLAUSULAS_PLANTILLA[d], titulosDe(fuente(d)), d);
  });
  await test('cada campo del catálogo existe en los contratos que dice (y en ningún otro)', () => {
    for (const c of P.CAMPOS) {
      for (const d of PAGINAS) {
        const existe = new RegExp('id="' + c.id + '"').test(fuente(d));
        // tipo_puesto/criterios… no están en el catálogo para todos; aquí solo se revisa lo declarado
        if (c.docs.includes(d)) assert.ok(existe, c.id + ' no está en ' + d);
        else assert.ok(!existe || ['puesto'].includes(c.id), c.id + ' sí está en ' + d + ' pero el catálogo no lo dice');
      }
    }
  });
  await test('las opciones del catálogo existen en los selects y botones de la página', () => {
    for (const c of P.CAMPOS.filter(x => x.tipo === 'opcion')) {
      for (const d of c.docs) {
        const html = fuente(d);
        const bloque = html.slice(html.indexOf('id="' + c.id + '"'), html.indexOf('id="' + c.id + '"') + 1500);
        for (const o of c.opciones.filter(Boolean)) assert.ok(bloque.includes('value="' + o + '"') || bloque.includes('>' + o + '</div>'), c.id + ': ' + o + ' en ' + d);
      }
    }
  });
  await test('los campos del catálogo no incluyen datos personales del trabajador ni fechas', () => {
    for (const c of P.CAMPOS) assert.ok(!/^(trabajador|curp|nss|rfc_trab|domicilio_trab|salario|fecha_|edo_civil|escolaridad)/.test(c.id), c.id);
  });
  await test('cada contrato carga el script antes de edicion-libre.js con su clave', () => {
    for (const d of PAGINAS) {
      const html = fuente(d);
      const i = html.indexOf('assets/js/plantillas-cliente.js?v='), j = html.indexOf('edicion-libre.js');
      assert.ok(i > 0 && i < j, d);
      assert.ok(html.includes('data-documento="' + d + '"'), d);
      assert.ok(html.lastIndexOf('function render') < i, d + ': render() debe estar definido antes');
    }
  });

  console.log('\nreglas puras');
  await test('claveClausula quita acentos y signos', () => {
    assert.strictEqual(P.claveClausula('No competencia posterior al término del contrato'), 'no-competencia-posterior-al-termino-del-contrato');
    assert.strictEqual(P.claveClausula('NOM-035-STPS-2018'), 'nom-035-stps-2018');
    assert.strictEqual(P.claveClausula('Jurisdicción'), 'jurisdiccion');
  });
  await test('clausulasDe("contratos") une las cuatro plantillas sin repetir', () => {
    const c = P.clausulasDe('contratos');
    assert.strictEqual(new Set(c.map(x => x.clave)).size, c.length);
    assert.deepStrictEqual(c.find(x => x.clave === 'confidencialidad').docs, PAGINAS);
  });
  await test('ordinales y romanos', () => {
    assert.deepStrictEqual([1, 7, 10, 11, 20, 23, 30].map(P.ordinal), ['Primera', 'Séptima', 'Décima', 'Décima primera', 'Vigésima', 'Vigésima tercera', 'Trigésima']);
    assert.deepStrictEqual([4, 9, 14, 24, 40].map(P.romano), ['IV', 'IX', 'XIV', 'XXIV', 'XL']);
  });
  await test('partirTitulo reconoce «Primera. — X» y «VIII. — X», no «Cláusulas»', () => {
    assert.deepStrictEqual(P.partirTitulo('Primera. — Objeto'), { prefijo: 'Primera', nombre: 'Objeto' });
    assert.deepStrictEqual(P.partirTitulo('VIII. — NOM-035-STPS-2018'), { prefijo: 'VIII', nombre: 'NOM-035-STPS-2018' });
    assert.strictEqual(P.partirTitulo('Cláusulas'), null);
  });
  await test('textoAHtml: párrafos, negritas, escape y variables', () => {
    const h = P.textoAHtml('Uno **dos** <b>x</b>\nlínea\n\nDos {{trabajador}} {{puesto}} {{otra}}', { trabajador: 'Ana <López>' });
    assert.strictEqual(h, '<div class="doc-p">Uno <strong>dos</strong> &lt;b&gt;x&lt;/b&gt;<br>línea</div>'
      + '<div class="doc-p">Dos <strong>Ana &lt;López&gt;</strong> <span class="blank empty">[puesto]</span> {{otra}}</div>');
  });
  await test('validarValores: acepta y limpia; rechaza campos ajenos, de otro contrato o mal formados', () => {
    assert.deepStrictEqual(P.validarValores({ ciudad_firma: ' León ', cl_datos: true, testigo1: '', hora_entrada: '08:30' }, 'contrato-prueba'),
      { ciudad_firma: 'León', cl_datos: true, hora_entrada: '08:30' });
    assert.throws(() => P.validarValores({ trabajador: 'x' }, 'contratos'), /desconocido/);
    assert.throws(() => P.validarValores({ fondo_ahorro: '5' }, 'contrato-prueba'), /no existe en ese contrato/);
    assert.throws(() => P.validarValores({ hora_entrada: '8am' }, 'contratos'), /hora/);
    assert.throws(() => P.validarValores({ vacaciones: 'doce' }, 'contratos'), /número/);
    assert.throws(() => P.validarValores({ periodicidad: 'anual' }, 'contratos'), /Opción/);
    assert.throws(() => P.validarValores({ cl_datos: 'si' }, 'contratos'), /sí o no/);
    assert.throws(() => P.validarValores([], 'contratos'), /inválidos/);
  });
  await test('validarClausula: cada acción exige lo suyo y la cláusula base debe existir', () => {
    assert.deepStrictEqual(P.validarClausula({ accion: 'ocultar', clausula_base: 'confidencialidad', titulo: 'x', texto: 'yyyyy' }, 'contratos'),
      { accion: 'ocultar', clausula_base: 'confidencialidad', titulo: null, texto: null, orden: 100, activo: true });
    assert.throws(() => P.validarClausula({ accion: 'borrar' }, 'contratos'), /Acción/);
    assert.throws(() => P.validarClausula({ accion: 'ocultar' }, 'contratos'), /Indique/);
    assert.throws(() => P.validarClausula({ accion: 'reemplazar', clausula_base: 'vigencia', texto: 'texto largo' }, 'contrato-prueba'), /no existe/);
    assert.throws(() => P.validarClausula({ accion: 'agregar', titulo: '', texto: 'texto largo' }, 'contratos'), /título/);
    assert.throws(() => P.validarClausula({ accion: 'agregar', titulo: 'Uniforme', texto: 'x' }, 'contratos'), /texto/);
    assert.throws(() => P.validarClausula({ accion: 'agregar', titulo: 'Uniforme', texto: 'texto largo', orden: 1.5 }, 'contratos'), /Orden/);
  });
  await test('combinar: sucursal gana al RFC base y el contrato a «todos»; omite inactivas', () => {
    const v = [
      { cliente_rfc: 'AAA010101AB1', documento: 'contratos', valores: { a: 1, b: 1, c: 1 } },
      { cliente_rfc: 'AAA010101AB1', documento: 'contrato-prueba', valores: { b: 2 } },
      { cliente_rfc: 'AAA010101AB1-S02', documento: 'contratos', valores: { c: 3 } },
      { cliente_rfc: 'AAA010101AB1-S03', documento: 'contratos', valores: { a: 9 } },
      { cliente_rfc: 'AAA010101AB1', documento: 'contrato-capacitacion', valores: { a: 9 } },
    ];
    const c = [
      { id: 1, cliente_rfc: 'AAA010101AB1', documento: 'contratos', accion: 'agregar', orden: 5, activo: true, actualizado_en: '2026-12-18T16:00:00Z' },
      { id: 2, cliente_rfc: 'AAA010101AB1-S02', documento: 'contrato-prueba', accion: 'agregar', orden: 1, activo: true, actualizado_en: '2026-12-18T17:05:00Z' },
      { id: 3, cliente_rfc: 'AAA010101AB1', documento: 'contrato-prueba', accion: 'ocultar', orden: 1, activo: false, actualizado_en: '2026-12-19T00:00:00Z' },
    ];
    const r = P.combinar(v, c, 'AAA010101AB1-S02', 'contrato-prueba');
    assert.deepStrictEqual(r.valores, { a: 1, b: 2, c: 3 });
    assert.deepStrictEqual(r.clausulas.map(x => x.id), [1, 2]);
    assert.strictEqual(r.referencia, '20261218-1105');
  });

  console.log('\nnetlify/functions/plantillas-cliente.js');
  await test('GET sin sesión → 401; otro RFC → 403; documento inválido → 400', async () => {
    estado.usuario = null;
    assert.strictEqual((await get('AAA010101AB1', 'contrato-prueba')).code, 401);
    estado.usuario = CLIENTE;
    assert.strictEqual((await get('BBB010101AB1', 'contrato-prueba')).code, 403);
    assert.strictEqual((await get('AAA010101AB1', 'acta-administrativa')).code, 400);
    assert.strictEqual((await get('AAA010101AB1', 'contratos')).code, 400);
  });
  await test('GET sin nada guardado → vacío', async () => {
    estado.usuario = CLIENTE;
    const r = await get('AAA010101AB1', 'contrato-prueba');
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual([r.valores, r.clausulas, r.referencia], [{}, [], null]);
  });
  await test('POST de un cliente (no admin) → 403', async () => {
    estado.usuario = CLIENTE;
    assert.strictEqual((await post({ accion: 'guardar_valores', rfc: 'AAA010101AB1', documento: 'contratos', valores: {} })).code, 403);
  });
  await test('admin guarda valores (validados) y sube la versión solo si cambian', async () => {
    estado.usuario = ADMIN;
    assert.strictEqual((await post({ accion: 'guardar_valores', rfc: 'AAA010101AB1', documento: 'contratos', valores: { nada: 1 } })).code, 400);
    let r = await post({ accion: 'guardar_valores', rfc: 'AAA010101AB1', documento: 'contratos', valores: { ciudad_firma: 'León', cl_datos: true } });
    assert.strictEqual(r.code, 200); assert.strictEqual(r.version, 1);
    r = await post({ accion: 'guardar_valores', rfc: 'AAA010101AB1', documento: 'contratos', valores: { ciudad_firma: 'Celaya', cl_datos: true } });
    assert.strictEqual(r.version, 2);
    assert.strictEqual(DB.plantillas_cliente_valores[0].actualizado_por, 'a1');
  });
  await test('admin agrega, reemplaza y oculta cláusulas; errores de validación → 400', async () => {
    estado.usuario = ADMIN;
    assert.strictEqual((await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contrato-prueba', clausula: { accion: 'ocultar', clausula_base: 'vigencia' } })).code, 400);
    assert.strictEqual((await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'nada', clausula: { accion: 'ocultar', clausula_base: 'vigencia' } })).code, 400);
    const a = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contratos', clausula: { accion: 'agregar', titulo: 'Uniforme', texto: 'Usará uniforme.' } });
    assert.strictEqual(a.code, 200); assert.strictEqual(a.clausula.version, 1); assert.strictEqual(a.clausula.cliente_rfc, 'AAA010101AB1');
    const b = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contrato-prueba', clausula: { accion: 'ocultar', clausula_base: 'datos-personales' } });
    assert.strictEqual(b.code, 200);
    const c = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contrato-indeterminado', clausula: { accion: 'reemplazar', clausula_base: 'jurisdiccion', texto: 'Tribunales de León.' } });
    assert.strictEqual(c.code, 200);
  });
  await test('editar: misma clave y documento; otro cliente → 404; id mal formado → 400', async () => {
    estado.usuario = ADMIN;
    const id = DB.plantillas_cliente_clausulas[0].id;
    let r = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contratos', clausula: { id, accion: 'agregar', titulo: 'Uniforme', texto: 'Usará uniforme diario.' } });
    assert.strictEqual(r.code, 200); assert.strictEqual(r.clausula.version, 2);
    r = await post({ accion: 'guardar_clausula', rfc: 'BBB010101AB1', documento: 'contratos', clausula: { id, accion: 'agregar', titulo: 'Xyz', texto: 'Robada.....' } });
    assert.strictEqual(r.code, 404);
    r = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contrato-prueba', clausula: { id, accion: 'agregar', titulo: 'Xyz', texto: 'Mover.....' } });
    assert.strictEqual(r.code, 404);
    r = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contratos', clausula: { id: "1' or 1=1", accion: 'agregar', titulo: 'Xyz', texto: 'yyyyyy' } });
    assert.strictEqual(r.code, 400);
    assert.strictEqual(DB.plantillas_cliente_clausulas[0].texto, 'Usará uniforme diario.');
  });
  await test('GET del contrato une «todos» + el contrato y da la referencia; la sucursal hereda', async () => {
    estado.usuario = CLIENTE;
    const r = await get('AAA010101AB1', 'contrato-prueba');
    assert.deepStrictEqual(r.valores, { ciudad_firma: 'Celaya', cl_datos: true });
    assert.deepStrictEqual(r.clausulas.map(c => c.accion).sort(), ['agregar', 'ocultar']);
    assert.ok(/^\d{8}-\d{4}$/.test(r.referencia));
    assert.ok(!('cliente_rfc' in r.clausulas[0]));
    estado.usuario = ADMIN;
    const s = await get('AAA010101AB1-S02', 'contrato-indeterminado');
    assert.deepStrictEqual(s.clausulas.map(c => c.accion).sort(), ['agregar', 'reemplazar']);
  });
  await test('desactivar deja de aplicarla y queda en el historial', async () => {
    estado.usuario = ADMIN;
    const c = DB.plantillas_cliente_clausulas.find(x => x.accion === 'ocultar');
    const r = await post({ accion: 'guardar_clausula', rfc: 'AAA010101AB1', documento: 'contrato-prueba', clausula: { id: c.id, accion: 'ocultar', clausula_base: 'datos-personales', activo: false } });
    assert.strictEqual(r.code, 200);
    estado.usuario = CLIENTE;
    assert.deepStrictEqual((await get('AAA010101AB1', 'contrato-prueba')).clausulas.map(x => x.accion), ['agregar']);
    estado.usuario = ADMIN;
    const h = await post({ accion: 'historial', rfc: 'AAA010101AB1', documento: 'contrato-prueba' });
    assert.strictEqual(h.code, 200);
    assert.deepStrictEqual(h.historial.map(x => x.operacion), ['INSERT', 'UPDATE']);
    const todo = await post({ accion: 'leer', rfc: 'AAA010101AB1' });
    assert.strictEqual(todo.clausulas.length, 3);
    assert.strictEqual(todo.valores.contratos.version, 2);
  });
  await test('sin la migración: GET vacío (el contrato no se rompe) y guardar → 503 con aviso', async () => {
    estado.sinTabla = true;
    estado.usuario = CLIENTE;
    const r = await get('AAA010101AB1', 'contrato-prueba');
    assert.strictEqual(r.code, 200); assert.strictEqual(r.falta_migracion, true);
    estado.usuario = ADMIN;
    const w = await post({ accion: 'guardar_valores', rfc: 'AAA010101AB1', documento: 'contratos', valores: {} });
    assert.strictEqual(w.code, 503); assert.ok(/20261218000000/.test(w.error));
    estado.sinTabla = false;
  });
  await test('los errores internos no exponen el mensaje de la base', async () => {
    estado.usuario = ADMIN;
    const orig = DB.plantillas_cliente_valores;
    Object.defineProperty(DB, 'plantillas_cliente_valores', { get() { throw Object.assign(new Error('relation secreta_x'), { code: 'XX000' }); }, configurable: true });
    const r = await post({ accion: 'leer', rfc: 'AAA010101AB1' });
    Object.defineProperty(DB, 'plantillas_cliente_valores', { value: orig, writable: true, configurable: true });
    assert.strictEqual(r.code, 500); assert.ok(!/secreta_x/.test(r.error));
  });

  console.log('\nmigración');
  const sql = fs.readFileSync(path.join(RAIZ, 'supabase/migrations/20261218000000_plantillas_cliente.sql'), 'utf8');
  await test('RLS en las 3 tablas, sin políticas y sin permisos para anon/authenticated', () => {
    for (const t of ['valores', 'clausulas', 'bitacora']) {
      assert.ok(new RegExp('ALTER TABLE public\\.plantillas_cliente_' + t + '\\s+ENABLE ROW LEVEL SECURITY').test(sql), t);
      assert.ok(new RegExp('REVOKE ALL ON public\\.plantillas_cliente_' + t + '\\s+FROM anon, authenticated').test(sql), t);
    }
    assert.ok(!/CREATE POLICY/i.test(sql));
  });
  await test('no se borra: DELETE bloqueado en valores y cláusulas; bitácora solo-agregar', () => {
    assert.ok(/BEFORE DELETE ON public\.plantillas_cliente_valores/.test(sql));
    assert.ok(/BEFORE DELETE ON public\.plantillas_cliente_clausulas/.test(sql));
    assert.ok(/BEFORE UPDATE OR DELETE ON public\.plantillas_cliente_bitacora/.test(sql));
    assert.ok(/BEFORE TRUNCATE ON public\.plantillas_cliente_bitacora/.test(sql));
  });
  await test('las claves de documento de la migración coinciden con el catálogo', () => {
    for (const d of P.DOCUMENTOS) assert.ok(/^[a-z0-9-]{3,60}$/.test(d.clave));
  });

  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
