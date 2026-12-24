/* assets/js/modulos-catalogo.js
 *
 * Catálogo de lo que ClickLaboral vende: SECCIONES (productos que se pueden
 * vender por separado y que forman el menú izquierdo del portal), MODULOS
 * (cada entrada del menú, la que el admin enciende o apaga por cliente) y
 * PAQUETES (combinaciones de secciones, de la entrada a lo más completo).
 *
 * Es la única fuente de verdad: lo usan el portal (menú, «Módulos y paquetes»,
 * aviso de módulo en desarrollo), el dashboard del admin (🧩 Módulos) y
 * netlify/functions/_modulos.js (valores por omisión y validación).
 * Script clásico en el navegador (window.ModulosCatalogo) y módulo de Node.
 *
 * Reglas:
 *  - Las claves de MODULOS son las que guarda la tabla cliente_modulos. Nunca
 *    cambies ni borres una clave existente: los cambios del admin de cada
 *    cliente quedarían sin efecto. Para renombrar, cambia solo `nombre`.
 *  - `default` = lo que el cliente ya tenía. Lo que ya se podía abrir desde el
 *    portal va encendido; lo nuevo, lo que usa IA de pago o lo que está en
 *    desarrollo va apagado y lo enciende el admin.
 *  - Cada módulo pertenece a una sola sección. En portal-cliente.html cada
 *    entrada del menú lleva data-modulo y va dentro del bloque
 *    data-seccion de su sección (tests/modulos-cliente.test.js lo revisa).
 *  - Los textos legales de los módulos en desarrollo son de referencia: antes
 *    de desarrollarlos, confírmalos contra el DOF y la norma vigente.
 */
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.ModulosCatalogo = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // estado: 'disponible' (se usa hoy), 'parcial' (se usa y tiene partes en
  // desarrollo) o 'desarrollo' (se puede mostrar y cotizar, aún no se usa).
  const SECCIONES = [
    {
      clave: 'panel', nombre: 'Panel principal', corto: 'Panel', icono: '⊞', estado: 'disponible', siempre: true,
      resumen: 'Inicio con el estado de cumplimiento de la empresa y las alertas de todos los módulos.',
      incluye: ['Inicio con semáforo y score de cumplimiento', 'Alertas de contratos, periodos de prueba, faltas y obligaciones', 'Mi cuenta: suscripción, datos del patrón y configuración'],
    },
    {
      clave: 'checador', nombre: 'Reloj checador y jornada laboral', corto: 'Reloj checador', icono: '⏱', estado: 'disponible',
      resumen: 'Registro de entradas, salidas y pausas con sello de servidor, listo para el registro electrónico de jornada de la STPS y la transición a 40 horas.',
      para: 'Cualquier empresa con personal. Es la entrada natural para 2027: la jornada máxima baja a 46 horas ese año y llega a 40 en 2030, y el registro electrónico de jornada empieza a ser obligatorio el 1 de mayo de 2027 para empresas de 251 trabajadores o más.',
      incluye: ['Checador digital en tablet o celular con NIP, foto opcional y geolocalización', 'Funciona sin internet y sincroniza al volver la conexión', 'Integración con relojes biométricos ZKTeco (ADMS)', 'Control de asistencias del día, faltas, retardos y actas de inasistencia', 'Registro electrónico de jornada STPS exportable (CSV, JSON y PDF)', 'Solicitudes de corrección del trabajador (bot de Telegram)', 'Transición a 40 horas: qué trabajadores exceden el tope de cada año', 'Análisis de jornada con IA (opcional)'],
      base: ['Art. 132 fr. XXXIV LFT y Disposiciones de la STPS sobre el registro electrónico de la jornada', 'Reforma de la jornada máxima semanal (transitorios: 48 h en 2026, 46 en 2027, 44 en 2028, 42 en 2029 y 40 en 2030)', 'Art. 804 LFT (controles de asistencia como prueba)'],
    },
    {
      clave: 'personal', nombre: 'Trabajadores y expedientes', corto: 'Trabajadores', icono: '👥', estado: 'disponible',
      resumen: 'Plantilla, expediente digital de cada trabajador, vacaciones y nómina en un solo lugar.',
      incluye: ['Expediente digital con checklist de documentos (INE, CURP, NSS, comprobante, contrato…)', 'Carga masiva de un PDF escaneado repartido por documento', 'Altas, bajas guiadas e importación por CSV', 'Tablero anual de vacaciones por antigüedad (Art. 76)', 'Lista de nómina y recibos de aguinaldo, PTU y vacaciones'],
      base: ['Art. 804 LFT (documentos que el patrón debe conservar)', 'Arts. 76, 80, 87 y 117 LFT'],
    },
    {
      clave: 'contratos', nombre: 'Contratos y documentos laborales', corto: 'Contratos', icono: '📝', estado: 'disponible',
      resumen: 'Generadores de contratos, cartas, actas, reglamentos y políticas con los datos de la empresa precargados.',
      incluye: ['Contratos indeterminado, determinado, prueba, capacitación y especiales', 'Contratos por sector', 'Cartas laborales, finiquitos, convenios y aviso de rescisión', 'Actas administrativas, reglamento interior y políticas internas', 'Plantillas personalizadas por cliente', 'Cláusulas y escritos con IA (opcional)'],
      base: ['Arts. 24, 25, 35, 39-A, 39-B, 47, 422-425 LFT'],
    },
    {
      clave: 'rh', nombre: 'Administración y Recursos Humanos', corto: 'Administración y RH', icono: '🧑‍💼', estado: 'disponible',
      resumen: 'Herramientas de gestión de personal: auditoría, selección, cálculos laborales y movimientos de plantilla.',
      incluye: ['Auditor virtual de cumplimiento laboral', 'Pruebas psicométricas', 'Calculadora laboral (finiquito, liquidación, vacaciones, antigüedad)', 'Historial de movimientos de plantilla y rotación'],
    },
    {
      clave: 'firmas', nombre: 'Firmas electrónicas', corto: 'Firmas', icono: '✍️', estado: 'disponible',
      resumen: 'Firma de contratos, recibos y documentos sin papel, con o sin constancia NOM-151.',
      incluye: ['Firma con constancia de conservación NOM-151 (AllSign, por créditos)', 'Firma en pantalla sin costo: liga personal, trazo y constancia', 'Nivel con identificación y selfie', 'Copia automática del documento firmado al expediente del trabajador'],
      base: ['Art. 89 y ss. CCom (firma electrónica)', 'Art. 1803 CCF (consentimiento por medios electrónicos)', 'NOM-151-SCFI-2016 (conservación de mensajes de datos)'],
    },
    {
      clave: 'noms', nombre: 'Cumplimiento NOM y STPS', corto: 'NOM y STPS', icono: '🛡', estado: 'parcial',
      resumen: 'Normas oficiales y obligaciones ante la STPS, con evidencias listas para una inspección.',
      incluye: ['NOM-035 (riesgo psicosocial) con evaluación y calificación automática', 'Comisiones mixtas (seguridad e higiene, capacitación, PTU, reglamento)', 'NOM-037 teletrabajo', 'Ley Silla', 'NOM sector transporte (autotransporte de carga)'],
      proximamente: ['Capacitación: plan y programas, constancias DC-3 y listas de asistencia'],
      base: ['NOM-035-STPS-2018, NOM-037-STPS-2023', 'Arts. 132, 153-A y ss. LFT', 'Reforma «Ley Silla» a la LFT (asientos con respaldo y descansos para el personal que trabaja de pie)'],
    },
    {
      clave: 'repse', nombre: 'REPSE y proveedores especializados', corto: 'REPSE', icono: '🏭', estado: 'disponible',
      resumen: 'Subcontratación de servicios especializados: diagnóstico, contratos y control mensual de proveedores.',
      para: 'Empresas que prestan o contratan servicios u obras especializadas.',
      incluye: ['Diagnóstico «¿Necesito REPSE?»', 'Contrato de servicios especializados', 'Gestor de proveedores REPSE: documentación mensual, vigencias y alertas'],
      base: ['Arts. 12 a 15 LFT (reforma de subcontratación 2021)', 'Art. 15-A y ss. LSS; Art. 29 Bis Ley del INFONAVIT'],
    },
    {
      clave: 'corporativo', nombre: 'Gobierno corporativo', corto: 'Corporativo', icono: '🏢', estado: 'disponible',
      resumen: 'La vida jurídica de la sociedad en orden: actas, asambleas, poderes, libros y escrituras.',
      incluye: ['Datos de la sociedad, socios y capital', 'Beneficiario controlador', 'Órganos de gobierno y poderes (vigencias y revocaciones)', 'Asambleas: convocatoria, lista de asistencia, acta y resoluciones unánimes', 'Verificación de actas y escrituras (protocolización e inscripción)', 'Libros corporativos: registro de acciones y variaciones de capital', 'Calendario de obligaciones corporativas'],
      base: ['Ley General de Sociedades Mercantiles', 'Arts. 21 y 36 CCom', 'Arts. 27-B y 32-B Quinquies CFF'],
    },
    {
      clave: 'activos', nombre: 'Protección de activos', corto: 'Protección de activos', icono: '🔐', estado: 'parcial',
      resumen: 'Proteger lo que la empresa tiene: bienes entregados al personal, cobranza, información confidencial y marcas.',
      incluye: ['Resguardo de herramientas, uniformes, equipo y vehículos', 'Cobranza: pagarés, requerimientos y convenios de adeudo', 'Contrato de mutuo, cartas poder y carta patronal', 'Confidencialidad, secretos industriales y prestación de servicios'],
      proximamente: ['Marcas y propiedad intelectual: registro ante el IMPI, vigencias, declaración de uso y derechos de autor'],
      base: ['Ley General de Títulos y Operaciones de Crédito (pagaré)', 'Ley Federal de Protección a la Propiedad Industrial (secretos industriales y marcas)', 'Art. 134 fr. XIII y 47 LFT'],
    },
    {
      clave: 'asesoria', nombre: 'Asesoría legal e IA', corto: 'Asesoría legal', icono: '⚖️', estado: 'disponible',
      resumen: 'Respuestas inmediatas con base legal y asesoría de abogados laboralistas.',
      incluye: ['Consultas legales con IA sobre la LFT', 'Solicitudes de asesoría al abogado con seguimiento'],
    },
    {
      clave: 'gerencial', nombre: 'Dirección y reportes gerenciales', corto: 'Gerencial', icono: '📊', estado: 'parcial',
      resumen: 'La foto ejecutiva: cumplimiento, riesgos, costos y tendencias de toda la empresa.',
      incluye: ['Mi compliance: semáforo por obligación', 'Reportes gerenciales (asistencia, rotación, nómina estimada, antigüedad)', 'Diagnóstico de cumplimiento STPS y LFT', 'Simulador de riesgo y exposición por despido', 'Motor de riesgo laboral con IA (opcional)'],
      proximamente: ['ROI del cumplimiento: riesgo y multas evitadas contra la inversión'],
    },
    {
      clave: 'imss', nombre: 'Seguridad social: IMSS e INFONAVIT', corto: 'IMSS e INFONAVIT', icono: '🏥', estado: 'desarrollo',
      resumen: 'Control de movimientos afiliatorios, salario base de cotización, prima de riesgo e incapacidades.',
      incluye: ['Calendario de altas, bajas y modificaciones de salario (plazos del Art. 15 LSS)', 'Integración del salario base de cotización (Art. 27 LSS) con los datos del expediente', 'Determinación anual de la prima de riesgo de trabajo (febrero)', 'Control de incapacidades y su efecto en asistencia y nómina', 'Créditos INFONAVIT y avisos de retención', 'Alertas de pagos bimestrales y mensuales'],
      base: ['Ley del Seguro Social', 'Ley del INFONAVIT', 'Reglamento de la LSS en materia de afiliación'],
    },
    {
      clave: 'contabilidad', nombre: 'Contabilidad y estrategia financiera', corto: 'Contabilidad y finanzas', icono: '📈', estado: 'desarrollo',
      resumen: 'El costo real de la plantilla, las provisiones laborales y el calendario fiscal, para decidir con números.',
      incluye: ['Costo laboral total por trabajador (salario, IMSS, INFONAVIT, impuesto estatal sobre nómina)', 'Provisiones de aguinaldo, vacaciones, prima vacacional y prima de antigüedad (NIF D-3)', 'Calendario fiscal del SAT: pagos provisionales, DIOT, declaración anual y PTU', 'Impacto en costo de la transición a 40 horas', 'Flujo de efectivo y presupuesto de personal', 'Indicadores para la dirección y escenarios de planeación lícita'],
      base: ['Código Fiscal de la Federación y Ley del ISR', 'Normas de Información Financiera (NIF D-3)'],
      nota: 'ClickLaboral no timbra nómina ni lleva la contabilidad: este módulo da cálculos y control para trabajar con el contador de la empresa.',
    },
    {
      clave: 'datos', nombre: 'Protección de datos personales', corto: 'Datos personales', icono: '🔏', estado: 'desarrollo',
      resumen: 'Cumplir la ley de datos personales con la información de trabajadores, clientes y proveedores.',
      incluye: ['Avisos de privacidad integral y simplificado por finalidad', 'Inventario de datos personales y de datos sensibles (biométricos, salud)', 'Consentimientos: foto del checador, huella, expediente médico', 'Atención de derechos ARCO con plazos', 'Contratos con encargados y registro de transferencias', 'Medidas de seguridad y bitácora de vulneraciones'],
      base: ['Ley Federal de Protección de Datos Personales en Posesión de los Particulares (nueva ley, DOF 20-03-2025)'],
    },
    {
      clave: 'pld', nombre: 'Prevención de lavado de dinero', corto: 'Antilavado (PLD)', icono: '🏦', estado: 'desarrollo',
      resumen: 'Cumplimiento de la Ley Antilavado para empresas que realizan actividades vulnerables.',
      incluye: ['Diagnóstico: ¿la empresa realiza actividades vulnerables? (Art. 17 LFPIORPI)', 'Alta en el portal del SAT y designación del responsable de cumplimiento', 'Expediente de identificación del cliente y del beneficiario controlador', 'Umbrales de identificación y de aviso por actividad, en UMA', 'Avisos mensuales e informes en ceros con recordatorio el día 17', 'Consulta contra listas de personas bloqueadas y PEP', 'Manual de políticas, capacitación y conservación de la información'],
      base: ['Ley Federal para la Prevención e Identificación de Operaciones con Recursos de Procedencia Ilícita (reforma de 2025) y su Reglamento', 'Reglas de carácter general de la SHCP'],
    },
    {
      clave: 'penal', nombre: 'Compliance penal y ética', corto: 'Compliance penal', icono: '⚖️', estado: 'desarrollo',
      resumen: 'Programa de cumplimiento para prevenir delitos dentro de la empresa y demostrar el «debido control».',
      incluye: ['Mapa de riesgos penales por área y puesto', 'Código de ética y de conducta', 'Canal de denuncias anónimo con seguimiento', 'Protocolo de investigación interna', 'Debida diligencia de proveedores y socios', 'Política de integridad y anticorrupción', 'Capacitación y evidencias del programa de cumplimiento'],
      base: ['Art. 421 del Código Nacional de Procedimientos Penales (responsabilidad penal de las personas jurídicas)', 'Art. 11 Bis del Código Penal Federal', 'Arts. 24 y 25 de la Ley General de Responsabilidades Administrativas (política de integridad)'],
    },
    {
      clave: 'ambiental', nombre: 'Compliance ambiental y ESG', corto: 'Ambiental', icono: '🌱', estado: 'desarrollo',
      resumen: 'Permisos, reportes y residuos bajo control, con indicadores de sostenibilidad para clientes e inversionistas.',
      incluye: ['Diagnóstico de obligaciones ambientales por giro y ubicación', 'Licencia Ambiental Única y Cédula de Operación Anual (COA)', 'Registro como generador de residuos peligrosos, manifiestos y plan de manejo', 'Descargas de aguas residuales y emisiones', 'Calendario de obligaciones federales, estatales y municipales', 'Programa interno de protección civil', 'Indicadores ESG (ambientales, sociales y de gobierno)'],
      base: ['Ley General del Equilibrio Ecológico y la Protección al Ambiente', 'Ley General para la Prevención y Gestión Integral de los Residuos', 'Ley General de Cambio Climático', 'NOM-052-SEMARNAT-2005 y NOM-001-SEMARNAT-2021'],
    },
  ];

  // Cada entrada del menú del portal. Las 20 primeras claves ya existían
  // (diciembre 2026): no se cambian.
  const MODULOS = [
    // Panel
    { clave: 'alertas',            nombre: 'Alertas',                          seccion: 'panel',       default: true },
    // Reloj checador
    { clave: 'checador',           nombre: 'Checador digital',                 seccion: 'checador',    default: true },
    { clave: 'asistencias',        nombre: 'Control de asistencias',           seccion: 'checador',    default: true },
    { clave: 'jornada_stps',       nombre: 'Registro de jornada STPS',         seccion: 'checador',    default: true },
    { clave: 'checador_red',       nombre: 'Relojes biométricos (ZKTeco)',     seccion: 'checador',    default: true },
    { clave: 'reforma40',          nombre: 'Transición a 40 horas',            seccion: 'checador',    default: true },
    { clave: 'analisis_jornada',   nombre: 'Análisis de jornada con IA',       seccion: 'checador',    default: false, ia: true },
    // Trabajadores
    { clave: 'expedientes',        nombre: 'Expedientes de trabajadores',      seccion: 'personal',    default: true },
    { clave: 'vacaciones',         nombre: 'Vacaciones',                       seccion: 'personal',    default: true },
    { clave: 'nomina',             nombre: 'Nómina y recibos',                 seccion: 'personal',    default: true },
    // Contratos
    { clave: 'generadores',        nombre: 'Generar documentos',               seccion: 'contratos',   default: true },
    { clave: 'contratos_sector',   nombre: 'Contratos por sector',             seccion: 'contratos',   default: true },
    { clave: 'biblioteca',         nombre: 'Políticas y reglamentos',          seccion: 'contratos',   default: true },
    { clave: 'generador_ia',       nombre: 'Cláusulas y escritos con IA',      seccion: 'contratos',   default: false, ia: true },
    // Administración y RH
    { clave: 'auditor',            nombre: 'Auditor virtual',                  seccion: 'rh',          default: true },
    { clave: 'psicometricas',      nombre: 'Pruebas psicométricas',            seccion: 'rh',          default: true },
    { clave: 'calculadora',        nombre: 'Calculadora laboral',              seccion: 'rh',          default: true },
    { clave: 'historial',          nombre: 'Historial de plantilla',           seccion: 'rh',          default: true },
    // Firmas
    { clave: 'firmas',             nombre: 'Firma con NOM-151 (AllSign)',      seccion: 'firmas',      default: true },
    { clave: 'firma_simple',       nombre: 'Firma en pantalla',                seccion: 'firmas',      default: true },
    // NOM y STPS
    { clave: 'nom035',             nombre: 'NOM-035',                          seccion: 'noms',        default: true },
    { clave: 'comisiones',         nombre: 'Comisiones mixtas',                seccion: 'noms',        default: true },
    { clave: 'nom037',             nombre: 'NOM-037 teletrabajo',              seccion: 'noms',        default: true },
    { clave: 'ley_silla',          nombre: 'Ley Silla',                        seccion: 'noms',        default: true },
    { clave: 'nomtransporte',      nombre: 'NOM transporte',                   seccion: 'noms',        default: false, extra: true },
    { clave: 'capacitacion',       nombre: 'Capacitación y DC-3',              seccion: 'noms',        default: false, estado: 'desarrollo',
      detalle: ['Diagnóstico de necesidades de capacitación', 'Plan y programas de capacitación (Arts. 153-A y ss. LFT)', 'Constancias de competencias DC-3 por trabajador, con folio', 'Listas de asistencia y evidencias de cada curso', 'Vinculación con la comisión mixta de capacitación', 'Alertas de cursos obligatorios por NOM'] },
    // REPSE
    { clave: 'repse_diagnostico',  nombre: '¿Necesito REPSE?',                 seccion: 'repse',       default: true },
    { clave: 'repse_contrato',     nombre: 'Contrato REPSE',                   seccion: 'repse',       default: true },
    { clave: 'repse_gestor',       nombre: 'Gestor de proveedores REPSE',      seccion: 'repse',       default: true },
    // Corporativo (sus apartados abren pestañas del mismo módulo)
    { clave: 'corporativo',        nombre: 'Gobierno corporativo',             seccion: 'corporativo', default: false },
    // Protección de activos
    { clave: 'resguardo',          nombre: 'Resguardo de bienes',              seccion: 'activos',     default: true },
    { clave: 'cobranza',           nombre: 'Cobranza, pagarés y mutuo',        seccion: 'activos',     default: true },
    { clave: 'confidencialidad',   nombre: 'Confidencialidad y secretos',      seccion: 'activos',     default: true },
    { clave: 'propiedad_intelectual', nombre: 'Marcas y propiedad intelectual', seccion: 'activos',    default: false, estado: 'desarrollo',
      detalle: ['Inventario de marcas, avisos y nombres comerciales', 'Vigencias de 10 años y recordatorio de renovación', 'Declaración de uso a los 3 años del registro', 'Derechos de autor de software, manuales y diseños (INDAUTOR)', 'Cláusulas de invenciones y obras hechas por el personal', 'Secretos industriales: inventario y medidas de protección'] },
    // Asesoría
    { clave: 'asistente',          nombre: 'Consultas legales',                seccion: 'asesoria',    default: true },
    { clave: 'solicitudes',        nombre: 'Solicitar asesoría',               seccion: 'asesoria',    default: true },
    // Gerencial
    { clave: 'compliance',         nombre: 'Mi compliance',                    seccion: 'gerencial',   default: true },
    { clave: 'reportes',           nombre: 'Reportes gerenciales',             seccion: 'gerencial',   default: true },
    { clave: 'diagnostico',        nombre: 'Diagnóstico de cumplimiento',      seccion: 'gerencial',   default: true },
    { clave: 'simulador',          nombre: 'Simulador de riesgo',              seccion: 'gerencial',   default: true },
    { clave: 'exposicion',         nombre: 'Exposición por despido',           seccion: 'gerencial',   default: true },
    { clave: 'motor_riesgo',       nombre: 'Motor de riesgo con IA',           seccion: 'gerencial',   default: false, ia: true },
    { clave: 'roi',                nombre: 'ROI del cumplimiento',             seccion: 'gerencial',   default: false, estado: 'desarrollo',
      detalle: ['Multas y condenas que el cumplimiento ayuda a evitar (multas de la LFT en UMA, salarios caídos hasta 12 meses)', 'Horas de RH ahorradas con la automatización', 'Comparativo contra la inversión en ClickLaboral', 'Reporte de una hoja para la dirección'] },
    // Módulos nuevos (en desarrollo): una entrada cada uno
    { clave: 'imss',               nombre: 'Movimientos y cuotas',                 seccion: 'imss',        default: false, estado: 'desarrollo' },
    { clave: 'contabilidad',       nombre: 'Costos y calendario fiscal',          seccion: 'contabilidad', default: false, estado: 'desarrollo' },
    { clave: 'datos_personales',   nombre: 'Avisos y consentimientos',   seccion: 'datos',       default: false, estado: 'desarrollo' },
    { clave: 'pld',                nombre: 'Programa antilavado',   seccion: 'pld',         default: false, estado: 'desarrollo' },
    { clave: 'penal',              nombre: 'Programa de cumplimiento',         seccion: 'penal',       default: false, estado: 'desarrollo' },
    { clave: 'ambiental',          nombre: 'Permisos y residuos',       seccion: 'ambiental',   default: false, estado: 'desarrollo' },
  ];
  // extra: opcional que se contrata aparte aunque se tenga la sección (IA de
  // pago o algo de un solo sector). Los paquetes no lo encienden ni lo apagan.
  for (const m of MODULOS) { if (!m.estado) m.estado = 'disponible'; if (m.ia) m.extra = true; m.extra = !!m.extra; }

  // Corporativo: apartados del menú que abren una pestaña del módulo.
  const CORP_APARTADOS = [
    ['resumen', '📅', 'Calendario de obligaciones'],
    ['sociedad', '🏢', 'Datos de la sociedad'],
    ['socios', '👥', 'Socios y beneficiario controlador'],
    ['organos', '🏛', 'Gobierno y poderes'],
    ['asambleas', '🗳', 'Actas de asamblea'],
    ['escrituras', '📜', 'Verificación de actas y escrituras'],
    ['libro', '📒', 'Libros de la empresa'],
  ];

  // Paquetes: cada uno incluye al anterior. Encienden los módulos
  // disponibles de sus secciones y apagan los de las demás; los que están en
  // desarrollo y los extra (IA, NOM transporte) no se tocan.
  const PAQUETES = [
    {
      clave: 'jornada40', nombre: 'Jornada 40', icono: '⏱',
      lema: 'Paquete de entrada para 2027: reloj checador, registro de jornada STPS y transición a 40 horas.',
      secciones: ['panel', 'checador'],
    },
    {
      clave: 'capital_humano', nombre: 'Capital humano', icono: '👥',
      lema: 'Jornada 40 + expedientes, vacaciones, nómina, contratos y asesoría legal.',
      secciones: ['panel', 'checador', 'personal', 'contratos', 'asesoria'],
    },
    {
      clave: 'cumplimiento', nombre: 'Cumplimiento laboral', icono: '🛡',
      lema: 'Capital humano + firmas electrónicas, NOM y STPS, administración de RH y reportes gerenciales.',
      secciones: ['panel', 'checador', 'personal', 'contratos', 'asesoria', 'firmas', 'noms', 'rh', 'gerencial'],
    },
    {
      clave: 'empresa', nombre: 'Empresa integral', icono: '🏢',
      lema: 'Cumplimiento laboral + gobierno corporativo, REPSE y protección de activos.',
      secciones: ['panel', 'checador', 'personal', 'contratos', 'asesoria', 'firmas', 'noms', 'rh', 'gerencial', 'corporativo', 'repse', 'activos'],
    },
    {
      clave: 'compliance360', nombre: 'Compliance 360', icono: '🌐',
      lema: 'Todo lo anterior + IMSS, contabilidad, datos personales, antilavado, compliance penal y ambiental, conforme se liberen.',
      secciones: SECCIONES.map(s => s.clave),
    },
  ];

  const porClave = (lista) => Object.fromEntries(lista.map(x => [x.clave, x]));
  const SECCION = porClave(SECCIONES);
  const MODULO = porClave(MODULOS);

  function modulosDeSeccion(seccion) { return MODULOS.filter(m => m.seccion === seccion); }

  // Lo que un paquete enciende o apaga
  function entraEnPaquetes(m) { return m.estado === 'disponible' && !m.extra; }

  // Estado de cada módulo para un paquete: { clave: true|false }. Los módulos
  // en desarrollo y los extra no aparecen (el paquete no los toca).
  function modulosDePaquete(claveP) {
    const p = PAQUETES.find(x => x.clave === claveP);
    if (!p) throw new Error('Paquete desconocido: ' + claveP);
    const res = {};
    for (const m of MODULOS) if (entraEnPaquetes(m)) res[m.clave] = p.secciones.includes(m.seccion);
    return res;
  }

  // ¿Qué tiene el cliente de una sección? 'completa' | 'parte' | 'ninguna'
  function estadoSeccion(seccion, efectivos) {
    const ms = modulosDeSeccion(seccion).filter(entraEnPaquetes);
    if (!ms.length) return modulosDeSeccion(seccion).some(m => efectivos && efectivos[m.clave]) ? 'parte' : 'ninguna';
    const on = ms.filter(m => efectivos && efectivos[m.clave]).length;
    return on === ms.length ? 'completa' : on ? 'parte' : 'ninguna';
  }

  return { SECCIONES, MODULOS, PAQUETES, CORP_APARTADOS, SECCION, MODULO, modulosDeSeccion, entraEnPaquetes, modulosDePaquete, estadoSeccion };
});
