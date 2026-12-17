/* assets/js/plantillas-cliente.js
 *
 * Contratos personalizados por cliente: valores predeterminados del
 * formulario y cláusulas propias (agregar, reemplazar u ocultar una cláusula
 * de la plantilla). Lo usan:
 *   - las páginas de contrato (se carga ANTES de edicion-libre.js con
 *     data-documento="<clave de la página>"): pide la configuración del
 *     cliente a /api/plantillas-cliente, llena los campos que el usuario no ha
 *     tocado y envuelve render() para ajustar el texto ya generado;
 *   - dashboard-compliance.html (catálogos para el editor del admin);
 *   - netlify/functions/plantillas-cliente.js (validación en el servidor).
 *
 * UMD sin dependencias. Lo puro (catálogos, validación, mezcla, numeración,
 * formato del texto) no toca el DOM y se prueba en Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlantillasCliente = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Catálogos ──────────────────────────────────────────────────────────────
  const DOCUMENTOS = [
    { clave: 'contratos',                   nombre: 'Todos los contratos' },
    { clave: 'contrato-indeterminado',      nombre: 'Contrato por tiempo indeterminado' },
    { clave: 'contrato-tiempo-determinado', nombre: 'Contrato por tiempo determinado' },
    { clave: 'contrato-prueba',             nombre: 'Contrato con periodo a prueba' },
    { clave: 'contrato-capacitacion',       nombre: 'Contrato de capacitación inicial' },
  ];
  const DOCS_CONTRATO = DOCUMENTOS.filter(d => d.clave !== 'contratos').map(d => d.clave);
  const IND = 'contrato-indeterminado', DET = 'contrato-tiempo-determinado', PRU = 'contrato-prueba', CAP = 'contrato-capacitacion';
  const TODOS = [IND, DET, PRU, CAP];

  // Campos que pueden tener valor predeterminado por cliente. Solo datos de la
  // empresa y condiciones de trabajo: nunca datos personales del trabajador ni
  // fechas. `docs` dice en qué contratos existe el campo.
  const CAMPOS = [
    { id: 'giro_empresa',      nombre: 'Giro de la empresa',            tipo: 'texto',  grupo: 'Patrón',  docs: [IND] },
    { id: 'imss_patron',       nombre: 'Registro patronal IMSS',        tipo: 'texto',  grupo: 'Patrón',  docs: TODOS },
    { id: 'domicilio_empresa', nombre: 'Domicilio de la empresa',       tipo: 'texto',  grupo: 'Patrón',  docs: TODOS },
    { id: 'rep_legal',         nombre: 'Representante legal',           tipo: 'texto',  grupo: 'Patrón',  docs: TODOS },
    { id: 'mem-tel',           nombre: 'Teléfono (membrete)',           tipo: 'texto',  grupo: 'Patrón',  docs: TODOS },
    { id: 'mem-email',         nombre: 'Correo (membrete)',             tipo: 'texto',  grupo: 'Patrón',  docs: TODOS },
    { id: 'mem-web',           nombre: 'Sitio web (membrete)',          tipo: 'texto',  grupo: 'Patrón',  docs: TODOS },
    { id: 'puesto',            nombre: 'Puesto',                        tipo: 'texto',  grupo: 'Puesto',  docs: TODOS },
    { id: 'actividades',       nombre: 'Actividades',                   tipo: 'area',   grupo: 'Puesto',  docs: [IND, DET, PRU] },
    { id: 'criterios',         nombre: 'Criterios de evaluación',       tipo: 'area',   grupo: 'Puesto',  docs: [PRU, CAP] },
    { id: 'programa',          nombre: 'Programa de capacitación',      tipo: 'area',   grupo: 'Puesto',  docs: [CAP] },
    { id: 'instructor',        nombre: 'Instructor',                    tipo: 'texto',  grupo: 'Puesto',  docs: [CAP] },
    { id: 'tipo_jornada',      nombre: 'Tipo de jornada',               tipo: 'opcion', grupo: 'Jornada', docs: [IND, DET], opciones: ['Diurna', 'Nocturna', 'Mixta', 'Reducida'] },
    { id: 'hora_entrada',      nombre: 'Hora de entrada',               tipo: 'hora',   grupo: 'Jornada', docs: TODOS },
    { id: 'hora_salida',       nombre: 'Hora de salida',                tipo: 'hora',   grupo: 'Jornada', docs: TODOS },
    { id: 'dias_descanso',     nombre: 'Días de descanso',              tipo: 'texto',  grupo: 'Jornada', docs: TODOS },
    { id: 'periodicidad',      nombre: 'Periodicidad de pago',          tipo: 'opcion', grupo: 'Salario', docs: TODOS, opciones: ['diario', 'semanal', 'quincenal', 'mensual'] },
    { id: 'forma_pago',        nombre: 'Forma de pago',                 tipo: 'opcion', grupo: 'Salario', docs: [IND, DET], opciones: ['Transferencia', 'Efectivo', 'Cheque'] },
    { id: 'vacaciones',        nombre: 'Días de vacaciones',            tipo: 'numero', grupo: 'Salario', docs: [IND, DET] },
    { id: 'prima_vac',         nombre: 'Prima vacacional (%)',          tipo: 'numero', grupo: 'Salario', docs: [IND, DET] },
    { id: 'fondo_ahorro',      nombre: 'Fondo de ahorro (%)',           tipo: 'numero', grupo: 'Salario', docs: [IND] },
    { id: 'vales',             nombre: 'Vales de despensa',             tipo: 'numero', grupo: 'Salario', docs: [IND] },
    { id: 'sgmm',              nombre: 'Seguro de gastos médicos',      tipo: 'opcion', grupo: 'Salario', docs: [IND], opciones: ['', 'si'] },
    { id: 'bono',              nombre: 'Bono',                          tipo: 'texto',  grupo: 'Salario', docs: [IND] },
    { id: 'cl_costo',                   nombre: 'Costo de la capacitación',            tipo: 'casilla', grupo: 'Cláusulas', docs: [CAP] },
    { id: 'cl_confidencial',            nombre: 'Confidencialidad',                    tipo: 'casilla', grupo: 'Cláusulas', docs: TODOS },
    { id: 'cl_exclusividad',            nombre: 'Exclusividad',                        tipo: 'casilla', grupo: 'Cláusulas', docs: [IND] },
    { id: 'cl_no_competencia',          nombre: 'No competencia',                      tipo: 'casilla', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'cl_herramientas',            nombre: 'Herramientas y equipo',               tipo: 'casilla', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'cl_nom035',                  nombre: 'NOM-035',                             tipo: 'casilla', grupo: 'Cláusulas', docs: TODOS },
    { id: 'cl_datos',                   nombre: 'Datos personales',                    tipo: 'casilla', grupo: 'Cláusulas', docs: TODOS },
    { id: 'cl_subcontratacion',         nombre: 'Servicios especializados (REPSE)',    tipo: 'casilla', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'cl_noncomp_post',            nombre: 'No competencia posterior',            tipo: 'casilla', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'noncomp_meses',              nombre: 'No competencia posterior: meses',     tipo: 'numero',  grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'noncomp_zona',               nombre: 'No competencia posterior: zona',      tipo: 'texto',   grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'noncomp_compensacion',       nombre: 'No competencia posterior: pago mensual', tipo: 'numero', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'cl_propiedad_intelectual',   nombre: 'Propiedad intelectual',               tipo: 'casilla', grupo: 'Cláusulas', docs: TODOS },
    { id: 'cl_movilidad',               nombre: 'Movilidad geográfica',                tipo: 'casilla', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'mov_radio',                  nombre: 'Movilidad: zona',                     tipo: 'texto',   grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'mov_aviso',                  nombre: 'Movilidad: días de aviso',            tipo: 'numero',  grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'cl_capacitacion_permanencia', nombre: 'Capacitación con permanencia',       tipo: 'casilla', grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'capper_meses',               nombre: 'Permanencia: meses',                  tipo: 'numero',  grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'capper_monto',               nombre: 'Permanencia: monto a reembolsar',     tipo: 'numero',  grupo: 'Cláusulas', docs: [IND, DET] },
    { id: 'cl_comisiones',              nombre: 'Comisiones y bonos',                  tipo: 'casilla', grupo: 'Cláusulas', docs: TODOS },
    { id: 'comisiones_detalle',         nombre: 'Comisiones: esquema',                 tipo: 'area',    grupo: 'Cláusulas', docs: TODOS },
    { id: 'cl_redes_sociales',          nombre: 'Redes sociales',                      tipo: 'casilla', grupo: 'Cláusulas', docs: TODOS },
    { id: 'ciudad_firma',      nombre: 'Ciudad de firma',               tipo: 'texto',  grupo: 'Firma',   docs: TODOS },
    { id: 'testigo1',          nombre: 'Testigo 1',                     tipo: 'texto',  grupo: 'Firma',   docs: TODOS },
    { id: 'testigo2',          nombre: 'Testigo 2',                     tipo: 'texto',  grupo: 'Firma',   docs: TODOS },
  ];
  const CAMPOS_POR_ID = Object.fromEntries(CAMPOS.map(c => [c.id, c]));

  // Cláusulas de cada plantilla (el texto que va después de «— » en el
  // título). tests/plantillas-cliente.test.js revisa que coincida con las páginas.
  const CLAUSULAS_PLANTILLA = {
    [IND]: ['Objeto', 'Fecha de inicio', 'Lugar de trabajo', 'Jornada de trabajo', 'Salario', 'Prestaciones de ley',
      'Prestaciones superiores a la ley', 'Confidencialidad', 'Exclusividad', 'No competencia', 'Herramientas y equipo',
      'NOM-035-STPS-2018', 'Datos personales', 'Servicios especializados', 'No competencia posterior al término del contrato',
      'Propiedad intelectual', 'Movilidad geográfica', 'Capacitación con permanencia mínima', 'Comisiones y bonos por desempeño',
      'Conducta en redes sociales', 'Reglamento interior', 'Rescisión y terminación', 'Jurisdicción'],
    [DET]: ['Objeto y causa del contrato', 'Vigencia', 'Lugar de trabajo', 'Jornada de trabajo', 'Salario',
      'Vacaciones y prima vacacional', 'Prestaciones mínimas de ley', 'Confidencialidad', 'No competencia', 'Herramientas y equipo',
      'NOM-035-STPS-2018', 'Datos personales', 'Servicios especializados', 'No competencia posterior al término del contrato',
      'Propiedad intelectual', 'Movilidad geográfica', 'Capacitación con permanencia mínima', 'Comisiones y bonos por desempeño',
      'Conducta en redes sociales', 'Reglamento interior y normativa interna', 'Solución de controversias'],
    [PRU]: ['Naturaleza del contrato y fundamento legal', 'Puesto y actividades a evaluar', 'Duración del período a prueba',
      'Criterios de evaluación', 'Consecuencias al término', 'Jornada de trabajo', 'Salario y prestaciones durante la prueba',
      'Confidencialidad', 'NOM-035-STPS-2018', 'Datos personales', 'Propiedad intelectual', 'Comisiones y bonos por desempeño',
      'Conducta en redes sociales', 'Declaración del trabajador', 'Jurisdicción'],
    [CAP]: ['Objeto y naturaleza del contrato', 'Duración', 'Programa de capacitación', 'Jornada', 'Salario y prestaciones',
      'Evaluación', 'Consecuencias al término', 'Costo de la capacitación', 'Confidencialidad', 'NOM-035-STPS-2018',
      'Datos personales', 'Propiedad intelectual', 'Comisiones y bonos por desempeño', 'Conducta en redes sociales',
      'Disposiciones supletorias'],
  };

  // Datos del formulario que se pueden usar dentro del texto de una cláusula
  // propia, escribiendo {{campo}}. Si el campo está vacío sale «[campo]».
  const VARIABLES = {
    empresa: 'Razón social', rep_legal: 'Representante legal', domicilio_empresa: 'Domicilio de la empresa',
    trabajador: 'Nombre del trabajador', puesto: 'Puesto', fecha_inicio: 'Fecha de inicio', salario: 'Salario',
    hora_entrada: 'Hora de entrada', hora_salida: 'Hora de salida', ciudad_firma: 'Ciudad de firma',
  };

  const ACCIONES = ['agregar', 'reemplazar', 'ocultar'];

  // ── Utilidades puras ───────────────────────────────────────────────────────
  function claveClausula(titulo) {
    return String(titulo || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  }

  function clausulasDe(documento) {
    const docs = documento === 'contratos' ? DOCS_CONTRATO : [documento];
    const vistas = new Map();
    for (const d of docs) {
      for (const t of (CLAUSULAS_PLANTILLA[d] || [])) {
        const k = claveClausula(t);
        if (!vistas.has(k)) vistas.set(k, { clave: k, titulo: t, docs: [] });
        vistas.get(k).docs.push(d);
      }
    }
    return [...vistas.values()];
  }

  const RE_TITULO = /^\s*([^.\s][^.]{0,40})\.\s*—\s*(.+?)\s*$/;
  function partirTitulo(texto) {
    const m = RE_TITULO.exec(String(texto || ''));
    return m ? { prefijo: m[1].trim(), nombre: m[2] } : null;
  }

  const UNIDADES = ['', 'Primera', 'Segunda', 'Tercera', 'Cuarta', 'Quinta', 'Sexta', 'Séptima', 'Octava', 'Novena'];
  const DECENAS = ['', 'Décima', 'Vigésima', 'Trigésima', 'Cuadragésima', 'Quincuagésima'];
  function ordinal(n) {
    if (n < 1 || n > 59) return String(n);
    const d = Math.floor(n / 10), u = n % 10;
    if (!d) return UNIDADES[u];
    return u ? `${DECENAS[d]} ${UNIDADES[u].toLowerCase()}` : DECENAS[d];
  }
  function romano(n) {
    const t = [[50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    let s = '';
    for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
    return s;
  }
  const esRomano = p => /^[IVXLC]+$/.test(p);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Texto plano de la cláusula → párrafos HTML. Línea en blanco = párrafo
  // nuevo; **texto** = negritas; {{campo}} = dato del formulario.
  function textoAHtml(texto, datos) {
    const d = datos || {};
    return String(texto || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).map(p => {
      let h = esc(p).replace(/\n/g, '<br>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      h = h.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (todo, k) => {
        if (!Object.prototype.hasOwnProperty.call(VARIABLES, k)) return todo;
        const v = String(d[k] || '').trim();
        return v ? `<strong>${esc(v)}</strong>` : `<span class="blank empty">[${esc(VARIABLES[k].toLowerCase())}]</span>`;
      });
      return `<div class="doc-p">${h}</div>`;
    }).join('');
  }

  // ── Validación (servidor y editor) ─────────────────────────────────────────
  function validarDocumento(doc) {
    if (!DOCUMENTOS.some(d => d.clave === doc)) throw new Error('Documento inválido.');
    return doc;
  }

  function validarValores(valores, documento) {
    if (!valores || typeof valores !== 'object' || Array.isArray(valores)) throw new Error('Valores inválidos.');
    const docs = documento === 'contratos' ? DOCS_CONTRATO : [documento];
    const limpio = {};
    for (const [k, v] of Object.entries(valores)) {
      const c = CAMPOS_POR_ID[k];
      if (!c) throw new Error('Campo desconocido: ' + String(k).slice(0, 40));
      if (!c.docs.some(d => docs.includes(d))) throw new Error('El campo «' + c.nombre + '» no existe en ese contrato.');
      if (v === null || v === '' || v === undefined) continue;              // vacío = sin valor predeterminado
      if (c.tipo === 'casilla') {
        if (typeof v !== 'boolean') throw new Error('«' + c.nombre + '» debe ser sí o no.');
        limpio[k] = v;
        continue;
      }
      const s = String(v).trim();
      if (s.length > 2000) throw new Error('«' + c.nombre + '» es demasiado largo.');
      if (c.tipo === 'hora' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new Error('«' + c.nombre + '» debe ser una hora HH:MM.');
      if (c.tipo === 'numero' && !/^\d{1,9}(\.\d{1,2})?$/.test(s)) throw new Error('«' + c.nombre + '» debe ser un número.');
      if (c.tipo === 'opcion' && !c.opciones.includes(s)) throw new Error('Opción inválida en «' + c.nombre + '».');
      if (s) limpio[k] = s;
    }
    return limpio;
  }

  function validarClausula(c, documento) {
    if (!c || typeof c !== 'object') throw new Error('Cláusula inválida.');
    const accion = String(c.accion || '');
    if (!ACCIONES.includes(accion)) throw new Error('Acción inválida.');
    const base = c.clausula_base ? String(c.clausula_base) : null;
    if (base && !clausulasDe(documento).some(x => x.clave === base)) throw new Error('Esa cláusula no existe en la plantilla.');
    if (accion !== 'agregar' && !base) throw new Error('Indique qué cláusula de la plantilla se reemplaza u oculta.');
    const titulo = c.titulo == null ? '' : String(c.titulo).replace(/\s+/g, ' ').trim();
    const texto = c.texto == null ? '' : String(c.texto).replace(/\r\n?/g, '\n').trim();
    if (accion === 'agregar' && titulo.length < 2) throw new Error('Escriba el título de la cláusula.');
    if (titulo.length > 200) throw new Error('El título es demasiado largo (máx. 200).');
    if (accion !== 'ocultar' && texto.length < 5) throw new Error('Escriba el texto de la cláusula.');
    if (texto.length > 20000) throw new Error('El texto es demasiado largo (máx. 20,000).');
    const orden = c.orden == null || c.orden === '' ? 100 : Number(c.orden);
    if (!Number.isInteger(orden) || orden < 0 || orden > 9999) throw new Error('Orden inválido.');
    return {
      accion,
      clausula_base: base,
      titulo: accion === 'ocultar' ? null : (titulo || null),
      texto: accion === 'ocultar' ? null : texto,
      orden,
      activo: c.activo !== false,
    };
  }

  // Une lo que aplica a un documento: valores de 'contratos' y luego los del
  // documento; primero el RFC base (sin -Snn) y luego la clave de la sucursal.
  // Lo que viene después gana.
  function combinar(filasValores, filasClausulas, clave, documento) {
    const base = String(clave).replace(/-S\d{2,3}$/, '');
    const rango = f => (f.cliente_rfc === clave && clave !== base ? 2 : 0) + (f.documento === documento ? 1 : 0);
    const aplica = f => (f.cliente_rfc === clave || f.cliente_rfc === base) && (f.documento === documento || f.documento === 'contratos');
    const valores = {};
    (filasValores || []).filter(aplica).sort((a, b) => rango(a) - rango(b)).forEach(f => Object.assign(valores, f.valores || {}));
    const clausulas = (filasClausulas || []).filter(f => aplica(f) && f.activo !== false)
      .sort((a, b) => rango(a) - rango(b) || (a.orden - b.orden) || String(a.creado_en || '').localeCompare(String(b.creado_en || '')));
    let ultima = '';
    for (const f of clausulas) if (String(f.actualizado_en || '') > ultima) ultima = String(f.actualizado_en);
    return { valores, clausulas, referencia: ultima ? referenciaDe(ultima) : null };
  }

  // 'AAAAMMDD-HHMM' en hora de la Ciudad de México
  function referenciaDe(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return null;
    const p = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).forEach(x => { p[x.type] = x.value; });
    return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}`;
  }

  // ── DOM: ajustar el contrato ya generado ───────────────────────────────────
  function aplicarAlDocumento(cont, cfg, datos) {
    if (!cont || !cfg || !cfg.clausulas || !cfg.clausulas.length) return { cambios: 0 };
    if (cont.querySelector('.cl-plantilla-ref')) return { cambios: 0 };    // ya aplicado a este render
    const doc = cont.ownerDocument;
    const numerados = () => [...cont.querySelectorAll('.doc-clause-title')].filter(t => partirTitulo(t.textContent));
    const originales = numerados();
    if (!originales.length) return { cambios: 0 };                         // aún no hay contrato (formulario vacío)
    const estilos = originales.map(t => esRomano(partirTitulo(t.textContent).prefijo) ? 'romano' : 'palabra');

    // Fin del cuerpo: el párrafo «…firman…» antes de las firmas, o las firmas
    const firmas = cont.querySelector('.doc-firma-grid');
    let cierre = firmas;
    if (firmas && firmas.previousElementSibling && firmas.previousElementSibling.matches('.doc-p')
        && /firma/i.test(firmas.previousElementSibling.textContent)) cierre = firmas.previousElementSibling;

    const cuerpo = titulo => {
      const els = [];
      let el = titulo.nextElementSibling;
      while (el && el !== cierre && !el.matches('.doc-clause-title') && !(firmas && el === firmas)) { els.push(el); el = el.nextElementSibling; }
      return els;
    };
    const buscar = clave => numerados().find(t => claveClausula(partirTitulo(t.textContent).nombre) === clave);
    const parrafos = html => { const t = doc.createElement('template'); t.innerHTML = html; return [...t.content.childNodes]; };

    let cambios = 0, renumerar = false;
    const anclas = new Map();
    for (const c of cfg.clausulas) {
      if (c.accion === 'ocultar') {
        const t = buscar(c.clausula_base);
        if (!t) continue;
        cuerpo(t).forEach(e => e.remove());
        t.remove();
        cambios++; renumerar = true;
      } else if (c.accion === 'reemplazar') {
        const t = buscar(c.clausula_base);
        if (!t) continue;
        cuerpo(t).forEach(e => e.remove());
        const p = partirTitulo(t.textContent);
        if (c.titulo) t.textContent = `${p.prefijo}. — ${c.titulo}`;
        t.setAttribute('data-cl-propia', 'reemplazo');
        let tras = t;
        parrafos(textoAHtml(c.texto, datos)).forEach(n => { tras.after(n); tras = n; });
        cambios++;
      } else {
        const t = doc.createElement('div');
        t.className = 'doc-clause-title';
        t.setAttribute('data-cl-propia', 'agregada');
        t.textContent = `X. — ${c.titulo}`;
        const nodos = [t, ...parrafos(textoAHtml(c.texto, datos))];
        let ref = null;
        if (c.clausula_base) {
          ref = anclas.get(c.clausula_base);
          if (!ref) { const b = buscar(c.clausula_base); if (b) { const cu = cuerpo(b); ref = cu.length ? cu[cu.length - 1] : b; } }
        }
        if (ref) { let tras = ref; nodos.forEach(n => { tras.after(n); tras = n; }); anclas.set(c.clausula_base, tras); }
        else if (cierre) nodos.forEach(n => cierre.before(n));
        else nodos.forEach(n => cont.appendChild(n));
        cambios++; renumerar = true;
      }
    }

    if (renumerar) {
      numerados().forEach((t, i) => {
        const p = partirTitulo(t.textContent);
        const estilo = estilos[Math.min(i, estilos.length - 1)];
        t.textContent = `${estilo === 'romano' ? romano(i + 1) : ordinal(i + 1)}. — ${p.nombre}`;
      });
    }
    if (cambios) {
      const r = doc.createElement('div');
      r.className = 'cl-plantilla-ref';
      r.setAttribute('style', 'margin-top:10px;font-size:8pt;color:#999;font-family:var(--font-ui,sans-serif);');
      r.textContent = 'Plantilla del cliente · versión ' + (cfg.referencia || 's/f');
      cont.appendChild(r);
    }
    return { cambios };
  }

  // Llena los campos que el usuario no ha tocado. `iniciales` guarda la opción
  // activa original de cada grupo de botones (tipo de jornada, forma de pago).
  function aplicarValores(doc, valores, iniciales) {
    let n = 0;
    for (const [id, v] of Object.entries(valores || {})) {
      const el = doc.getElementById(id);
      if (!el) continue;
      if (el.classList && el.classList.contains('toggle-group')) {
        const activa = el.querySelector('.toggle-opt.active');
        if (activa && iniciales && iniciales[id] !== undefined && activa.textContent.trim() !== iniciales[id]) continue;
        const op = [...el.querySelectorAll('.toggle-opt')].find(o => o.textContent.trim().toLowerCase() === String(v).toLowerCase());
        if (op && op !== activa) { op.click(); n++; }
        continue;
      }
      if (el.type === 'checkbox') {
        if (el.checked !== el.defaultChecked || el.checked === Boolean(v)) continue;
        el.checked = Boolean(v);
      } else if (el.tagName === 'SELECT') {
        const tocado = [...el.options].some(o => o.selected !== o.defaultSelected);
        if (tocado || el.value === String(v) || ![...el.options].some(o => o.value === String(v))) continue;
        el.value = String(v);
      } else {
        if (el.value !== el.defaultValue || el.value === String(v)) continue;
        el.value = String(v);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      n++;
    }
    return n;
  }

  // ── Arranque en una página de contrato ─────────────────────────────────────
  const SB_URL = 'https://hpzgqaplrywwjuvrzhcp.supabase.co';
  const SB_LLAVE_PUBLICA = 'sb_publishable_1g8US8iFJ8CxnSaF_4MHgA_gqyyAr3W';

  async function sesion() {
    try {
      if (typeof window.supabase !== 'undefined' && window.supabase.createClient) {
        const sb = window.supabase.createClient(SB_URL, SB_LLAVE_PUBLICA);
        const { data } = await sb.auth.getSession();
        if (data && data.session) return data.session;
      }
    } catch (_) { /* sin supabase-js: probar el almacenamiento */ }
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (/^sb-.*-auth-token$/.test(k)) { const s = JSON.parse(localStorage.getItem(k)); if (s && s.access_token) return s; }
      }
    } catch (_) { /* almacenamiento bloqueado */ }
    return null;
  }

  function claveCliente(s) {
    try {
      const url = new URLSearchParams(location.search).get('rfc');
      if (url) return url.toUpperCase().trim();
    } catch (_) { /* sin URL */ }
    const meta = (s && s.user && s.user.user_metadata) || {};
    if (meta.tipo === 'despacho') {
      try { const g = JSON.parse(sessionStorage.getItem('cl_gestion') || 'null'); return g && g.rfc ? String(g.rfc).toUpperCase() : null; }
      catch (_) { return null; }
    }
    return meta.rfc ? String(meta.rfc).toUpperCase().trim() : null;
  }

  function datosFormulario(doc) {
    const d = {};
    for (const k of Object.keys(VARIABLES)) { const el = doc.getElementById(k); if (el && el.value) d[k] = el.value; }
    return d;
  }

  function aviso(doc, cfg, clave, nValores) {
    const hoja = doc.getElementById('doc-preview');
    if (!hoja) return;
    let a = doc.getElementById('cl-plantilla-aviso');
    if (!a) {
      a = doc.createElement('div');
      a.id = 'cl-plantilla-aviso';
      a.setAttribute('style', 'margin:0 0 10px;padding:8px 12px;border:1px solid #99f6e4;background:#f0fdfa;color:#115e59;border-radius:8px;font:12px/1.4 var(--font-ui,sans-serif);');
      const st = doc.createElement('style');
      st.textContent = '@media print{#cl-plantilla-aviso{display:none!important}}';
      doc.head.appendChild(st);
      hoja.parentNode.insertBefore(a, hoja);
    }
    const partes = [];
    if (cfg.clausulas.length) partes.push(cfg.clausulas.length + (cfg.clausulas.length === 1 ? ' cláusula propia' : ' cláusulas propias'));
    if (nValores) partes.push(nValores + (nValores === 1 ? ' valor predeterminado aplicado' : ' valores predeterminados aplicados'));
    a.textContent = '📝 Plantilla de ' + clave + ': ' + partes.join(' · ') + (cfg.referencia ? ' (versión ' + cfg.referencia + ')' : '') + '.';
  }

  // Se llama al cargar el script (antes que edicion-libre.js, que envuelve
  // render() en DOMContentLoaded y así queda por fuera: en modo edición libre
  // no se vuelve a generar nada). Después pide la plantilla del cliente.
  function iniciar(opciones) {
    const doc = document;
    const documento = opciones && opciones.documento;
    if (!documento || typeof window.render !== 'function') return Promise.resolve(null);

    let cfg = null;
    const original = window.render;
    window.render = function () {
      const r = original.apply(this, arguments);
      try { if (cfg) aplicarAlDocumento(doc.getElementById('doc-preview'), cfg, datosFormulario(doc)); }
      catch (e) { if (window.console) console.warn('plantilla del cliente', e); }
      return r;
    };

    const cargar = async () => {
      const iniciales = {};
      doc.querySelectorAll('.toggle-group[id]').forEach(g => { const a = g.querySelector('.toggle-opt.active'); iniciales[g.id] = a ? a.textContent.trim() : ''; });
      const s = await sesion();
      const clave = claveCliente(s);
      if (!s || !clave) return null;
      let r;
      try {
        r = await fetch('/api/plantillas-cliente?rfc=' + encodeURIComponent(clave) + '&documento=' + encodeURIComponent(documento),
          { headers: { Authorization: 'Bearer ' + s.access_token } });
      } catch (_) { return null; }
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      if (!j || ((!j.clausulas || !j.clausulas.length) && !Object.keys(j.valores || {}).length)) return null;
      cfg = { clausulas: j.clausulas || [], referencia: j.referencia || null };
      const n = aplicarValores(doc, j.valores || {}, iniciales);
      aviso(doc, cfg, clave, n);
      window.render();
      return { clave, cfg, valores: n };
    };
    return new Promise(res => {
      const ir = () => cargar().then(res, () => res(null));   // sin plantilla: el contrato queda como siempre
      if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ir);
      else ir();
    });
  }

  let listo = Promise.resolve(null);
  if (typeof document !== 'undefined' && document.currentScript) {
    const documento = document.currentScript.getAttribute('data-documento');
    if (documento) listo = iniciar({ documento });
  }

  return {
    DOCUMENTOS, DOCS_CONTRATO, CAMPOS, CLAUSULAS_PLANTILLA, VARIABLES, ACCIONES,
    claveClausula, clausulasDe, partirTitulo, ordinal, romano, esc, textoAHtml,
    validarDocumento, validarValores, validarClausula, combinar, referenciaDe,
    aplicarAlDocumento, aplicarValores, iniciar,
    listo: () => listo,
  };
}));
