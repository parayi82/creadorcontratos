/*!
 * Carga masiva al expediente del trabajador (ClickLaboral.mx).
 *
 * El usuario sube UN archivo (PDF o fotos) que trae varios documentos juntos
 * (CURP, INE, RFC, NSS, comprobante de domicilio…). El navegador lo separa por
 * páginas, lee cada página (texto del PDF o, si es un escaneo, OCR local con
 * Tesseract) y PROPONE a qué casilla del checklist va. El usuario revisa,
 * corrige y confirma; luego se sube un PDF por casilla.
 *
 * Nada sale del navegador salvo los PDF finales, que van al bucket privado
 * `expedientes` por el mismo camino que la subida individual. El OCR corre en
 * el navegador: las imágenes de las identificaciones no se mandan a ningún
 * servicio de terceros.
 *
 * Para no cruzar expedientes:
 *   - El trabajador y la empresa se fijan al abrir el modal y se muestran en
 *     grande. Todas las rutas se arman con esos valores. Si mientras tanto se
 *     abre otro trabajador, la subida se cancela.
 *   - Si una página trae una CURP/RFC que no es la del trabajador, se marca en
 *     rojo y se pide confirmarlo de forma explícita.
 *   - El servidor (subir-archivo-expediente / guardar-documento-expediente)
 *     revisa que la ruta empiece con <cliente_rfc>/<trabajador_id>/ y que el
 *     trabajador sea de ese cliente.
 *
 * UMD: en el navegador expone `CargaMasivaExpediente`; en Node exporta las
 * reglas puras para las pruebas (tests/carga-masiva.test.js).
 */
(function (raiz, fabrica) {
  var api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.CargaMasivaExpediente = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Versiones fijas. Si cambias alguna, cambia también la prueba de navegador
  // (sirve estos mismos archivos desde npm) y la CSP de netlify.toml si cambia el host.
  var LIBS = {
    pdfjs:           'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    pdfjsWorker:     'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    pdflib:          'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js',
    tesseract:       'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
    tesseractWorker: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
    tesseractCore:   'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
    tesseractLang:   'https://cdn.jsdelivr.net/npm/@tesseract.js-data/spa@1.0.0/4.0.0_best_int'
  };

  var MAX_BYTES_DOC     = 10 * 1024 * 1024;  // mismo límite que la subida individual
  var MAX_BYTES_ENTRADA = 80 * 1024 * 1024;
  var MAX_PAGINAS       = 60;
  var MIN_TEXTO_UTIL    = 40;                // menos letras que esto = escaneo, hay que leerlo con OCR

  // ════════════════════════════════════════════════════════════════════
  // Reglas puras
  // ════════════════════════════════════════════════════════════════════

  function normalizar(t) {
    return String(t == null ? '' : t)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9&Ñ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Reglas de clasificación. `tipo` = casilla fija del checklist; `nueva` =
  // categoría propia de la empresa (se busca entre las que ya existen por sus
  // `claves`; si no hay, se propone crearla). Peso 3 = frase inequívoca, 1 = pista.
  // El orden desempata: la constancia fiscal y la licencia también dicen «CURP».
  var REGLAS = [
    { id: 'rfc', tipo: 'rfc', patrones: [
      [/CONSTANCIA DE SITUACION FISCAL/, 3], [/CEDULA DE IDENTIFICACION FISCAL/, 3],
      [/REGISTRO FEDERAL DE CONTRIBUYENTES/, 2], [/SERVICIO DE ADMINISTRACION TRIBUTARIA/, 1] ] },
    { id: 'licencia_federal', nueva: 'Licencia federal de conductor', claves: ['LICENCIA'], patrones: [
      [/LICENCIA FEDERAL/, 3], [/AUTOTRANSPORTE FEDERAL/, 1] ] },
    { id: 'aptitud', nueva: 'Constancia de aptitud psicofísica', claves: ['APTITUD'], patrones: [
      [/APTITUD PSICOFISICA/, 3], [/EXAMEN PSICOFISICO/, 3], [/MEDICINA PREVENTIVA EN EL TRANSPORTE/, 2] ] },
    { id: 'curp', tipo: 'curp', patrones: [
      [/CLAVE UNICA DE REGISTRO DE POBLACION/, 3], [/CONSTANCIA DE LA CLAVE UNICA/, 3],
      [/REGISTRO NACIONAL DE POBLACION/, 1] ] },
    { id: 'acta_nacimiento', tipo: 'acta_nacimiento', patrones: [
      [/ACTA DE NACIMIENTO/, 3], [/REGISTRO CIVIL/, 1] ] },
    { id: 'identificacion', tipo: 'identificacion', patrones: [
      [/INSTITUTO NACIONAL ELECTORAL/, 3], [/CREDENCIAL PARA VOTAR/, 3], [/\bPASAPORTE\b/, 3],
      [/\bPASSPORT\b/, 3], [/\bIDMEX/, 3], [/CLAVE DE ELECTOR/, 2], [/\bINE\b/, 1] ] },
    { id: 'nss', tipo: 'nss', patrones: [
      [/DERECHOHABIENTE/, 3], [/NUMERO DE SEGURIDAD SOCIAL/, 3], [/ASIGNACION DE NSS/, 3],
      [/INSTITUTO MEXICANO DEL SEGURO SOCIAL/, 2], [/\bIMSS\b/, 1] ] },
    { id: 'comprobante_domicilio', tipo: 'comprobante_domicilio', patrones: [
      [/COMISION FEDERAL DE ELECTRICIDAD/, 3], [/TELEFONOS DE MEXICO/, 3], [/\bTELMEX\b/, 3],
      [/SISTEMA DE AGUAS/, 3], [/\bIZZI\b/, 3], [/TOTALPLAY/, 3], [/MEGACABLE/, 3], [/NATURGY/, 3],
      [/IMPUESTO PREDIAL/, 3], [/\bCFE\b/, 2], [/TOTAL A PAGAR/, 1], [/LIMITE DE PAGO/, 1] ] },
    { id: 'licencia', nueva: 'Licencia de conducir', claves: ['LICENCIA'], patrones: [
      [/LICENCIA (DE|PARA) CONDUCIR/, 3], [/LICENCIA DE MANEJO/, 3] ] },
    { id: 'solicitud', nueva: 'Solicitud de empleo', claves: ['SOLICITUD'], patrones: [
      [/SOLICITUD DE EMPLEO/, 3] ] },
    { id: 'estudios', nueva: 'Comprobante de estudios', claves: ['ESTUDIOS'], patrones: [
      [/CERTIFICADO DE (ESTUDIOS|BACHILLERATO|SECUNDARIA|PRIMARIA)/, 3], [/TITULO PROFESIONAL/, 3],
      [/CEDULA PROFESIONAL/, 3] ] },
    { id: 'antecedentes', nueva: 'Carta de no antecedentes penales', claves: ['ANTECEDENTES'], patrones: [
      [/ANTECEDENTES (NO )?PENALES/, 3], [/NO ANTECEDENTES/, 3] ] },
    { id: 'infonavit', nueva: 'Aviso de retención Infonavit', claves: ['INFONAVIT'], patrones: [
      [/AVISO DE RETENCION/, 3], [/\bINFONAVIT\b/, 2] ] },
    { id: 'recomendacion', nueva: 'Cartas de recomendación', claves: ['RECOMENDACION'], patrones: [
      [/CARTA DE RECOMENDACION/, 3], [/RECOMENDACION/, 3], [/A QUIEN CORRESPONDA/, 1] ] }
  ];

  // Mejor regla para un texto, o null. confianza: 'alta' con una frase inequívoca.
  function clasificar(texto) {
    var n = ' ' + normalizar(texto) + ' ';
    var mejor = null;
    REGLAS.forEach(function (r) {
      var puntos = 0;
      r.patrones.forEach(function (p) { if (p[0].test(n)) puntos += p[1]; });
      if (puntos > 0 && (!mejor || puntos > mejor.puntos)) mejor = { regla: r, puntos: puntos };
    });
    if (!mejor) return null;
    return { regla: mejor.regla, puntos: mejor.puntos, confianza: mejor.puntos >= 3 ? 'alta' : 'baja' };
  }

  // Convierte la regla en un valor del selector:
  //   tipo fijo → 'curp'; categoría propia existente → 'custom_<id>'; nueva → 'nueva:<nombre>'.
  // tipos: [{tipo, label, personalizado}]
  function valorDeRegla(regla, tipos) {
    if (!regla) return null;
    if (regla.tipo) {
      var fijo = (tipos || []).filter(function (t) { return t.tipo === regla.tipo; })[0];
      return fijo ? fijo.tipo : null;
    }
    var propia = (tipos || []).filter(function (t) {
      if (!t.personalizado) return false;
      var l = normalizar(t.label);
      if (normalizar(regla.nueva) === l) return true;
      return regla.claves.every(function (c) { return l.indexOf(c) >= 0; }) &&
        // «Licencia federal» no debe caer en una categoría «Licencia de conducir» ni al revés
        !(regla.id === 'licencia' && l.indexOf('FEDERAL') >= 0) &&
        !(regla.id === 'licencia_federal' && l.indexOf('FEDERAL') < 0 && /CONDUCIR|MANEJO/.test(l));
    })[0];
    return propia ? propia.tipo : 'nueva:' + regla.nueva;
  }

  // ── Identidad: CURP / RFC de persona física dentro del texto ──
  var A_DIGITO = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6', T: '7' };
  var A_LETRA  = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '8': 'B', '6': 'G', '7': 'T', '4': 'A' };
  var RE_CURP = /^[A-Z][AEIOUX][A-Z]{2}\d{6}[HMX][A-Z]{5}[0-9A-Z]\d$/;
  var RE_RFC  = /^[A-Z&Ñ][AEIOUX][A-Z&Ñ]{2}\d{6}([A-Z0-9]{3})?$/;

  // Corrige errores típicos del OCR según la posición (letra donde va letra, dígito donde va dígito).
  function corregirPorMascara(tok, mascara) {
    var out = '';
    for (var i = 0; i < tok.length; i++) {
      var c = tok[i], m = mascara[i];
      if (m === 'L' && /\d/.test(c)) c = A_LETRA[c] || c;
      else if (m === 'D' && /[A-Z]/.test(c)) c = A_DIGITO[c] || c;
      out += c;
    }
    return out;
  }
  var MASCARA_CURP = 'LLLLDDDDDDLLLLLL?D';
  var MASCARA_RFC  = 'LLLLDDDDDD???';

  // RFC genéricos (público en general, extranjeros) que traen recibos y facturas.
  var GENERICOS = ['XAXX010101', 'XEXX010101'];
  // AAMMDD válido en las posiciones 5-10.
  function fechaValida(clave) {
    var mm = +clave.slice(6, 8), dd = +clave.slice(8, 10);
    return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
  }

  // Devuelve [{clave, tipo:'curp'|'rfc'}] sin repetir.
  function extraerClaves(texto) {
    var n = normalizar(texto);
    var vistos = {}, out = [];
    function agregar(clave, tipo) {
      if (GENERICOS.indexOf(clave.slice(0, 10)) >= 0 || !fechaValida(clave)) return;
      if (!vistos[clave]) { vistos[clave] = 1; out.push({ clave: clave, tipo: tipo }); }
    }
    var toks = n.split(' ');
    // El OCR a veces parte la clave en dos: probamos también con el token siguiente.
    for (var i = 0; i < toks.length; i++) {
      var cands = [toks[i]];
      if (toks[i + 1]) cands.push(toks[i] + toks[i + 1]);
      cands.forEach(function (tok) {
        if (tok.length === 18) {
          var c = corregirPorMascara(tok, MASCARA_CURP);
          if (RE_CURP.test(c)) agregar(c, 'curp');
        } else if (tok.length === 13 || tok.length === 10) {
          var r = corregirPorMascara(tok, MASCARA_RFC.slice(0, tok.length));
          if (RE_RFC.test(r) && /^[A-Z&Ñ]{4}\d{6}/.test(r)) agregar(r, 'rfc');
        }
      });
    }
    return out;
  }

  function tokensNombre(nombre) {
    return normalizar(nombre).split(' ').filter(function (w) {
      return w.length >= 3 && ['DEL', 'LAS', 'LOS', 'SAN'].indexOf(w) < 0;
    });
  }

  // ¿La página es de este trabajador?
  //   'coincide'  → trae su CURP/RFC (los primeros 10 caracteres: iniciales + fecha de nacimiento)
  //   'distinta'  → trae CURP/RFC de persona física y NINGUNA es la suya
  //   'sin_dato'  → no hay con qué comparar
  // El acta de nacimiento trae también la CURP de los padres: basta con que una coincida.
  function verificarIdentidad(texto, trabajador) {
    trabajador = trabajador || {};
    var base = normalizar(trabajador.curp || trabajador.rfc || '').replace(/ /g, '').slice(0, 10);
    var claves = extraerClaves(texto);
    var nombre = tokensNombre(trabajador.nombre);
    var n = ' ' + normalizar(texto) + ' ';
    var enTexto = nombre.filter(function (w) { return n.indexOf(' ' + w + ' ') >= 0; }).length;
    var res = { estado: 'sin_dato', claves: claves.map(function (c) { return c.clave; }),
      nombre: nombre.length ? enTexto + '/' + nombre.length : '' };
    if (base.length === 10 && claves.length) {
      res.estado = claves.some(function (c) { return c.clave.slice(0, 10) === base; }) ? 'coincide' : 'distinta';
    }
    return res;
  }

  // Páginas → documentos a subir. Una casilla = un PDF con sus páginas en orden.
  // paginas: [{n, valor}] ; valor 'omitir' se salta y 'pendiente'/'' impide continuar.
  function agrupar(paginas) {
    var grupos = [], porValor = {}, pendientes = [];
    (paginas || []).forEach(function (p) {
      if (!p.valor || p.valor === 'pendiente') { pendientes.push(p.n); return; }
      if (p.valor === 'omitir') return;
      if (!porValor[p.valor]) { porValor[p.valor] = { valor: p.valor, paginas: [] }; grupos.push(porValor[p.valor]); }
      porValor[p.valor].paginas.push(p.n);
    });
    grupos.forEach(function (g) { g.paginas.sort(function (a, b) { return a - b; }); });
    return { grupos: grupos, pendientes: pendientes };
  }

  // ¿El texto es legible o es ruido del OCR? Un escaneo malo (una credencial
  // con fondo de seguridad) devuelve cientos de «palabras» de una o dos letras.
  // Casi en blanco también cuenta como legible: es un reverso o una hoja vacía.
  function legible(texto) {
    var toks = normalizar(texto).split(' ').filter(function (t) { return /[A-Z]/.test(t); });
    if (toks.length < 12) return true;
    var cortos = toks.filter(function (t) { return t.length <= 2; }).length;
    return cortos / toks.length <= 0.5;
  }

  // Sugerencia por página + continuación: una página sin texto reconocible que
  // sigue a otra del mismo archivo se propone como «continúa la anterior»
  // (reverso del INE, segunda hoja del acta…). Nunca se arrastra entre archivos,
  // ni cuando el OCR solo sacó ruido: esa página queda sin asignar para que
  // alguien la vea.
  // paginas: [{n, archivo, texto}] → [{n, valor, origen:'texto'|'continua'|'ilegible'|'', confianza, regla}]
  function proponer(paginas, tipos) {
    var out = [];
    (paginas || []).forEach(function (p, i) {
      var c = clasificar(p.texto);
      var valor = c ? valorDeRegla(c.regla, tipos) : null;
      if (valor) { out.push({ n: p.n, valor: valor, origen: 'texto', confianza: c.confianza, regla: c.regla.id }); return; }
      if (!legible(p.texto)) { out.push({ n: p.n, valor: 'pendiente', origen: 'ilegible', confianza: '', regla: null }); return; }
      var prev = out[i - 1];
      if (prev && paginas[i - 1].archivo === p.archivo && prev.valor !== 'pendiente') {
        out.push({ n: p.n, valor: prev.valor, origen: 'continua', confianza: 'baja', regla: null });
        return;
      }
      out.push({ n: p.n, valor: 'pendiente', origen: '', confianza: '', regla: null });
    });
    return out;
  }

  function etiquetaValor(valor, tipos) {
    if (!valor) return '';
    if (valor.indexOf('nueva:') === 0) return valor.slice(6);
    var t = (tipos || []).filter(function (x) { return x.tipo === valor; })[0];
    return t ? t.label : valor;
  }

  function nombreArchivo(etiqueta, nombreTrabajador) {
    var limpio = function (s) {
      return String(s || '').replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF\uFE0F]/gu, '')
        .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    };
    var base = limpio(etiqueta) || 'Documento';
    var quien = limpio(nombreTrabajador);
    return (quien ? base + ' - ' + quien : base).slice(0, 150).replace(/[.\s]+$/, '') + '.pdf';
  }

  // Ruta en el bucket. tipo ya resuelto ('curp', 'custom_<uuid>').
  function construirRuta(clienteRfc, trabajadorId, tipo, ts) {
    var t = String(tipo).replace(/[^A-Za-z0-9_-]/g, '_');
    return clienteRfc + '/' + trabajadorId + '/' + t + '_' + (ts || Date.now()) + '.pdf';
  }

  function rangos(nums) {
    var out = [], ini = null, prev = null;
    nums.forEach(function (n) {
      if (ini === null) { ini = prev = n; return; }
      if (n === prev + 1) { prev = n; return; }
      out.push(ini === prev ? String(ini) : ini + '–' + prev); ini = prev = n;
    });
    if (ini !== null) out.push(ini === prev ? String(ini) : ini + '–' + prev);
    return out.join(', ');
  }

  var reglas = {
    REGLAS: REGLAS, LIBS: LIBS, MAX_BYTES_DOC: MAX_BYTES_DOC, MAX_PAGINAS: MAX_PAGINAS,
    MIN_TEXTO_UTIL: MIN_TEXTO_UTIL,
    normalizar: normalizar, clasificar: clasificar, valorDeRegla: valorDeRegla,
    extraerClaves: extraerClaves, verificarIdentidad: verificarIdentidad, agrupar: agrupar,
    proponer: proponer, legible: legible, etiquetaValor: etiquetaValor, nombreArchivo: nombreArchivo,
    construirRuta: construirRuta, rangos: rangos
  };

  if (typeof document === 'undefined') return reglas;

  // ════════════════════════════════════════════════════════════════════
  // Navegador
  // ════════════════════════════════════════════════════════════════════

  var cargados = {};
  function cargarScript(url) {
    if (cargados[url]) return cargados[url];
    cargados[url] = new Promise(function (ok, mal) {
      var s = document.createElement('script');
      s.src = url; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = function () { ok(); };
      s.onerror = function () { delete cargados[url]; mal(new Error('No se pudo cargar ' + url)); };
      document.head.appendChild(s);
    });
    return cargados[url];
  }
  function pdfjs() {
    return cargarScript(LIBS.pdfjs).then(function () {
      var lib = window.pdfjsLib;
      if (!lib) throw new Error('pdf.js no disponible');
      lib.GlobalWorkerOptions.workerSrc = LIBS.pdfjsWorker;
      return lib;
    });
  }
  function pdflib() {
    return cargarScript(LIBS.pdflib).then(function () {
      if (!window.PDFLib) throw new Error('pdf-lib no disponible');
      return window.PDFLib;
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function leerBytes(file) {
    if (file.arrayBuffer) return file.arrayBuffer();
    return new Promise(function (ok, mal) {
      var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = mal; r.readAsArrayBuffer(file);
    });
  }
  function cargarImagen(url) {
    return new Promise(function (ok, mal) {
      var img = new Image(); img.onload = function () { ok(img); };
      img.onerror = function () { mal(new Error('No se pudo leer la imagen')); }; img.src = url;
    });
  }
  function lienzo(w, h) {
    var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c;
  }
  function tipoImagen(file) {
    var t = (file.type || '').toLowerCase(), n = (file.name || '').toLowerCase();
    if (t === 'image/png' || /\.png$/.test(n)) return 'png';
    if (t === 'image/jpeg' || /\.jpe?g$/.test(n)) return 'jpg';
    return null;
  }
  function esPdf(file) { return (file.type || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.name || ''); }

  // ── Estado del modal (uno a la vez) ──
  var E = null;

  function estilos() {
    if (document.getElementById('cme-estilos')) return;
    var css = [
      '#cme-modal{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:400;display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow:auto;}',
      '#cme-modal .cme-caja{background:#fff;border-radius:12px;width:100%;max-width:980px;padding:18px;box-shadow:0 20px 50px rgba(0,0,0,.25);font-size:13px;color:var(--ink,#111);}',
      '#cme-modal .cme-quien{background:#0f2640;color:#fff;border-radius:10px;padding:10px 14px;margin:10px 0 14px;}',
      '#cme-modal .cme-quien b{font-size:15px;}',
      '#cme-modal .cme-drop{border:2px dashed #c9c7bf;border-radius:10px;padding:26px;text-align:center;cursor:pointer;color:#555;}',
      '#cme-modal .cme-drop.sobre{border-color:#0d9488;background:#f0fdfa;}',
      '#cme-modal .cme-rejilla{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;}',
      '#cme-modal .cme-pag{border:1px solid #e5e3dc;border-radius:9px;padding:8px;display:flex;flex-direction:column;gap:6px;background:#fafaf8;}',
      '#cme-modal .cme-pag.pend{border-color:#d97706;background:#fffbeb;}',
      '#cme-modal .cme-pag.omit{opacity:.55;}',
      '#cme-modal .cme-pag.mal{border-color:#dc2626;background:#fef2f2;}',
      '#cme-modal .cme-pag img{width:100%;height:190px;object-fit:contain;background:#fff;border-radius:6px;cursor:zoom-in;border:1px solid #eee;}',
      '#cme-modal .cme-pag select{width:100%;padding:6px;border:1px solid #c9c7bf;border-radius:6px;font-size:12px;}',
      '#cme-modal .cme-nota{font-size:10.5px;line-height:1.35;color:#666;}',
      '#cme-modal .cme-ok{color:#15803d;} #cme-modal .cme-warn{color:#b45309;} #cme-modal .cme-err{color:#b91c1c;font-weight:600;}',
      '#cme-modal .cme-resumen{margin-top:14px;border:1px solid #e5e3dc;border-radius:10px;padding:10px 12px;background:#fff;}',
      '#cme-modal .cme-resumen li{margin:3px 0;}',
      '#cme-modal .cme-barra{height:8px;background:#eee;border-radius:5px;overflow:hidden;margin:8px 0;}',
      '#cme-modal .cme-barra>div{height:100%;background:#0d9488;width:0;transition:width .2s;}',
      '#cme-modal .cme-pie{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:14px;align-items:center;}',
      '#cme-zoom{position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:410;display:flex;align-items:center;justify-content:center;padding:16px;cursor:zoom-out;}',
      '#cme-zoom img{max-width:100%;max-height:100%;background:#fff;}',
      '@media (max-width:600px){#cme-modal{padding:6px;}#cme-modal .cme-caja{padding:12px;}#cme-modal .cme-rejilla{grid-template-columns:repeat(2,minmax(0,1fr));}#cme-modal .cme-pag img{height:150px;}}'
    ].join('\n');
    var st = document.createElement('style'); st.id = 'cme-estilos'; st.textContent = css; document.head.appendChild(st);
  }

  function abrir(ctx) {
    if (!ctx || !ctx.trabajador || !ctx.trabajador.id || !ctx.clienteRfc) {
      alert('Abre primero el expediente de un trabajador.'); return;
    }
    cerrar();
    estilos();
    E = {
      ctx: ctx,
      trabajador: { id: ctx.trabajador.id, nombre: ctx.trabajador.nombre || '', curp: ctx.trabajador.curp || '', rfc: ctx.trabajador.rfc || '' },
      clienteRfc: ctx.clienteRfc,
      tipos: (ctx.tipos || []).slice(),
      existentes: (ctx.existentes || []).slice(),
      paginas: [],          // {n, archivo, fuente:{kind,idx,file}, thumb, texto, prop, valor, ident}
      nuevas: [],           // nombres de categorías nuevas ofrecidas
      fase: 'elegir',
      cancelarOcr: false,
      subiendo: false
    };
    var m = document.createElement('div');
    m.id = 'cme-modal';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Carga masiva al expediente');
    m.innerHTML = '<div class="cme-caja"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">' +
      '<div style="font-size:16px;font-weight:700;">📚 Carga masiva al expediente</div>' +
      '<button type="button" class="btn btn-outline btn-sm" id="cme-cerrar">✕ Cerrar</button></div>' +
      '<div class="cme-quien">Todo se guardará en el expediente de <b id="cme-quien-nombre"></b>' +
      '<div style="font-size:11.5px;opacity:.85;margin-top:2px;" id="cme-quien-sub"></div></div>' +
      '<div id="cme-cuerpo"></div></div>';
    document.body.appendChild(m);
    m.querySelector('#cme-quien-nombre').textContent = E.trabajador.nombre || 'trabajador sin nombre';
    m.querySelector('#cme-quien-sub').textContent = 'Empresa: ' + (ctx.empresaImpresa || ctx.clienteRfc) +
      (E.trabajador.curp ? ' · CURP ' + E.trabajador.curp : ' · Sin CURP registrada: no se podrá comprobar que cada página sea suya');
    m.querySelector('#cme-cerrar').onclick = function () { cerrar(); };
    pintarElegir();
  }

  function cerrar() {
    if (E && E.subiendo) { if (!confirm('La subida sigue en curso. ¿Cerrar de todos modos? Lo que ya se subió se queda.')) return; }
    var huboCambios = E && E.huboCambios;
    var ctx = E && E.ctx;
    if (E) E.cancelarOcr = true;
    if (E && E.urls) E.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (_) { /* nada */ } });
    E = null;
    var m = document.getElementById('cme-modal'); if (m) m.remove();
    var z = document.getElementById('cme-zoom'); if (z) z.remove();
    if (huboCambios && ctx && typeof ctx.alTerminar === 'function') ctx.alTerminar();
  }

  function cuerpo() { return document.getElementById('cme-cuerpo'); }

  function pintarElegir() {
    E.fase = 'elegir';
    cuerpo().innerHTML =
      '<div style="font-size:12.5px;color:#555;margin-bottom:10px;">Sube el PDF escaneado que trae varios documentos juntos (o varias fotos). ' +
      'El sistema lo separa por páginas, las lee <b>aquí en tu navegador</b> y te propone a qué casilla va cada una. ' +
      'Tú revisas y confirmas antes de subir nada.</div>' +
      '<label class="cme-drop" id="cme-drop"><div style="font-size:28px;">📄</div>' +
      '<div style="font-weight:600;margin:4px 0;">Elige el archivo o arrástralo aquí</div>' +
      '<div style="font-size:11px;">PDF, JPG o PNG · hasta ' + MAX_PAGINAS + ' páginas</div>' +
      '<input type="file" id="cme-archivo" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" multiple style="display:none;"></label>' +
      '<div id="cme-msg" style="margin-top:10px;"></div>';
    var inp = document.getElementById('cme-archivo');
    inp.onchange = function () { if (inp.files && inp.files.length) procesar(Array.prototype.slice.call(inp.files)); };
    var drop = document.getElementById('cme-drop');
    drop.ondragover = function (e) { e.preventDefault(); drop.classList.add('sobre'); };
    drop.ondragleave = function () { drop.classList.remove('sobre'); };
    drop.ondrop = function (e) {
      e.preventDefault(); drop.classList.remove('sobre');
      var fs = e.dataTransfer && e.dataTransfer.files; if (fs && fs.length) procesar(Array.prototype.slice.call(fs));
    };
  }

  function progreso(texto, frac, conCancelar) {
    cuerpo().innerHTML = '<div style="padding:18px 4px;"><div id="cme-prog-txt" style="font-weight:600;"></div>' +
      '<div class="cme-barra"><div id="cme-prog-bar"></div></div>' +
      '<div class="cme-nota" id="cme-prog-nota"></div>' +
      (conCancelar ? '<div style="margin-top:10px;"><button type="button" class="btn btn-outline btn-sm" id="cme-saltar">Dejar de leer y asignar a mano</button></div>' : '') + '</div>';
    actualizarProgreso(texto, frac);
    var b = document.getElementById('cme-saltar'); if (b) b.onclick = function () { E.cancelarOcr = true; b.disabled = true; b.textContent = 'Deteniendo…'; };
  }
  function actualizarProgreso(texto, frac, nota) {
    var t = document.getElementById('cme-prog-txt'), b = document.getElementById('cme-prog-bar'), n = document.getElementById('cme-prog-nota');
    if (t && texto != null) t.textContent = texto;
    if (b && frac != null) b.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
    if (n && nota != null) n.textContent = nota;
  }

  async function procesar(files) {
    var yo = E;
    var msg = function (h) { var m = document.getElementById('cme-msg'); if (m) m.innerHTML = h; };
    var total = files.reduce(function (s, f) { return s + (f.size || 0); }, 0);
    var malos = files.filter(function (f) { return !esPdf(f) && !tipoImagen(f); });
    if (malos.length) { msg('<span class="cme-err">Solo se aceptan PDF, JPG o PNG: ' + esc(malos.map(function (f) { return f.name; }).join(', ')) + '</span>'); return; }
    if (total > MAX_BYTES_ENTRADA) { msg('<span class="cme-err">Los archivos pesan más de 80 MB. Súbelos en partes.</span>'); return; }

    progreso('Separando páginas…', 0, false);
    E.urls = [];
    var paginas = [];
    try {
      for (var fi = 0; fi < files.length; fi++) {
        var f = files[fi];
        if (esPdf(f)) {
          var lib = await pdfjs();
          var bytes = await leerBytes(f);
          var doc = await lib.getDocument({ data: new Uint8Array(bytes.slice(0)), isEvalSupported: false }).promise;
          if (paginas.length + doc.numPages > MAX_PAGINAS) throw new Error('Son más de ' + MAX_PAGINAS + ' páginas. Súbelo en partes.');
          for (var i = 1; i <= doc.numPages; i++) {
            if (E !== yo) return;
            var pg = await doc.getPage(i);
            var vp1 = pg.getViewport({ scale: 1 });
            var esc1 = Math.min(2, 360 / vp1.width);
            var vp = pg.getViewport({ scale: esc1 });
            var c = lienzo(vp.width, vp.height);
            await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            var texto = '';
            try { var tc = await pg.getTextContent(); texto = tc.items.map(function (it) { return it.str; }).join(' '); } catch (_) { texto = ''; }
            paginas.push({ n: paginas.length + 1, archivo: f.name, fuente: { kind: 'pdf', file: f, bytes: bytes, idx: i - 1, pdfjsPage: pg },
              thumb: c.toDataURL('image/jpeg', 0.72), texto: texto });
            actualizarProgreso('Separando páginas… (' + paginas.length + ')', (fi + i / doc.numPages) / files.length);
          }
        } else {
          if (paginas.length + 1 > MAX_PAGINAS) throw new Error('Son más de ' + MAX_PAGINAS + ' páginas.');
          var url = URL.createObjectURL(f); E.urls.push(url);
          var img = await cargarImagen(url);
          var k = Math.min(1, 360 / img.naturalWidth);
          var ci = lienzo(img.naturalWidth * k, img.naturalHeight * k);
          ci.getContext('2d').drawImage(img, 0, 0, ci.width, ci.height);
          paginas.push({ n: paginas.length + 1, archivo: f.name, fuente: { kind: 'img', file: f, img: img, formato: tipoImagen(f) },
            thumb: ci.toDataURL('image/jpeg', 0.72), texto: '' });
          actualizarProgreso('Separando páginas… (' + paginas.length + ')', (fi + 1) / files.length);
        }
      }
    } catch (e) {
      if (E !== yo) return;
      pintarElegir();
      msg('<span class="cme-err">No se pudo abrir el archivo: ' + esc(e.message || e) + '</span>');
      return;
    }
    if (!paginas.length) { pintarElegir(); msg('<span class="cme-err">El archivo no tiene páginas.</span>'); return; }
    E.paginas = paginas;

    // Leer con OCR las páginas que no traen texto (escaneos y fotos)
    var porLeer = paginas.filter(function (p) { return normalizar(p.texto).replace(/[^A-Z]/g, '').length < MIN_TEXTO_UTIL; });
    if (porLeer.length) await leerConOcr(porLeer, yo);
    if (E !== yo) return;

    var props = proponer(paginas.map(function (p) { return { n: p.n, archivo: p.archivo, texto: p.texto }; }), E.tipos);
    paginas.forEach(function (p, i) {
      p.prop = props[i];
      p.valor = props[i].valor;
      p.ident = verificarIdentidad(p.texto, E.trabajador);
      if (p.valor.indexOf('nueva:') === 0 && E.nuevas.indexOf(p.valor.slice(6)) < 0) E.nuevas.push(p.valor.slice(6));
    });
    pintarRevision();
  }

  async function lienzoGrande(p) {
    if (p.fuente.kind === 'pdf') {
      var pg = p.fuente.pdfjsPage;
      var vp1 = pg.getViewport({ scale: 1 });
      var vp = pg.getViewport({ scale: Math.min(3, 1700 / vp1.width) });
      var c = lienzo(vp.width, vp.height);
      await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      return c;
    }
    var img = p.fuente.img, k = Math.min(1, 2000 / img.naturalWidth);
    var ci = lienzo(img.naturalWidth * k, img.naturalHeight * k);
    ci.getContext('2d').drawImage(img, 0, 0, ci.width, ci.height);
    return ci;
  }

  // Si el navegador bloquea el worker (CSP) Tesseract no rechaza: se queda
  // esperando. Por eso cada paso tiene tiempo límite, escucha las violaciones de
  // CSP y se puede cortar con «Dejar de leer».
  function conLimite(promesa, ms, porQue) {
    var corte = E && E.corteOcr;
    return Promise.race([
      promesa,
      new Promise(function (_, mal) { setTimeout(function () { mal(new Error(porQue)); }, ms); }),
      corte ? corte.promesa : new Promise(function () {})
    ]);
  }

  async function leerConOcr(porLeer, yo) {
    E.cancelarOcr = false;
    var corte = {};
    corte.promesa = new Promise(function (_, mal) { corte.cortar = mal; });
    corte.promesa.catch(function () { /* se atiende en la carrera */ });
    E.corteOcr = corte;
    var alViolarCsp = function (ev) {
      if (/worker|script/.test(ev.violatedDirective || ev.effectiveDirective || '') && /^blob|jsdelivr|wasm|eval/.test(String(ev.blockedURI || ''))) {
        corte.cortar(new Error('el navegador bloqueó el lector de texto'));
      }
    };
    document.addEventListener('securitypolicyviolation', alViolarCsp);
    progreso('Leyendo las páginas escaneadas…', 0, true);
    var saltar = document.getElementById('cme-saltar');
    if (saltar) saltar.addEventListener('click', function () { corte.cortar(new Error('cancelado')); });
    actualizarProgreso(null, null, 'La primera vez descarga el lector de texto (unos 6 MB); después queda en el navegador. Todo se procesa en este equipo.');
    var worker = null, pendiente = null;
    try {
      await conLimite(cargarScript(LIBS.tesseract), 60000, 'no se pudo descargar el lector de texto');
      if (!window.Tesseract) throw new Error('Tesseract no disponible');
      pendiente = window.Tesseract.createWorker('spa', 1, {
        workerPath: LIBS.tesseractWorker, corePath: LIBS.tesseractCore, langPath: LIBS.tesseractLang
      });
      worker = await conLimite(pendiente, 120000, 'el lector de texto tardó demasiado en arrancar');
      for (var i = 0; i < porLeer.length; i++) {
        if (E !== yo || E.cancelarOcr) break;
        actualizarProgreso('Leyendo página ' + porLeer[i].n + ' (' + (i + 1) + ' de ' + porLeer.length + ')…', i / porLeer.length);
        var c = await lienzoGrande(porLeer[i]);
        var r = await conLimite(worker.recognize(c), 90000, 'una página tardó demasiado en leerse');
        porLeer[i].texto = (porLeer[i].texto ? porLeer[i].texto + ' ' : '') + ((r && r.data && r.data.text) || '');
        porLeer[i].ocr = true;
      }
      if (E === yo) actualizarProgreso(null, 1);
    } catch (e) {
      var msg = (e && e.message) || String(e);
      if (E === yo && msg !== 'cancelado') E.avisoOcr = 'No se pudieron leer las páginas escaneadas (' + msg + '). Asigna a mano las que falten.';
    } finally {
      document.removeEventListener('securitypolicyviolation', alViolarCsp);
      if (E === yo) E.corteOcr = null;
      if (worker) { try { worker.terminate(); } catch (_) { /* nada */ } }
      else if (pendiente) pendiente.then(function (w) { try { w.terminate(); } catch (_) { /* nada */ } }, function () { /* nada */ });
    }
  }

  // ── Revisión ──
  function opcionesSelect(valorActual) {
    var ocupado = {};
    E.existentes.forEach(function (d) { ocupado[d.tipo] = true; });
    var h = '<option value="pendiente"' + (valorActual === 'pendiente' ? ' selected' : '') + '>— Elige a qué casilla va —</option>';
    h += '<optgroup label="Checklist">';
    E.tipos.forEach(function (t) {
      h += '<option value="' + esc(t.tipo) + '"' + (valorActual === t.tipo ? ' selected' : '') + '>' +
        esc((t.icono ? t.icono + ' ' : '') + t.label + (ocupado[t.tipo] ? ' (reemplaza el actual)' : '')) + '</option>';
    });
    h += '</optgroup>';
    if (E.nuevas.length) {
      h += '<optgroup label="Categoría nueva de la empresa">';
      E.nuevas.forEach(function (l) {
        var v = 'nueva:' + l;
        h += '<option value="' + esc(v) + '"' + (valorActual === v ? ' selected' : '') + '>➕ ' + esc(l) + '</option>';
      });
      h += '</optgroup>';
    }
    h += '<option value="__otra">➕ Otra categoría nueva…</option>';
    h += '<option value="omitir"' + (valorActual === 'omitir' ? ' selected' : '') + '>🚫 No subir esta página</option>';
    return h;
  }

  function notaPagina(p) {
    var partes = [];
    if (p.valor === 'pendiente') {
      partes.push('<span class="cme-warn">' + (p.prop && p.prop.origen === 'ilegible'
        ? 'No se pudo leer (escaneo con poca calidad): mírala y elige la casilla.'
        : 'Sin identificar: elige la casilla.') + '</span>');
    }
    else if (p.prop && p.valor === p.prop.valor && p.prop.origen === 'texto') {
      partes.push(p.prop.confianza === 'alta' ? '<span class="cme-ok">Sugerido por el contenido.</span>' : '<span class="cme-warn">Sugerencia dudosa: revísala.</span>');
    } else if (p.prop && p.valor === p.prop.valor && p.prop.origen === 'continua') {
      partes.push('<span class="cme-warn">¿Continúa el documento anterior? Revísalo.</span>');
    }
    if (p.ident && p.ident.estado === 'coincide') partes.push('<span class="cme-ok">✔ CURP/RFC del trabajador.</span>');
    if (p.ident && p.ident.estado === 'distinta') {
      partes.push('<span class="cme-err">⚠ Trae ' + esc(p.ident.claves.slice(0, 2).join(', ')) + ', que no es la CURP/RFC de este trabajador.</span>');
    } else if (p.ident && p.ident.estado === 'sin_dato' && p.ident.claves.length && !E.trabajador.curp && !E.trabajador.rfc) {
      partes.push('<span>CURP/RFC leída: ' + esc(p.ident.claves.slice(0, 2).join(', ')) + '</span>');
    }
    if (p.valor && p.valor !== 'omitir' && p.valor !== 'pendiente' && E.existentes.some(function (d) { return d.tipo === p.valor; })) {
      partes.push('<span class="cme-warn">Ya hay un archivo en esa casilla: se reemplazará.</span>');
    }
    return partes.join('<br>');
  }

  function pintarRevision() {
    E.fase = 'revisar';
    var leidas = E.paginas.filter(function (p) { return p.ocr; }).length;
    var h = '';
    if (E.avisoOcr) h += '<div class="cme-nota cme-warn" style="margin-bottom:8px;">' + esc(E.avisoOcr) + '</div>';
    h += '<div style="font-size:12.5px;color:#555;margin-bottom:10px;">' + E.paginas.length + ' página(s)' +
      (leidas ? ', ' + leidas + ' leída(s) con OCR' : '') + '. Revisa cada una: las páginas con la misma casilla se juntan en un solo PDF. Toca la imagen para verla grande.</div>';
    h += '<div class="cme-rejilla" id="cme-rejilla">';
    E.paginas.forEach(function (p, i) {
      h += '<div class="cme-pag" data-i="' + i + '">' +
        '<img alt="Página ' + p.n + '" src="' + p.thumb + '" data-zoom="' + i + '">' +
        '<div style="font-size:11.5px;font-weight:600;">Página ' + p.n + ' <span style="font-weight:400;color:#888;">· ' + esc(p.archivo) + '</span></div>' +
        '<select data-sel="' + i + '" aria-label="Casilla de la página ' + p.n + '">' + opcionesSelect(p.valor) + '</select>' +
        '<div class="cme-nota" data-nota="' + i + '"></div></div>';
    });
    h += '</div><div class="cme-resumen" id="cme-resumen"></div>' +
      '<label style="display:flex;gap:8px;align-items:flex-start;margin-top:12px;font-size:12.5px;"><input type="checkbox" id="cme-confirmo" style="margin-top:2px;">' +
      '<span>Revisé las páginas y son documentos de <b>' + esc(E.trabajador.nombre) + '</b>.</span></label>' +
      '<label id="cme-confirmo-mal-lbl" style="display:none;gap:8px;align-items:flex-start;margin-top:6px;font-size:12.5px;" class="cme-err"><input type="checkbox" id="cme-confirmo-mal" style="margin-top:2px;">' +
      '<span>Hay páginas con una CURP/RFC distinta y aun así son de este trabajador (por ejemplo, el acta con los datos de los padres o un comprobante a nombre de un familiar).</span></label>' +
      '<div class="cme-pie"><span class="cme-nota" id="cme-falta"></span>' +
      '<button type="button" class="btn btn-outline btn-sm" id="cme-otro">Elegir otro archivo</button>' +
      '<button type="button" class="btn btn-primary" id="cme-subir" disabled>Subir</button></div>';
    cuerpo().innerHTML = h;

    var rej = document.getElementById('cme-rejilla');
    rej.addEventListener('change', function (e) {
      var i = e.target.getAttribute && e.target.getAttribute('data-sel');
      if (i == null) return;
      var p = E.paginas[+i];
      var v = e.target.value;
      if (v === '__otra') {
        var nombre = (prompt('Nombre de la nueva categoría (por ejemplo «Licencia federal de conductor»):') || '').trim().replace(/\s+/g, ' ');
        if (nombre.length < 3 || nombre.length > 80) { e.target.value = p.valor; return; }
        var existe = E.tipos.filter(function (t) { return normalizar(t.label) === normalizar(nombre); })[0];
        if (existe) v = existe.tipo;
        else { if (E.nuevas.indexOf(nombre) < 0) E.nuevas.push(nombre); v = 'nueva:' + nombre; }
        p.valor = v;
        refrescarSelects();
      } else {
        p.valor = v;
      }
      refrescarPagina(+i);
      refrescarResumen();
    });
    rej.addEventListener('click', function (e) {
      var i = e.target.getAttribute && e.target.getAttribute('data-zoom');
      if (i != null) zoom(+i);
    });
    document.getElementById('cme-confirmo').onchange = refrescarResumen;
    document.getElementById('cme-confirmo-mal').onchange = refrescarResumen;
    document.getElementById('cme-otro').onclick = function () { E.paginas = []; E.nuevas = []; E.avisoOcr = ''; pintarElegir(); };
    document.getElementById('cme-subir').onclick = subirTodo;
    E.paginas.forEach(function (_, i) { refrescarPagina(i); });
    refrescarResumen();
  }

  function refrescarSelects() {
    E.paginas.forEach(function (p, i) {
      var s = document.querySelector('#cme-modal [data-sel="' + i + '"]'); if (s) s.innerHTML = opcionesSelect(p.valor);
    });
  }
  function refrescarPagina(i) {
    var p = E.paginas[i];
    var card = document.querySelector('#cme-modal .cme-pag[data-i="' + i + '"]');
    if (!card) return;
    card.classList.toggle('pend', p.valor === 'pendiente');
    card.classList.toggle('omit', p.valor === 'omitir');
    card.classList.toggle('mal', !!(p.ident && p.ident.estado === 'distinta' && p.valor !== 'omitir'));
    var n = card.querySelector('[data-nota]'); if (n) n.innerHTML = notaPagina(p);
  }

  function refrescarResumen() {
    var ag = agrupar(E.paginas.map(function (p) { return { n: p.n, valor: p.valor }; }));
    var mal = E.paginas.filter(function (p) { return p.valor !== 'omitir' && p.ident && p.ident.estado === 'distinta'; });
    var h = '<div style="font-weight:700;margin-bottom:4px;">Se subirán ' + ag.grupos.length + ' documento(s)</div><ul style="margin:0;padding-left:18px;">';
    ag.grupos.forEach(function (g) {
      var etiqueta = etiquetaValor(g.valor, E.tipos);
      var extra = [];
      if (g.valor.indexOf('nueva:') === 0) extra.push('se crea la categoría');
      if (E.existentes.some(function (d) { return d.tipo === g.valor; })) extra.push('reemplaza el archivo actual');
      h += '<li><b>' + esc(etiqueta) + '</b>: página' + (g.paginas.length > 1 ? 's ' : ' ') + rangos(g.paginas) +
        (extra.length ? ' <span class="cme-warn">(' + extra.join('; ') + ')</span>' : '') + '</li>';
    });
    h += '</ul>';
    var omit = E.paginas.filter(function (p) { return p.valor === 'omitir'; }).map(function (p) { return p.n; });
    if (omit.length) h += '<div class="cme-nota">No se suben: ' + rangos(omit) + '.</div>';
    var r = document.getElementById('cme-resumen'); if (r) r.innerHTML = h;

    var lblMal = document.getElementById('cme-confirmo-mal-lbl');
    if (lblMal) lblMal.style.display = mal.length ? 'flex' : 'none';
    var ok = document.getElementById('cme-confirmo').checked;
    var okMal = !mal.length || document.getElementById('cme-confirmo-mal').checked;
    var falta = '';
    if (ag.pendientes.length) falta = 'Falta elegir la casilla de: página ' + rangos(ag.pendientes) + '.';
    else if (!ag.grupos.length) falta = 'No hay nada que subir.';
    else if (!ok) falta = 'Confirma que revisaste las páginas.';
    else if (!okMal) falta = 'Confirma las páginas con CURP/RFC distinta (o márcalas «No subir»).';
    document.getElementById('cme-falta').textContent = falta;
    var b = document.getElementById('cme-subir');
    b.disabled = !!falta;
    b.textContent = 'Subir ' + ag.grupos.length + ' documento' + (ag.grupos.length === 1 ? '' : 's');
  }

  function zoom(i) {
    var p = E.paginas[i];
    var z = document.createElement('div'); z.id = 'cme-zoom';
    z.innerHTML = '<img alt="Página ' + p.n + '">';
    document.body.appendChild(z);
    z.onclick = function () { z.remove(); };
    var img = z.querySelector('img'); img.src = p.thumb;
    lienzoGrande(p).then(function (c) { if (document.body.contains(z)) img.src = c.toDataURL('image/jpeg', 0.85); }).catch(function () { /* se queda la miniatura */ });
  }

  // ── Armar y subir ──
  async function armarPdf(paginas) {
    var L = await pdflib();
    var out = await L.PDFDocument.create();
    var cache = E.pdfCache || (E.pdfCache = new Map());
    for (var i = 0; i < paginas.length; i++) {
      var p = paginas[i];
      if (p.fuente.kind === 'pdf') {
        var src = cache.get(p.fuente.file);
        if (!src) { src = await L.PDFDocument.load(p.fuente.bytes, { ignoreEncryption: true }); cache.set(p.fuente.file, src); }
        var copia = await out.copyPages(src, [p.fuente.idx]);
        out.addPage(copia[0]);
      } else {
        var bytes = await leerBytes(p.fuente.file);
        var im = p.fuente.formato === 'png' ? await out.embedPng(bytes) : await out.embedJpg(bytes);
        var ancho = 595.28, k = ancho / im.width, alto = im.height * k;
        var pag = out.addPage([ancho, alto]);
        pag.drawImage(im, { x: 0, y: 0, width: ancho, height: alto });
      }
    }
    out.setTitle(nombreArchivo(paginas.etiqueta || 'Documento', E.trabajador.nombre).replace(/\.pdf$/, ''));
    out.setProducer('ClickLaboral.mx · carga masiva');
    var bytesOut = await out.save();
    return new Blob([bytesOut], { type: 'application/pdf' });
  }

  async function subirTodo() {
    var yo = E;
    var ctx = E.ctx;
    var ag = agrupar(E.paginas.map(function (p) { return { n: p.n, valor: p.valor }; }));
    if (ag.pendientes.length || !ag.grupos.length) return;
    var resumen = ag.grupos.map(function (g) { return '• ' + etiquetaValor(g.valor, E.tipos) + ' (pág. ' + rangos(g.paginas) + ')'; }).join('\n');
    if (!confirm('Se subirán ' + ag.grupos.length + ' documento(s) al expediente de ' + E.trabajador.nombre + ':\n\n' + resumen + '\n\n¿Continuar?')) return;

    E.subiendo = true;
    progreso('Subiendo documentos…', 0, false);
    var resultados = [];
    var creadas = {};
    for (var gi = 0; gi < ag.grupos.length; gi++) {
      if (E !== yo) return;
      var g = ag.grupos[gi];
      var etiqueta = etiquetaValor(g.valor, E.tipos);
      actualizarProgreso('Subiendo ' + (gi + 1) + ' de ' + ag.grupos.length + ': ' + etiqueta + '…', gi / ag.grupos.length);
      try {
        // Si alguien cambió de trabajador en la página mientras tanto, no seguimos.
        if (typeof ctx.trabajadorVigente === 'function' && ctx.trabajadorVigente() !== E.trabajador.id) {
          throw new Error('Se abrió otro trabajador en la página. Se detuvo la subida para no mezclar expedientes.');
        }
        var tipo = g.valor;
        if (tipo.indexOf('nueva:') === 0) {
          var nombre = tipo.slice(6);
          if (!creadas[nombre]) {
            var id = await ctx.crearTipo(nombre);
            if (!id) throw new Error('No se pudo crear la categoría «' + nombre + '».');
            creadas[nombre] = 'custom_' + id;
            E.tipos.push({ tipo: creadas[nombre], label: nombre, icono: '📎', personalizado: true });
            E.huboCambios = true;
          }
          tipo = creadas[nombre];
        }
        var pags = g.paginas.map(function (n) { return E.paginas[n - 1]; });
        pags.etiqueta = etiqueta;
        var blob = await armarPdf(pags);
        if (blob.size > MAX_BYTES_DOC) {
          throw new Error('El PDF de esta casilla pesa ' + (blob.size / 1048576).toFixed(1) + ' MB (máximo 10 MB). Reparte sus páginas en dos casillas o escanéalo con menor resolución.');
        }
        var ruta = construirRuta(E.clienteRfc, E.trabajador.id, tipo, Date.now());
        var up = await ctx.subir(ruta, blob, 'application/pdf');
        if (up && up.error) throw up.error;
        var ins = await ctx.insertar({
          trabajador_id: E.trabajador.id, cliente_rfc: E.clienteRfc, tipo: tipo,
          nombre_archivo: nombreArchivo(etiqueta, E.trabajador.nombre), storage_path: ruta
        });
        if (ins && ins.error) throw ins.error;
        E.huboCambios = true;
        // Primero se guarda el nuevo y después se quita el anterior: si algo falla, no se pierde nada.
        var viejos = E.existentes.filter(function (d) { return d.tipo === tipo; });
        var avisoViejo = '';
        for (var v = 0; v < viejos.length; v++) {
          try { await ctx.reemplazar(viejos[v]); } catch (e2) { avisoViejo = ' (no se pudo quitar el archivo anterior; bórralo a mano)'; }
        }
        E.existentes = E.existentes.filter(function (d) { return d.tipo !== tipo; }).concat([{ tipo: tipo }]);
        resultados.push({ ok: true, etiqueta: etiqueta, paginas: g.paginas, nota: avisoViejo, kb: Math.round(blob.size / 1024) });
      } catch (e) {
        resultados.push({ ok: false, etiqueta: etiqueta, paginas: g.paginas, error: (e && (e.message || e.error)) || String(e) });
        if (/otro trabajador/.test(String(e && e.message))) break;
      }
    }
    if (E !== yo) return;
    E.subiendo = false;
    actualizarProgreso(null, 1);
    pintarResultado(resultados);
  }

  function pintarResultado(res) {
    var ok = res.filter(function (r) { return r.ok; }).length;
    var h = '<div style="font-size:15px;font-weight:700;margin-bottom:8px;">' +
      (ok === res.length ? '✅ Listo: ' + ok + ' documento(s) en el expediente' : '⚠️ Se subieron ' + ok + ' de ' + res.length) + '</div><ul style="padding-left:18px;margin:0;">';
    res.forEach(function (r) {
      h += '<li style="margin:4px 0;">' + (r.ok ? '✅ ' : '❌ ') + '<b>' + esc(r.etiqueta) + '</b> (pág. ' + rangos(r.paginas) + ')' +
        (r.ok ? '<span class="cme-nota"> · ' + r.kb + ' KB' + esc(r.nota || '') + '</span>' : '<div class="cme-err" style="font-weight:400;">' + esc(r.error) + '</div>') + '</li>';
    });
    h += '</ul><div class="cme-pie"><button type="button" class="btn btn-primary" id="cme-fin">Cerrar y ver el expediente</button></div>';
    cuerpo().innerHTML = h;
    document.getElementById('cme-fin').onclick = function () { cerrar(); };
  }

  reglas.abrir = abrir;
  reglas.cerrar = cerrar;
  reglas._estado = function () { return E; };
  return reglas;
});
