// tests/plantillas-cliente-navegador.test.js
//
// Contratos con plantilla del cliente (assets/js/plantillas-cliente.js) en las
// 4 páginas de contrato, con Supabase y /api/plantillas-cliente simulados:
// sin plantilla el contrato no cambia; con plantilla se aplican los valores
// predeterminados (sin pisar lo que el usuario ya escribió), se oculta,
// reemplaza y agrega texto, se renumera y se imprime la versión; al volver a
// generar no se duplica nada y en modo edición libre no se regenera.
//   node tests/plantillas-cliente-navegador.test.js
// Con CONTRATOS_DIR=<carpeta> corre contra otra versión de las páginas y con
// PLANT_CAPTURAS=<carpeta> guarda capturas del modal del admin y del contrato.

'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('Playwright no está disponible: se omite la prueba.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const backend = require('./_plantillas-backend');
const USUARIOS = { tok: { id: 'u1', user_metadata: { rfc: 'AAA010101AAA' } }, tadmin: { id: 'a1', user_metadata: { role: 'admin' } } };

// /api/plantillas-cliente atendido por la función real (Supabase simulado)
async function funcionReal(route) {
  const req = route.request(), url = new URL(req.url());
  const token = String(req.headers().authorization || '').replace('Bearer ', '');
  backend.estado.usuario = USUARIOS[token] || null;
  const l = console.log, e = console.error, w = console.warn, i = console.info; console.log = console.error = console.warn = console.info = () => {};
  let r;
  try {
    r = await backend.handler({ httpMethod: req.method(), headers: { origin: url.origin, authorization: req.headers().authorization },
      queryStringParameters: Object.fromEntries(url.searchParams), body: req.postData() });
  } finally { console.log = l; console.error = e; console.warn = w; console.info = i; }
  return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
}
const DIR = process.env.CONTRATOS_DIR || RAIZ;

const SUPABASE_FALSO = `
(function(){
  const sesion = { access_token:'tok', user:{ id:'u1', user_metadata:{ rfc:'AAA010101AAA', empresa:'Empresa Demo' } } };
  function consulta(){ const q = new Proxy({}, { get(_, k){ if (k === 'then') return (ok) => Promise.resolve({ data: [], error: null }).then(ok); return () => q; } }); return q; }
  window.supabase = { createClient(){ return {
    auth: { getSession: async () => ({ data:{ session: sesion } }), getUser: async () => ({ data:{ user: sesion.user } }),
            onAuthStateChange(){ return { data:{ subscription:{ unsubscribe(){} } } }; } },
    from: consulta, rpc: async () => ({ data: null, error: null }),
  }; } };
})();`;

// Por página: la cláusula que se reemplaza, la que se oculta y tras cuál se agrega
const CASOS = {
  'contrato-indeterminado':      { reemplazar: 'jurisdiccion', tras: 'salario', jornada: true },
  'contrato-tiempo-determinado': { reemplazar: 'solucion-de-controversias', tras: 'salario', jornada: true },
  'contrato-prueba':             { reemplazar: 'jurisdiccion', tras: 'jornada-de-trabajo' },
  'contrato-capacitacion':       { reemplazar: 'disposiciones-supletorias', tras: 'jornada' },
};

function configDe(caso) {
  const valores = { ciudad_firma: 'León, Gto.', testigo1: 'Testigo Plantilla', cl_datos: true, dias_descanso: 'Domingo' };
  if (caso.jornada) valores.tipo_jornada = 'Mixta';
  return {
    valores,
    referencia: '20261218-1032',
    clausulas: [
      { id: 'a', accion: 'ocultar', clausula_base: 'datos-personales', orden: 100 },
      { id: 'b', accion: 'reemplazar', clausula_base: caso.reemplazar, titulo: 'Tribunales de León', texto: 'Las partes se someten a los tribunales laborales de **León, Guanajuato**.\n\nSegundo párrafo <script>x</script>.', orden: 100 },
      { id: 'c', accion: 'agregar', titulo: 'Uniforme', texto: 'El trabajador {{trabajador}} usará el uniforme que le entregue {{empresa}}.', orden: 100 },
      { id: 'd', accion: 'agregar', clausula_base: caso.tras, titulo: 'Bono de puntualidad', texto: 'Se pagará un bono mensual de puntualidad.', orden: 100 },
    ],
  };
}

let fallos = 0, total = 0;
function ok(cond, msg) { total++; if (cond) console.log('  ✓ ' + msg); else { fallos++; console.log('  ✗ ' + msg); } }

(async () => {
  const servidor = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const base = /^\/contrato-[a-z-]+\.html$/.test(u) ? DIR : RAIZ;
    const f = path.join(base, u);
    if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const tipo = f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'application/javascript' : f.endsWith('.css') ? 'text/css' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': tipo + '; charset=utf-8' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => servidor.listen(0, r));
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;
  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox'] }));

  async function abrir(pagina, cfg, retraso) {
    const page = await navegador.newPage();
    const errores = [];
    page.on('pageerror', e => errores.push(String(e.message || e)));
    const pedidos = [];
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
      if (url.origin === ORIGEN && url.pathname === '/api/plantillas-cliente') {
        pedidos.push({ url: url.search, auth: route.request().headers().authorization });
        if (cfg === 'real') return funcionReal(route);
        if (retraso) await new Promise(r => setTimeout(r, retraso));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cfg || { valores: {}, clausulas: [], referencia: null }) });
      }
      if (url.origin === ORIGEN && url.pathname.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      if (url.origin === ORIGEN) return route.continue();
      if (/cdnjs|jsdelivr|unpkg/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
      return route.abort();
    });
    await page.goto(ORIGEN + '/' + pagina + '.html');
    return { page, errores, pedidos };
  }

  const titulos = page => page.$$eval('#doc-preview .doc-clause-title', els => els.map(e => e.textContent.trim()));
  const llenar = async page => {
    await page.fill('#empresa', 'Empresa Demo SA de CV');
    await page.fill('#trabajador', 'Ana López');
    await page.evaluate(() => window.render());
  };

  for (const [pagina, caso] of Object.entries(CASOS)) {
    console.log('\n' + pagina);

    // 1) Sin plantilla: el contrato queda igual
    const sin = await abrir(pagina, null);
    await llenar(sin.page);
    await sin.page.waitForTimeout(300);
    const antes = await titulos(sin.page);
    caso.palabras = antes.filter(x => x.includes('—') && !/^[IVXL]+\./.test(x)).length;
    ok(antes.length > 8, 'sin plantilla: genera el contrato (' + antes.length + ' títulos)');
    ok(sin.pedidos.length === 1 && /rfc=AAA010101AAA/.test(sin.pedidos[0].url) && new RegExp('documento=' + pagina).test(sin.pedidos[0].url)
      && sin.pedidos[0].auth === 'Bearer tok', 'pide la plantilla con la clave del cliente, el documento y el token');
    ok(!(await sin.page.$('#cl-plantilla-aviso')) && !(await sin.page.$('.cl-plantilla-ref')), 'sin plantilla: sin aviso ni referencia');
    ok(sin.errores.length === 0, 'sin errores de JavaScript' + (sin.errores.length ? ': ' + sin.errores.join(' | ') : ''));
    await sin.page.close();

    // 2) Con plantilla (respuesta lenta: el usuario escribe un testigo antes)
    const con = await abrir(pagina, configDe(caso), 700);
    await con.page.fill('#testigo1', 'Testigo del Usuario');
    await llenar(con.page);
    await con.page.waitForSelector('#cl-plantilla-aviso', { timeout: 5000 }).catch(() => {});
    await con.page.waitForTimeout(200);
    const t = await titulos(con.page);
    const v = id => con.page.$eval('#' + id, e => e.type === 'checkbox' ? e.checked : e.value);
    ok(await v('ciudad_firma') === 'León, Gto.' && await v('dias_descanso') === 'Domingo', 'aplica valores predeterminados a campos sin tocar');
    ok(await v('testigo1') === 'Testigo del Usuario', 'no pisa lo que el usuario ya escribió');
    ok(await v('cl_datos') === true, 'marca la casilla de la cláusula predeterminada');
    if (caso.jornada) {
      ok(await con.page.$eval('#tipo_jornada .toggle-opt.active', e => e.textContent.trim()) === 'Mixta', 'selecciona la opción predeterminada (tipo de jornada)');
    }
    const nombres = t.map(x => (x.split('—')[1] || '').trim());
    ok(!nombres.includes('Datos personales'), 'oculta la cláusula de datos personales aunque esté marcada');
    ok(nombres.includes('Tribunales de León') && !nombres.some(n => /^(Jurisdicción|Solución de controversias|Disposiciones supletorias)$/.test(n)), 'reemplaza título de la cláusula');
    const html = await con.page.$eval('#doc-preview', e => e.innerHTML);
    ok(/<strong>León, Guanajuato<\/strong>/.test(html) && /&lt;script&gt;x&lt;\/script&gt;/.test(html), 'texto con negritas y HTML escapado');
    ok(/Ana López<\/strong> usará el uniforme que le entregue <strong>Empresa Demo SA de CV/.test(html), 'sustituye {{trabajador}} y {{empresa}}');
    const iUni = nombres.indexOf('Uniforme'), iBono = nombres.indexOf('Bono de puntualidad');
    const iTras = nombres.findIndex(n => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-') === caso.tras);
    ok(iUni === nombres.length - 1, 'la cláusula sin ubicación va al final, antes de las firmas');
    ok(iBono === iTras + 1, 'la cláusula con ubicación va después de «' + caso.tras + '»');
    const orden = await con.page.$eval('#doc-preview', e => {
      const ult = [...e.querySelectorAll('.doc-clause-title')].pop();
      const firmas = e.querySelector('.doc-firma-grid');
      return !!(ult.compareDocumentPosition(firmas) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    ok(orden, 'las firmas siguen después de la última cláusula');
    const PAL = ['Primera', 'Segunda', 'Tercera', 'Cuarta', 'Quinta', 'Sexta', 'Séptima'];
    const pref = t.filter(x => x.includes('—')).map(x => x.split('.')[0].trim());
    const rom = n => { const r = [[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]; let s=''; for (const [a,b] of r) while (n>=a){s+=b;n-=a;} return s; };
    ok(caso.palabras >= 6 && pref.every((p, i) => p === (i < caso.palabras ? PAL[i] : rom(i + 1))), 'renumera seguido conservando el estilo (' + caso.palabras + ' en palabras y luego romanos)');
    ok((await con.page.$$('.cl-plantilla-ref')).length === 1 && /versión 20261218-1032/.test(await con.page.$eval('.cl-plantilla-ref', e => e.textContent)), 'imprime la versión de la plantilla');
    ok(/Plantilla de AAA010101AAA/.test(await con.page.$eval('#cl-plantilla-aviso', e => e.textContent)), 'muestra el aviso arriba del contrato');

    // 3) Volver a generar no duplica
    await con.page.fill('#puesto', 'Cajera');
    await con.page.evaluate(() => { window.render(); window.render(); });
    const t2 = await titulos(con.page);
    ok(t2.length === t.length && (await con.page.$$('.cl-plantilla-ref')).length === 1, 'al volver a generar no se duplica nada');

    // 4) Edición libre: render() ya no regenera
    const btn = await con.page.$('#btn-edicion-libre');
    if (btn) {
      await btn.click();
      await con.page.evaluate(() => { const p = document.querySelector('#doc-preview .doc-p'); if (p) p.textContent = 'EDITADO A MANO'; window.render(); });
      ok(/EDITADO A MANO/.test(await con.page.$eval('#doc-preview', e => e.innerHTML)), 'en edición libre render() no borra lo editado');
    }
    ok(con.errores.length === 0, 'sin errores de JavaScript' + (con.errores.length ? ': ' + con.errores.join(' | ') : ''));
    await con.page.close();
  }


  // 5) El admin guarda desde el dashboard y el contrato lo aplica (función real)
  console.log('\ndashboard-compliance → contrato-prueba (función real)');
  {
    const SUPA_ADMIN = `window.supabase = { createClient: () => {
      const q = new Proxy({}, { get(_, k){ if (k === 'then') return (ok) => Promise.resolve({ data: [], error: null }).then(ok); return () => q; } });
      const user = { email: 'admin@x.mx', user_metadata: { role: 'admin' } };
      return { from: () => q, rpc: async () => ({ data: null, error: null }),
        auth: { getSession: async () => ({ data: { session: { access_token: 'tadmin', user } } }), getUser: async () => ({ data: { user } }),
                onAuthStateChange(){ return { data: { subscription: { unsubscribe(){} } } }; }, signOut: async () => ({}) } };
    } };`;
    for (const ancho of [1300, 390]) {
      const page = await navegador.newPage({ viewport: { width: ancho, height: 900 } });
      const errores = [];
      page.on('pageerror', e => errores.push(String(e.message || e)));
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPA_ADMIN });
        if (url.origin === ORIGEN && url.pathname === '/.netlify/functions/plantillas-cliente') return funcionReal(route);
        if (url.origin === ORIGEN && url.pathname === '/.netlify/functions/buscar-cliente-admin')
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ users: [{ id: 'u1', email: 'a@x.mx', user_metadata: { rfc: 'AAA010101AAA', empresa: 'Empresa Demo', plan: 'pyme' } }] }) });
        if (url.origin === ORIGEN && /^\/(\.netlify|api)\//.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        if (url.origin === ORIGEN) return route.continue();
        if (/cdnjs|jsdelivr|unpkg|fonts/.test(url.hostname)) return route.fulfill({ status: 200, body: '' });
        return route.abort();
      });
      await page.goto(ORIGEN + '/dashboard-compliance.html');
      await page.waitForFunction(() => typeof abrirPlantillas === 'function' && window.PlantillasCliente);
      await page.evaluate(() => abrirPlantillas('AAA010101AAA', 'Empresa Demo'));
      await page.waitForSelector('#mpl-v-ciudad_firma');
      const msg = () => page.$eval('#mpl-msg', e => e.textContent);
      if (ancho === 1300) {
        await page.fill('#mpl-v-ciudad_firma', 'Querétaro, Qro.');
        await page.selectOption('#mpl-v-cl_nom035', 'true');
        await page.click('#mpl-guardar');
        await page.waitForFunction(() => /Guardado/.test(document.getElementById('mpl-msg').textContent));
        ok(/versión 1, 2 campo/.test(await msg()), 'admin guarda valores para todos los contratos');
        if (process.env.PLANT_CAPTURAS) await page.screenshot({ path: path.join(process.env.PLANT_CAPTURAS, 'valores.png') });
        await page.selectOption('#mpl-doc', 'contrato-prueba');
        await page.click('[data-mpl-tab="clausulas"]');
        await page.selectOption('#mpl-c-accion', 'agregar');
        await page.selectOption('#mpl-c-base', 'jornada-de-trabajo');
        await page.fill('#mpl-c-titulo', 'Uniforme');
        await page.fill('#mpl-c-texto', 'El trabajador {{trabajador}} usará uniforme.');
        await page.click('#mpl-guardar');
        await page.waitForFunction(() => /Cláusula guardada/.test(document.getElementById('mpl-msg').textContent));
        await page.selectOption('#mpl-c-accion', 'ocultar');
        ok(await page.$eval('#mpl-c-texto-wrap', e => e.style.display === 'none'), 'al ocultar no pide título ni texto');
        await page.selectOption('#mpl-c-base', 'nom-035-stps-2018');
        await page.click('#mpl-guardar');
        await page.waitForFunction(() => document.querySelectorAll('#mpl-cuerpo button[onclick^="editarClausula"]').length === 2);
        ok(true, 'admin agrega y oculta cláusulas del contrato de prueba');
        await page.click('#mpl-cuerpo button[onclick^="editarClausula"]');
        ok(await page.$eval('#mpl-c-titulo', e => e.value) === 'Uniforme' && await page.$eval('#mpl-c-base', e => e.value) === 'jornada-de-trabajo', 'editar carga la cláusula en el formulario');
        await page.fill('#mpl-c-texto', 'El trabajador {{trabajador}} usará uniforme y gafete.');
        await page.click('#mpl-guardar');
        await page.waitForFunction(() => /versión 2/.test(document.getElementById('mpl-msg').textContent));
        ok(true, 'editar guarda la versión 2');
        if (process.env.PLANT_CAPTURAS) await page.screenshot({ path: path.join(process.env.PLANT_CAPTURAS, 'clausulas.png'), fullPage: false });
        await page.click('[data-mpl-tab="historial"]');
        await page.waitForFunction(() => document.querySelectorAll('#mpl-cuerpo details').length === 3);
        ok(true, 'el historial muestra las 3 versiones del contrato de prueba');
        if (process.env.PLANT_CAPTURAS) await page.screenshot({ path: path.join(process.env.PLANT_CAPTURAS, 'historial.png') });
      } else {
        const desborde = await page.evaluate(() => { const m = document.querySelector('#modal-plantillas .modal'); return m.scrollWidth - m.clientWidth; });
        ok(desborde <= 1, 'celular: el modal no se sale de la pantalla (' + desborde + ' px)');
      }
      ok(errores.length === 0, 'dashboard sin errores de JavaScript' + (errores.length ? ': ' + errores.join(' | ') : ''));
      await page.close();
    }

    const c = await abrir('contrato-prueba', 'real');
    await llenar(c.page);
    await c.page.waitForSelector('.cl-plantilla-ref', { timeout: 5000 }).catch(() => {});
    const nombres = (await titulos(c.page)).map(x => (x.split('—')[1] || '').trim());
    ok(await c.page.$eval('#ciudad_firma', e => e.value) === 'Querétaro, Qro.', 'el contrato toma la ciudad del admin');
    ok(nombres[nombres.indexOf('Jornada de trabajo') + 1] === 'Uniforme' && !nombres.includes('NOM-035-STPS-2018'), 'el contrato trae la cláusula nueva y oculta la NOM-035');
    ok(/Ana López<\/strong> usará uniforme y gafete/.test(await c.page.$eval('#doc-preview', e => e.innerHTML)), 'usa la versión editada del texto');
    ok(c.errores.length === 0, 'contrato sin errores de JavaScript');
    if (process.env.PLANT_CAPTURAS) await c.page.screenshot({ path: path.join(process.env.PLANT_CAPTURAS, 'contrato.png'), fullPage: true });
    await c.page.close();
  }

  await navegador.close();
  servidor.close();
  console.log(`\n${total - fallos}/${total} pruebas OK`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
