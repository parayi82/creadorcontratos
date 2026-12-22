// netlify/functions/_firma-simple-pdf.js — arma el PDF firmado de la firma en pantalla.
//
// Original (sin tocar su contenido) + una leyenda pequeña al pie de cada página
// + hoja(s) de constancia al final: documento, empresa, folio, huella SHA-256
// del original y, por firmante, su firma dibujada, nombre, hora de servidor
// (Ciudad de México), IP, aparato y texto aceptado. En el nivel «identidad»
// también las huellas de la identificación y la selfie: las fotos no se
// incluyen, para que ningún firmante reciba la identificación de otro.
//
// Si el original no se puede abrir (PDF cifrado o dañado), regresa solo la
// constancia y lo dice en ella: la huella sigue siendo la del original.

'use strict';

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const CARTA = [612, 792];
const MARGEN = 50;
const GRIS = rgb(0.35, 0.35, 0.35);
const TINTA = rgb(0.1, 0.12, 0.16);
const LINEA = rgb(0.8, 0.82, 0.86);
const NOMBRE_FOTO = { identificacion_frente: 'Identificación (frente)', identificacion_reverso: 'Identificación (reverso)', selfie: 'Selfie' };
const ORIGEN_FOTO = { camara: 'cámara en vivo', archivo: 'foto o archivo del aparato' };

// Helvetica estándar solo codifica WinAnsi (Latin-1 + algunos signos).
function winAnsi(t) {
  return String(t === null || t === undefined ? '' : t)
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...').replace(/[\u2022\u00b7]/g, '-')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
}

function fechaMx(iso) {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(new Date(iso)) + ' (hora de la Ciudad de México)';
  } catch (_) { return String(iso); }
}

function partir(texto, fuente, tam, ancho) {
  const lineas = [];
  for (const parrafo of winAnsi(texto).split('\n')) {
    let actual = '';
    for (const palabra of parrafo.split(' ')) {
      const prueba = actual ? actual + ' ' + palabra : palabra;
      if (fuente.widthOfTextAtSize(prueba, tam) <= ancho) { actual = prueba; continue; }
      if (actual) lineas.push(actual);
      // Palabra más ancha que la línea (huellas, agentes de usuario): se corta.
      let resto = palabra;
      while (fuente.widthOfTextAtSize(resto, tam) > ancho) {
        let n = resto.length;
        while (n > 1 && fuente.widthOfTextAtSize(resto.slice(0, n), tam) > ancho) n--;
        lineas.push(resto.slice(0, n));
        resto = resto.slice(n);
      }
      actual = resto;
    }
    lineas.push(actual);
  }
  return lineas;
}

/**
 * @param {object} p
 * @param {Uint8Array|Buffer} p.original  bytes del PDF original
 * @param {object} p.documento  { id, titulo, archivo_sha256, creado_en, cerrado_en, paginas }
 * @param {string} p.empresa    razón social o nombre
 * @param {string} p.rfc        RFC impreso (sin -Snn)
 * @param {Array}  p.firmas     [{ nombre, rol, ts, ip, user_agent, nombre_escrito, texto_conformidad, texto_version, firma_png, firma_sha256,
 *                                 evidencias?: [{ tipo, origen, sha256, ts }] }]
 * @returns {Promise<Uint8Array>}
 */
async function generarPdfFirmado(p) {
  const salida = await PDFDocument.create();
  const fuente = await salida.embedFont(StandardFonts.Helvetica);
  const negrita = await salida.embedFont(StandardFonts.HelveticaBold);
  const folio = String(p.documento.id || '').slice(0, 8).toUpperCase();

  let originalIncluido = false;
  try {
    const original = await PDFDocument.load(p.original, { updateMetadata: false });
    const paginas = await salida.copyPages(original, original.getPageIndices());
    paginas.forEach((pag, i) => {
      salida.addPage(pag);
      const { width } = pag.getSize();
      const leyenda = winAnsi(`Firmado electrónicamente · folio ${folio} · página ${i + 1} de ${paginas.length} · constancia al final del documento`);
      const tam = 6.5;
      pag.drawText(leyenda, { x: Math.max(12, (width - fuente.widthOfTextAtSize(leyenda, tam)) / 2), y: 8, size: tam, font: fuente, color: GRIS });
    });
    originalIncluido = true;
  } catch (_) {
    originalIncluido = false;
  }

  const anchoUtil = CARTA[0] - 2 * MARGEN;
  let pagina = null;
  let y = 0;
  const nuevaPagina = () => {
    pagina = salida.addPage(CARTA);
    y = CARTA[1] - MARGEN;
    pagina.drawText(winAnsi('ClickLaboral.mx · Constancia de firma electrónica simple · folio ' + folio), {
      x: MARGEN, y: 22, size: 7, font: fuente, color: GRIS,
    });
  };
  const espacio = (alto) => { if (y - alto < MARGEN + 20) nuevaPagina(); };
  const texto = (t, { tam = 9.5, f = fuente, color = TINTA, sangria = 0, interlinea = 1.35 } = {}) => {
    for (const l of partir(t, f, tam, anchoUtil - sangria)) {
      espacio(tam * interlinea);
      pagina.drawText(l, { x: MARGEN + sangria, y: y - tam, size: tam, font: f, color });
      y -= tam * interlinea;
    }
  };
  const campo = (etiqueta, valor, opts = {}) => {
    const tam = opts.tam || 9.5;
    const ancho = negrita.widthOfTextAtSize(winAnsi(etiqueta) + ' ', tam);
    const lineas = partir(valor, fuente, tam, anchoUtil - ancho - (opts.sangria || 0));
    lineas.forEach((l, i) => {
      espacio(tam * 1.35);
      if (i === 0) pagina.drawText(winAnsi(etiqueta), { x: MARGEN + (opts.sangria || 0), y: y - tam, size: tam, font: negrita, color: TINTA });
      pagina.drawText(l, { x: MARGEN + (opts.sangria || 0) + ancho, y: y - tam, size: tam, font: fuente, color: TINTA });
      y -= tam * 1.35;
    });
  };
  const regla = () => {
    espacio(12);
    pagina.drawLine({ start: { x: MARGEN, y: y - 4 }, end: { x: CARTA[0] - MARGEN, y: y - 4 }, thickness: 0.6, color: LINEA });
    y -= 12;
  };

  nuevaPagina();
  texto('CONSTANCIA DE FIRMA ELECTRÓNICA', { tam: 15, f: negrita });
  y -= 4;
  campo('Documento:', p.documento.titulo);
  campo('Empresa:', [p.empresa, p.rfc].filter(Boolean).join(' · RFC ') || '-');
  campo('Folio:', String(p.documento.id || ''));
  const conIdentidad = p.documento.nivel === 'identidad';
  campo('Nivel:', conIdentidad ? 'Firma con identificación oficial y selfie' : 'Firma en pantalla');
  campo('Creado:', fechaMx(p.documento.creado_en));
  campo('Firmado por todos:', fechaMx(p.documento.cerrado_en));
  campo('Huella SHA-256 del archivo original:', p.documento.archivo_sha256, { tam: 8.5 });
  if (!originalIncluido) {
    texto('El archivo original no se pudo unir a esta constancia (PDF protegido o dañado). Se conserva sin cambios en ClickLaboral y su huella es la indicada arriba.', { tam: 8.5, color: GRIS });
  }
  regla();

  for (const [i, f] of p.firmas.entries()) {
    espacio(150);
    texto((i + 1) + '. ' + f.nombre + (f.rol ? ' · ' + f.rol : ''), { tam: 11, f: negrita });
    y -= 2;
    if (f.firma_png) {
      try {
        const img = await salida.embedPng(f.firma_png);
        const escala = Math.min(200 / img.width, 70 / img.height, 1);
        const w = img.width * escala, h = img.height * escala;
        espacio(h + 8);
        pagina.drawImage(img, { x: MARGEN, y: y - h, width: w, height: h });
        pagina.drawLine({ start: { x: MARGEN, y: y - h - 2 }, end: { x: MARGEN + 220, y: y - h - 2 }, thickness: 0.6, color: GRIS });
        y -= h + 10;
      } catch (_) {
        texto('[La imagen de la firma no se pudo insertar; su huella se indica abajo.]', { tam: 8.5, color: GRIS });
      }
    }
    campo('Firmó:', fechaMx(f.ts), { tam: 8.5 });
    campo('Nombre escrito al firmar:', f.nombre_escrito || '-', { tam: 8.5 });
    campo('Dirección IP:', f.ip || '-', { tam: 8.5 });
    campo('Aparato:', f.user_agent || '-', { tam: 8.5 });
    if (f.firma_sha256) campo('Huella de la firma:', f.firma_sha256, { tam: 8 });
    for (const e of (f.evidencias || [])) {
      campo((NOMBRE_FOTO[e.tipo] || e.tipo) + ':', (ORIGEN_FOTO[e.origen] || e.origen) + ' · SHA-256 ' + e.sha256, { tam: 8 });
    }
    campo(`Aceptó (texto ${f.texto_version || '-'}):`, f.texto_conformidad || '-', { tam: 8 });
    regla();
  }

  y -= 4;
  texto('Esta constancia acredita una firma electrónica simple: cada firmante abrió una liga personal, revisó el documento, escribió su nombre, dibujó su firma' +
    (conIdentidad ? ', fotografió su identificación oficial, se tomó una selfie' : '') +
    ' y aceptó el texto indicado. La fecha y hora las fija el servidor, no el aparato del firmante. No es firma electrónica avanzada (e.firma del SAT) ni constancia de conservación NOM-151. Para comprobar que el documento no cambió, calcule el SHA-256 del archivo original y compárelo con la huella de esta constancia.', { tam: 8, color: GRIS });
  if (conIdentidad) {
    texto('Las fotos de la identificación y la selfie se conservan en ClickLaboral y solo las consulta la empresa que envió el documento; no se incluyen aquí para proteger los datos de cada firmante. La coincidencia entre la selfie y la identificación la revisa una persona: el sistema no hace reconocimiento facial.', { tam: 8, color: GRIS });
  }

  return salida.save();
}

module.exports = { generarPdfFirmado, winAnsi, fechaMx };
