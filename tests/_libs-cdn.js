// tests/_libs-cdn.js
//
// Las pruebas de navegador no salen a internet: las bibliotecas que la página
// pide al CDN (pdf.js, pdf-lib, Tesseract y sus datos) se descargan una vez de
// npm con `npm pack` a una carpeta temporal y se sirven desde ahí.
//   - archivoDeUrl(url) → ruta local o null
//   - pdflib()          → el módulo pdf-lib para armar PDF de prueba en Node

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CACHE = process.env.CDN_LIBS_DIR || path.join(os.tmpdir(), 'clicklaboral-cdn-libs');
const PAQUETES = {
  'pdf-lib@1.17.1': 'pdf-lib',
  'pdfjs-dist@3.11.174': 'pdfjs-dist',
  'tesseract.js@5.1.1': 'tesseract.js',
  'tesseract.js-core@5.1.1': 'tesseract.js-core',
  '@tesseract.js-data/spa@1.0.0': 'tesseract-spa',
};

function asegurar() {
  fs.mkdirSync(CACHE, { recursive: true });
  for (const [spec, dir] of Object.entries(PAQUETES)) {
    const destino = path.join(CACHE, dir);
    if (fs.existsSync(path.join(destino, 'package.json'))) continue;
    const tgz = execFileSync('npm', ['pack', spec, '--silent', '--pack-destination', CACHE], { encoding: 'utf8' }).trim().split('\n').pop();
    fs.mkdirSync(destino, { recursive: true });
    execFileSync('tar', ['xzf', path.join(CACHE, tgz), '-C', destino, '--strip-components', '1']);
  }
}

// URL del CDN (las de LIBS en carga-masiva-expediente.js) → archivo local.
function archivoDeUrl(u) {
  const url = new URL(u);
  const p = decodeURIComponent(url.pathname);
  let m;
  if (url.hostname === 'cdnjs.cloudflare.com') {
    if ((m = p.match(/^\/ajax\/libs\/pdf\.js\/3\.11\.174\/(pdf(?:\.worker)?\.min\.js)$/))) return path.join(CACHE, 'pdfjs-dist', 'build', m[1]);
    if (p === '/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js') return path.join(CACHE, 'pdf-lib', 'dist', 'pdf-lib.min.js');
  }
  if (url.hostname === 'cdn.jsdelivr.net') {
    if ((m = p.match(/^\/npm\/tesseract\.js@5\.1\.1\/dist\/([\w.-]+)$/))) return path.join(CACHE, 'tesseract.js', 'dist', m[1]);
    if ((m = p.match(/^\/npm\/tesseract\.js-core@5\.1\.1\/([\w.-]+)$/))) return path.join(CACHE, 'tesseract.js-core', m[1]);
    if ((m = p.match(/^\/npm\/@tesseract\.js-data\/spa@1\.0\.0\/4\.0\.0_best_int\/(spa\.traineddata\.gz)$/))) return path.join(CACHE, 'tesseract-spa', '4.0.0_best_int', m[1]);
  }
  return null;
}

function tipoDe(archivo) {
  if (archivo.endsWith('.js')) return 'application/javascript';
  if (archivo.endsWith('.wasm')) return 'application/wasm';
  if (archivo.endsWith('.gz')) return 'application/gzip';
  return 'application/octet-stream';
}

// Para page.route / context.route: true si atendió la petición.
async function servir(route) {
  const archivo = archivoDeUrl(route.request().url());
  if (!archivo || !fs.existsSync(archivo)) return false;
  await route.fulfill({ status: 200, body: fs.readFileSync(archivo),
    headers: { 'Content-Type': tipoDe(archivo), 'Access-Control-Allow-Origin': '*' } });
  return true;
}

// El paquete CJS necesita tslib; el bundle UMD de dist/ no tiene dependencias.
function pdflib() { asegurar(); return require(path.join(CACHE, 'pdf-lib', 'dist', 'pdf-lib.min.js')); }

module.exports = { asegurar, archivoDeUrl, servir, pdflib, CACHE };
