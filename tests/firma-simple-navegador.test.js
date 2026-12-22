// tests/firma-simple-navegador.test.js — firma en pantalla de punta a punta.
//
//   node tests/firma-simple-navegador.test.js
//
// Con la CSP real de netlify.toml, pdf.js servido como si fuera el CDN
// (tests/_libs-cdn.js) y las dos funciones reales con Supabase simulado
// (tests/_firma-simple-backend.js):
//   1. firmar.html en celular: ve el PDF, no puede firmar sin recorrerlo, dibuja
//      la firma, escribe su nombre, acepta y firma; la liga ya no sirve para
//      volver a firmar.
//   2. El segundo firmante en escritorio: nombre equivocado, luego firma y
//      descarga el PDF con la constancia.
//   3. Rechazo con motivo; liga inválida; documento cancelado.
//   4. Sin visor (el CDN no responde): se abre en otra pestaña y se puede firmar.
//   5. Con identificación y selfie: cámara simulada de Chromium para la selfie,
//      fotos de la identificación por archivo, en celular y escritorio.
//   6. Panel del portal: sube el PDF, toma un trabajador de la plantilla, da las
//      ligas (WhatsApp con 52 + celular), lista, detalle y descarga del firmado;
//      botón «🪪 Nuevo con identificación y selfie» y «👁 Ver fotos».
// FS_CAPTURAS=<carpeta> guarda capturas.

'use strict';

process.env.FS_STORAGE_ORIGEN = 'https://prueba.supabase.co';

const path = require('path');
const http = require('http');
const fs = require('fs');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  console.log('Playwright no está disponible: se omite la prueba.');
  process.exit(0);
}

const RAIZ = path.join(__dirname, '..');
const B = require('./_firma-simple-backend');
const libs = require('./_libs-cdn');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const CAPTURAS = process.env.FS_CAPTURAS;

const RFC = 'AAA010101AAA';
const RH = { id: 'u-rh', email: 'rh@ejemplo.mx', user_metadata: { rfc: RFC }, app_metadata: { rfc: RFC } };
const ROSTER = [
  { id: 't1', nombre: 'José Núñez', puesto: 'Almacén', telefono: '33 1234 5678', email: 'jose@ejemplo.mx', cliente_rfc: RFC, activo: true },
  { id: 't2', nombre: 'Ana <b>López</b>', puesto: 'Contadora', telefono: null, email: null, cliente_rfc: RFC, activo: true },
];

function cspDeNetlify() {
  const toml = fs.readFileSync(path.join(RAIZ, 'netlify.toml'), 'utf8');
  return toml.match(/Content-Security-Policy = "([^"]+)"/)[1];
}

async function pdfDePrueba(paginas = 3) {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < paginas; i++) {
    const p = d.addPage([612, 792]);
    p.drawText(`CONTRATO INDIVIDUAL DE TRABAJO — página ${i + 1}`.replace('—', '-'), { x: 60, y: 720, size: 16, font: f });
    for (let l = 0; l < 30; l++) p.drawText('Cláusula de prueba, renglón ' + (l + 1), { x: 60, y: 680 - l * 20, size: 11, font: f });
  }
  return Buffer.from(await d.save());
}

let fallos = 0, total = 0;
function ok(cond, msg) { total++; if (cond) console.log('  ✓ ' + msg); else { fallos++; console.log('  ✗ ' + msg); } }

(async () => {
  libs.asegurar();
  const CSP = cspDeNetlify();
  const servidor = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(RAIZ, u);
    if (!f.startsWith(RAIZ) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const html = f.endsWith('.html');
    const tipo = html ? 'text/html' : f.endsWith('.js') ? 'application/javascript' : f.endsWith('.css') ? 'text/css' : 'application/octet-stream';
    const h = { 'Content-Type': tipo + '; charset=utf-8' };
    if (html) h['Content-Security-Policy'] = CSP;
    res.writeHead(200, h);
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const ORIGEN = 'http://127.0.0.1:' + servidor.address().port;
  const navegador = await chromium.launch().catch(() =>
    chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox'] }));

  // Contexto con todas las rutas: funciones reales, Storage simulado y CDN local
  async function contexto(opts = {}) {
    const ctx = await (opts.navegador || navegador).newContext(opts.movil
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Prueba' }
      : { viewport: { width: 1280, height: 900 } });
    ctx.referers = []; ctx.cdnCaido = !!opts.sinCdn;
    await ctx.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== ORIGEN) {
        const ref = req.headers().referer;
        if (ref) ctx.referers.push(url.hostname + ' ← ' + ref);
      }
      if (url.hostname === 'cdnjs.cloudflare.com' && !ctx.cdnCaido && await libs.servir(route)) return;
      if (url.hostname === 'prueba.supabase.co') {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges' };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const m = url.pathname.match(/^\/storage\/v1\/object\/sign\/firma-simple\/(.+)$/);
        const p = m && m[1].split('/').map(decodeURIComponent).join('/');
        if (!p || !B.STORAGE.has(p)) return route.fulfill({ status: 404, headers: cors, body: 'no' });
        return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': p.endsWith('.png') ? 'image/png' : p.endsWith('.jpg') ? 'image/jpeg' : 'application/pdf' }, body: B.STORAGE.get(p) });
      }
      if (url.origin === ORIGEN && url.pathname === '/api/firma-simple-publico') {
        const h = { origin: ORIGEN, 'x-forwarded-for': opts.ip || '189.10.20.30', 'user-agent': req.headers()['user-agent'] };
        const l = console.log, e = console.error; console.log = console.error = () => {};
        let r;
        try {
          r = await B.publico({ httpMethod: req.method(), headers: h, queryStringParameters: Object.fromEntries(url.searchParams), body: req.postData() || null });
        } finally { console.log = l; console.error = e; }
        return route.fulfill({ status: r.statusCode, headers: r.headers, body: r.body });
      }
      if (url.origin === ORIGEN && url.pathname === '/api/firma-simple') {
        B.estado.usuario = /Bearer tk-rh/.test(req.headers().authorization || '') ? RH : null;
        const l = console.log, e = console.error; console.log = console.error = () => {};
        let r;
        try {
          r = await B.privado({ httpMethod: req.method(), headers: { origin: ORIGEN, authorization: req.headers().authorization, 'x-forwarded-for': '10.0.0.1' }, queryStringParameters: {}, body: req.postData() });
        } finally { console.log = l; console.error = e; }
        return route.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
      }
      if (url.origin === ORIGEN) return route.continue();
      return route.abort();
    });
    return ctx;
  }
  async function pagina(ctx) {
    const page = await ctx.newPage();
    page.errores = []; page.csp = [];
    page.on('pageerror', (e) => page.errores.push(String(e.message || e)));
    page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) page.csp.push(m.text()); });
    page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Se cambió el salario acordado' : undefined));
    return page;
  }
  const texto = (page, sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  const visible = (page, sel) => page.$eval(sel, (e) => !e.hidden && e.offsetParent !== null).catch(() => false);
  async function dibujar(page) {
    const c = await page.$('#lienzo');
    await c.scrollIntoViewIfNeeded();
    const b = await c.boundingBox();
    await page.mouse.move(b.x + 20, b.y + b.height * 0.7);
    await page.mouse.down();
    for (let i = 1; i <= 24; i++) await page.mouse.move(b.x + 20 + i * (b.width - 40) / 24, b.y + b.height * (0.7 - 0.4 * Math.sin(i / 3)), { steps: 2 });
    await page.mouse.up();
  }
  const esperarEstado = (page, re) => page.waitForFunction((src) => !document.getElementById('vista-estado').hidden && new RegExp(src).test(document.getElementById('est-titulo').textContent), re.source, { timeout: 10000 }).catch(() => {});

  // Documento con dos firmantes creado por RH
  B.reiniciar();
  const original = await pdfDePrueba(3);
  const creado = await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Contrato José Núñez', pdf_base64: original.toString('base64'),
    firmantes: [{ nombre: 'José Núñez', rol: 'Trabajador', telefono: '3312345678' }, { nombre: 'Ana López', rol: 'Representante legal' }] });
  const [tJose, tAna] = creado.body.firmantes.map((f) => f.token);

  // ── 1. Trabajador en celular ──
  console.log('\nfirmar.html en celular');
  {
    const ctx = await contexto({ movil: true });
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/firmar.html?t=' + tJose);
    await page.waitForFunction(() => document.querySelectorAll('#visor canvas').length === 3, null, { timeout: 15000 }).catch(() => {});
    ok(await page.$$eval('#visor canvas', (c) => c.length) === 3, 'muestra las 3 páginas del PDF con pdf.js');
    ok(await texto(page, '#doc-titulo') === 'Contrato José Núñez' && /José Núñez · Trabajador/.test(await texto(page, '#doc-firmante')), 'título y a quién va dirigido');
    ok(/0 de 2 firmas/.test(await texto(page, '#doc-avance')), 'avance 0 de 2');
    ok(/Yo, José Núñez, declaro que revisé completo el documento «Contrato José Núñez»/.test(await texto(page, '#texto-conformidad')), 'texto de conformidad con su nombre');
    await dibujar(page);
    await page.fill('#nombre', 'jose nuñez');
    await page.check('#acepto');
    ok(await page.$eval('#btn-firmar', (b) => b.disabled), 'no deja firmar sin recorrer el documento');
    await page.$eval('#visor', (v) => { v.scrollTop = v.scrollHeight; v.dispatchEvent(new Event('scroll')); });
    await page.waitForFunction(() => /revisado/.test(document.getElementById('aviso-leer').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(!(await page.$eval('#btn-firmar', (b) => b.disabled)), 'al llegar al final, con firma, nombre y aceptación, se habilita');
    await page.click('#btn-limpiar');
    ok(await page.$eval('#btn-firmar', (b) => b.disabled), '«Borrar firma» la vuelve a pedir');
    await dibujar(page);
    const anchoOk = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    ok(anchoOk, 'celular: sin desborde horizontal');
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'firmar-celular.png'), fullPage: true });
    await page.click('#btn-firmar');
    await esperarEstado(page, /Su firma quedó registrada/);
    ok(/Su firma quedó registrada/.test(await texto(page, '#est-titulo')), 'confirma la firma');
    const ev = B.DB.firma_simple_eventos.find((e) => e.tipo === 'firmado');
    ok(ev && ev.ip === '189.10.20.30' && /iPhone/.test(ev.user_agent) && ev.nombre_escrito === 'jose nuñez', 'evento con IP, aparato y nombre escrito');
    const png = ev && B.STORAGE.get(ev.firma_path);
    ok(png && png.slice(1, 4).toString() === 'PNG' && png.length > 1000, 'la firma dibujada se guardó como PNG');
    ok(B.DB.firma_simple_eventos.some((e) => e.tipo === 'abierto'), 'quedó registrado que abrió la liga');
    await page.goto(ORIGEN + '/firmar.html?t=' + tJose);
    await esperarEstado(page, /Usted ya firmó/);
    ok(/Usted ya firmó/.test(await texto(page, '#est-titulo')) && /Faltan otras firmas/.test(await texto(page, '#est-texto')), 'al volver a abrir: ya firmó, faltan otras');
    ok(page.errores.length === 0, 'sin errores de JavaScript' + (page.errores.length ? ': ' + page.errores.join(' | ') : ''));
    ok(page.csp.length === 0, 'la CSP real no bloquea nada' + (page.csp.length ? ': ' + page.csp[0] : ''));
    ok(!ctx.referers.some((r) => r.includes(tJose)), 'la liga no sale en el Referer hacia el CDN o Storage' + (ctx.referers.length ? ' (' + ctx.referers[0] + ')' : ''));
    await ctx.close();
  }

  // ── 2. Representante en escritorio ──
  console.log('\nSegundo firmante en escritorio y PDF final');
  {
    const ctx = await contexto({ ip: '10.1.1.1' });
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/firmar.html?t=' + tAna);
    await page.waitForFunction(() => document.querySelectorAll('#visor canvas').length === 3, null, { timeout: 15000 }).catch(() => {});
    ok(/1 de 2 firmas/.test(await texto(page, '#doc-avance')), 'avance 1 de 2');
    await page.$eval('#visor', (v) => { v.scrollTop = v.scrollHeight; v.dispatchEvent(new Event('scroll')); });
    await dibujar(page);
    await page.fill('#nombre', 'Ana Pérez');
    await page.check('#acepto');
    await page.click('#btn-firmar');
    ok(/tal como aparece: Ana López/.test(await texto(page, '#msg')), 'nombre distinto: lo pide como aparece');
    await page.fill('#nombre', 'ANA LOPEZ');
    await page.click('#btn-firmar');
    await esperarEstado(page, /Documento firmado/);
    ok(/Documento firmado/.test(await texto(page, '#est-titulo')), 'último firmante: documento firmado');
    const href = await page.$eval('#est-descarga', (a) => (!a.hidden ? a.href : ''));
    ok(/^https:\/\/prueba\.supabase\.co\/storage\/v1\/object\/sign\/firma-simple\//.test(href), 'ofrece descargar el PDF firmado');
    const d = B.DB.firma_simple_documentos[0];
    ok(d.estado === 'completo' && d.final_path && B.STORAGE.has(d.final_path), 'el documento quedó completo y el PDF final guardado');
    const final = await PDFDocument.load(B.STORAGE.get(d.final_path));
    ok(final.getPageCount() >= 4, `PDF final: 3 páginas del original + constancia (${final.getPageCount()})`);
    ok(page.errores.length === 0 && page.csp.length === 0, 'sin errores ni bloqueos de CSP' + (page.errores.concat(page.csp).length ? ': ' + page.errores.concat(page.csp).join(' | ') : ''));
    await ctx.close();
  }

  // ── 3. Rechazo, liga inválida, cancelado ──
  console.log('\nRechazo, liga inválida y documento cancelado');
  {
    const r = await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Convenio', pdf_base64: (await pdfDePrueba(1)).toString('base64'),
      firmantes: [{ nombre: 'Luis Gómez' }, { nombre: 'Rosa Díaz' }] });
    const [tLuis, tRosa] = r.body.firmantes.map((f) => f.token);
    const ctx = await contexto();
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/firmar.html?t=' + tLuis);
    await page.waitForSelector('#btn-mostrar-rechazo', { state: 'visible', timeout: 10000 }).catch(() => {});
    await page.click('#btn-mostrar-rechazo');
    await page.fill('#motivo', 'no');
    await page.click('#btn-rechazar');
    ok(/por qué no firma/.test(await texto(page, '#msg')), 'pide el motivo');
    await page.fill('#motivo', 'El horario no es el que acordamos');
    await page.click('#btn-rechazar');
    await esperarEstado(page, /Rechazo registrado/);
    ok(/Rechazo registrado/.test(await texto(page, '#est-titulo')), 'rechazo registrado');
    ok(B.DB.firma_simple_documentos[1].estado === 'rechazado' && B.DB.firma_simple_documentos[1].motivo_cierre === 'El horario no es el que acordamos', 'el documento queda rechazado con el motivo');
    await page.goto(ORIGEN + '/firmar.html?t=' + tRosa);
    await esperarEstado(page, /Documento detenido/);
    ok(/Documento detenido/.test(await texto(page, '#est-titulo')), 'el otro firmante ve que ya no se puede firmar');
    await page.goto(ORIGEN + '/firmar.html?t=abc');
    await esperarEstado(page, /Liga no válida/);
    ok(/Liga no válida/.test(await texto(page, '#est-titulo')), 'liga incompleta: no válida');
    await page.goto(ORIGEN + '/firmar.html?t=' + 'Z'.repeat(43));
    await esperarEstado(page, /No se pudo abrir/);
    ok(/No se pudo abrir/.test(await texto(page, '#est-titulo')), 'liga que no existe: no se pudo abrir');
    const c = await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Aviso', pdf_base64: (await pdfDePrueba(1)).toString('base64'), firmantes: [{ nombre: 'Luis Gómez' }] });
    await B.llamarPrivado(RH, { accion: 'cancelar', rfc: RFC, id: c.body.documento.id, motivo: 'Se envió por error' });
    await page.goto(ORIGEN + '/firmar.html?t=' + c.body.firmantes[0].token);
    await esperarEstado(page, /Documento cancelado/);
    ok(/Documento cancelado/.test(await texto(page, '#est-titulo')), 'documento cancelado');
    ok(page.errores.length === 0, 'sin errores de JavaScript' + (page.errores.length ? ': ' + page.errores.join(' | ') : ''));
    await ctx.close();
  }

  // ── 4. Sin visor ──
  console.log('\nSin visor (CDN caído)');
  {
    const r = await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Reglamento', pdf_base64: (await pdfDePrueba(2)).toString('base64'), firmantes: [{ nombre: 'Rosa Díaz' }] });
    const ctx = await contexto({ sinCdn: true });
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/firmar.html?t=' + r.body.firmantes[0].token);
    await page.waitForFunction(() => /No se pudo mostrar aquí/.test(document.getElementById('visor').textContent), null, { timeout: 10000 }).catch(() => {});
    ok(/No se pudo mostrar aquí/.test(await texto(page, '#visor')), 'avisa que use «Abrir en otra pestaña»');
    await dibujar(page); await page.fill('#nombre', 'Rosa Díaz'); await page.check('#acepto');
    ok(await page.$eval('#btn-firmar', (b) => b.disabled), 'sin abrirlo no deja firmar');
    const [nueva] = await Promise.all([ctx.waitForEvent('page'), page.click('#doc-abrir')]);
    ok(/prueba\.supabase\.co/.test(nueva.url()), 'abre el PDF en otra pestaña');
    await nueva.close();
    ok(!(await page.$eval('#btn-firmar', (b) => b.disabled)), 'después de abrirlo ya se puede firmar');
    await page.click('#btn-firmar');
    await esperarEstado(page, /Documento firmado/);
    ok(/Documento firmado/.test(await texto(page, '#est-titulo')), 'firma sin visor');
    await ctx.close();
  }

  // Fotos «de la identificación»: una captura JPEG real, para que el navegador la pueda leer
  const fotoIne = await (async () => { const c = await navegador.newPage({ viewport: { width: 900, height: 560 } }); await c.setContent('<body style="margin:0;background:#cde"><h1 style="font:bold 60px sans-serif;padding:40px">CREDENCIAL DE PRUEBA</h1></body>'); const b = await c.screenshot({ type: 'jpeg', quality: 80 }); await c.close(); return b; })();

  // ── 5. Con identificación y selfie ──
  console.log('\nCon identificación y selfie (cámara simulada)');
  {
    const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
    const conCamara = await chromium.launch({ args }).catch(() =>
      chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless', '--no-sandbox', ...args] }));
    const r = await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Contrato con INE', nivel: 'identidad', pdf_base64: (await pdfDePrueba(1)).toString('base64'),
      firmantes: [{ nombre: 'Luis Gómez', rol: 'Trabajador' }, { nombre: 'Rosa Díaz' }] });
    const [tLuis, tRosa] = r.body.firmantes.map((f) => f.token);
    const docId = r.body.documento.id;

    // Luis en celular: identificación por archivo y selfie con la cámara
    const ctx = await contexto({ movil: true, navegador: conCamara });
    await ctx.grantPermissions(['camera'], { origin: ORIGEN });
    const page = await pagina(ctx);
    await page.goto(ORIGEN + '/firmar.html?t=' + tLuis);
    await page.waitForFunction(() => document.querySelectorAll('#visor canvas').length === 1, null, { timeout: 15000 }).catch(() => {});
    ok(await visible(page, '#caja-identidad'), 'muestra el paso «Verifique su identidad»');
    ok(/3\. Firme/.test(await texto(page, '#titulo-firma')), 'la firma pasa a ser el paso 3');
    ok(/identificación oficial que fotografío es mía/.test(await texto(page, '#texto-conformidad')), 'texto de conformidad con la autorización de las fotos');
    ok(await page.$eval('#in-identificacion_frente', (i) => i.getAttribute('capture') === 'environment' && i.accept === 'image/*'), 'la identificación abre la cámara trasera del celular');
    await page.$eval('#visor', (v) => { v.scrollTop = v.scrollHeight; v.dispatchEvent(new Event('scroll')); });
    await dibujar(page);
    await page.fill('#nombre', 'Luis Gómez');
    await page.check('#acepto');
    ok(await page.$eval('#btn-firmar', (b) => b.disabled), 'sin fotos no deja firmar');
    ok(/Falta: el frente de su identificación y la selfie/.test(await texto(page, '#faltan-fotos')), 'dice qué falta');
    await page.setInputFiles('#in-identificacion_frente', { name: 'ine.jpg', mimeType: 'image/jpeg', buffer: fotoIne });
    await page.waitForSelector('#vista-identificacion_frente img', { timeout: 5000 }).catch(() => {});
    ok(!!(await page.$('#vista-identificacion_frente img')), 'vista previa del frente');
    ok(await page.$eval('#btn-firmar', (b) => b.disabled), 'con el frente y sin selfie todavía no');
    await page.click('#btn-selfie');
    await page.waitForFunction(() => { const v = document.getElementById('video'); return v && v.videoWidth > 0; }, null, { timeout: 8000 }).catch(() => {});
    ok(await visible(page, '#camara'), 'abre la cámara en vivo');
    await page.click('#btn-capturar');
    await page.waitForSelector('#vista-selfie img', { timeout: 5000 }).catch(() => {});
    ok(!!(await page.$('#vista-selfie img')) && !(await visible(page, '#camara')), 'captura la selfie y cierra la cámara');
    ok(await page.evaluate(() => !document.getElementById('video').srcObject), 'apaga la cámara después de capturar');
    ok(/Fotos listas/.test(await texto(page, '#faltan-fotos')) && !(await page.$eval('#btn-firmar', (b) => b.disabled)), 'con identificación y selfie se habilita');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'celular: sin desborde horizontal');
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'firmar-identidad-celular.png'), fullPage: true });
    await page.click('#btn-firmar');
    await esperarEstado(page, /Su firma quedó registrada/);
    ok(/Su firma quedó registrada/.test(await texto(page, '#est-titulo')), 'firma registrada');
    const evLuis = B.DB.firma_simple_evidencias.filter((e) => e.documento_id === docId);
    ok(evLuis.length === 2 && evLuis.find((e) => e.tipo === 'selfie').origen === 'camara', 'se guardaron identificación y selfie (de la cámara)');
    const fotoGuardada = B.STORAGE.get(evLuis.find((e) => e.tipo === 'identificacion_frente').path);
    ok(fotoGuardada && fotoGuardada.subarray(0, 3).toString('hex') === 'ffd8ff' && fotoGuardada.length < 750 * 1024, `la foto se reduce a JPEG en el aparato (${fotoGuardada ? Math.round(fotoGuardada.length / 1024) : 0} KB)`);
    ok(page.errores.length === 0, 'sin errores de JavaScript' + (page.errores.length ? ': ' + page.errores.join(' | ') : ''));
    ok(page.csp.length === 0, 'la CSP real no bloquea la cámara ni las vistas previas' + (page.csp.length ? ': ' + page.csp[0] : ''));
    await ctx.close();

    // Rosa en escritorio: la cámara no se abre, sube la selfie como foto
    const ctx2 = await contexto({ navegador: conCamara });
    const p2 = await pagina(ctx2);
    await p2.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('NotAllowedError')); });
    await p2.goto(ORIGEN + '/firmar.html?t=' + tRosa);
    await p2.waitForFunction(() => document.querySelectorAll('#visor canvas').length === 1, null, { timeout: 15000 }).catch(() => {});
    await p2.$eval('#visor', (v) => { v.scrollTop = v.scrollHeight; v.dispatchEvent(new Event('scroll')); });
    await p2.click('#btn-selfie');
    await p2.waitForFunction(() => /No se pudo abrir la cámara/.test(document.getElementById('msg').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(/No se pudo abrir la cámara/.test(await texto(p2, '#msg')) && /Subir una foto/.test(await texto(p2, '#msg')), 'sin permiso de cámara: ofrece subir una foto');
    await p2.setInputFiles('#in-identificacion_frente', { name: 'ine.jpg', mimeType: 'image/jpeg', buffer: fotoIne });
    await p2.setInputFiles('#in-identificacion_reverso', { name: 'reverso.jpg', mimeType: 'image/jpeg', buffer: fotoIne });
    await p2.setInputFiles('#in-selfie', { name: 'yo.jpg', mimeType: 'image/jpeg', buffer: fotoIne });
    await p2.setInputFiles('#in-identificacion_frente', { name: 'nota.txt', mimeType: 'text/plain', buffer: Buffer.from('hola') });
    await p2.waitForFunction(() => /Elija una foto/.test(document.getElementById('msg').textContent), null, { timeout: 3000 }).catch(() => {});
    ok(/Elija una foto/.test(await texto(p2, '#msg')), 'un archivo que no es imagen se rechaza en el navegador');
    await p2.waitForSelector('#vista-selfie img', { timeout: 5000 }).catch(() => {});
    await dibujar(p2); await p2.fill('#nombre', 'Rosa Díaz'); await p2.check('#acepto');
    await p2.click('#btn-firmar');
    await esperarEstado(p2, /Documento firmado/);
    ok(/Documento firmado/.test(await texto(p2, '#est-titulo')), 'último firmante: documento firmado');
    const idRosa = B.DB.firma_simple_firmantes.find((f) => f.documento_id === docId && f.nombre === 'Rosa Díaz').id;
    const evRosa = B.DB.firma_simple_evidencias.filter((e) => e.firmante_id === idRosa);
    ok(evRosa.length === 3 && evRosa.find((e) => e.tipo === 'selfie').origen === 'archivo', 'Rosa: frente, reverso y selfie subida (origen «archivo»)');
    const dFin = B.DB.firma_simple_documentos.find((x) => x.id === docId);
    ok(dFin.final_path && !B.STORAGE.get(dFin.final_path).includes(Buffer.from('/DCTDecode')), 'el PDF final no lleva las fotos');
    ok(p2.errores.length === 0 && p2.csp.length === 0, 'sin errores ni bloqueos de CSP' + (p2.errores.concat(p2.csp).length ? ': ' + p2.errores.concat(p2.csp).join(' | ') : ''));
    await ctx2.close();

    // Un documento simple no pide fotos
    const sim = await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Aviso simple', pdf_base64: (await pdfDePrueba(1)).toString('base64'), firmantes: [{ nombre: 'Luis Gómez' }] });
    const ctx3 = await contexto({ navegador: conCamara });
    const p3 = await pagina(ctx3);
    await p3.goto(ORIGEN + '/firmar.html?t=' + sim.body.firmantes[0].token);
    await p3.waitForSelector('#caja-firma', { state: 'visible', timeout: 10000 }).catch(() => {});
    ok(!(await visible(p3, '#caja-identidad')) && /2\. Firme/.test(await texto(p3, '#titulo-firma')), 'documento simple: sin paso de identidad');
    await ctx3.close();
    await conCamara.close();
  }

  // ── 6. Panel del portal ──
  console.log('\nPortal → Documentos → Firma en pantalla');
  B.reiniciar();
  B.DB.trabajadores.push(...ROSTER);
  {
    const ctx = await contexto();
    const page = await pagina(ctx);
    const html = fs.readFileSync(path.join(RAIZ, 'portal-cliente.html'), 'utf8');
    const ini = html.indexOf('<div class="panel" id="panel-firma_simple">');
    const fin = html.indexOf('<div class="panel" id="panel-calculadora">');
    const estilos = html.slice(html.indexOf('<style>'), html.indexOf('</style>') + 8);
    await page.route(ORIGEN + '/prueba-firma.html', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">${estilos}
      <div class="content">${html.slice(ini, fin)}</div>
      <script>
        function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
        let clienteActual = { rfc: '${RFC}', empresa: 'Empresa Demo' };
        const ROSTER = ${JSON.stringify(ROSTER)};
        function consulta(){ const f=[]; const q={ select(){return q;}, order(){return q;}, eq(c,v){ f.push(r=>r[c]===v); return q; },
          range(){ return Promise.resolve({ data: ROSTER.filter(r=>f.every(fn=>fn(r))), error:null }); } }; return q; }
        const sbAuth = { auth: { getSession: async () => ({ data: { session: { access_token: 'tk-rh' } } }) }, from: consulta };
        async function sbTodo(crear){ return await crear().range(0, 999); }
      </script>
      <script src="/assets/js/firma-simple.js"></script>
      <script src="/assets/js/portal/firma-simple-panel.js"></script>` }));
    await page.goto(ORIGEN + '/prueba-firma.html');
    await page.evaluate(() => { document.getElementById('panel-firma_simple').style.display = 'block'; return fsCargar(); });
    ok(/Todavía no hay documentos/.test(await texto(page, '#fs-lista')), 'lista vacía con indicación');
    await page.click('text=➕ Nuevo documento para firma');
    await page.waitForFunction(() => document.getElementById('fs-roster').options.length === 3, null, { timeout: 5000 }).catch(() => {});
    ok(await page.$$eval('#fs-roster option', (o) => o.length) === 3 && /Ana &lt;b&gt;López|Ana <b>López/.test(await page.$eval('#fs-roster', (s) => s.options[2].textContent)), 'ofrece la plantilla (nombres escapados)');
    await page.click('text=Crear y obtener ligas');
    ok(/nombre del documento/.test(await texto(page, '#fs-nuevo-msg')) && /Seleccione el PDF/.test(await texto(page, '#fs-nuevo-msg')), 'valida antes de mandar');
    await page.setInputFiles('#fs-nuevo-archivo', { name: 'Contrato_Jose_Nunez.pdf', mimeType: 'application/pdf', buffer: await pdfDePrueba(2) });
    ok(await page.$eval('#fs-nuevo-titulo', (i) => i.value) === 'Contrato Jose Nunez', 'el título se propone del nombre del archivo');
    await page.selectOption('#fs-roster', 't1');
    await page.click('text=➕ Otra persona');
    const campos = await page.$$('#fs-firmantes .fs-firmante');
    const inputs = await campos[1].$$('input');
    await inputs[0].fill('Ana López'); await inputs[1].fill('Representante legal'); await inputs[3].fill('ana@ejemplo.mx');
    await page.click('text=Crear y obtener ligas');
    await page.waitForFunction(() => document.getElementById('fs-resultado').style.display === 'block' && /listo para firma/.test(document.getElementById('fs-resultado').textContent), null, { timeout: 8000 }).catch(() => {});
    ok(/«Contrato Jose Nunez» listo para firma/.test(await texto(page, '#fs-resultado')), 'documento creado');
    const enlaces = await page.$$eval('#fs-resultado a', (as) => as.map((a) => a.href));
    const wa = enlaces.find((h) => h.startsWith('https://wa.me/523312345678?text='));
    ok(!!wa && decodeURIComponent(wa).includes('/firmar.html?t='), 'WhatsApp al celular del trabajador con su liga');
    ok(enlaces.some((h) => h.startsWith('mailto:ana%40ejemplo.mx')), 'correo a la representante');
    const ligas = enlaces.filter((h) => h.startsWith(ORIGEN + '/firmar.html?t='));
    ok(ligas.length === 2 && ligas[0] !== ligas[1], 'una liga personal por firmante (firmar en esta pantalla)');
    const doc = B.DB.firma_simple_documentos[0];
    ok(doc && doc.titulo === 'Contrato Jose Nunez' && B.DB.firma_simple_firmantes.length === 2 && B.DB.firma_simple_firmantes[0].telefono === '33 1234 5678', 'se guardó con los firmantes del formulario');
    ok(B.DB.firma_simple_firmantes[0].trabajador_id === 't1' && B.DB.firma_simple_firmantes[1].trabajador_id === null, 'el trabajador de la plantilla queda ligado; la representante escrita a mano no');
    await page.waitForFunction(() => document.querySelectorAll('#fs-lista .fs-doc').length === 1, null, { timeout: 5000 }).catch(() => {});
    ok(/0 de 2 firmas/.test(await texto(page, '#fs-lista')) && /Pendiente/.test(await texto(page, '#fs-lista')), 'aparece en la lista como pendiente');
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'panel-ligas.png'), fullPage: true });

    // Firman los dos (por la función pública) y RH descarga
    const tokens = ligas.map((h) => new URL(h).searchParams.get('t'));
    const png = (await (async () => { const c = await ctx.newPage(); await c.goto(ORIGEN + '/404.html').catch(() => {}); const d = await c.evaluate(() => { const k = document.createElement('canvas'); k.width = 200; k.height = 60; const x = k.getContext('2d'); x.lineWidth = 3; x.beginPath(); x.moveTo(5, 50); x.bezierCurveTo(60, 0, 120, 60, 195, 10); x.stroke(); return k.toDataURL('image/png'); }); await c.close(); return d; })());
    await B.llamarPublico('POST', { t: tokens[0], body: { accion: 'firmar', nombre_escrito: 'José Núñez', acepta: true, firma_png: png } });
    await B.llamarPublico('POST', { t: tokens[1], body: { accion: 'firmar', nombre_escrito: 'Ana López', acepta: true, firma_png: png } });
    await page.click('text=↻ Actualizar');
    await page.waitForFunction(() => /Firmado con constancia/.test(document.getElementById('fs-lista').textContent), null, { timeout: 8000 }).catch(() => {});
    ok(/2 de 2 firmas/.test(await texto(page, '#fs-lista')), 'la lista muestra 2 de 2');
    const [descarga] = await Promise.all([ctx.waitForEvent('page', { timeout: 8000 }).catch(() => null), page.click('#fs-lista >> text=⬇ Firmado con constancia')]);
    ok(descarga && /prueba\.supabase\.co\/storage\/v1\/object\/sign\/firma-simple\/.*firmado-/.test(descarga.url()), 'descarga el PDF firmado');
    if (descarga) await descarga.close();
    await page.click('#fs-lista >> text=🔎 Ver detalle');
    await page.waitForFunction(() => /Bitácora/.test(document.getElementById('fs-resultado').textContent), null, { timeout: 5000 }).catch(() => {});
    const det = await texto(page, '#fs-resultado');
    ok(/Bitácora \(4\)/.test(det) && /Huella SHA-256 del original/.test(det) && /Firmó · José Núñez/.test(det), 'detalle con huella y bitácora (creado, 2 firmas, completado)' + (/Bitácora \(4\)/.test(det) ? '' : ': ' + det.slice(0, 300)));
    ok(/Guardado en el expediente de: José Núñez/.test(det) && /Sin expediente.*Ana López/.test(det), 'el detalle dice en qué expediente quedó y quién no tiene');
    ok(B.EXPEDIENTES.has(RFC + '/t1/firma-' + doc.id + '.pdf') && B.DB.documentos_identidad.some((d) => d.trabajador_id === 't1' && d.tipo === 'documento_firmado'), 'el PDF firmado está en el expediente de José');
    await page.click('text=↻ Actualizar');
    await page.waitForFunction(() => /📁/.test(document.getElementById('fs-lista').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(/José Núñez 📁/.test(await texto(page, '#fs-lista')), 'la lista marca con 📁 a quien ya lo tiene en su expediente');
    await page.click('#fs-lista >> text=📁 Guardar en expedientes');
    await page.waitForTimeout(300);
    ok(B.DB.documentos_identidad.filter((d) => d.trabajador_id === 't1').length === 1, '«📁 Guardar en expedientes» no duplica');

    // Liga perdida: se genera una nueva
    await B.llamarPrivado(RH, { accion: 'crear', rfc: RFC, titulo: 'Anexo', pdf_base64: (await pdfDePrueba(1)).toString('base64'), firmantes: [{ nombre: 'Rosa Díaz' }] });
    await page.click('text=↻ Actualizar');
    await page.waitForFunction(() => document.querySelectorAll('#fs-lista .fs-doc').length === 2, null, { timeout: 5000 }).catch(() => {});
    await page.click('#fs-lista >> text=📤 Ligas y avance');
    await page.waitForSelector('#fs-resultado >> text=🔄 Generar liga', { timeout: 5000 }).catch(() => {});
    ok(/la liga no se guarda/.test(await texto(page, '#fs-resultado')), 'sin la liga en esta sesión: explica y ofrece generar otra');
    await page.click('#fs-resultado >> text=🔄 Generar liga');
    await page.waitForFunction(() => /firmar\.html\?t=/.test(document.getElementById('fs-resultado').innerHTML), null, { timeout: 5000 }).catch(() => {});
    ok(/firmar\.html\?t=/.test(await page.$eval('#fs-resultado', (e) => e.innerHTML)), 'liga nueva lista para enviar');
    await page.click('#fs-lista >> text=Cancelar');
    await page.waitForFunction(() => /Cancelado/.test(document.getElementById('fs-lista').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(B.DB.firma_simple_documentos[1].estado === 'cancelado' && B.DB.firma_simple_documentos[1].motivo_cierre === 'Se cambió el salario acordado', 'cancelar pide el motivo y lo guarda');

    // Con identificación y selfie: botón debajo del de siempre
    const botones = await page.$$eval('#panel-firma_simple button', (bs) => bs.map((b) => b.textContent.trim()));
    const iSimple = botones.indexOf('➕ Nuevo documento para firma'), iId = botones.indexOf('🪪 Nuevo con identificación y selfie');
    ok(iSimple >= 0 && iId === iSimple + 1, 'el botón «🪪 Nuevo con identificación y selfie» va justo después del de siempre');
    const [cajaA, cajaB] = await Promise.all([page.$eval('text=➕ Nuevo documento para firma', (b) => b.getBoundingClientRect().top), page.$eval('#fs-btn-identidad', (b) => b.getBoundingClientRect().top)]);
    ok(cajaB > cajaA, 'y queda debajo');
    await page.click('#fs-btn-identidad');
    ok(/con identificación y selfie/.test(await texto(page, '#fs-nuevo-encabezado')) && await visible(page, '#fs-nuevo-nivel'), 'el formulario dice que es con identificación y selfie');
    await page.setInputFiles('#fs-nuevo-archivo', { name: 'Contrato_INE.pdf', mimeType: 'application/pdf', buffer: await pdfDePrueba(1) });
    await page.selectOption('#fs-roster', 't1');
    await page.click('text=Crear y obtener ligas');
    await page.waitForFunction(() => /listo para firma/.test(document.getElementById('fs-resultado').textContent), null, { timeout: 8000 }).catch(() => {});
    const docId = B.DB.firma_simple_documentos[2] && B.DB.firma_simple_documentos[2].id;
    ok(docId && B.DB.firma_simple_documentos[2].nivel === 'identidad', 'se crea con nivel «identidad»');
    await page.waitForFunction(() => /Con identificación/.test(document.getElementById('fs-lista').textContent), null, { timeout: 5000 }).catch(() => {});
    ok(/🪪 Con identificación/.test(await texto(page, '#fs-lista')), 'la lista lo marca «🪪 Con identificación»');
    await page.click('text=➕ Nuevo documento para firma');
    ok(!(await visible(page, '#fs-nuevo-nivel')) && /^Nuevo documento para firma$/.test(await texto(page, '#fs-nuevo-encabezado')), 'el botón de siempre vuelve al nivel simple');
    await page.click('text=Cancelar >> nth=0').catch(() => {});
    const tId = (await page.evaluate(() => Object.values(FS_LIGAS))).pop();
    const jpg = 'data:image/jpeg;base64,' + fotoIne.toString('base64');
    const firmo = await B.llamarPublico('POST', { t: tId, body: { accion: 'firmar', nombre_escrito: 'José Núñez', acepta: true, firma_png: png, evidencias: { identificacion_frente: jpg, selfie: jpg, selfie_origen: 'camara' } } });
    ok(firmo.status === 200, 'el trabajador firma con sus fotos' + (firmo.status === 200 ? '' : ': ' + JSON.stringify(firmo.body)));
    await page.click('text=↻ Actualizar');
    await page.waitForFunction(() => document.querySelectorAll('#fs-lista .fs-doc').length === 3 && /Firmado con constancia/.test(document.querySelector('#fs-lista .fs-doc').textContent), null, { timeout: 5000 }).catch(() => {});
    await page.click('#fs-lista .fs-doc >> nth=0 >> text=🔎 Ver detalle');
    await page.waitForSelector('#fs-resultado >> text=👁 Ver fotos', { timeout: 5000 }).catch(() => {});
    ok(/Identificación \(frente\) · Selfie \(cámara en vivo\)/.test(await texto(page, '#fs-resultado')), 'el detalle dice qué fotos tomó y de dónde salió la selfie');
    ok(!(await page.$('#fs-resultado .fs-fotos img')), 'las fotos no se cargan hasta pedirlas');
    await page.click('#fs-resultado >> text=👁 Ver fotos');
    await page.waitForSelector('#fs-resultado .fs-fotos img', { timeout: 5000 }).catch(() => {});
    const srcs = await page.$$eval('#fs-resultado .fs-fotos img', (is) => is.map((i) => i.src));
    await page.waitForFunction(() => [...document.querySelectorAll('#fs-resultado .fs-fotos img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 5000 }).catch(() => {});
    ok(await page.$$eval('#fs-resultado .fs-fotos img', (is) => is.length === 2 && is.every((i) => i.naturalWidth > 0)), 'las miniaturas cargan (CSP img-src)');
    ok(srcs.length === 2 && srcs.every((u) => /^https:\/\/prueba\.supabase\.co\/storage\/v1\/object\/sign\/firma-simple\/.*\/identidad\//.test(u)), '«👁 Ver fotos» muestra identificación y selfie');
    ok(/no reconoce caras/.test(await texto(page, '#fs-resultado')), 'recuerda que la comparación la hace una persona');
    ok(B.DB.firma_simple_eventos.some((e) => e.tipo === 'identidad_consultada' && e.documento_id === docId && e.hecho_por === RH.id), 'la consulta de las fotos queda en la bitácora');
    if (CAPTURAS) await page.screenshot({ path: path.join(CAPTURAS, 'panel-identidad.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 800 });
    await page.click('text=➕ Nuevo documento para firma');
    const anchoOk = await page.evaluate(() => { const p = document.getElementById('panel-firma_simple'); return p.scrollWidth <= p.clientWidth + 1; });
    ok(anchoOk, 'celular: el panel no se desborda');
    ok(page.errores.length === 0, 'sin errores de JavaScript' + (page.errores.length ? ': ' + page.errores.join(' | ') : ''));
    await ctx.close();
  }

  await navegador.close();
  servidor.close();
  console.log(`\n${total - fallos} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
