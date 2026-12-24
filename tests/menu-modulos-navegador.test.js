// tests/menu-modulos-navegador.test.js
//
// Menú del portal agrupado por módulo (dic 2026): abre portal-cliente.html con
// Supabase y las funciones simulados y revisa
//   - secciones plegadas por omisión, que se abren, se recuerdan y se ocultan
//     cuando el cliente no tiene ninguna entrada de esa sección;
//   - módulos apagados por el admin (menú y mosaicos de «Generar documentos»);
//   - un módulo en desarrollo encendido: su aviso y la solicitud prellenada;
//   - los apartados del gobierno corporativo abren su pestaña;
//   - «Transición a 40 horas» con los horarios de la plantilla;
//   - «Módulos y paquetes»;
//   - celular sin desbordes;
//   - el modal 🧩 Módulos del dashboard: agrupado por sección y «aplicar paquete».
//
//   node tests/menu-modulos-navegador.test.js
//   MENU_CAPTURAS=<carpeta>  guarda capturas.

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
const ORIGEN = 'http://portal.test';
const CAPTURAS = process.env.MENU_CAPTURAS || '';
const C = require('../assets/js/modulos-catalogo.js');
const { modulosEfectivos } = require('../netlify/functions/_modulos.js');

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n').slice(0, 10).join('\n      ')); }
}

const RFC = 'AAA010101AAA';
const SESION = {
  access_token: 'token-de-prueba',
  user: { id: 'u-1', email: 'aaa010101aaa@clicklaboral.mx', created_at: '2025-01-10T00:00:00Z',
    user_metadata: { rfc: RFC, empresa: 'Empresa Demo SA de CV', plan: 'pyme', contacto_rrhh: 'Ana López', email_contacto: 'rh@demo.mx' } },
};
const TABLAS = {
  trabajadores: [
    // 09:00–18:00 de lunes a viernes = 45 h
    { id: 1, nombre: 'Ana López', puesto: 'Contadora', activo: true, cliente_rfc: RFC, hora_entrada_habitual: '09:00', hora_salida_habitual: '18:00', dias_descanso: [0, 6] },
    // 08:00–17:00 de lunes a sábado = 54 h
    { id: 2, nombre: 'Bruno Díaz', puesto: 'Almacén', activo: true, cliente_rfc: RFC, hora_entrada_habitual: '08:00', hora_salida_habitual: '17:00', dias_descanso: [0] },
    // Turno partido 08–12 y 14–18, lunes a viernes = 40 h
    { id: 3, nombre: 'Carla Ruiz', puesto: 'Ventas', activo: true, cliente_rfc: RFC, hora_entrada_habitual: '08:00', hora_salida_habitual: '12:00', hora_entrada_habitual_2: '14:00', hora_salida_habitual_2: '18:00', dias_descanso: [0, 6] },
    // Sin horario
    { id: 4, nombre: 'Diego Paz', puesto: 'Chofer', activo: true, cliente_rfc: RFC },
  ],
};

function supabaseFalso() {
  return `
(function(){
  var TABLAS = ${JSON.stringify(TABLAS)};
  var SESION = ${JSON.stringify(SESION)};
  function consulta(tabla){
    var filas = (TABLAS[tabla] || []).slice(), uno = false;
    var q = new Proxy({}, { get: function(_t, k){
      if (k === 'then') return function(res, rej){ return Promise.resolve({ data: uno ? (filas[0] || null) : filas, error: null, count: filas.length }).then(res, rej); };
      if (k === 'range') return function(a, b){ filas = filas.slice(a, b + 1); return q; };
      if (k === 'single' || k === 'maybeSingle') return function(){ uno = true; return q; };
      if (k === 'insert' || k === 'update' || k === 'upsert' || k === 'delete') return function(){ filas = []; return q; };
      return function(){ return q; };
    }});
    return q;
  }
  var cliente = {
    auth: {
      getSession: function(){ return Promise.resolve({ data: { session: SESION }, error: null }); },
      refreshSession: function(){ return Promise.resolve({ data: { session: SESION }, error: null }); },
      getUser: function(){ return Promise.resolve({ data: { user: SESION.user }, error: null }); },
      signOut: function(){ return Promise.resolve({ error: null }); },
      onAuthStateChange: function(){ return { data: { subscription: { unsubscribe: function(){} } } }; },
    },
    from: consulta,
    rpc: function(){ return Promise.resolve({ data: null, error: null }); },
    storage: { from: function(){ return { createSignedUrl: function(){ return Promise.resolve({ data: { signedUrl: 'about:blank' }, error: null }); } }; } },
  };
  window.supabase = { createClient: function(){ return cliente; } };
})();`;
}

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

async function abrirPortal(navegador, { modulos = {}, movil = false, conservar = null } = {}) {
  const contexto = conservar || await navegador.newContext(movil
    ? { viewport: { width: 390, height: 800 }, deviceScaleFactor: CAPTURAS ? 2 : 1, isMobile: true, hasTouch: true, locale: 'es-MX', timezoneId: 'America/Mexico_City' }
    : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: CAPTURAS ? 2 : 1, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
  const page = await contexto.newPage();
  await page.clock.setFixedTime(new Date('2026-12-23T12:00:00-06:00'));
  const errores = [];
  const abiertas = [];
  page.on('pageerror', (e) => errores.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errores.push('console: ' + m.text()); });
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  await page.exposeFunction('__abierta', (u) => abiertas.push(u));
  await page.addInitScript(() => { window.open = (u) => { window.__abierta(String(u)); return null; }; });
  const efectivos = modulosEfectivos(Object.entries(modulos).map(([modulo, habilitado]) => ({ modulo, habilitado })));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGEN) {
      const p = decodeURIComponent(url.pathname);
      if (p.startsWith('/api/') || p.startsWith('/.netlify/functions/')) {
        const nombre = p.split('/').pop();
        const body = nombre === 'modulos-cliente' ? { modulos: efectivos } : {};
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      }
      const archivo = path.join(RAIZ, p);
      if (archivo.startsWith(RAIZ) && fs.existsSync(archivo) && fs.statSync(archivo).isFile()) {
        return route.fulfill({ status: 200, contentType: MIME[path.extname(p)] || 'application/octet-stream', body: fs.readFileSync(archivo) });
      }
      return route.fulfill({ status: 404, body: '' });
    }
    if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: supabaseFalso() });
    if (/\.supabase\.co$/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (/cdnjs|jsdelivr|fonts/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    return route.abort();
  });
  await page.goto(ORIGEN + '/portal-cliente.html');
  await page.waitForFunction(() => window._modulosCliente && document.getElementById('portal-app') && getComputedStyle(document.getElementById('portal-app')).display !== 'none', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  return { contexto, page, errores, abiertas };
}

const secciones = (page) => page.evaluate(() => [...document.querySelectorAll('.sb-grupo')].map(g => ({
  s: g.dataset.seccion, visible: !g.hidden, cerrada: g.classList.contains('cerrado'),
})));
const captura = async (page, nombre, opts = {}) => { if (CAPTURAS) { await page.waitForTimeout(250); fs.mkdirSync(CAPTURAS, { recursive: true }); await page.screenshot({ path: path.join(CAPTURAS, nombre + '.png'), ...opts }); } };

(async () => {
  const sistema = '/opt/pw-browsers/chromium';
  const navegador = await chromium.launch().catch((e) => {
    if (fs.existsSync(sistema)) return chromium.launch({ executablePath: sistema, args: ['--headless', '--no-sandbox'] });
    throw e;
  });
  try {
    console.log('menú agrupado por módulo');
    {
      const { contexto, page, errores } = await abrirPortal(navegador);
      await test('valores por omisión: las secciones de siempre visibles, las nuevas y corporativo ocultas, todas plegadas', async () => {
        const s = await secciones(page);
        const vis = s.filter(x => x.visible).map(x => x.s);
        assert.deepStrictEqual(vis, ['panel', 'gerencial', 'checador', 'personal', 'contratos', 'rh', 'firmas', 'noms', 'repse', 'activos', 'asesoria']);
        assert.ok(s.filter(x => x.s !== 'panel').every(x => x.cerrada), 'deberían empezar plegadas');
        assert.deepStrictEqual(errores, []);
      });
      await test('el menú cabe en la pantalla sin abrir ninguna sección', async () => {
        const r = await page.evaluate(() => { const n = document.querySelector('.sb-nav'); return { alto: n.scrollHeight, visible: n.clientHeight }; });
        assert.ok(r.alto <= r.visible + 40, `el menú mide ${r.alto}px para ${r.visible}px visibles`);
      });
      await captura(page, 'menu-plegado', { clip: { x: 0, y: 0, width: 240, height: 900 } });
      await test('abrir una sección muestra sus entradas y se recuerda al recargar', async () => {
        await page.click('.sb-grupo[data-seccion="checador"] .sb-sec-btn');
        const txt = await page.locator('.sb-grupo[data-seccion="checador"] .sb-items').innerText();
        for (const t of ['Checador digital', 'Control de asistencias', 'Registro de jornada STPS', 'Relojes biométricos (ZKTeco)', 'Transición a 40 horas']) assert.ok(txt.includes(t), 'falta ' + t);
        assert.ok(!txt.includes('Análisis de jornada con IA'), 'la IA va apagada por omisión');
        await page.reload();
        await page.waitForFunction(() => window._modulosCliente, null, { timeout: 15000 });
        const s = await secciones(page);
        assert.strictEqual(s.find(x => x.s === 'checador').cerrada, false);
        assert.strictEqual(s.find(x => x.s === 'personal').cerrada, true);
      });
      await test('cada entrada que abre página manda a la vista correcta, con la empresa cuando aplica', async () => {
        const urls = await page.evaluate(() => {
          const r = []; const orig = window.open; window.open = (u) => { r.push(String(u)); return null; };
          for (const k of ['asistencias', 'jornada_stps', 'checador_red']) document.querySelector('.nav-item[data-modulo="' + k + '"]').click();
          document.querySelector('.nav-item[data-modulo="repse_gestor"]').click();
          window.open = orig; return r;
        });
        assert.deepStrictEqual(urls.slice(0, 3), ['asistencias-vacaciones.html?vista=control', 'asistencias-vacaciones.html?vista=stps', 'asistencias-vacaciones.html?vista=adms']);
        assert.strictEqual(urls[3], 'gestor-repse.html?empresa=Empresa%20Demo%20SA%20de%20CV&rfc=' + RFC);
      });
      await test('Transición a 40 horas: horas por semana y quién excede cada año', async () => {
        await page.click('.nav-item[data-modulo="reforma40"]');
        await page.waitForSelector('.r40-tabla');
        const filas = await page.$$eval('.r40-tabla tbody tr', trs => trs.map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.trim().split('\n')[0])));
        // Columnas: trabajador, horario, días, horas, 2026..2030 (hoy es 2026)
        assert.deepStrictEqual(filas.map(f => [f[0], f[2], f[3]]), [['Bruno Díaz', '6', '54'], ['Ana López', '5', '45'], ['Carla Ruiz', '5', '40']]);
        assert.deepStrictEqual(filas[1].slice(4), ['✓', '✓', '+1 h', '+3 h', '+5 h']);
        assert.deepStrictEqual(filas[0].slice(4), ['+6 h', '+8 h', '+10 h', '+12 h', '+14 h']);
        assert.ok(filas[2].slice(4).every(x => x === '✓'));
        const txt = await page.locator('#r40-contenido').innerText();
        assert.ok(/1 trabajador sin horario capturado/.test(txt) && txt.includes('Diego Paz'));
        assert.strictEqual(await page.locator('#topbar-title').innerText(), 'Transición a 40 horas — jornada máxima semanal');
        assert.ok(await page.locator('.nav-item[data-modulo="reforma40"].active').count() === 1);
      });
      await captura(page, 'reforma40');
      await test('descontar 60 min de comida: Ana baja a 40 h y ya no excede', async () => {
        await page.selectOption('#r40-contenido select', '60');
        const ana = await page.$$eval('.r40-tabla tbody tr', trs => trs.map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.trim().split('\n')[0])).find(f => f[0] === 'Ana López'));
        assert.strictEqual(ana[3], '40');
        assert.ok(ana.slice(4).every(x => x === '✓'));
      });
      await test('Módulos y paquetes: la cuenta tiene «Cumplimiento laboral» y ve lo que puede contratar', async () => {
        await page.click('#nav-catalogo');
        await page.waitForSelector('.mc-sec');
        const paq = await page.$$eval('.mc-paq.incluido .mc-paq-n', xs => xs.map(x => x.innerText));
        assert.strictEqual(paq.length, 1);
        assert.ok(paq[0].includes('Cumplimiento laboral'));
        const chips = await page.$$eval('.mc-sec', xs => Object.fromEntries(xs.map(x => [x.dataset.seccion, x.querySelector('.mc-chip').innerText])));
        assert.strictEqual(chips.checador, '✓ Incluido');
        assert.strictEqual(chips.corporativo, 'Disponible para contratar');
        assert.strictEqual(chips.pld, 'Próximamente');
        const intro = await page.locator('.mc-intro').innerText();
        assert.ok(/Su cuenta incluye 10 de 17 módulos/.test(intro), intro);
      });
      await captura(page, 'catalogo', { fullPage: true });
      await test('«Solicitar información» prellena la solicitud con el módulo', async () => {
        await page.click('.mc-sec[data-seccion="corporativo"] .btn-primary');
        assert.strictEqual(await page.locator('#topbar-title').innerText(), 'Solicitar asesoría');
        const d = await page.inputValue('#sol-descripcion');
        assert.ok(d.startsWith('Me interesa el módulo «Gobierno corporativo».'), d);
      });
      await test('«Ver en el menú» abre la sección', async () => {
        await page.click('#nav-catalogo');
        await page.click('.mc-sec[data-seccion="firmas"] .btn-ghost');
        assert.strictEqual((await secciones(page)).find(x => x.s === 'firmas').cerrada, false);
      });
      await test('sin errores en la página', async () => assert.deepStrictEqual(errores, []));
      await contexto.close();
    }

    console.log('módulos apagados y encendidos por el admin');
    {
      const { contexto, page, errores } = await abrirPortal(navegador, { modulos: { repse_diagnostico: false, repse_contrato: false, repse_gestor: false, checador: false, pld: true, corporativo: true } });
      await test('REPSE apagado: la sección desaparece del menú y sus mosaicos de «Generar documentos» también', async () => {
        const s = await secciones(page);
        assert.strictEqual(s.find(x => x.s === 'repse').visible, false);
        await page.evaluate(() => goPanel('generadores'));
        const tiles = await page.$$eval('#gen-grid .gen-tile-name', xs => xs.map(x => x.innerText));
        assert.ok(!tiles.some(t => /REPSE/.test(t)), tiles.join(', '));
        assert.ok(tiles.includes('Contrato Indeterminado') && tiles.includes('Cobranza y Pagarés'));
      });
      await test('checador apagado: no aparece, pero la sección sigue con sus demás entradas', async () => {
        assert.strictEqual(await page.locator('.nav-item[data-modulo="checador"]').isHidden(), true);
        assert.strictEqual((await secciones(page)).find(x => x.s === 'checador').visible, true);
      });
      await test('módulo en desarrollo encendido: aparece con «Pronto» y abre su aviso', async () => {
        assert.strictEqual((await secciones(page)).find(x => x.s === 'pld').visible, true);
        await page.click('.sb-grupo[data-seccion="pld"] .sb-sec-btn');
        assert.ok(/pronto/i.test(await page.locator('.nav-item[data-modulo="pld"]').innerText()));
        await page.click('.nav-item[data-modulo="pld"]');
        const txt = await page.locator('#desarrollo-contenido').innerText();
        assert.ok(txt.includes('Prevención de lavado de dinero') && /lo que incluirá/i.test(txt) && txt.includes('Art. 17 LFPIORPI'), txt.slice(0, 300));
        assert.strictEqual(await page.locator('#topbar-title').innerText(), 'Prevención de lavado de dinero — en desarrollo');
        await page.click('#desarrollo-contenido .btn-primary');
        assert.ok((await page.inputValue('#sol-descripcion')).includes('«Prevención de lavado de dinero»'));
      });
      await captura(page, 'en-desarrollo');
      await test('un módulo en desarrollo apagado no abre su aviso', async () => {
        await page.evaluate(() => menuDesarrollo('ambiental'));
        assert.strictEqual(await page.locator('#topbar-title').innerText(), 'Módulo no incluido');
      });
      await test('gobierno corporativo: cada apartado abre su pestaña y se marca en el menú', async () => {
        await page.click('.sb-grupo[data-seccion="corporativo"] .sb-sec-btn');
        await page.click('.nav-item[data-corp="asambleas"]');
        await page.waitForSelector('.corp-tab.on', { timeout: 8000 });
        assert.ok((await page.locator('.corp-tab.on').innerText()).includes('Asambleas'));
        assert.strictEqual(await page.locator('.nav-item.active').getAttribute('data-corp'), 'asambleas');
        await page.click('.nav-item[data-corp="libro"]');
        await page.waitForFunction(() => (document.querySelector('.corp-tab.on') || {}).innerText && document.querySelector('.corp-tab.on').innerText.includes('Libro'));
        assert.strictEqual(await page.locator('.nav-item.active').getAttribute('data-corp'), 'libro');
      });
      await test('sin errores en la página', async () => assert.deepStrictEqual(errores, []));
      await contexto.close();
    }

    console.log('celular');
    {
      const { contexto, page, errores } = await abrirPortal(navegador, { movil: true });
      const ancho = () => page.evaluate(() => document.documentElement.scrollWidth);
      await test('menú en celular: se abre, las secciones se despliegan y no hay desborde', async () => {
        await page.click('#sb-menu-btn');
        await page.click('.sb-grupo[data-seccion="personal"] .sb-sec-btn');
        assert.ok(await page.locator('.nav-item[data-modulo="vacaciones"]').isVisible());
        assert.ok(await ancho() <= 390);
      });
      await captura(page, 'menu-celular');
      await test('catálogo y transición a 40 horas sin desborde horizontal', async () => {
        await page.evaluate(() => goPanel('catalogo'));
        await page.waitForSelector('.mc-sec');
        assert.ok(await ancho() <= 390, 'catálogo: ' + await ancho());
        await page.evaluate(() => goPanel('reforma40'));
        await page.waitForSelector('.r40-tabla');
        assert.ok(await ancho() <= 390, '40 horas: ' + await ancho());
      });
      await captura(page, 'reforma40-celular', { fullPage: true });
      await test('sin errores en la página', async () => assert.deepStrictEqual(errores, []));
      await contexto.close();
    }

    console.log('dashboard: 🧩 Módulos por sección y paquetes');
    {
      const { MODULOS, SECCIONES, PAQUETES } = require('../netlify/functions/_modulos.js');
      const ADMIN_ORIGEN = 'https://admin.test';
      const SUPA_ADMIN = `window.supabase = { createClient: () => {
        const q = { select(){return q}, eq(){return q}, neq(){return q}, order(){return q}, limit(){return q}, gte(){return q}, lte(){return q},
          in(){return q}, range(){return q}, maybeSingle(){return q}, single(){return q}, is(){return q},
          then(res){ return Promise.resolve({ data: [], error: null }).then(res); } };
        const user = { email: 'admin@x.mx', user_metadata: { role: 'admin' } };
        return { from: () => q, rpc: async () => ({ data: null, error: null }),
          auth: { getSession: async () => ({ data: { session: { access_token: 't', user } } }), getUser: async () => ({ data: { user } }),
                  onAuthStateChange(){ return { data: { subscription: { unsubscribe(){} } } }; }, signOut: async () => ({}) } };
      } };`;
      // Cliente con los valores por omisión y el corporativo encendido
      const porRfc = { [RFC]: modulosEfectivos([{ modulo: 'corporativo', habilitado: true }]) };
      const posts = [];
      const page = await navegador.newPage({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: CAPTURAS ? 2 : 1 });
      const errores = [];
      page.on('pageerror', e => errores.push(e.message));
      page.on('dialog', d => d.dismiss().catch(() => {}));
      await page.route('**/*', async route => {
        const req = route.request(); const url = new URL(req.url());
        if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPA_ADMIN });
        if (url.origin !== ADMIN_ORIGEN) return route.abort();
        if (url.pathname === '/.netlify/functions/modulos-cliente') {
          const b = JSON.parse(req.postData() || '{}');
          posts.push(b);
          const body = b.accion === 'leer' ? { catalogo: MODULOS, secciones: SECCIONES, paquetes: PAQUETES, porRfc } : { ok: true, rfcs: 1, cambios: b.cambios };
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        }
        if (url.pathname.startsWith('/.netlify/functions/') || url.pathname.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        const archivo = path.join(RAIZ, decodeURIComponent(url.pathname));
        if (archivo.startsWith(RAIZ) && fs.existsSync(archivo) && fs.statSync(archivo).isFile()) return route.fulfill({ status: 200, contentType: MIME[path.extname(archivo)] || 'application/octet-stream', body: fs.readFileSync(archivo) });
        return route.fulfill({ status: 404, body: '' });
      });
      await page.goto(ADMIN_ORIGEN + '/dashboard-compliance.html');
      await page.waitForFunction(() => typeof abrirModulos === 'function' && window.ModulosCatalogo);
      await page.evaluate((r) => abrirModulos([r], 'Empresa Demo'), RFC);
      await page.waitForSelector('#mmod-lista .mmod-sec');
      await test('el modal agrupa por sección, con casilla por sección y marcas de IA y desarrollo', async () => {
        const secs = await page.$$eval('#mmod-lista .mmod-sec', xs => xs.map(x => x.dataset.sec));
        assert.deepStrictEqual(secs, C.SECCIONES.map(x => x.clave));
        const chk = await page.$$eval('.mmod-sec-chk', xs => Object.fromEntries(xs.map(x => [x.dataset.sec, x.indeterminate ? 'medio' : x.checked ? 'si' : 'no'])));
        assert.strictEqual(chk.personal, 'si');
        assert.strictEqual(chk.checador, 'medio');   // la IA va apagada
        assert.strictEqual(chk.pld, 'no');
        const fila = await page.locator('label', { has: page.locator('#mmod-analisis_jornada') }).innerText();
        assert.ok(/IA/.test(fila), fila);
        assert.ok(/En desarrollo/i.test(await page.locator('.mmod-sec[data-sec="pld"]').innerText()));
      });
      await captura(page, 'dashboard-modulos');
      await test('aplicar «Jornada 40» marca solo el checador; al guardar manda exactamente los cambios', async () => {
        await page.selectOption('#mmod-paquete', 'jornada40');
        await page.click('#mmod-paquetes button');
        const msg = await page.locator('#mmod-msg').innerText();
        assert.ok(/Jornada 40/.test(msg) && /por apagar/.test(msg), msg);
        assert.strictEqual(await page.isChecked('#mmod-checador'), true);
        assert.strictEqual(await page.isChecked('#mmod-expedientes'), false);
        assert.strictEqual(await page.isChecked('#mmod-analisis_jornada'), false, 'la IA no se toca (estaba apagada)');
        await page.click('#mmod-guardar');
        await page.waitForFunction(() => /Guardado/.test(document.getElementById('mmod-msg').textContent));
        const g = posts.find(p => p.accion === 'guardar');
        const esperado = {};
        for (const [k, v] of Object.entries(C.modulosDePaquete('jornada40'))) if (porRfc[RFC][k] !== v) esperado[k] = v;
        assert.deepStrictEqual(g.cambios, esperado);
        assert.strictEqual(g.cambios.corporativo, false);
        assert.ok(!('pld' in g.cambios) && !('nomtransporte' in g.cambios) && !('checador' in g.cambios));
      });
      await test('la casilla de una sección enciende todas sus entradas', async () => {
        await page.click('.mmod-sec-chk[data-sec="repse"]');
        for (const k of ['repse_diagnostico', 'repse_contrato', 'repse_gestor']) assert.strictEqual(await page.isChecked('#mmod-' + k), true, k);
      });
      await test('dashboard sin errores', async () => assert.deepStrictEqual(errores, []));
      await page.close();
    }
  } finally {
    await navegador.close();
  }
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
