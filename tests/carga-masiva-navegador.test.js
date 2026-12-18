// tests/carga-masiva-navegador.test.js
//
// Carga masiva al expediente (asistencias-vacaciones.html +
// assets/js/carga-masiva-expediente.js) en Chromium, con:
//   - la CSP real de netlify.toml (el OCR necesita 'wasm-unsafe-eval' y worker-src blob:),
//   - pdf.js, pdf-lib y Tesseract servidos desde npm (tests/_libs-cdn.js),
//   - las funciones reales subir-archivo-expediente y guardar-documento-expediente
//     con Supabase simulado (tests/_expediente-backend.js).
//   node tests/carga-masiva-navegador.test.js
// Variables: AV_PATH=<html> corre contra otra versión de la página;
// CME_PDF_REAL=<pdf> además clasifica un PDF real y solo imprime la casilla de
// cada página (no se guarda nada); CME_CAPTURAS=<carpeta> guarda capturas.
// Necesita Playwright; si el proyecto fija otra versión usa /opt/pw-browsers/chromium.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('Playwright no está disponible: se omite la prueba.');
  process.exit(0);
}

const libs = require('./_libs-cdn');
const back = require('./_expediente-backend');

const RAIZ = path.join(__dirname, '..');
const PAGINA = process.env.AV_PATH || path.join(RAIZ, 'asistencias-vacaciones.html');
const CAPTURAS = process.env.CME_CAPTURAS || '';
const RFC = 'AAA010101AAA';
const CURP_LUIS = 'MENL700722HDFNPS07';

function cspDeNetlify() {
  const toml = fs.readFileSync(path.join(RAIZ, 'netlify.toml'), 'utf8');
  const m = toml.match(/Content-Security-Policy = "([^"]+)"/);
  if (!m) throw new Error('netlify.toml sin CSP');
  return m[1];
}
// La CSP de antes de la carga masiva (sin WebAssembly ni workers blob:).
const CSP_ANTERIOR = cspDeNetlify().replace(" 'wasm-unsafe-eval'", '').replace(' worker-src \'self\' blob:;', '');

const SUPABASE_FALSO = `
(function(){
  const db = window.__db = {
    trabajadores: [
      { id:'t1', nombre:'Luis Doroteo Mendoza Nápoles', puesto:'Operador', cliente_rfc:'${RFC}', activo:true, fecha_ingreso:'2025-01-10', curp:'${CURP_LUIS}' },
      { id:'t2', nombre:'Ana López', puesto:'Cajera', cliente_rfc:'${RFC}', activo:true, fecha_ingreso:'2025-02-01' },
    ],
    documentos_identidad: [
      { id:'viejo-curp', trabajador_id:'t1', cliente_rfc:'${RFC}', tipo:'curp', nombre_archivo:'curp_vieja.pdf', storage_path:'${RFC}/t1/curp_1.pdf', created_at:'2026-01-01T00:00:00Z' },
    ],
    tipos_documento_personalizado: [ { id:'tp1', cliente_rfc:'${RFC}', label:'Licencia federal de conductor', created_at:'2026-01-01' } ],
  };
  window.__escrituras = [];
  let seq = 0;
  function consulta(tabla){
    const filtros = []; let unico = false, op = null, valores = null;
    const q = {
      select(){ return q; }, order(){ return q; }, range(){ return q; }, limit(){ return q; },
      eq(c,v){ filtros.push(r => r[c] === v); return q; }, neq(){ return q; },
      in(c,vs){ filtros.push(r => vs.includes(r[c])); return q; },
      gte(){ return q; }, lte(){ return q; }, gt(){ return q; }, lt(){ return q; },
      not(){ return q; }, is(){ return q; }, or(){ return q; }, ilike(){ return q; }, like(){ return q; },
      maybeSingle(){ unico = true; return q; }, single(){ unico = true; return q; },
      insert(v){ op='insert'; valores=v; return q; }, update(v){ op='update'; valores=v; return q; },
      upsert(v){ op='upsert'; valores=v; return q; }, delete(){ op='delete'; return q; },
      then(ok, mal){
        let res = { data: null, error: null };
        const t = db[tabla] || (db[tabla] = []);
        if (op === 'insert') {
          const fila = { id: 'nuevo-' + (++seq), created_at: new Date().toISOString(), ...valores };
          t.push(fila); window.__escrituras.push({ tabla, op, valores });
          res = { data: unico ? fila : [fila], error: null };
        } else if (op === 'delete') {
          const borrar = t.filter(r => filtros.every(f => f(r)));
          db[tabla] = t.filter(r => !borrar.includes(r));
          window.__escrituras.push({ tabla, op, ids: borrar.map(r => r.id) });
        } else if (op) {
          window.__escrituras.push({ tabla, op, valores });
        } else {
          const filas = t.filter(r => filtros.every(f => f(r)));
          res = { data: unico ? (filas[0] || null) : filas, error: null, count: filas.length };
        }
        return Promise.resolve(res).then(ok, mal);
      },
    };
    return q;
  }
  const sesion = { access_token:'tok-luis', user:{ id:'u1', email:'x@clicklaboral.mx', user_metadata:{ rfc:'${RFC}', empresa:'Transportes Demo', plan:'pyme' } } };
  window.supabase = { createClient(){
    return {
      auth: {
        getSession: async () => ({ data:{ session: sesion } }),
        getUser: async () => ({ data:{ user: sesion.user } }),
        onAuthStateChange(){ return { data:{ subscription:{ unsubscribe(){} } } }; },
        signOut: async () => ({}),
      },
      from: consulta,
      channel(){ const c = { on(){ return c; }, subscribe(){ return c; } }; return c; },
      removeChannel(){},
      storage: { from(){ return { upload: async () => ({ error:{ message:'no debe usarse el camino directo' } }), remove: async () => ({ error:null }), createSignedUrl: async () => ({ data:null }), list: async () => ({ data:[] }) }; } },
      rpc: async () => ({ data: null, error: null }),
    };
  } };
})();`;

let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n')[0]); }
}
function ok(c, msg) { if (!c) throw new Error(msg); }

// ── PDF de prueba ──
async function pdfConTexto(paginas) {
  const { PDFDocument, StandardFonts } = libs.pdflib();
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  for (const lineas of paginas) {
    const p = doc.addPage([595, 842]);
    lineas.forEach((l, i) => p.drawText(l, { x: 50, y: 780 - i * 22, size: 13, font: f }));
  }
  return Buffer.from(await doc.save());
}
async function pdfDeImagenes(pngs) {
  const { PDFDocument } = libs.pdflib();
  const doc = await PDFDocument.create();
  for (const png of pngs) {
    const im = await doc.embedPng(png);
    const p = doc.addPage([595, 595 * im.height / im.width]);
    p.drawImage(im, { x: 0, y: 0, width: 595, height: 595 * im.height / im.width });
  }
  return Buffer.from(await doc.save());
}
// «Escaneo»: texto dibujado en un canvas (sin capa de texto, como una foto).
async function escaneos(page, hojas) {
  const b64 = await page.evaluate((hojas) => hojas.map(lineas => {
    const c = document.createElement('canvas'); c.width = 1240; c.height = 1754;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#111'; x.font = 'bold 44px Arial, Helvetica, sans-serif';
    lineas.forEach((l, i) => x.fillText(l, 80, 160 + i * 80));
    return c.toDataURL('image/png').split(',')[1];
  }), hojas);
  return b64.map(s => Buffer.from(s, 'base64'));
}

(async () => {
  console.log('\ncarga masiva al expediente');
  try { libs.asegurar(); } catch (e) {
    console.log('  No se pudieron descargar las bibliotecas de npm (' + e.message.split('\n')[0] + '): se omite la prueba.');
    process.exit(0);
  }

  let cspActual = cspDeNetlify();
  const servidor = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    const archivo = p === '/asistencias-vacaciones.html' ? PAGINA : path.join(RAIZ, p);
    if (!archivo.startsWith(RAIZ) && archivo !== PAGINA) { res.writeHead(403); return res.end(); }
    if (!fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) { res.writeHead(404); return res.end(); }
    const html = archivo.endsWith('.html');
    const h = { 'Content-Type': html ? 'text/html; charset=utf-8' : archivo.endsWith('.js') ? 'application/javascript' : 'application/octet-stream' };
    if (html) h['Content-Security-Policy'] = cspActual;
    res.writeHead(200, h);
    res.end(fs.readFileSync(archivo));
  }).listen(0);
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;

  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox'] }));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cme-'));
  const llamadas = [];

  async function nuevaPagina(opciones) {
    const contexto = await navegador.newContext(opciones || {});
    const page = await contexto.newPage();
    page.setDefaultTimeout(15000);
    page.errores = []; page.csp = [];
    page.on('pageerror', e => page.errores.push(e.message));
    page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) page.csp.push(m.text()); });
    page.dialogos = [];
    page.respuestaPrompt = '';
    page.on('dialog', d => { page.dialogos.push(d.type() + ': ' + d.message()); d.type() === 'prompt' ? d.accept(page.respuestaPrompt) : d.accept(); });
    await contexto.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (/supabase-js/.test(url.href)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: SUPABASE_FALSO });
      if (await libs.servir(route)) return;
      if (url.origin === ORIGEN && url.pathname.startsWith('/api/')) {
        const headers = req.headers();
        const ev = { httpMethod: req.method(), headers: { authorization: headers.authorization, 'content-type': headers['content-type'] } };
        if (url.pathname === '/api/subir-archivo-expediente') {
          ev.body = (req.postDataBuffer() || Buffer.alloc(0)).toString('base64'); ev.isBase64Encoded = true;
          const r = await back.subir(ev);
          llamadas.push({ ruta: url.pathname, status: r.statusCode });
          return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
        }
        if (url.pathname === '/api/guardar-documento-expediente') {
          ev.body = req.postData() || '{}';
          const r = await back.guardar(ev);
          llamadas.push({ ruta: url.pathname, status: r.statusCode, cuerpo: JSON.parse(ev.body) });
          if (r.statusCode === 200) {
            const fila = back.DB.documentos_identidad[back.DB.documentos_identidad.length - 1];
            await page.evaluate(f => window.__db.documentos_identidad.push(f), fila);
          }
          return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
        }
        llamadas.push({ ruta: url.pathname, cuerpo: JSON.parse(req.postData() || '{}') });
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      }
      if (url.origin === ORIGEN) return route.continue();
      if (/cdnjs|jsdelivr/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
      return route.abort();
    });
    await page.goto(ORIGEN + '/asistencias-vacaciones.html');
    await page.waitForFunction(() => typeof clienteRFC !== 'undefined' && clienteRFC === 'AAA010101AAA');
    await page.waitForFunction(() => typeof trabajadores !== 'undefined' && trabajadores.length === 2);
    await page.evaluate(async () => { await seleccionarTrabajador('t1'); cambiarTabExpediente('doc'); });
    await page.waitForFunction(() => /curp_vieja/.test(document.getElementById('exp-checklist-identidad').textContent));
    return page;
  }

  function reiniciarBack() {
    back.reiniciar();
    back.estado.usuarios['tok-luis'] = { id: 'u1', user_metadata: { rfc: RFC } };
    back.DB.trabajadores.push({ id: 't1', cliente_rfc: RFC }, { id: 't2', cliente_rfc: RFC }, { id: 't9', cliente_rfc: 'ZZZ010101ZZZ' });
    llamadas.length = 0;
  }

  async function cargar(page, archivos) {
    await page.click('#btn-carga-masiva');
    await page.waitForSelector('#cme-modal #cme-archivo', { state: 'attached' });
    await page.setInputFiles('#cme-archivo', archivos);
    await page.waitForSelector('#cme-rejilla', { timeout: 120000 });
  }
  const valores = (page) => page.$$eval('#cme-rejilla select', ss => ss.map(s => s.value));

  // ═══ 1. PDF con texto (y una página en blanco que pasa por OCR) ═══
  reiniciarBack();
  const textoPdf = path.join(tmp, 'expediente.pdf');
  fs.writeFileSync(textoPdf, await pdfConTexto([
    ['Estados Unidos Mexicanos', 'ACTA DE NACIMIENTO', 'Registrado: LUIS DOROTEO MENDOZA NAPOLES', 'CURP ' + CURP_LUIS, 'Padre: CURP MEPP400101HDFNRB05'],
    ['CONSTANCIA DE LA CLAVE ÚNICA DE REGISTRO DE POBLACIÓN', 'Clave: ' + CURP_LUIS, 'Nombre LUIS DOROTEO MENDOZA NAPOLES'],
    ['INSTITUTO NACIONAL ELECTORAL', 'CREDENCIAL PARA VOTAR', 'MENDOZA NAPOLES LUIS DOROTEO', 'CURP ' + CURP_LUIS],
    [],
    ['CONSTANCIA DE SITUACIÓN FISCAL', 'Cédula de identificación fiscal', 'RFC PERJ800101AB1', 'CURP PERJ800101HDFRRN09'],
    ['CONSTANCIA DE EXPEDICIÓN DE LICENCIA FEDERAL DIGITAL DE CONDUCTOR', 'CURP ' + CURP_LUIS],
    ['A QUIEN CORRESPONDA', 'Por medio de la presente extiendo la más amplia recomendación', 'del Sr. Luis Doroteo Mendoza Napoles como operador.'],
    ['A QUIEN CORRESPONDA', 'Extiendo la presente carta de recomendación al Sr. Luis Doroteo', 'Mendoza Napoles, quien laboró con nosotros dos años.'],
  ]));

  const page = await nuevaPagina();

  await test('el botón abre el modal con el nombre del trabajador y su empresa', async () => {
    await page.click('#btn-carga-masiva');
    const quien = await page.textContent('#cme-modal .cme-quien');
    ok(/Luis Doroteo Mendoza Nápoles/.test(quien) && /AAA010101AAA/.test(quien) && new RegExp(CURP_LUIS).test(quien), quien);
    await page.click('#cme-cerrar');
  });

  await test('separa el PDF y propone la casilla de cada página', async () => {
    await cargar(page, textoPdf);
    const v = await valores(page);
    ok(v.length === 8, 'páginas: ' + v.length);
    const esperado = ['acta_nacimiento', 'curp', 'identificacion', 'identificacion', 'rfc', 'custom_tp1', 'nueva:Cartas de recomendación', 'nueva:Cartas de recomendación'];
    ok(JSON.stringify(v) === JSON.stringify(esperado), JSON.stringify(v));
    ok(page.csp.length === 0, 'CSP: ' + page.csp[0]);
  });

  if (CAPTURAS) { fs.mkdirSync(CAPTURAS, { recursive: true }); await page.setViewportSize({ width: 1280, height: 1000 }); await page.screenshot({ path: path.join(CAPTURAS, 'carga-masiva-texto.png'), fullPage: false }); }
  await test('marca la continuación, el reemplazo y la página de otra persona', async () => {
    const notas = await page.$$eval('#cme-rejilla [data-nota]', ns => ns.map(n => n.textContent));
    ok(/Continúa el documento anterior/i.test(notas[3]), notas[3]);
    ok(/se reemplazará/.test(notas[1]), notas[1]);
    ok(/CURP\/RFC del trabajador/.test(notas[0]) && /CURP\/RFC del trabajador/.test(notas[2]), 'acta (con CURP de los padres) o INE: ' + notas[0]);
    ok(/PERJ800101/.test(notas[4]) && /no es la CURP\/RFC/.test(notas[4]), notas[4]);
    ok(await page.$eval('#cme-rejilla .cme-pag[data-i="4"]', e => e.classList.contains('mal')), 'sin marca roja');
  });

  await test('no deja subir sin confirmar, y pide confirmar aparte la página ajena', async () => {
    ok(await page.isDisabled('#cme-subir'), 'habilitado sin confirmar');
    await page.check('#cme-confirmo');
    ok(await page.isDisabled('#cme-subir'), 'habilitado con la página ajena sin confirmar');
    ok(await page.isVisible('#cme-confirmo-mal'), 'no pide confirmar la página ajena');
    await page.selectOption('#cme-rejilla select[data-sel="4"]', 'omitir');
    ok(!(await page.isVisible('#cme-confirmo-mal')), 'sigue pidiendo confirmar tras omitirla');
    ok(!(await page.isDisabled('#cme-subir')), 'sigue deshabilitado');
    const res = await page.textContent('#cme-resumen');
    ok(/Se subirán 5 documento/.test(res) && /páginas 3–4/.test(res) && /se crea la categoría/.test(res) && /reemplaza/.test(res), res);
    ok(/Subir 5 documentos/.test(await page.textContent('#cme-subir')), 'texto del botón');
  });

  await test('«Otra categoría nueva…» pide el nombre y la ofrece en todas las páginas', async () => {
    page.respuestaPrompt = 'Cartas laborales';
    await page.selectOption('#cme-rejilla select[data-sel="7"]', '__otra');
    ok(await page.$eval('#cme-rejilla select[data-sel="7"]', s => s.value) === 'nueva:Cartas laborales', 'no quedó elegida');
    ok(await page.$eval('#cme-rejilla select[data-sel="0"]', s => [...s.options].some(o => o.value === 'nueva:Cartas laborales')), 'no aparece en las demás');
    await page.selectOption('#cme-rejilla select[data-sel="7"]', 'nueva:Cartas de recomendación');
  });

  await test('sube un PDF por casilla con las funciones reales, en la carpeta del trabajador', async () => {
    await page.click('#cme-subir');
    await page.waitForSelector('#cme-fin', { timeout: 60000 });
    const txt = await page.textContent('#cme-cuerpo');
    ok(/Listo: 5 documento/.test(txt), txt);
    ok(back.SUBIDOS.length === 5, 'subidos: ' + back.SUBIDOS.length);
    ok(back.SUBIDOS.every(s => s.path.startsWith(RFC + '/t1/') && s.contentType === 'application/pdf'), back.SUBIDOS.map(s => s.path).join(' '));
    const { PDFDocument } = libs.pdflib();
    const paginas = {};
    for (const s of back.SUBIDOS) paginas[s.path.split('/')[2].replace(/_\d+\.pdf$/, '')] = (await PDFDocument.load(s.bytes)).getPageCount();
    const docs = back.DB.documentos_identidad;
    ok(docs.length === 5 && docs.every(d => d.trabajador_id === 't1' && d.cliente_rfc === RFC), JSON.stringify(docs));
    const nuevaCat = docs.find(d => /Cartas de recomendación/.test(d.nombre_archivo));
    ok(nuevaCat && /^custom_nuevo-\d+$/.test(nuevaCat.tipo), 'categoría nueva: ' + JSON.stringify(nuevaCat));
    ok(paginas.identificacion === 2 && paginas[nuevaCat.tipo] === 2 && paginas.acta_nacimiento === 1 && paginas.custom_tp1 === 1, JSON.stringify(paginas));
    ok(docs.every(d => / - Luis Doroteo Mendoza Nápoles\.pdf$/.test(d.nombre_archivo)), docs.map(d => d.nombre_archivo).join(' | '));
    ok(llamadas.filter(l => l.ruta === '/api/guardar-documento-expediente').every(l => l.status === 200), 'guardar con error');
  });

  await test('crea la categoría nueva una sola vez y reemplaza la CURP anterior después de subir la nueva', async () => {
    const esc = await page.evaluate(() => window.__escrituras);
    const cats = esc.filter(e => e.tabla === 'tipos_documento_personalizado' && e.op === 'insert');
    ok(cats.length === 1 && cats[0].valores.label === 'Cartas de recomendación' && cats[0].valores.cliente_rfc === 'AAA010101AAA', JSON.stringify(cats));
    const borrado = esc.find(e => e.tabla === 'documentos_identidad' && e.op === 'delete');
    ok(borrado && borrado.ids.join() === 'viejo-curp', JSON.stringify(borrado));
    const rm = llamadas.find(l => l.ruta === '/api/mutar-datos-cliente');
    ok(rm && rm.cuerpo.paths[0] === RFC + '/t1/curp_1.pdf', JSON.stringify(rm));
  });

  await test('al cerrar, el checklist ya muestra los documentos', async () => {
    await page.click('#cme-fin');
    await page.waitForFunction(() => /Cartas de recomendación/.test(document.getElementById('exp-checklist-identidad').textContent));
    const t = await page.textContent('#exp-checklist-identidad');
    ok(!/curp_vieja/.test(t) && /CURP - Luis Doroteo/.test(t) && /Identificación oficial \(INE Pasaporte\) - Luis/.test(t), t.replace(/\s+/g, ' ').slice(0, 400));
    ok(page.errores.length === 0, page.errores.join(' | '));
  });

  await test('si se abre otro trabajador antes de subir, no sube nada', async () => {
    const antes = back.SUBIDOS.length;
    await cargar(page, textoPdf);
    await page.selectOption('#cme-rejilla select[data-sel="4"]', 'omitir');
    await page.check('#cme-confirmo');
    await page.evaluate(() => { trabajadorActual = trabajadores.find(t => t.id === 't2'); });
    await page.click('#cme-subir');
    await page.waitForSelector('#cme-fin', { timeout: 30000 });
    ok(/otro trabajador/.test(await page.textContent('#cme-cuerpo')), 'sin aviso');
    ok(back.SUBIDOS.length === antes, 'subió ' + (back.SUBIDOS.length - antes));
    await page.click('#cme-fin');
    await page.evaluate(async () => { await seleccionarTrabajador('t1'); cambiarTabExpediente('doc'); });
  });

  if (CAPTURAS) fs.mkdirSync(CAPTURAS, { recursive: true });

  // ═══ 2. Escaneos sin texto: OCR en el navegador con la CSP real ═══
  reiniciarBack();
  const [hojaFiscal, hojaLuz] = await escaneos(page, [
    ['CONSTANCIA DE SITUACION FISCAL', 'CEDULA DE IDENTIFICACION FISCAL', 'CURP ' + CURP_LUIS],
    ['COMISION FEDERAL DE ELECTRICIDAD', 'TOTAL A PAGAR $65', 'LIMITE DE PAGO 23 MAY 2026'],
  ]);
  const escaneoPdf = path.join(tmp, 'escaneo.pdf');
  fs.writeFileSync(escaneoPdf, await pdfDeImagenes([hojaFiscal]));
  const fotoLuz = path.join(tmp, 'recibo-luz.png');
  fs.writeFileSync(fotoLuz, hojaLuz);

  await test('lee con OCR un PDF escaneado y una foto, sin violar la CSP', async () => {
    await cargar(page, [escaneoPdf, fotoLuz]);
    const v = await valores(page);
    ok(JSON.stringify(v) === JSON.stringify(['rfc', 'comprobante_domicilio']), JSON.stringify(v));
    const notas = await page.$$eval('#cme-rejilla [data-nota]', ns => ns.map(n => n.textContent));
    ok(/CURP\/RFC del trabajador/.test(notas[0]), 'CURP leída con OCR: ' + notas[0]);
    ok(/2 leída\(s\) con OCR/.test(await page.textContent('#cme-cuerpo')), 'aviso de OCR');
    ok(page.csp.length === 0, 'CSP: ' + page.csp[0]);
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'carga-masiva-revision.png'), fullPage: true });
  });

  await test('la foto se convierte a PDF y se sube con la imagen dentro', async () => {
    await page.check('#cme-confirmo');
    await page.click('#cme-subir');
    await page.waitForSelector('#cme-fin', { timeout: 60000 });
    ok(back.SUBIDOS.length === 2, 'subidos ' + back.SUBIDOS.length);
    const luz = back.SUBIDOS.find(s => /comprobante_domicilio_/.test(s.path));
    ok(luz && luz.bytes.slice(0, 5).toString() === '%PDF-' && /\/Image/.test(luz.bytes.toString('latin1')), 'no es PDF con imagen');
    await page.click('#cme-fin');
  });
  await page.context().close();

  // ═══ 3. Con la CSP de antes, el OCR no arranca y se asigna a mano ═══
  reiniciarBack();
  cspActual = CSP_ANTERIOR;
  const pageVieja = await nuevaPagina();
  await test('sin WebAssembly en la CSP avisa y deja asignar a mano', async () => {
    await cargar(pageVieja, [escaneoPdf]);
    const t = await pageVieja.textContent('#cme-cuerpo');
    ok(/No se pudieron leer las páginas escaneadas/.test(t), t.slice(0, 200));
    ok(JSON.stringify(await valores(pageVieja)) === '["pendiente"]', 'debería quedar sin asignar');
    ok(/Falta elegir la casilla de: página 1/.test(await pageVieja.textContent('#cme-falta')), 'sin aviso de pendiente');
  });
  await pageVieja.context().close();
  cspActual = cspDeNetlify();

  // ═══ 4. Celular ═══
  // (Las pestañas de la página ya se salen a 390 px desde antes; aquí se mide solo el modal.)
  const movil = await nuevaPagina({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await test('en celular el modal no se sale de la pantalla', async () => {
    await cargar(movil, textoPdf);
    const m = await movil.evaluate(() => {
      const modal = document.getElementById('cme-modal'), caja = modal.querySelector('.cme-caja').getBoundingClientRect();
      let fuera = 0; modal.querySelectorAll('*').forEach(e => { const b = e.getBoundingClientRect(); if (b.width && b.right > caja.right + 1) fuera++; });
      return { scroll: modal.scrollWidth, ancho: modal.clientWidth, derecha: caja.right, vw: innerWidth, fuera };
    });
    ok(m.vw === 390 && m.scroll <= m.ancho && m.derecha <= 390 && m.fuera === 0, JSON.stringify(m));
    if (CAPTURAS) await movil.screenshot({ path: path.join(CAPTURAS, 'carga-masiva-celular.png') });
  });
  await movil.context().close();

  // ═══ 5. (Opcional) PDF real: solo imprime la casilla propuesta por página ═══
  if (process.env.CME_PDF_REAL) {
    const real = await nuevaPagina();
    const t0 = Date.now();
    await cargar(real, process.env.CME_PDF_REAL);
    const v = await valores(real);
    const ident = await real.$$eval('#cme-rejilla .cme-pag', cs => cs.map(c => c.classList.contains('mal') ? 'distinta' : ''));
    console.log('  PDF real (' + Math.round((Date.now() - t0) / 1000) + ' s): ' + v.map((x, i) => (i + 1) + '=' + x + (ident[i] ? '(!)' : '')).join('  '));
    await real.context().close();
  }

  await navegador.close();
  servidor.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
