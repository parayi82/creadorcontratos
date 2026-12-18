// tests/carga-masiva.test.js
//
// Reglas de la carga masiva al expediente (assets/js/carga-masiva-expediente.js)
// y las dos funciones por donde sube: subir-archivo-expediente (la ruta debe
// quedar en la carpeta del cliente) y guardar-documento-expediente (el
// trabajador debe ser del cliente y el archivo estar en su carpeta).
//   node tests/carga-masiva.test.js

'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../assets/js/carga-masiva-expediente.js');
const back = require('./_expediente-backend');

const RAIZ = path.join(__dirname, '..');
let fallos = 0, pasaron = 0;
async function test(nombre, fn) {
  try { await fn(); pasaron++; console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n     ', String(e.message).split('\n')[0]); }
}
function igual(a, b, msg) {
  const ja = JSON.stringify(a), jb = JSON.stringify(b);
  if (ja !== jb) throw new Error((msg ? msg + ': ' : '') + ja + ' ≠ ' + jb);
}
function ok(c, msg) { if (!c) throw new Error(msg); }

const TIPOS = [
  { tipo: 'identificacion', label: 'Identificación oficial (INE/Pasaporte)' },
  { tipo: 'curp', label: 'CURP' }, { tipo: 'nss', label: 'Comprobante de NSS / alta IMSS' },
  { tipo: 'rfc', label: 'Constancia de situación fiscal (RFC)' },
  { tipo: 'comprobante_domicilio', label: 'Comprobante de domicilio' },
  { tipo: 'acta_nacimiento', label: 'Acta de nacimiento' },
];
const CURP = 'MENL700722HDFNPS07';

(async () => {
  console.log('\ncarga masiva: reglas');

  await test('clasifica cada documento por su frase', async () => {
    const casos = {
      'Estados Unidos Mexicanos ACTA DE NACIMIENTO': 'acta_nacimiento',
      'CONSTANCIA DE LA CLAVE ÚNICA DE REGISTRO DE POBLACIÓN': 'curp',
      'INSTITUTO NACIONAL ELECTORAL credencial para votar': 'identificacion',
      'Pasaporte Estados Unidos Mexicanos': 'identificacion',
      ['Constancia de situación fiscal · CURP: ' + CURP]: 'rfc',
      'Documento de Acreditación de Derechohabientes IMSS': 'nss',
      'CFE Comisión Federal de Electricidad TOTAL A PAGAR': 'comprobante_domicilio',
      'Teléfonos de México recibo': 'comprobante_domicilio',
      'Constancia de expedición de LICENCIA FEDERAL digital de conductor · CURP': 'licencia_federal',
      'Constancia de APTITUD PSICOFÍSICA': 'aptitud',
      'Licencia de conducir tipo A': 'licencia',
      'A quien corresponda: la más amplia recomendación': 'recomendacion',
      'Solicitud de empleo': 'solicitud',
      'Constancia de no antecedentes penales': 'antecedentes',
    };
    for (const [t, id] of Object.entries(casos)) {
      const c = C.clasificar(t);
      ok(c && c.regla.id === id, t + ' → ' + (c && c.regla.id));
    }
    ok(C.clasificar('hola mundo') === null, 'sin coincidencia');
    igual(C.clasificar('A QUIEN CORRESPONDA').confianza, 'baja');
    igual(C.clasificar('ACTA DE NACIMIENTO').confianza, 'alta');
  });

  await test('casilla propia existente o categoría nueva', async () => {
    const r = (id) => C.REGLAS.find(x => x.id === id);
    igual(C.valorDeRegla(r('curp'), TIPOS), 'curp');
    igual(C.valorDeRegla(r('licencia_federal'), TIPOS), 'nueva:Licencia federal de conductor');
    const propios = TIPOS.concat([{ tipo: 'custom_a', label: 'Licencia de conducir', personalizado: true },
      { tipo: 'custom_b', label: 'Licencia federal (SCT)', personalizado: true }]);
    igual(C.valorDeRegla(r('licencia_federal'), propios), 'custom_b', 'la federal no cae en «de conducir»');
    igual(C.valorDeRegla(r('licencia'), propios), 'custom_a', 'la de conducir no cae en la federal');
    igual(C.valorDeRegla(r('recomendacion'), propios.concat([{ tipo: 'custom_c', label: 'Cartas de recomendación', personalizado: true }])), 'custom_c');
    igual(C.valorDeRegla(r('rfc'), [{ tipo: 'curp', label: 'CURP' }]), null, 'sin esa casilla');
  });

  await test('extrae CURP/RFC y corrige los errores típicos del OCR', async () => {
    igual(C.extraerClaves('CURP ' + CURP).map(c => c.clave), [CURP]);
    igual(C.extraerClaves('CURP MENL7OO722HDFNPS07').map(c => c.clave), [CURP], 'O→0 en la fecha');
    igual(C.extraerClaves('RFC MENL700722 EV0').map(c => c.tipo), ['rfc', 'rfc'], 'partida en dos: 10 y 13');
    igual(C.extraerClaves('RMU 15300 XAXX 010101 015 CFE'), [], 'RFC genérico del recibo');
    igual(C.extraerClaves('OOOO 000656'), [], 'fecha imposible');
    igual(C.extraerClaves('TAT1404022MI').length, 0, 'RFC de persona moral (3 letras)');
  });

  await test('identidad: coincide, distinta o sin dato', async () => {
    const t = { nombre: 'Luis Doroteo Mendoza Nápoles', curp: CURP };
    igual(C.verificarIdentidad('ACTA ' + CURP + ' padre MEPP400101HDFNRB05', t).estado, 'coincide', 'acta con CURP de los padres');
    igual(C.verificarIdentidad('RFC MENL700722EV0', t).estado, 'coincide', 'el RFC comparte los 10 primeros');
    const d = C.verificarIdentidad('CURP PERJ800101HDFRRN09', t);
    igual([d.estado, d.claves], ['distinta', ['PERJ800101HDFRRN09']]);
    igual(C.verificarIdentidad('sin claves', t).estado, 'sin_dato');
    igual(C.verificarIdentidad('CURP PERJ800101HDFRRN09', { nombre: 'X' }).estado, 'sin_dato', 'trabajador sin CURP');
    igual(C.verificarIdentidad('RFC MENL700722EV0', { rfc: 'MENL700722EV0' }).estado, 'coincide', 'solo RFC');
    igual(C.verificarIdentidad('LUIS DOROTEO MENDOZA', t).nombre, '3/4');
  });

  await test('legible: texto normal sí, ruido del OCR no', async () => {
    ok(C.legible(''), 'vacío');
    ok(C.legible('Por medio de la presente hago constar que el Sr. Luis Doroteo Mendoza laboró en esta empresa como operador de tractocamión durante dos años'), 'carta');
    ok(!C.legible('MACOS ALEA OE OA E A A US AN S CELTA TE ET DNBRE 1 A A MPA NOE TA 4 ES E E O CERA AY EA A BES A E AA E E EEE'), 'ruido');
  });

  await test('propone por página: continuación solo en el mismo archivo y si se lee', async () => {
    const p = C.proponer([
      { n: 1, archivo: 'a.pdf', texto: 'INSTITUTO NACIONAL ELECTORAL' },
      { n: 2, archivo: 'a.pdf', texto: '' },
      { n: 3, archivo: 'b.pdf', texto: '' },
      { n: 4, archivo: 'b.pdf', texto: 'ACTA DE NACIMIENTO' },
      { n: 5, archivo: 'b.pdf', texto: 'OE OA E A A US AN S TE ET 1 A A NOE TA 4 ES E E O AY EA A A E AA E E' },
    ], TIPOS);
    igual(p.map(x => x.valor), ['identificacion', 'identificacion', 'pendiente', 'acta_nacimiento', 'pendiente']);
    igual(p.map(x => x.origen), ['texto', 'continua', '', 'texto', 'ilegible']);
  });

  await test('agrupa por casilla, en orden, y separa pendientes y omitidas', async () => {
    const r = C.agrupar([{ n: 3, valor: 'curp' }, { n: 1, valor: 'rfc' }, { n: 2, valor: 'omitir' }, { n: 4, valor: 'curp' }, { n: 5, valor: 'pendiente' }]);
    igual(r.grupos, [{ valor: 'curp', paginas: [3, 4] }, { valor: 'rfc', paginas: [1] }]);
    igual(r.pendientes, [5]);
    igual(C.rangos([1, 2, 3, 5, 7, 8]), '1–3, 5, 7–8');
  });

  await test('nombre del archivo y ruta en la carpeta del trabajador', async () => {
    igual(C.nombreArchivo('🪪 Identificación oficial (INE/Pasaporte)', 'Luis D.'), 'Identificación oficial (INE Pasaporte) - Luis D.pdf');
    igual(C.nombreArchivo('', ''), 'Documento.pdf');
    igual(C.construirRuta('AAA010101AAA-S02', 't1', 'custom_9f/..', 5), 'AAA010101AAA-S02/t1/custom_9f____5.pdf');
    igual(C.etiquetaValor('nueva:Cartas', TIPOS), 'Cartas');
    igual(C.etiquetaValor('curp', TIPOS), 'CURP');
  });

  await test('bibliotecas con versión fija y la CSP las permite sin eval de JavaScript', async () => {
    for (const u of Object.values(C.LIBS)) ok(/@\d+\.\d+\.\d+|\/\d+\.\d+\.\d+\//.test(u), 'sin versión: ' + u);
    const toml = fs.readFileSync(path.join(RAIZ, 'netlify.toml'), 'utf8');
    const csp = toml.match(/Content-Security-Policy = "([^"]+)"/)[1];
    ok(/script-src [^;]*'wasm-unsafe-eval'/.test(csp) && /worker-src 'self' blob:/.test(csp), csp);
    ok(!/'unsafe-eval'/.test(csp), "no debe permitir 'unsafe-eval'");
    for (const u of Object.values(C.LIBS)) ok(csp.includes(new URL(u).origin), 'CSP sin ' + new URL(u).origin);
    const html = fs.readFileSync(path.join(RAIZ, 'asistencias-vacaciones.html'), 'utf8');
    ok(/<script src="assets\/js\/carga-masiva-expediente\.js\?v=\d+"><\/script>/.test(html), 'la página no carga el script');
    ok(/id="btn-carga-masiva"[^>]*onclick="abrirCargaMasivaExpediente\(\)"/.test(html), 'sin botón');
  });

  console.log('\ncarga masiva: funciones de subida');
  const RFC = 'AAA010101AAA';
  function preparar() {
    back.reiniciar();
    back.estado.usuarios.tok = { id: 'u1', user_metadata: { rfc: RFC } };
    back.DB.trabajadores.push({ id: 't1', cliente_rfc: RFC }, { id: 't9', cliente_rfc: 'ZZZ010101ZZZ' }, { id: 's1', cliente_rfc: RFC + '-S02' });
  }
  function multipart(campos, archivo) {
    const b = '----x' + Date.now();
    const partes = Object.entries(campos).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    partes.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), archivo, Buffer.from(`\r\n--${b}--\r\n`));
    return { httpMethod: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'multipart/form-data; boundary=' + b },
      body: Buffer.concat(partes).toString('base64'), isBase64Encoded: true };
  }
  const subir = (ruta, rfc) => back.subir(multipart({ path: ruta, cliente_rfc: rfc || RFC }, Buffer.from('%PDF-1.4 prueba')));
  const guardar = (cuerpo, tok) => back.guardar({ httpMethod: 'POST', headers: { authorization: 'Bearer ' + (tok || 'tok') }, body: JSON.stringify(cuerpo) });

  await test('subir: solo dentro de la carpeta del cliente autorizado', async () => {
    preparar();
    igual((await subir(RFC + '/t1/curp_1.pdf')).statusCode, 200);
    igual(back.SUBIDOS.map(s => s.path), [RFC + '/t1/curp_1.pdf']);
    for (const mala of ['ZZZ010101ZZZ/t9/x.pdf', RFC + '-S02/s1/x.pdf', RFC + '/../ZZZ010101ZZZ/x.pdf', RFC + '//x.pdf', '/' + RFC + '/x.pdf', RFC]) {
      igual((await subir(mala)).statusCode, 400, mala);
    }
    igual((await subir('ZZZ010101ZZZ/t9/x.pdf', 'ZZZ010101ZZZ')).statusCode, 403, 'otro RFC');
    igual(back.SUBIDOS.length, 1, 'no debe subir nada más');
    const sinTok = multipart({ path: RFC + '/t1/a.pdf', cliente_rfc: RFC }, Buffer.from('x')); delete sinTok.headers.authorization;
    igual((await back.subir(sinTok)).statusCode, 401);
  });

  await test('guardar en documentos_identidad: acepta nombre_archivo y exige trabajador y carpeta propios', async () => {
    preparar();
    const base = { tabla: 'documentos_identidad', cliente_rfc: RFC, tipo: 'curp', nombre_archivo: 'CURP - Luis.pdf', trabajador_id: 't1', storage_path: RFC + '/t1/curp_1.pdf' };
    const r = await guardar(base);
    igual(r.statusCode, 200, r.body);
    igual(back.DB.documentos_identidad.map(d => [d.trabajador_id, d.nombre_archivo, d.storage_path]), [['t1', 'CURP - Luis.pdf', RFC + '/t1/curp_1.pdf']]);
    igual((await guardar({ ...base, trabajador_id: 't9', storage_path: RFC + '/t9/x.pdf' })).statusCode, 403, 'trabajador de otro cliente');
    igual((await guardar({ ...base, trabajador_id: 'no-existe', storage_path: RFC + '/no-existe/x.pdf' })).statusCode, 403, 'trabajador inexistente');
    igual((await guardar({ ...base, storage_path: RFC + '/t2/x.pdf' })).statusCode, 400, 'archivo en carpeta de otro trabajador');
    igual((await guardar({ ...base, storage_path: RFC + '/t1/../t2/x.pdf' })).statusCode, 400, 'con ..');
    igual((await guardar({ ...base, storage_path: undefined })).statusCode, 400, 'sin ruta');
    igual((await guardar({ ...base, trabajador_id: 't1;drop' })).statusCode, 400, 'id con caracteres raros');
    igual((await guardar({ ...base, cliente_rfc: 'ZZZ010101ZZZ' })).statusCode, 403, 'RFC ajeno');
    igual(back.DB.documentos_identidad.length, 1, 'no debe guardar nada más');
  });

  await test('guardar en documentos_expediente: sin trabajador sigue igual; con trabajador, debe ser del cliente', async () => {
    preparar();
    igual((await guardar({ cliente_rfc: RFC, tipo: 'carta', nombre: 'Carta' })).statusCode, 200);
    igual((await guardar({ cliente_rfc: RFC, tipo: 'carta', nombre: 'Carta', trabajador_id: 't1' })).statusCode, 200);
    igual((await guardar({ cliente_rfc: RFC, tipo: 'carta', nombre: 'Carta', trabajador_id: 't9' })).statusCode, 403);
    igual((await guardar({ cliente_rfc: RFC, tipo: 'carta', nombre: 'Carta', trabajador_id: 's1' })).statusCode, 403, 'trabajador de la sucursal desde la matriz');
    igual(back.DB.documentos_expediente.length, 2);
  });

  console.log(`\n${pasaron} pasaron, ${fallos} fallaron`);
  process.exit(fallos ? 1 : 0);
})();
