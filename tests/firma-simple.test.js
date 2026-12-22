// tests/firma-simple.test.js — firma en pantalla (firma electrónica simple).
//
//   node tests/firma-simple.test.js
//
// 1. Reglas compartidas (assets/js/firma-simple.js).
// 2. PDF firmado con hoja de constancia (_firma-simple-pdf.js, pdf-lib real).
// 3. Las dos funciones con Supabase simulado (tests/_firma-simple-backend.js):
//    acceso por RFC, ligas (solo se guarda la huella), firma, rechazo,
//    cancelación, liga nueva, liga vencida, original alterado y PDF final.
// 4. La migración: tablas, triggers, permisos y verificación.

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const FS = require('../assets/js/firma-simple');
const { generarPdfFirmado, winAnsi } = require('../netlify/functions/_firma-simple-pdf');
const B = require('./_firma-simple-backend');

let pasaron = 0, fallaron = 0;
const pruebas = [];
const test = (n, fn) => pruebas.push([n, fn]);

const RFC = 'AAA010101AAA';
const CLIENTE = { id: 'u-cliente', user_metadata: { rfc: RFC }, app_metadata: { rfc: RFC } };
const OTRO = { id: 'u-otro', user_metadata: { rfc: 'BBB010101BBB' }, app_metadata: { rfc: 'BBB010101BBB' } };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// PNG válido sin dependencias (trazo en diagonal), para la firma dibujada
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(tipo, datos) {
  const len = Buffer.alloc(4); len.writeUInt32BE(datos.length);
  const td = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function pngFirma(w = 240, h = 80) {
  const filas = [];
  for (let y = 0; y < h; y++) {
    const fila = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) {
      const tinta = Math.abs(y - Math.round(x * h / w)) < 2 || Math.abs(y - h / 2 - 10 * Math.sin(x / 12)) < 1.5;
      if (tinta) fila.writeUInt32BE(0x0b1f4dff, 1 + x * 4);
    }
    filas.push(fila);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(filas))), chunk('IEND', Buffer.alloc(0))]);
}
const FIRMA = 'data:image/png;base64,' + pngFirma().toString('base64');

async function pdfDePrueba(paginas = 2) {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < paginas; i++) d.addPage([612, 792]).drawText(`Contrato de prueba, página ${i + 1}`, { x: 60, y: 700, size: 14, font: f });
  return Buffer.from(await d.save());
}
// Texto visible del PDF: descomprime cada stream (pdf-lib los guarda con Flate) y
// junta las cadenas hexadecimales <…> que dibuja drawText.
function textoPdf(bytes) {
  const s = Buffer.from(bytes).toString('latin1');
  let todo = '';
  const re = /stream\r?\n/g; let m;
  while ((m = re.exec(s))) {
    if (s.slice(m.index - 3, m.index) === "end") continue;
    const ini = m.index + m[0].length, fin = s.indexOf('endstream', ini);
    if (fin < 0) break;
    const crudo = Buffer.from(s.slice(ini, fin), 'latin1');
    let plano; try { plano = zlib.inflateSync(crudo).toString('latin1'); } catch (_) { plano = crudo.toString('latin1'); }
    todo += plano.replace(/<([0-9A-Fa-f]+)>\s*Tj/g, (_, h) => Buffer.from(h, 'hex').toString('latin1') + '\n');
    re.lastIndex = fin + 9; // salta «endstream», que también termina en «stream»
  }
  return todo;
}
const contiene = (texto, buscado) => texto.includes(winAnsi(buscado));

// ── 1. Reglas ───────────────────────────────────────────────────────────
test('validarFirmantes: nombre obligatorio, correo y teléfono válidos, sin repetidos, máximo 10', () => {
  assert.deepStrictEqual(FS.validarFirmantes([]).errores, ['Agregue al menos una persona que firme.']);
  const r = FS.validarFirmantes([{ nombre: ' Juan  Pérez ', email: 'JUAN@EJEMPLO.MX', telefono: '33 1234 5678', rol: 'Trabajador' }]);
  assert.deepStrictEqual(r.errores, []);
  assert.deepStrictEqual(r.firmantes[0], { nombre: 'Juan Pérez', rol: 'Trabajador', email: 'juan@ejemplo.mx', telefono: '33 1234 5678', orden: 1 });
  const e = FS.validarFirmantes([{ nombre: 'A' }, { nombre: 'Ana', email: 'no-es-correo' }, { nombre: 'Luis', telefono: '123' }, { nombre: 'luís' }]).errores;
  assert.ok(e.some((x) => /Firmante 1: escriba el nombre/.test(x)));
  assert.ok(e.some((x) => /Firmante 2: el correo/.test(x)));
  assert.ok(e.some((x) => /Firmante 3: el teléfono/.test(x)));
  assert.ok(e.some((x) => /Firmante 4: luís está repetido/.test(x)), 'Luis y luís son la misma persona');
  assert.ok(/Máximo 10/.test(FS.validarFirmantes(Array.from({ length: 11 }, (_, i) => ({ nombre: 'Persona ' + i }))).errores[0]));
});

test('telefonoWhatsApp: 10 dígitos → 52…, acepta +52 y 521; ligas de WhatsApp y correo', () => {
  assert.strictEqual(FS.telefonoWhatsApp('33 1234-5678'), '523312345678');
  assert.strictEqual(FS.telefonoWhatsApp('+52 1 33 1234 5678'), '523312345678');
  assert.strictEqual(FS.telefonoWhatsApp('12345'), '');
  const m = FS.mensajeLiga('Contrato', 'Juan Pérez', 'Empresa SA', 'https://x/firmar.html?t=abc');
  assert.ok(m.startsWith('Hola Juan, Empresa SA te envía «Contrato»'));
  assert.ok(FS.ligaWhatsApp('3312345678', m).startsWith('https://wa.me/523312345678?text=Hola%20Juan'));
  assert.ok(FS.ligaCorreo('a@b.mx', 'Contrato', m).startsWith('mailto:a%40b.mx?subject=Documento%20para%20firma'));
});

test('texto de conformidad: lleva el nombre y el documento; el nombre se compara sin acentos ni mayúsculas', () => {
  const t = FS.textoConformidad('Contrato 2027', 'José Núñez');
  assert.ok(t.startsWith('Yo, José Núñez, declaro que revisé completo el documento «Contrato 2027»'));
  assert.ok(/mismos efectos que mi firma autógrafa/.test(t));
  assert.strictEqual(FS.normalizarNombre('  jose   NUÑEZ. '), 'JOSE NUNEZ');
  assert.strictEqual(FS.normalizarNombre('José Núñez'), FS.normalizarNombre('JOSE NUNEZ'));
  assert.ok(FS.TEXTO_VERSION);
});

// ── 2. PDF firmado ──────────────────────────────────────────────────────
test('PDF firmado: original intacto + leyenda + hoja de constancia con cada firma', async () => {
  const original = await pdfDePrueba(2);
  const doc = { id: '9f1c2b3a-0000-4000-8000-000000000001', titulo: 'Contrato — José Núñez', archivo_sha256: sha(original), creado_en: '2026-12-21T16:00:00Z', cerrado_en: '2026-12-21T18:30:00Z' };
  const firmas = [
    { nombre: 'José Núñez', rol: 'Trabajador', ts: '2026-12-21T17:00:00Z', ip: '200.1.2.3', user_agent: 'Mozilla/5.0 (iPhone)', nombre_escrito: 'jose nuñez', texto_conformidad: FS.textoConformidad(doc.titulo, 'José Núñez'), texto_version: FS.TEXTO_VERSION, firma_png: pngFirma(), firma_sha256: 'a'.repeat(64) },
    { nombre: 'Ana López', rol: 'Representante legal', ts: '2026-12-21T18:30:00Z', ip: '10.0.0.1', user_agent: 'Chrome', nombre_escrito: 'Ana López', texto_conformidad: 'x', texto_version: FS.TEXTO_VERSION, firma_png: null },
  ];
  const bytes = Buffer.from(await generarPdfFirmado({ original, documento: doc, empresa: 'Empresa Demo SA de CV', rfc: RFC, firmas }));
  const leido = await PDFDocument.load(bytes);
  assert.ok(leido.getPageCount() >= 3, 'las 2 páginas del original más la constancia');
  const txt = textoPdf(bytes);
  for (const t of ['CONSTANCIA DE FIRMA ELECTRÓNICA', doc.archivo_sha256, 'José Núñez · Trabajador', 'Dirección IP:', '200.1.2.3', 'NOM-151', 'folio 9F1C2B3A']) {
    assert.ok(contiene(txt, t), 'falta en el PDF: ' + t);
  }
  assert.ok(contiene(txt, '21 de diciembre de 2026 a las 11:00:00 (hora de la Ciudad de México)'), 'la hora se imprime en hora de México');
});

test('PDF firmado: si el original no abre, sale solo la constancia y lo dice', async () => {
  const roto = Buffer.from('%PDF-1.7\nesto no es un pdf completo');
  const bytes = Buffer.from(await generarPdfFirmado({ original: roto, documento: { id: 'x', titulo: 'Doc', archivo_sha256: sha(roto) }, empresa: '', rfc: RFC, firmas: [] }));
  assert.strictEqual((await PDFDocument.load(bytes)).getPageCount(), 1);
  assert.ok(contiene(textoPdf(bytes), 'El archivo original no se pudo unir'), textoPdf(bytes).slice(0, 400));
});

// ── 3. Funciones ────────────────────────────────────────────────────────
async function crearDoc(firmantes = [{ nombre: 'José Núñez', rol: 'Trabajador', telefono: '3312345678' }, { nombre: 'Ana López', rol: 'Representante legal' }]) {
  const pdf = await pdfDePrueba(2);
  const r = await B.llamarPrivado(CLIENTE, { accion: 'crear', rfc: RFC, titulo: 'Contrato José', pdf_base64: pdf.toString('base64'), firmantes });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return { ...r.body, pdf };
}
const firmar = (t, nombre, extra = {}) => B.llamarPublico('POST', { t, body: { accion: 'firmar', nombre_escrito: nombre, acepta: true, firma_png: FIRMA, ...extra } });

test('sin sesión 401, otro RFC 403, y validaciones al crear', async () => {
  B.reiniciar();
  assert.strictEqual((await B.llamarPrivado(null, { accion: 'listar', rfc: RFC })).status, 401);
  assert.strictEqual((await B.llamarPrivado(OTRO, { accion: 'listar', rfc: RFC })).status, 403);
  const base = { accion: 'crear', rfc: RFC, titulo: 'X', firmantes: [{ nombre: 'Ana López' }] };
  let r = await B.llamarPrivado(CLIENTE, { ...base, pdf_base64: Buffer.from('hola, no soy pdf de verdad, solo texto suficientemente largo para pasar el mínimo de bytes del archivo…').toString('base64') });
  assert.strictEqual(r.status, 400); assert.ok(/no es un PDF/.test(r.body.error));
  r = await B.llamarPrivado(CLIENTE, { ...base, pdf_base64: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(FS.MAX_PDF_BYTES)]).toString('base64') });
  assert.ok(/pesa más de 4 MB/.test(r.body.error));
  r = await B.llamarPrivado(CLIENTE, { ...base, firmantes: [], titulo: '', pdf_base64: (await pdfDePrueba(1)).toString('base64') });
  assert.ok(/nombre del documento/.test(r.body.error) && /al menos una persona/.test(r.body.error));
  assert.strictEqual(B.DB.firma_simple_documentos.length, 0);
  assert.strictEqual(B.STORAGE.size, 0, 'nada se sube si no pasa la validación');
});

test('crear: guarda el PDF con su huella y regresa una liga por firmante; en la base solo queda la huella de la liga', async () => {
  B.reiniciar();
  const { documento, firmantes, pdf } = await crearDoc();
  assert.strictEqual(documento.archivo_sha256, sha(pdf));
  assert.strictEqual(documento.paginas, 2);
  assert.strictEqual(documento.archivo_path, undefined, 'la ruta en Storage no sale al navegador');
  assert.strictEqual(documento.nivel, 'simple');
  const filaDoc = B.DB.firma_simple_documentos.find((x) => x.id === documento.id);
  assert.ok(filaDoc.archivo_path.startsWith(RFC + '/' + documento.id + '/'));
  assert.ok(B.STORAGE.get(filaDoc.archivo_path).equals(pdf));
  assert.strictEqual(firmantes.length, 2);
  for (const f of firmantes) {
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(f.token));
    const fila = B.DB.firma_simple_firmantes.find((x) => x.id === f.id);
    assert.strictEqual(fila.token_sha256, sha(Buffer.from(f.token)));
    assert.ok(!JSON.stringify(B.DB).includes(f.token), 'el token no se guarda');
  }
  assert.deepStrictEqual(B.DB.firma_simple_eventos.map((e) => e.tipo), ['creado']);
  const l = await B.llamarPrivado(CLIENTE, { accion: 'listar', rfc: RFC });
  assert.strictEqual(l.body.documentos.length, 1);
  assert.ok(!JSON.stringify(l.body).includes('token_sha256') && !JSON.stringify(l.body).includes('archivo_path'), 'la lista no expone huellas de ligas ni rutas');
  // Otro cliente no ve el documento aunque conozca el id
  assert.strictEqual((await B.llamarPrivado(OTRO, { accion: 'detalle', rfc: 'BBB010101BBB', id: documento.id })).status, 404);
});

test('liga: abre el documento, deja el evento «abierto» y valida nombre, aceptación y firma', async () => {
  B.reiniciar();
  const { firmantes } = await crearDoc();
  const [jose] = firmantes;
  assert.strictEqual((await B.llamarPublico('GET', { t: 'x'.repeat(43) })).status, 404);
  assert.strictEqual((await B.llamarPublico('GET', { t: 'corto' })).status, 404);
  const g = await B.llamarPublico('GET', { t: jose.token });
  assert.strictEqual(g.status, 200);
  assert.strictEqual(g.body.firmante.nombre, 'José Núñez');
  assert.deepStrictEqual(g.body.avance, { firmados: 0, total: 2 });
  assert.ok(g.body.pdf_url.includes('/firma-simple/'));
  assert.ok(g.body.texto.includes('José Núñez') && g.body.texto_version === FS.TEXTO_VERSION);
  const ab = B.DB.firma_simple_eventos.filter((e) => e.tipo === 'abierto');
  assert.strictEqual(ab.length, 1); assert.strictEqual(ab[0].ip, '200.1.2.3'); assert.ok(/iPhone/.test(ab[0].user_agent));

  assert.ok(/tal como aparece: José Núñez/.test((await firmar(jose.token, 'Pedro Gómez')).body.error));
  assert.ok(/aceptar el texto/.test((await firmar(jose.token, 'jose nunez', { acepta: false })).body.error));
  assert.ok(/Dibuje su firma/.test((await firmar(jose.token, 'jose nunez', { firma_png: '' })).body.error));
  assert.ok(/no es válida/.test((await firmar(jose.token, 'jose nunez', { firma_png: 'data:image/png;base64,' + Buffer.alloc(400).toString('base64') })).body.error));
  assert.strictEqual(B.DB.firma_simple_firmantes.filter((f) => f.estado !== 'pendiente').length, 0, 'nada se registró');
});

test('firmar todos: evento con IP, aparato, huellas y texto; documento completo; PDF firmado guardado y descargable', async () => {
  B.reiniciar();
  const { documento, firmantes } = await crearDoc();
  const [jose, ana] = firmantes;
  let r = await firmar(jose.token, 'jose  NUÑEZ');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.completo, false);
  const ev = B.DB.firma_simple_eventos.find((e) => e.tipo === 'firmado');
  assert.strictEqual(ev.ip, '200.1.2.3'); assert.ok(/iPhone/.test(ev.user_agent));
  assert.strictEqual(ev.documento_sha256, documento.archivo_sha256);
  assert.strictEqual(ev.firma_sha256, sha(B.STORAGE.get(ev.firma_path)));
  assert.ok(ev.firma_path.startsWith(RFC + '/' + documento.id + '/firmas/'));
  assert.strictEqual(ev.nombre_escrito, 'jose NUÑEZ');
  assert.strictEqual(ev.texto_conformidad, FS.textoConformidad('Contrato José', 'José Núñez'));
  assert.ok(/ya firmó/.test((await firmar(jose.token, 'José Núñez')).body.error), 'no se firma dos veces');
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'descargar', rfc: RFC, id: documento.id, cual: 'firmado' })).status, 409, 'todavía no firman todos');

  r = await firmar(ana.token, 'Ana López', {});
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.completo, true);
  assert.ok(r.body.firmado_url, 'el último firmante puede descargar el firmado');
  const d = B.DB.firma_simple_documentos[0];
  assert.strictEqual(d.estado, 'completo'); assert.ok(d.cerrado_en);
  assert.ok(d.final_path && d.final_sha256 === sha(B.STORAGE.get(d.final_path)));
  const final = await PDFDocument.load(B.STORAGE.get(d.final_path));
  assert.ok(final.getPageCount() >= 3);
  assert.deepStrictEqual(B.DB.firma_simple_eventos.map((e) => e.tipo).filter((t) => t !== 'abierto'), ['creado', 'firmado', 'firmado', 'completado']);
  const dl = await B.llamarPrivado(CLIENTE, { accion: 'descargar', rfc: RFC, id: documento.id, cual: 'firmado' });
  assert.strictEqual(dl.status, 200); assert.ok(dl.body.url.includes(encodeURIComponent('Contrato-Jose-firmado.pdf')));
  const rutaFinal = d.final_path;
  await B.llamarPrivado(CLIENTE, { accion: 'descargar', rfc: RFC, id: documento.id, cual: 'firmado' });
  assert.strictEqual(B.DB.firma_simple_documentos[0].final_path, rutaFinal, 'el PDF firmado no se regenera');
  const g = await B.llamarPublico('GET', { t: jose.token });
  assert.strictEqual(g.body.firmante.estado, 'firmado'); assert.ok(g.body.firmado_url);
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'cancelar', rfc: RFC, id: documento.id, motivo: 'ya no aplica' })).status, 409, 'un documento firmado no se cancela');
});

test('rechazo: queda con motivo, el documento se detiene y nadie más firma', async () => {
  B.reiniciar();
  const { firmantes } = await crearDoc();
  const [jose, ana] = firmantes;
  assert.ok(/por qué no firma/.test((await B.llamarPublico('POST', { t: jose.token, body: { accion: 'rechazar', motivo: 'no' } })).body.error));
  const r = await B.llamarPublico('POST', { t: jose.token, body: { accion: 'rechazar', motivo: 'El salario no es el acordado' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(B.DB.firma_simple_documentos[0].estado, 'rechazado');
  assert.strictEqual(B.DB.firma_simple_documentos[0].motivo_cierre, 'El salario no es el acordado');
  assert.strictEqual((await firmar(ana.token, 'Ana López')).status, 409);
  const det = await B.llamarPrivado(CLIENTE, { accion: 'detalle', rfc: RFC, id: B.DB.firma_simple_documentos[0].id });
  assert.ok(det.body.eventos.some((e) => e.tipo === 'rechazado' && e.motivo === 'El salario no es el acordado'));
  assert.ok(!('archivo_path' in det.body.documento) && !('final_path' in det.body.documento));
});

test('cancelar y liga nueva: la liga anterior deja de servir; liga vencida 410', async () => {
  B.reiniciar();
  const { documento, firmantes } = await crearDoc();
  const [jose, ana] = firmantes;
  const n = await B.llamarPrivado(CLIENTE, { accion: 'nueva_liga', rfc: RFC, id: documento.id, firmante_id: jose.id });
  assert.strictEqual(n.status, 200);
  assert.notStrictEqual(n.body.firmante.token, jose.token);
  assert.strictEqual((await B.llamarPublico('GET', { t: jose.token })).status, 404, 'la anterior ya no abre');
  assert.strictEqual((await B.llamarPublico('GET', { t: n.body.firmante.token })).status, 200);
  assert.ok(B.DB.firma_simple_eventos.some((e) => e.tipo === 'liga_generada' && e.hecho_por === CLIENTE.id));

  B.DB.firma_simple_firmantes.find((f) => f.id === ana.id).token_expira = '2020-01-01T00:00:00Z';
  assert.strictEqual((await B.llamarPublico('GET', { t: ana.token })).body.vencida, true);
  assert.strictEqual((await firmar(ana.token, 'Ana López')).status, 410);

  assert.ok(/motivo/.test((await B.llamarPrivado(CLIENTE, { accion: 'cancelar', rfc: RFC, id: documento.id, motivo: '' })).body.error));
  const c = await B.llamarPrivado(CLIENTE, { accion: 'cancelar', rfc: RFC, id: documento.id, motivo: 'Se cambió el salario' });
  assert.strictEqual(c.status, 200); assert.strictEqual(c.body.documento.estado, 'cancelado');
  assert.strictEqual((await firmar(n.body.firmante.token, 'José Núñez')).status, 409);
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'nueva_liga', rfc: RFC, id: documento.id, firmante_id: jose.id })).status, 409);
});

test('si el original guardado cambió, no se firma', async () => {
  B.reiniciar();
  const { documento, firmantes } = await crearDoc();
  B.STORAGE.set(B.DB.firma_simple_documentos.find((x) => x.id === documento.id).archivo_path, await pdfDePrueba(3));
  const r = await firmar(firmantes[0].token, 'José Núñez');
  assert.strictEqual(r.status, 409); assert.ok(/no coincide/.test(r.body.error));
  assert.strictEqual(B.DB.firma_simple_eventos.filter((e) => e.tipo === 'firmado').length, 0);
});

test('sin la migración: la lista avisa y la liga responde que no está disponible', async () => {
  B.reiniciar();
  B.estado.sinTabla = true;
  const l = await B.llamarPrivado(CLIENTE, { accion: 'listar', rfc: RFC });
  assert.strictEqual(l.status, 200); assert.strictEqual(l.body.falta_migracion, true);
  assert.strictEqual((await B.llamarPublico('GET', { t: 'a'.repeat(43) })).status, 503);
});

// ── 3b. Nivel «identidad»: identificación y selfie ──────────────────────
// Las funciones solo revisan la firma JPEG/PNG y el tamaño (no decodifican),
// así que basta con bytes que empiecen como JPEG.
const fotoJpeg = (semilla, kb = 8) => 'data:image/jpeg;base64,' +
  Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), crypto.createHash('sha512').update(semilla).digest(), crypto.randomBytes(kb * 1024)]).toString('base64');
const huellaDe = (dataUrl) => sha(Buffer.from(dataUrl.split(',')[1], 'base64'));

async function crearDocIdentidad() {
  const pdf = await pdfDePrueba(1);
  const r = await B.llamarPrivado(CLIENTE, {
    accion: 'crear', rfc: RFC, titulo: 'Contrato con INE', nivel: 'identidad', pdf_base64: pdf.toString('base64'),
    firmantes: [{ nombre: 'José Núñez', rol: 'Trabajador' }, { nombre: 'Ana López', rol: 'Representante legal' }],
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

test('identidad: texto propio, no se firma sin identificación y selfie, y las fotos quedan con su huella', async () => {
  B.reiniciar();
  assert.ok(/Nivel de firma no válido/.test((await B.llamarPrivado(CLIENTE, { accion: 'crear', rfc: RFC, titulo: 'X', nivel: 'otro', firmantes: [{ nombre: 'Ana López' }], pdf_base64: (await pdfDePrueba(1)).toString('base64') })).body.error));
  const { documento, firmantes } = await crearDocIdentidad();
  assert.strictEqual(documento.nivel, 'identidad');
  const [jose, ana] = firmantes;

  const g = await B.llamarPublico('GET', { t: jose.token });
  assert.strictEqual(g.body.documento.nivel, 'identidad');
  assert.strictEqual(g.body.texto_version, FS.TEXTO_VERSION_IDENTIDAD);
  assert.ok(/identificación oficial que fotografío es mía/.test(g.body.texto) && /selfie es mía/.test(g.body.texto));

  // Sin fotos, con fotos que no son imagen, vacías o sin selfie: no se firma y no se sube nada
  const frente = fotoJpeg('frente'), selfie = fotoJpeg('selfie'), reverso = fotoJpeg('reverso');
  let r = await firmar(jose.token, 'José Núñez');
  assert.strictEqual(r.status, 400); assert.ok(/identificación \(frente\)/.test(r.body.error), r.body.error);
  r = await firmar(jose.token, 'José Núñez', { evidencias: { identificacion_frente: frente } });
  assert.strictEqual(r.status, 400); assert.ok(/selfie/.test(r.body.error));
  r = await firmar(jose.token, 'José Núñez', { evidencias: { identificacion_frente: 'data:image/jpeg;base64,' + Buffer.from('<html>' + 'x'.repeat(9000)).toString('base64'), selfie } });
  assert.strictEqual(r.status, 400); assert.ok(/no es válida/.test(r.body.error));
  r = await firmar(jose.token, 'José Núñez', { evidencias: { identificacion_frente: 'data:image/jpeg;base64,' + Buffer.from('ffd8ff00', 'hex').toString('base64'), selfie } });
  assert.strictEqual(r.status, 400); assert.ok(/vacía/.test(r.body.error));
  r = await firmar(jose.token, 'José Núñez', { evidencias: { identificacion_frente: fotoJpeg('grande', 1600), selfie } });
  assert.strictEqual(r.status, 400); assert.ok(/demasiado grande/.test(r.body.error));
  assert.strictEqual([...B.STORAGE.keys()].filter((k) => k.includes('/identidad/')).length, 0, 'nada subido mientras no pase la validación');
  assert.strictEqual(B.DB.firma_simple_firmantes.find((x) => x.id === jose.id).estado, 'pendiente');

  // Correcta: frente + selfie de cámara (sin reverso)
  r = await firmar(jose.token, 'José Núñez', { evidencias: { identificacion_frente: frente, selfie, selfie_origen: 'camara' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const evJose = B.DB.firma_simple_evidencias.filter((e) => e.firmante_id === jose.id);
  assert.deepStrictEqual(evJose.map((e) => e.tipo).sort(), ['identificacion_frente', 'selfie']);
  assert.strictEqual(evJose.find((e) => e.tipo === 'selfie').origen, 'camara');
  assert.strictEqual(evJose.find((e) => e.tipo === 'identificacion_frente').origen, 'archivo');
  for (const e of evJose) {
    assert.ok(e.path.startsWith(RFC + '/' + documento.id + '/identidad/' + jose.id + '-'), e.path);
    assert.strictEqual(sha(B.STORAGE.get(e.path)), e.sha256);
    assert.strictEqual(e.mime, 'image/jpeg');
    assert.ok(e.ts);
  }
  assert.strictEqual(evJose.find((e) => e.tipo === 'selfie').sha256, huellaDe(selfie));
  const evento = B.DB.firma_simple_eventos.find((e) => e.tipo === 'firmado' && e.firmante_id === jose.id);
  assert.strictEqual(evento.texto_version, FS.TEXTO_VERSION_IDENTIDAD);
  assert.ok(/selfie/.test(evento.texto_conformidad));

  // Ana: con reverso; un selfie_origen inventado queda como «archivo»
  r = await firmar(ana.token, 'Ana López', { evidencias: { identificacion_frente: fotoJpeg('f2'), identificacion_reverso: reverso, selfie: fotoJpeg('s2'), selfie_origen: 'inventado' } });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.completo, true);
  const evAna = B.DB.firma_simple_evidencias.filter((e) => e.firmante_id === ana.id);
  assert.strictEqual(evAna.length, 3);
  assert.strictEqual(evAna.find((e) => e.tipo === 'selfie').origen, 'archivo');

  // PDF final: nivel y huellas de cada foto, pero ninguna foto adentro
  const fila = B.DB.firma_simple_documentos.find((x) => x.id === documento.id);
  const final = B.STORAGE.get(fila.final_path);
  const texto = textoPdf(final);
  assert.ok(contiene(texto, 'Firma con identificación oficial y selfie'), 'nivel en la constancia');
  for (const e of evJose.concat(evAna)) assert.ok(texto.replace(/\s/g, '').includes(e.sha256), 'huella de ' + e.tipo);
  assert.ok(contiene(texto, 'cámara en vivo'));
  assert.ok(contiene(texto, 'reconocimiento facial'), 'aviso: sin reconocimiento facial');
  assert.ok(!final.includes(Buffer.from('/DCTDecode')), 'las fotos (JPEG) no van en el PDF');
  for (const e of evJose.concat(evAna)) assert.ok(!final.includes(B.STORAGE.get(e.path).subarray(100, 400)), 'bytes de la foto fuera del PDF');
});

test('identidad: el detalle no da ligas ni rutas; ver_identidad sí, por 5 minutos y deja rastro; otro RFC no las ve', async () => {
  B.reiniciar();
  const { documento, firmantes } = await crearDocIdentidad();
  const [jose] = firmantes;
  await firmar(jose.token, 'José Núñez', { evidencias: { identificacion_frente: fotoJpeg('a'), selfie: fotoJpeg('b'), selfie_origen: 'camara' } });

  const det = await B.llamarPrivado(CLIENTE, { accion: 'detalle', rfc: RFC, id: documento.id });
  assert.strictEqual(det.status, 200);
  assert.strictEqual(det.body.documento.nivel, 'identidad');
  assert.strictEqual(det.body.evidencias.length, 2);
  assert.ok(!JSON.stringify(det.body).includes('/identidad/'), 'sin rutas de las fotos en el detalle');
  assert.ok(!JSON.stringify(det.body).includes('storage/v1'), 'sin ligas en el detalle');
  const lista = await B.llamarPrivado(CLIENTE, { accion: 'listar', rfc: RFC });
  assert.strictEqual(lista.body.documentos[0].nivel, 'identidad');

  assert.strictEqual((await B.llamarPrivado(OTRO, { accion: 'ver_identidad', rfc: RFC, id: documento.id, firmante_id: jose.id })).status, 403);
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'ver_identidad', rfc: RFC, id: documento.id, firmante_id: 'x' })).status, 400);
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'ver_identidad', rfc: RFC, id: documento.id, firmante_id: firmantes[1].id })).status, 404);
  const v = await B.llamarPrivado(CLIENTE, { accion: 'ver_identidad', rfc: RFC, id: documento.id, firmante_id: jose.id });
  assert.strictEqual(v.status, 200);
  assert.deepStrictEqual(v.body.fotos.map((f) => f.tipo).sort(), ['identificacion_frente', 'selfie']);
  for (const f of v.body.fotos) { assert.ok(/exp=300/.test(f.url)); assert.ok(!('path' in f)); }
  const consulta = B.DB.firma_simple_eventos.filter((e) => e.tipo === 'identidad_consultada');
  assert.strictEqual(consulta.length, 1);
  assert.strictEqual(consulta[0].hecho_por, CLIENTE.id); assert.strictEqual(consulta[0].firmante_id, jose.id);
  assert.ok(FS.EVENTOS.identidad_consultada);
});

test('simple: no manda p_evidencias (funciona con la base anterior) y ver_identidad no aplica', async () => {
  B.reiniciar();
  B.estado.sinIdentidad = true;
  const { documento, firmantes } = await crearDoc();
  assert.ok(!('nivel' in B.DB.firma_simple_documentos[0]), 'sin la migración nueva no se manda «nivel»');
  const g = await B.llamarPublico('GET', { t: firmantes[0].token });
  assert.strictEqual(g.body.documento.nivel, 'simple');
  assert.strictEqual(g.body.texto_version, FS.TEXTO_VERSION);
  // Fotos mandadas a un documento simple: se ignoran
  const r = await firmar(firmantes[0].token, 'José Núñez', { evidencias: { identificacion_frente: fotoJpeg('x'), selfie: fotoJpeg('y') } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(B.estado.llamadasRpc, [11], 'la RPC recibe los 11 parámetros de siempre');
  assert.strictEqual([...B.STORAGE.keys()].filter((k) => k.includes('/identidad/')).length, 0);
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'ver_identidad', rfc: RFC, id: documento.id, firmante_id: firmantes[0].id })).status, 400);
  const det = await B.llamarPrivado(CLIENTE, { accion: 'detalle', rfc: RFC, id: documento.id });
  assert.strictEqual(det.status, 200); assert.deepStrictEqual(det.body.evidencias, []);
  // Con identidad y sin la migración: aviso claro
  const c = await B.llamarPrivado(CLIENTE, { accion: 'crear', rfc: RFC, titulo: 'X', nivel: 'identidad', firmantes: [{ nombre: 'Ana López' }], pdf_base64: (await pdfDePrueba(1)).toString('base64') });
  assert.strictEqual(c.status, 503); assert.ok(/20261222000000_firma_simple_identidad/.test(c.body.error));
});

test('migración identidad: solo-agregar, RPC única con p_evidencias, nivel fijo y JPEG en el bucket', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261222000000_firma_simple_identidad.sql'), 'utf8');
  assert.ok(/ALTER TABLE public\.firma_simple_evidencias ENABLE ROW LEVEL SECURITY/.test(sql));
  assert.ok(!/CREATE POLICY/i.test(sql));
  assert.ok(/REVOKE ALL ON public\.firma_simple_evidencias FROM anon/.test(sql) && /REVOKE ALL ON public\.firma_simple_evidencias FROM authenticated/.test(sql));
  assert.ok(/GRANT SELECT, INSERT ON public\.firma_simple_evidencias TO service_role/.test(sql), 'sin UPDATE/DELETE');
  assert.ok(/BEFORE UPDATE OR DELETE ON public\.firma_simple_evidencias/.test(sql) && /BEFORE TRUNCATE ON public\.firma_simple_evidencias/.test(sql));
  assert.ok(/BEFORE INSERT ON public\.firma_simple_evidencias\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_firma_simple_evento_sello/.test(sql), 'hora de servidor');
  assert.ok(/DROP FUNCTION IF EXISTS public\.firma_simple_registrar\(uuid, text, text, text, text, text, text, text, text, text, text\);/.test(sql), 'sin dos sobrecargas');
  assert.ok(/p_evidencias jsonb DEFAULT NULL/.test(sql));
  assert.ok(/OR NEW\.nivel IS DISTINCT FROM OLD\.nivel/.test(sql), 'el nivel no cambia');
  assert.ok(/'identificacion_frente' = ANY \(v_tipos\) AND 'selfie' = ANY \(v_tipos\)/.test(sql));
  assert.ok(/NOT LIKE v_rfc \|\| '\/' \|\| v_doc::text \|\| '\/identidad\/%'/.test(sql), 'las fotos en la carpeta del documento');
  assert.ok(/'identidad_consultada'/.test(sql));
  assert.ok(/ARRAY\['application\/pdf', 'image\/png', 'image\/jpeg'\]/.test(sql));
  assert.ok(/Espera: true \| 0 \| 10 \| 1 \| 2 \| 1 \| true \| false/.test(sql), 'consulta de verificación');
  assert.ok(/ADD COLUMN IF NOT EXISTS trabajador_id uuid/.test(sql) && /ADD COLUMN IF NOT EXISTS expediente_path text/.test(sql));
  assert.ok(!/trabajador_id uuid\s+REFERENCES/.test(sql), 'sin FK a trabajadores');
  assert.ok(/El trabajador y la copia en su expediente no se cambian/.test(sql), 'se fijan una sola vez');
});

// ── 3c. Copia al expediente del trabajador ──────────────────────────────
const firmarTodos = async (firmantes) => { let r; for (const f of firmantes) r = await firmar(f.token, f.nombre); return r; };
const crearCon = async (firmantes, titulo = 'Recibo de aguinaldo') => {
  const r = await B.llamarPrivado(CLIENTE, { accion: 'crear', rfc: RFC, titulo, pdf_base64: (await pdfDePrueba(1)).toString('base64'), firmantes });
  return r;
};

test('expediente: al firmar todos, el PDF firmado queda en el expediente de cada trabajador (no del representante) y no se duplica', async () => {
  B.reiniciar();
  B.DB.trabajadores.push(
    { id: 't-jose', nombre: 'JOSE NUÑEZ', cliente_rfc: RFC },
    { id: 't-ajeno', nombre: 'José Núñez', cliente_rfc: 'BBB010101BBB' }, // mismo nombre, otra empresa
  );
  const { documento, firmantes } = await crearDoc(); // José (escrito a mano) y Ana López (representante)
  const r = await firmarTodos(firmantes);
  assert.strictEqual(r.body.completo, true);
  const doc = B.DB.firma_simple_documentos.find((d) => d.id === documento.id);
  const ruta = RFC + '/t-jose/firma-' + documento.id + '.pdf';
  assert.ok(B.EXPEDIENTES.has(ruta), 'copia en el bucket expedientes, en la carpeta del trabajador');
  assert.ok(B.EXPEDIENTES.get(ruta).equals(B.STORAGE.get(doc.final_path)), 'es el PDF firmado con la constancia');
  assert.strictEqual(B.EXPEDIENTES.size, 1, 'solo José: el de la otra empresa y la representante no');
  assert.strictEqual(B.DB.documentos_identidad.length, 1);
  const reg = B.DB.documentos_identidad[0];
  assert.deepStrictEqual({ t: reg.trabajador_id, r: reg.cliente_rfc, tipo: reg.tipo, p: reg.storage_path, n: reg.nombre_archivo },
    { t: 't-jose', r: RFC, tipo: 'documento_firmado', p: ruta, n: 'Contrato-Jose-firmado.pdf' });
  const fJose = B.DB.firma_simple_firmantes.find((f) => f.id === firmantes[0].id);
  assert.strictEqual(fJose.trabajador_id, 't-jose'); assert.strictEqual(fJose.expediente_path, ruta);

  const det = await B.llamarPrivado(CLIENTE, { accion: 'detalle', rfc: RFC, id: documento.id });
  assert.deepStrictEqual(det.body.expediente, { guardados: [], ya_estaban: ['José Núñez'], sin_trabajador: ['Ana López'], errores: [] });
  assert.strictEqual(det.body.firmantes[0].en_expediente, true); assert.strictEqual(det.body.firmantes[1].en_expediente, false);
  assert.ok(!JSON.stringify(det.body).includes('token_sha256') && !JSON.stringify(det.body).includes('expediente_path'));
  const a = await B.llamarPrivado(CLIENTE, { accion: 'archivar_expediente', rfc: RFC, id: documento.id });
  assert.strictEqual(a.status, 200); assert.deepStrictEqual(a.body.expediente.ya_estaban, ['José Núñez']);
  assert.strictEqual(B.DB.documentos_identidad.length, 1, 'no se duplica');
  const l = await B.llamarPrivado(CLIENTE, { accion: 'listar', rfc: RFC });
  assert.strictEqual(l.body.documentos[0].firmantes[0].en_expediente, true);
  assert.ok(!JSON.stringify(l.body).includes('token_sha256'));
  assert.strictEqual((await B.llamarPrivado(OTRO, { accion: 'archivar_expediente', rfc: RFC, id: documento.id })).status, 403);
});

test('expediente: trabajador de la plantilla gana; homónimos no se adivinan; otro RFC 403; si falla, la firma queda y el botón lo recupera', async () => {
  B.reiniciar();
  B.DB.trabajadores.push(
    { id: 't-l1', nombre: 'Luis Gómez', cliente_rfc: RFC },
    { id: 't-l2', nombre: 'Luis Gomez', cliente_rfc: RFC },
    { id: 't-rosa', nombre: 'Rosa Díaz', cliente_rfc: RFC },
    { id: 't-fuera', nombre: 'Pedro Ruiz', cliente_rfc: 'BBB010101BBB' },
  );
  // De la plantilla: va a ese trabajador aunque haya otro con el mismo nombre
  let c = await crearCon([{ nombre: 'Luis Gómez', trabajador_id: 't-l2' }]);
  assert.strictEqual(c.status, 200, JSON.stringify(c.body));
  assert.strictEqual(B.DB.firma_simple_firmantes[0].trabajador_id, 't-l2');
  await firmarTodos(c.body.firmantes);
  assert.ok(B.EXPEDIENTES.has(RFC + '/t-l2/firma-' + c.body.documento.id + '.pdf'));
  // Escrito a mano con dos homónimos: no se adivina
  c = await crearCon([{ nombre: 'Luis Gómez' }], 'Otro');
  await firmarTodos(c.body.firmantes);
  const det = await B.llamarPrivado(CLIENTE, { accion: 'detalle', rfc: RFC, id: c.body.documento.id });
  assert.deepStrictEqual(det.body.expediente.sin_trabajador, ['Luis Gómez']);
  assert.strictEqual(B.EXPEDIENTES.size, 1);
  // Trabajador de otra empresa o id inventado
  assert.strictEqual((await crearCon([{ nombre: 'Pedro Ruiz', trabajador_id: 't-fuera' }])).status, 403);
  assert.strictEqual((await crearCon([{ nombre: 'Pedro Ruiz', trabajador_id: '../x' }])).status, 400);
  // Si falla el guardado, la firma igual queda; el botón lo recupera
  c = await crearCon([{ nombre: 'Rosa Díaz' }], 'Recibo Rosa');
  B.estado.fallaExpediente = true;
  const r = await firmarTodos(c.body.firmantes);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.completo, true);
  assert.ok(!B.EXPEDIENTES.has(RFC + '/t-rosa/firma-' + c.body.documento.id + '.pdf'));
  B.estado.fallaExpediente = false;
  const a = await B.llamarPrivado(CLIENTE, { accion: 'archivar_expediente', rfc: RFC, id: c.body.documento.id });
  assert.deepStrictEqual(a.body.expediente.guardados, ['Rosa Díaz']);
  assert.ok(B.EXPEDIENTES.has(RFC + '/t-rosa/firma-' + c.body.documento.id + '.pdf'));
  // Pendiente: todavía no
  c = await crearCon([{ nombre: 'Rosa Díaz' }, { nombre: 'Ana López' }], 'Pendiente');
  assert.strictEqual((await B.llamarPrivado(CLIENTE, { accion: 'archivar_expediente', rfc: RFC, id: c.body.documento.id })).status, 409);
});

test('expediente: sin la migración 20261222 se guarda igual (por nombre) y crear con trabajador de la plantilla no falla', async () => {
  B.reiniciar();
  B.estado.sinIdentidad = true;
  B.DB.trabajadores.push({ id: 't-andrea', nombre: 'Andrea Yasari Chavez Sotelo', cliente_rfc: RFC });
  const c = await crearCon([{ nombre: 'Andrea Yasari Chávez Sotelo', trabajador_id: 't-andrea' }]);
  assert.strictEqual(c.status, 200, JSON.stringify(c.body));
  assert.ok(!('trabajador_id' in B.DB.firma_simple_firmantes[0]));
  const r = await firmarTodos(c.body.firmantes);
  assert.strictEqual(r.body.completo, true);
  assert.ok(B.EXPEDIENTES.has(RFC + '/t-andrea/firma-' + c.body.documento.id + '.pdf'));
  assert.strictEqual(B.DB.documentos_identidad.length, 1);
  await B.llamarPrivado(CLIENTE, { accion: 'archivar_expediente', rfc: RFC, id: c.body.documento.id });
  assert.strictEqual(B.DB.documentos_identidad.length, 1, 'sin la columna tampoco se duplica (se revisa la ruta)');
});

// ── 4. Migración y configuración ────────────────────────────────────────
test('migración: RLS sin políticas, REVOKE, eventos solo-agregar con hora de servidor, RPC solo service_role', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261221000000_firma_simple.sql'), 'utf8');
  for (const t of ['firma_simple_documentos', 'firma_simple_firmantes', 'firma_simple_eventos']) {
    assert.ok(sql.includes(`ALTER TABLE public.${t}`) && new RegExp(`${t}[\\s\\S]*ENABLE ROW LEVEL SECURITY`).test(sql), 'RLS en ' + t);
  }
  assert.ok(!/CREATE POLICY/i.test(sql), 'sin políticas');
  assert.ok(/REVOKE ALL ON public\.firma_simple_documentos, public\.firma_simple_firmantes, public\.firma_simple_eventos FROM anon/.test(sql));
  assert.ok(/REVOKE ALL ON public\.firma_simple_documentos, public\.firma_simple_firmantes, public\.firma_simple_eventos FROM authenticated/.test(sql));
  assert.ok(/GRANT SELECT, INSERT ON public\.firma_simple_eventos TO service_role/.test(sql), 'eventos sin UPDATE/DELETE');
  assert.ok(/BEFORE UPDATE OR DELETE ON public\.firma_simple_eventos/.test(sql) && /BEFORE TRUNCATE ON public\.firma_simple_eventos/.test(sql));
  assert.ok(/NEW\.ts := now\(\)/.test(sql), 'hora de servidor');
  assert.ok(/FOR UPDATE/.test(sql) && /SECURITY DEFINER SET search_path = public/.test(sql));
  assert.ok(/REVOKE ALL ON FUNCTION public\.firma_simple_registrar\([^)]*\) FROM PUBLIC/.test(sql));
  assert.ok(/'firma-simple', 'firma-simple', false/.test(sql), 'bucket privado');
  assert.ok(/Espera: true \| true \| true \| 0 \| 7 \| 1 \| false/.test(sql), 'consulta de verificación');
});

test('netlify.toml, catálogo de módulos y portal conectados', () => {
  const toml = fs.readFileSync(path.join(__dirname, '../netlify.toml'), 'utf8');
  assert.ok(/from = "\/api\/firma-simple"\s+to = "\/\.netlify\/functions\/firma-simple"/.test(toml));
  assert.ok(/from = "\/api\/firma-simple-publico"\s+to = "\/\.netlify\/functions\/firma-simple-publico"/.test(toml));
  assert.ok(/included_files = \[[^\]]*"assets\/js\/firma-simple\.js"/.test(toml));
  const { MODULOS } = require('../netlify/functions/_modulos');
  assert.ok(MODULOS.some((m) => m.clave === 'firma_simple' && m.default === true));
  const html = fs.readFileSync(path.join(__dirname, '../portal-cliente.html'), 'utf8');
  assert.ok(/<div class="nav-item" data-modulo="firma_simple"[^>]*onclick="goPanel\('firma_simple'\)"/.test(html), 'entrada del menú');
  assert.ok(html.includes('id="panel-firma_simple"'));
  const firmar = fs.readFileSync(path.join(__dirname, '../firmar.html'), 'utf8');
  assert.ok(firmar.includes('<meta name="referrer" content="no-referrer">'), 'el token no sale en el Referer');
  assert.ok(firmar.includes('noindex, nofollow'));
  const pkg = require('../package.json');
  assert.ok(pkg.dependencies['pdf-lib'], 'pdf-lib en dependencias de las funciones');
});

(async () => {
  for (const [n, fn] of pruebas) {
    try { await fn(); pasaron++; console.log('  ✓', n); }
    catch (e) { fallaron++; console.log('  ✗', n, '\n     ', String(e.stack || e.message).split('\n').slice(0, 6).join('\n      ')); }
  }
  console.log(`\n${pasaron} pasaron, ${fallaron} fallaron`);
  process.exit(fallaron ? 1 : 0);
})();
