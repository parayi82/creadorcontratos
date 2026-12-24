// tests/corporativo-navegador.test.js — módulo Compliance corporativo en el portal real
// (portal-cliente.html) con Supabase simulado en memoria: captura de la sociedad,
// socios, asamblea con quórum en vivo, acta imprimible, libro solo-agregar con
// anulación, escritura con archivo, marcar obligación cumplida, módulo apagado,
// tablas faltantes y vista de celular.
//   node tests/corporativo-navegador.test.js
// Requiere Playwright con Chromium (ya instalados en el entorno de Claude Code).
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('  - Playwright no está instalado: se omite la prueba de navegador.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const ORIGEN = 'https://portal.test';   // contexto seguro: crypto.subtle existe, como en producción
const RFC = 'AAA010101AAA';
const SESION = { access_token: 't', user: { id: 'u-1', email: 'x@clicklaboral.mx', created_at: '2025-01-10T00:00:00Z',
  user_metadata: { rfc: RFC, empresa: 'Empresa Demo', plan: 'pyme' } } };

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n').slice(0, 8).join('\n      ')); }
}

// Supabase en memoria: select/eq/order/range, insert/update/upsert/delete y storage.
const SUPABASE_FALSO = (sinTablasCorp) => `
(function(){
  var SESION = ${JSON.stringify(SESION)};
  var SIN_CORP = ${sinTablasCorp ? 'true' : 'false'};
  var db = window.__DB = { trabajadores: [], documentos_expediente: [], solicitudes: [], alertas_laborales: [], documentos_identidad: [] };
  var seq = 1;
  window.__ARCHIVOS = {};
  function consulta(tabla){
    var op = 'select', filtros = [], valores = null, rango = null, uno = false, conflicto = null;
    function aplica(f){ return filtros.every(function(x){ return String(f[x[0]]) === String(x[1]); }); }
    var q = new Proxy({}, { get: function(_t, k){
      if (k === 'then') return function(res, rej){
        if (SIN_CORP && /^corp_/.test(tabla)) return Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'Could not find the table' } }).then(res, rej);
        var filas = db[tabla] = db[tabla] || [];
        var out = null, error = null;
        if (op === 'select') { out = filas.filter(aplica); if (rango) out = out.slice(rango[0], rango[1] + 1); }
        if (op === 'insert' || op === 'upsert') {
          [].concat(valores).forEach(function(v){
            var r = JSON.parse(JSON.stringify(v));
            if (tabla === 'corp_movimientos') { r.id = seq++; r.ts_servidor = new Date().toISOString(); }
            else if (r.id == null && tabla !== 'corp_sociedad' && tabla !== 'corp_cumplimiento') r.id = 'id-' + (seq++);
            if (op === 'upsert' && conflicto) {
              var cols = conflicto.split(','), i = filas.findIndex(function(f){ return cols.every(function(c){ return String(f[c]) === String(r[c]); }); });
              if (i >= 0) { filas[i] = Object.assign({}, filas[i], r); return; }
            }
            filas.push(r);
          });
        }
        if (op === 'update') { if (tabla === 'corp_movimientos') error = { code: '42501', message: 'inmutable' }; else filas.forEach(function(f){ if (aplica(f)) Object.assign(f, JSON.parse(JSON.stringify(valores))); }); }
        if (op === 'delete') { if (tabla === 'corp_movimientos') error = { code: '42501', message: 'inmutable' }; else db[tabla] = filas.filter(function(f){ return !aplica(f); }); }
        var data = uno ? (out && out[0]) || null : out;
        return Promise.resolve({ data: data, error: error }).then(res, rej);
      };
      if (k === 'eq') return function(c, v){ filtros.push([c, v]); return q; };
      if (k === 'range') return function(a, b){ rango = [a, b]; return q; };
      if (k === 'single' || k === 'maybeSingle') return function(){ uno = true; return q; };
      if (k === 'insert') return function(v){ op = 'insert'; valores = v; return q; };
      if (k === 'update') return function(v){ op = 'update'; valores = v; return q; };
      if (k === 'upsert') return function(v, o){ op = 'upsert'; valores = v; conflicto = o && o.onConflict; return q; };
      if (k === 'delete') return function(){ op = 'delete'; return q; };
      return function(){ return q; };
    }});
    return q;
  }
  var cliente = {
    auth: {
      getSession: function(){ return Promise.resolve({ data: { session: SESION }, error: null }); },
      refreshSession: function(){ return Promise.resolve({ data: { session: SESION }, error: null }); },
      getUser: function(){ return Promise.resolve({ data: { user: SESION.user }, error: null }); },
      onAuthStateChange: function(){ return { data: { subscription: { unsubscribe: function(){} } } }; },
      signOut: function(){ return Promise.resolve({ error: null }); },
    },
    from: consulta,
    rpc: function(){ return Promise.resolve({ data: null, error: null }); },
    storage: { from: function(b){ return {
      upload: function(ruta, file, o){ if (window.__ARCHIVOS[ruta]) return Promise.resolve({ error: { message: 'existe' } }); window.__ARCHIVOS[ruta] = { bucket: b, tipo: o && o.contentType, upsert: o && o.upsert, size: file.size }; return Promise.resolve({ data: { path: ruta }, error: null }); },
      createSignedUrl: function(ruta){ return Promise.resolve({ data: { signedUrl: 'about:blank#' + ruta }, error: null }); },
    }; } },
  };
  window.supabase = { createClient: function(){ return cliente; } };
})();`;

const PREPARAR = `
(function(){
  window.__IMPRESOS = [];
  window.open = function(){ var buf = ''; var w = { document: { write: function(h){ buf += h; }, close: function(){ window.__IMPRESOS.push(buf); } }, focus: function(){}, print: function(){}, close: function(){}, location: '' }; return w; };
  window.confirm = function(){ return true; };
  window.alert = function(m){ (window.__ALERTAS = window.__ALERTAS || []).push(m); };
  try { sessionStorage.clear(); localStorage.clear(); } catch (_) {}
})();`;

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

async function abrir(navegador, { modulo = true, sinTablas = false, ancho = 1280 } = {}) {
  const contexto = await navegador.newContext({ viewport: { width: ancho, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
  const page = await contexto.newPage();
  await page.clock.setFixedTime(new Date('2026-12-09T12:00:00-06:00'));
  await page.addInitScript(PREPARAR);
  const errores = [];
  page.on('pageerror', (e) => errores.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errores.push('console: ' + m.text()); });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGEN) {
      const p = decodeURIComponent(url.pathname);
      if (p.startsWith('/.netlify/functions/') || p.startsWith('/api/')) {
        const nombre = p.split('/').pop();
        const cuerpo = nombre === 'modulos-cliente' ? { modulos: { corporativo: modulo } } : {};
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cuerpo) });
      }
      const archivo = path.join(RAIZ, p);
      if (archivo.startsWith(RAIZ) && fs.existsSync(archivo) && fs.statSync(archivo).isFile()) {
        return route.fulfill({ status: 200, contentType: MIME[path.extname(p)] || 'application/octet-stream', body: fs.readFileSync(archivo) });
      }
      return route.fulfill({ status: 404, body: '' });
    }
    if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO(sinTablas) });
    if (/\.supabase\.co$/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (/cdnjs|jsdelivr/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    return route.abort();
  });
  await page.goto(ORIGEN + '/portal-cliente.html');
  await page.waitForFunction(() => typeof goPanel === 'function' && (0, eval)('clienteActual') && window._modulosCliente);
  await page.waitForTimeout(800);
  return { contexto, page, errores };
}

const llenar = async (page, campos) => {
  for (const [k, v] of Object.entries(campos)) {
    const sel = '#corpf-' + k;
    const tag = await page.$eval(sel, (el) => el.tagName + ':' + (el.type || ''));
    if (tag.startsWith('SELECT')) await page.selectOption(sel, String(v));
    else if (tag.endsWith('checkbox')) await page.setChecked(sel, !!v);
    else await page.fill(sel, String(v));
  }
};
const guardar = async (page) => {
  await page.click('#corp-guardar');
  await page.waitForFunction(() => { const m = document.getElementById('corp-modal'); return !m || m.hidden || !document.getElementById('corp-form-error').hidden; });
  const err = await page.$eval('#corp-form-error', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
  if (err) throw new Error('el formulario no se guardó: ' + err);
};
// CORP_CAPTURAS=<carpeta> guarda capturas de pantalla para revisión visual.
const captura = async (page, nombre) => { if (process.env.CORP_CAPTURAS) await page.screenshot({ path: path.join(process.env.CORP_CAPTURAS, nombre + '.png'), fullPage: true }); };
const db = (page, t) => page.evaluate((x) => window.__DB[x] || [], t);

(async () => {
  const sistema = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
  const navegador = await chromium.launch().catch((e) => {
    if (fs.existsSync(sistema)) return chromium.launch({ executablePath: sistema, args: ['--headless', '--no-sandbox'] });
    throw e;
  });
  try {
    const { contexto, page, errores } = await abrir(navegador);

    await test('el menú muestra el módulo cuando está encendido y el panel abre en Resumen', async () => {
      assert.strictEqual(await page.$eval('.nav-item[data-modulo="corporativo"]', (e) => e.hidden), false);
      // Desde dic 2026 el menú va por secciones plegables: se abre «Gobierno corporativo»
      await page.click('.sb-grupo[data-seccion="corporativo"] .sb-sec-btn');
      await page.click('.nav-item[data-modulo="corporativo"]');
      await page.waitForSelector('.corp-tabs');
      assert.ok((await page.textContent('#topbar-title')).includes('Compliance corporativo'));
      const t = await page.textContent('#corp-contenido');
      assert.ok(t.includes('Calendario de obligaciones corporativas'));
      assert.ok(t.includes('Completar los datos de la sociedad'));
    });

    await test('captura los datos de la sociedad (upsert por cliente_rfc)', async () => {
      await page.click('.corp-tab >> text=Sociedad');
      await page.click('text=✏️ Editar');
      await llenar(page, { razon_social: 'Empresa Demo', tipo_sociedad: 'sa', fecha_constitucion: '2015-03-02', folio_mercantil: 'N-2015-001',
        capital_fijo: 50000, capital_variable_monto: 50000, valor_nominal: 100, organo_administracion: 'administrador_unico', libro_actas_asambleas: true });
      await guardar(page);
      const s = await db(page, 'corp_sociedad');
      assert.strictEqual(s.length, 1);
      assert.strictEqual(s[0].cliente_rfc, RFC);
      assert.strictEqual(s[0].capital_fijo, 50000);
      assert.strictEqual(s[0].cierre_ejercicio_mes, 12);
      assert.ok((await page.textContent('#corp-contenido')).includes('N-2015-001'));
      // Editar de nuevo no duplica
      await page.click('text=✏️ Editar');
      await llenar(page, { duracion: '99 años' });
      await guardar(page);
      assert.strictEqual((await db(page, 'corp_sociedad')).length, 1);
    });

    await test('agrega socios y calcula participación y beneficiario controlador', async () => {
      await page.click('.corp-tab >> text=Socios y capital');
      for (const s of [{ nombre: 'Ana Pérez', tipo_persona: 'fisica', rfc_socio: 'PEAA800101AAA', acciones: 700, aportacion: 70000 },
        { nombre: 'Beto Ruiz', tipo_persona: 'fisica', rfc_socio: 'RUBB800101AAA', acciones: 300, aportacion: 30000 }]) {
        await page.click('text=＋ Agregar socio');
        await llenar(page, s);
        await guardar(page);
      }
      const t = await page.textContent('#corp-contenido');
      await captura(page, '2-socios');
      assert.ok(t.includes('70.00%') && t.includes('30.00%'), 'porcentajes');
      assert.ok(t.includes('Posible B.C.'), 'beneficiario posible');
      assert.ok(!t.includes('no cuadran'), '1,000 acciones × $100 = capital');
      assert.strictEqual((await db(page, 'corp_socios')).length, 2);
    });

    await test('validación: un campo obligatorio vacío no guarda', async () => {
      await page.click('text=＋ Agregar socio');
      await page.click('#corp-guardar');
      assert.ok((await page.textContent('#corp-form-error')).includes('Nombre'));
      await page.click('.corp-modal-pie >> text=Cancelar');
      assert.strictEqual((await db(page, 'corp_socios')).length, 2);
    });

    await test('asamblea extraordinaria: asistencia, quórum en vivo y acta imprimible', async () => {
      await page.click('.corp-tab >> text=Asambleas y actas');
      await page.click('.corp-card-head >> text=＋ Nueva asamblea');
      await llenar(page, { tipo: 'extraordinaria', fecha: '2026-12-01', hora: '10:00', convocatoria_fecha: '2026-11-10',
        orden_del_dia: 'Aumento de capital\nDesignación de delegado', presidente: 'Ana Pérez', secretario: 'Beto Ruiz', escrutador: 'Beto Ruiz', estado: 'celebrada' });
      await page.check('#corp-asistentes input[data-asist="0"]');
      let qv = await page.textContent('#corp-quorum-vista');
      assert.ok(qv.includes('insuficiente') && qv.includes('70.00%'), 'con 70% no llega al 75%: ' + qv);
      await page.click('text=Todos presentes');
      qv = await page.textContent('#corp-quorum-vista');
      assert.ok(qv.includes('Quórum suficiente') && qv.includes('LGSM Art. 190'), qv);
      assert.strictEqual(await page.inputValue('#corpf-acciones_presentes'), '1000');
      await captura(page, '3-asamblea-form');
      await guardar(page);
      await captura(page, '4-asambleas');
      const a = (await db(page, 'corp_asambleas'))[0];
      assert.strictEqual(a.asistentes.length, 2);
      assert.strictEqual(a.acciones_presentes, 1000);
      await page.click('.corp-asamblea >> text=🖨 Acta');
      const acta = await page.evaluate(() => window.__IMPRESOS[window.__IMPRESOS.length - 1]);
      assert.ok(acta.includes('Acta de asamblea general extraordinaria'));
      assert.ok(acta.includes('Aumento de capital') && acta.includes('delegado especial'));
      assert.ok(acta.includes('RFC ' + RFC));
      const t = await page.textContent('#corp-contenido');
      assert.ok(t.includes('Protocolizada') && t.includes('En libro'));
    });

    await test('el calendario pide protocolizar e inscribir el acta y se puede marcar una obligación', async () => {
      await page.click('.corp-tab >> text=Resumen');
      let t = await page.textContent('#corp-contenido');
      assert.ok(t.includes('Protocolizar el acta ante notario'));
      assert.ok(t.includes('Asamblea ordinaria anual — ejercicio 2025'));
      const fila = page.locator('.corp-ob', { hasText: 'Asamblea ordinaria anual — ejercicio 2025' });
      await fila.locator('text=✓ Marcar cumplida').click();
      await page.waitForFunction(() => (window.__DB.corp_cumplimiento || []).length === 1);
      const c = await db(page, 'corp_cumplimiento');
      assert.strictEqual(c[0].clave, 'asamblea_anual:2025');
      await page.waitForSelector('.corp-ob.cumplida');
      t = await page.locator('.corp-ob', { hasText: 'ejercicio 2025' }).textContent();
      assert.ok(t.includes('Cumplida') && t.includes('Quitar marca'));
    });

    await test('libro de registro: asiento, aviso al SAT y anulación sin borrar', async () => {
      await page.click('.corp-tab >> text=Libro de registro');
      await page.click('text=＋ Asiento');
      await llenar(page, { fecha: '2026-12-02', tipo: 'transmision', socio_origen: 'Beto Ruiz', socio_destino: 'Ana Pérez', acciones: 100 });
      await guardar(page);
      await page.click('.corp-tab >> text=Resumen');
      assert.ok((await page.textContent('#corp-contenido')).includes('Aviso de actualización de socios o accionistas al SAT'));
      await page.click('.corp-tab >> text=Libro de registro');
      await page.click('.corp-tabla >> text=Anular');
      await llenar(page, { notas: 'abc' });
      await page.click('#corp-guardar');
      assert.ok((await page.textContent('#corp-form-error')).includes('motivo'));
      await llenar(page, { notas: 'Error de captura en el número de acciones' });
      await guardar(page);
      const m = await db(page, 'corp_movimientos');
      assert.strictEqual(m.length, 2);
      assert.strictEqual(m[1].tipo, 'anulacion'); assert.strictEqual(m[1].anula_id, m[0].id);
      assert.strictEqual(await page.locator('tr.corp-anulado').count(), 1);
      assert.strictEqual(await page.locator('.corp-tabla >> text=Anular').count(), 0);
      await page.click('.corp-tab >> text=Resumen');
      assert.ok(!(await page.textContent('#corp-contenido')).includes('Aviso de actualización de socios'), 'el asiento anulado ya no genera aviso');
    });

    await test('escritura con archivo PDF: sube al bucket privado en la carpeta del RFC con SHA-256', async () => {
      await page.click('.corp-tab >> text=Escrituras');
      await page.click('.corp-card-head >> text=＋ Escritura o documento');
      await llenar(page, { titulo: 'Escritura constitutiva', tipo: 'constitutiva', numero_instrumento: '12,345', fecha: '2015-03-02' });
      await page.setInputFiles('#corpf-_archivo', { name: 'Constitutiva Demo ñ.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 prueba') });
      await guardar(page);
      const d = (await db(page, 'corp_documentos'))[0];
      assert.ok(d.archivo_path.startsWith(RFC + '/'), d.archivo_path);
      assert.ok(/^[\w./-]+$/.test(d.archivo_path), 'ruta solo con caracteres seguros: ' + d.archivo_path);
      assert.match(d.archivo_sha256, /^[0-9a-f]{64}$/);
      const arch = await page.evaluate(() => window.__ARCHIVOS);
      assert.strictEqual(arch[d.archivo_path].bucket, 'corporativo');
      assert.strictEqual(arch[d.archivo_path].upsert, false);
      assert.ok((await page.textContent('#corp-contenido')).includes('Sin inscribir'));
    });

    await test('un archivo que no es PDF/JPG/PNG se rechaza', async () => {
      await page.click('.corp-card-head >> text=＋ Escritura o documento');
      await llenar(page, { titulo: 'Otro', tipo: 'otro' });
      await page.setInputFiles('#corpf-_archivo', { name: 'x.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') });
      await page.click('#corp-guardar');
      await page.waitForFunction(() => !document.getElementById('corp-form-error').hidden);
      assert.ok((await page.textContent('#corp-form-error')).includes('PDF'));
      await page.keyboard.press('Escape');
      assert.strictEqual((await db(page, 'corp_documentos')).length, 1);
    });

    await test('poder y nombramiento: aparecen y el expediente imprime todo', async () => {
      await page.click('.corp-tab >> text=Órganos y poderes');
      await page.click('text=＋ Poder');
      await llenar(page, { apoderado: 'Carla Gómez', vigencia_hasta: '2027-01-15' });
      await page.check('[data-multi="facultades"][value="pleitos_cobranzas"]');
      await guardar(page);
      const p = (await db(page, 'corp_poderes'))[0];
      assert.deepStrictEqual(p.facultades, ['pleitos_cobranzas']);
      assert.ok((await page.textContent('#corp-contenido')).includes('Por vencer'));
      await page.click('text=＋ Nombramiento');
      await llenar(page, { nombre: 'Luis Mora', cargo: 'comisario', fecha_nombramiento: '2025-04-01' });
      await guardar(page);
      await page.click('.corp-tab >> text=Resumen');
      await page.click('text=🖨 Expediente corporativo');
      await captura(page, '1-resumen');
      const exp = await page.evaluate(() => window.__IMPRESOS[window.__IMPRESOS.length - 1]);
      for (const x of ['Ana Pérez', 'Carla Gómez', 'Luis Mora', 'Escritura constitutiva', 'Inscribir el poder general']) assert.ok(exp.includes(x), 'falta ' + x);
    });

    await test('borrar un socio lo quita de la lista', async () => {
      await page.click('.corp-tab >> text=Socios y capital');
      await page.click('tr:has-text("Beto Ruiz") >> text=Editar');
      await page.click('text=🗑 Borrar');
      await page.waitForFunction(() => window.__DB.corp_socios.length === 1);
      assert.ok(!(await page.textContent('#corp-contenido')).includes('Beto Ruiz'));
    });

    await test('sin errores en la página durante todo el recorrido', async () => {
      assert.deepStrictEqual(errores, []);
    });
    await contexto.close();

    // Módulo apagado
    {
      const { contexto: c2, page: p2, errores: e2 } = await abrir(navegador, { modulo: false });
      await test('módulo apagado: oculto en el menú y goPanel muestra el aviso', async () => {
        assert.strictEqual(await p2.$eval('.nav-item[data-modulo="corporativo"]', (e) => e.hidden), true);
        await p2.evaluate(() => goPanel('corporativo'));
        assert.ok(await p2.$eval('#panel-modulo-off', (e) => e.classList.contains('active')));
        assert.ok(!(await p2.$eval('#panel-corporativo', (e) => e.classList.contains('active'))));
        assert.deepStrictEqual(e2, []);
      });
      await c2.close();
    }
    // Sin la migración aplicada
    {
      const { contexto: c3, page: p3, errores: e3 } = await abrir(navegador, { sinTablas: true });
      await test('sin la migración: mensaje claro y sin errores', async () => {
        await p3.evaluate(() => goPanel('corporativo'));
        await p3.waitForFunction(() => /aún no está listo/.test(document.getElementById('corp-contenido').textContent));
        assert.deepStrictEqual(e3.filter((e) => !/corporativo: no se pudo leer/.test(e)), []);
      });
      await c3.close();
    }
    // Celular
    {
      const { contexto: c4, page: p4 } = await abrir(navegador, { ancho: 390 });
      await test('en celular (390 px) el panel y el formulario no desbordan', async () => {
        await p4.evaluate(() => goPanel('corporativo'));
        await p4.waitForSelector('.corp-tabs');
        await p4.evaluate(() => corpAbrirForm('asamblea'));
        await captura(p4, '5-celular-form');
        const ancho = await p4.evaluate(() => ({ doc: document.documentElement.scrollWidth, caja: document.querySelector('.corp-modal-caja').getBoundingClientRect().right }));
        assert.ok(ancho.doc <= 390 && ancho.caja <= 390, JSON.stringify(ancho));
      });
      await c4.close();
    }
  } finally {
    await navegador.close();
  }
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
