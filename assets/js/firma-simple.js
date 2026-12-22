// assets/js/firma-simple.js — firma en pantalla (firma electrónica simple).
//
// Reglas compartidas (UMD) entre el portal (panel «Firma en pantalla»), la
// página pública firmar.html y las funciones firma-simple.js /
// firma-simple-publico.js: texto de conformidad, validación de firmantes,
// teléfonos para WhatsApp y mensajes para compartir la liga.
//
// Dos niveles (los elige quien envía el documento):
//   · simple     → firma dibujada, nombre escrito y texto aceptado.
//   · identidad  → además, foto de la identificación (frente obligatorio,
//                  reverso opcional) y una selfie. Sin reconocimiento facial:
//                  las fotos son evidencia para revisión humana.
//
// Si cambias un texto de conformidad, SUBE SU VERSIÓN: cada firma guarda el
// texto exacto que se mostró y su versión.

(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.FirmaSimple = fabrica();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TEXTO_VERSION = 'v1-2026-12';
  const TEXTO_VERSION_IDENTIDAD = 'v1-2026-12-id';
  const MAX_FIRMANTES = 10;
  const MAX_PDF_BYTES = 4 * 1024 * 1024;   // la función recibe el PDF en base64 (límite de Netlify ~6 MB)
  const MAX_FIRMA_BYTES = 300 * 1024;      // PNG de la firma dibujada
  const DIAS_LIGA = 30;
  const MAX_FOTO_BYTES = 1536 * 1024;      // cada foto (el navegador la reduce a JPEG de ~1600 px)
  const MIN_FOTO_BYTES = 4 * 1024;

  const NIVELES = {
    simple: 'Firma en pantalla',
    identidad: 'Con identificación y selfie',
  };

  // Fotos del nivel «identidad», en el orden en que se piden
  const EVIDENCIAS = {
    identificacion_frente: { nombre: 'Identificación (frente)', obligatoria: true },
    identificacion_reverso: { nombre: 'Identificación (reverso)', obligatoria: false },
    selfie: { nombre: 'Selfie', obligatoria: true },
  };

  function limpiar(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }

  // Sin acentos ni mayúsculas, para comparar el nombre escrito con el registrado.
  function normalizarNombre(v) {
    return limpiar(v, 200).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-ZÑ0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  }

  function textoConformidad(titulo, nombre, nivel) {
    const base = 'Yo, ' + limpiar(nombre, 150) + ', declaro que revisé completo el documento «' + limpiar(titulo, 200) +
      '» y que la firma que dibujo es mía. Acepto firmarlo por medios electrónicos y que esta firma, junto con el ' +
      'registro de la fecha y hora del servidor, la dirección IP, el aparato desde el que firmo y la huella digital ' +
      '(SHA-256) del documento, tenga para mí los mismos efectos que mi firma autógrafa.';
    if (nivel !== 'identidad') return base;
    return base + ' Declaro que la identificación oficial que fotografío es mía y está vigente, y que la selfie es mía ' +
      'y la tomo en este momento. Autorizo que ambas fotos se guarden como evidencia de esta firma; solo las consulta ' +
      'quien me envió el documento.';
  }

  function versionTexto(nivel) { return nivel === 'identidad' ? TEXTO_VERSION_IDENTIDAD : TEXTO_VERSION; }

  function validarNivel(v) {
    const nivel = v == null || v === '' ? 'simple' : String(v);
    return NIVELES[nivel] ? { nivel, error: null } : { nivel: null, error: 'Nivel de firma no válido.' };
  }

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  // Teléfono mexicano para wa.me: 10 dígitos → 52XXXXXXXXXX. Acepta +52, 521 y espacios.
  function telefonoWhatsApp(v) {
    let d = String(v || '').replace(/\D/g, '');
    if (d.length === 13 && d.startsWith('521')) d = '52' + d.slice(3);
    if (d.length === 10) d = '52' + d;
    return /^\d{11,15}$/.test(d) ? d : '';
  }

  function validarFirmantes(lista) {
    const errores = [];
    const firmantes = [];
    if (!Array.isArray(lista) || !lista.length) return { firmantes, errores: ['Agregue al menos una persona que firme.'] };
    if (lista.length > MAX_FIRMANTES) return { firmantes, errores: ['Máximo ' + MAX_FIRMANTES + ' firmantes por documento.'] };
    const vistos = new Set();
    lista.forEach((f, i) => {
      const n = i + 1;
      const nombre = limpiar(f && f.nombre, 150);
      const rol = limpiar(f && f.rol, 80);
      const email = limpiar(f && f.email, 200).toLowerCase();
      const telefono = limpiar(f && f.telefono, 30);
      if (nombre.length < 2) errores.push('Firmante ' + n + ': escriba el nombre completo.');
      if (email && !EMAIL.test(email)) errores.push('Firmante ' + n + ': el correo no es válido.');
      if (telefono && !telefonoWhatsApp(telefono)) errores.push('Firmante ' + n + ': el teléfono debe tener 10 dígitos.');
      const clave = normalizarNombre(nombre);
      if (clave && vistos.has(clave)) errores.push('Firmante ' + n + ': ' + nombre + ' está repetido.');
      vistos.add(clave);
      firmantes.push({ nombre, rol: rol || null, email: email || null, telefono: telefono || null, orden: n });
    });
    return { firmantes, errores };
  }

  function validarTitulo(t) {
    const titulo = limpiar(t, 200);
    return titulo.length ? { titulo, error: null } : { titulo, error: 'Escriba el nombre del documento.' };
  }

  function mensajeLiga(titulo, nombre, empresa, liga) {
    return 'Hola ' + limpiar(nombre, 150).split(' ')[0] + ', ' + (limpiar(empresa, 200) || 'la empresa') +
      ' te envía «' + limpiar(titulo, 200) + '» para tu firma electrónica. Revísalo y fírmalo desde esta liga personal ' +
      '(no la compartas): ' + liga;
  }

  function ligaWhatsApp(telefono, mensaje) {
    const t = telefonoWhatsApp(telefono);
    return 'https://wa.me/' + t + '?text=' + encodeURIComponent(mensaje);
  }

  function ligaCorreo(email, titulo, mensaje) {
    return 'mailto:' + encodeURIComponent(email || '') + '?subject=' + encodeURIComponent('Documento para firma: ' + limpiar(titulo, 200)) +
      '&body=' + encodeURIComponent(mensaje);
  }

  const ESTADOS = {
    pendiente: 'Pendiente', completo: 'Firmado por todos', rechazado: 'Rechazado', cancelado: 'Cancelado', firmado: 'Firmado',
  };

  const EVENTOS = {
    creado: 'Documento creado', liga_generada: 'Liga nueva generada', abierto: 'Abrió la liga', firmado: 'Firmó',
    rechazado: 'Rechazó', cancelado: 'Documento cancelado', completado: 'Firmado por todos',
    identidad_consultada: 'Consultó las fotos de identidad',
  };

  return {
    TEXTO_VERSION, TEXTO_VERSION_IDENTIDAD, MAX_FIRMANTES, MAX_PDF_BYTES, MAX_FIRMA_BYTES, MAX_FOTO_BYTES, MIN_FOTO_BYTES,
    DIAS_LIGA, ESTADOS, EVENTOS, NIVELES, EVIDENCIAS,
    limpiar, normalizarNombre, textoConformidad, versionTexto, validarNivel, telefonoWhatsApp, validarFirmantes, validarTitulo,
    mensajeLiga, ligaWhatsApp, ligaCorreo,
  };
}));
