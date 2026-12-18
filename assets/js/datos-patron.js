/* assets/js/datos-patron.js — datos del patrón (empresa o sucursal).
 *
 * Catálogo de campos, validación y textos. UMD: lo usan la función
 * /api/datos-patron, el panel «Datos del patrón» de Configuración del portal,
 * membrete.js y los recibos.
 *
 * Los datos se guardan en cliente_datos_patron (migración
 * 20261218110000_datos_patron.sql): RLS sin políticas, solo la función los lee
 * y escribe. En el navegador nunca se guardan en localStorage.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DatosPatron = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RFC_PM_PF = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

  // clave, etiqueta, grupo, máximo, tipo de limpieza/validación
  const CAMPOS = [
    { clave: 'razon_social',        etiqueta: 'Razón social',                grupo: 'empresa',  max: 200, obligatorio: true },
    { clave: 'rfc',                 etiqueta: 'RFC',                         grupo: 'empresa',  max: 13,  tipo: 'rfc' },
    { clave: 'registro_patronal',   etiqueta: 'Registro patronal IMSS',      grupo: 'empresa',  max: 11,  tipo: 'registro_patronal' },
    { clave: 'regimen_fiscal',      etiqueta: 'Régimen fiscal',              grupo: 'empresa',  max: 120 },
    { clave: 'actividad',           etiqueta: 'Actividad económica',         grupo: 'empresa',  max: 200 },
    { clave: 'calle',               etiqueta: 'Calle',                       grupo: 'domicilio', max: 120 },
    { clave: 'num_ext',             etiqueta: 'Número exterior',             grupo: 'domicilio', max: 20 },
    { clave: 'num_int',             etiqueta: 'Número interior',             grupo: 'domicilio', max: 20 },
    { clave: 'colonia',             etiqueta: 'Colonia',                     grupo: 'domicilio', max: 120 },
    { clave: 'cp',                  etiqueta: 'Código postal',               grupo: 'domicilio', max: 5,   tipo: 'cp' },
    { clave: 'municipio',           etiqueta: 'Municipio o alcaldía',        grupo: 'domicilio', max: 120 },
    { clave: 'estado',              etiqueta: 'Estado',                      grupo: 'domicilio', max: 60 },
    { clave: 'representante_legal', etiqueta: 'Representante legal',         grupo: 'contacto', max: 150 },
    { clave: 'cargo_representante', etiqueta: 'Cargo del representante',     grupo: 'contacto', max: 80 },
    { clave: 'telefono',            etiqueta: 'Teléfono',                    grupo: 'contacto', max: 30,  tipo: 'telefono' },
    { clave: 'email',               etiqueta: 'Correo',                      grupo: 'contacto', max: 120, tipo: 'email' },
    { clave: 'sitio_web',           etiqueta: 'Sitio web',                   grupo: 'contacto', max: 120 },
  ];
  const POR_CLAVE = Object.fromEntries(CAMPOS.map(c => [c.clave, c]));

  function quitarControl(s) {
    let out = '';
    for (const ch of String(s)) {
      const n = ch.charCodeAt(0);
      out += (n < 32 || n === 127) ? ' ' : ch;
    }
    return out;
  }

  // Normaliza: «Y54-12345-10-1» → «Y5412345101»
  function normalizarRegistroPatronal(s) {
    return String(s || '').toUpperCase().replace(/[\s.\-/]/g, '');
  }

  // Devuelve { datos, errores }. Solo conserva claves del catálogo; vacío = no se guarda.
  function validar(entrada) {
    const datos = {};
    const errores = [];
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) {
      return { datos, errores: ['Datos inválidos.'] };
    }
    for (const c of CAMPOS) {
      const crudo = entrada[c.clave];
      if (crudo === undefined || crudo === null) continue;
      if (typeof crudo !== 'string' && typeof crudo !== 'number') { errores.push(`${c.etiqueta}: valor inválido.`); continue; }
      let v = quitarControl(crudo).replace(/\s+/g, ' ').trim();
      if (!v) continue;
      if (/[<>]/.test(v)) { errores.push(`${c.etiqueta}: no use los caracteres < ni >.`); continue; }
      if (c.tipo === 'rfc') {
        v = v.toUpperCase().replace(/[\s-]/g, '');
        if (!RFC_PM_PF.test(v)) { errores.push('RFC: formato inválido (12 caracteres para persona moral, 13 para física).'); continue; }
      } else if (c.tipo === 'registro_patronal') {
        v = normalizarRegistroPatronal(v);
        if (!/^[A-Z0-9]\d{10}$/.test(v)) { errores.push('Registro patronal IMSS: deben ser 11 caracteres, una letra y 10 dígitos (por ejemplo Y5412345101).'); continue; }
      } else if (c.tipo === 'cp') {
        if (!/^\d{5}$/.test(v)) { errores.push('Código postal: deben ser 5 dígitos.'); continue; }
      } else if (c.tipo === 'telefono') {
        if (!/^[0-9+()\s.-]{7,30}$/.test(v)) { errores.push('Teléfono: solo números, espacios, +, ( ) y guiones.'); continue; }
      } else if (c.tipo === 'email') {
        v = v.toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { errores.push('Correo: formato inválido.'); continue; }
      }
      if (v.length > c.max) { errores.push(`${c.etiqueta}: máximo ${c.max} caracteres.`); continue; }
      datos[c.clave] = v;
    }
    return { datos, errores };
  }

  // «Calle 123 int. 4, Col. Centro, C.P. 44100, Guadalajara, Jalisco»
  function domicilioTexto(d) {
    d = d || {};
    const calle = [d.calle, d.num_ext].filter(Boolean).join(' ') + (d.num_int ? ' int. ' + d.num_int : '');
    return [
      calle.trim(),
      d.colonia ? 'Col. ' + d.colonia : '',
      d.cp ? 'C.P. ' + d.cp : '',
      d.municipio || '',
      d.estado || '',
    ].filter(Boolean).join(', ');
  }

  // Une lo guardado con respaldos en orden de prioridad. Cada respaldo:
  // { origen: 'checador'|'cartera'|'cuenta'|'clave', datos: {...} }
  function combinar(guardado, respaldos) {
    const datos = {};
    const origen = {};
    const g = (guardado && typeof guardado === 'object') ? guardado : {};
    for (const c of CAMPOS) {
      if (g[c.clave]) { datos[c.clave] = g[c.clave]; origen[c.clave] = 'guardado'; }
    }
    for (const r of (respaldos || [])) {
      if (!r || !r.datos) continue;
      const limpio = validar(r.datos).datos;
      for (const k of Object.keys(limpio)) {
        if (!datos[k]) { datos[k] = limpio[k]; origen[k] = r.origen; }
      }
    }
    return { datos, origen };
  }

  // Campos que faltan para un recibo de nómina o aguinaldo completo
  const MINIMOS_RECIBO = ['razon_social', 'rfc', 'registro_patronal', 'calle', 'cp', 'municipio', 'estado'];
  function faltantes(datos, lista) {
    return (lista || MINIMOS_RECIBO).filter(k => !(datos && datos[k])).map(k => POR_CLAVE[k].etiqueta);
  }

  return { CAMPOS, POR_CLAVE, RFC_PM_PF, validar, normalizarRegistroPatronal, domicilioTexto, combinar, faltantes, MINIMOS_RECIBO };
});
