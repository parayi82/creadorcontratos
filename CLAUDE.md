# CLAUDE.md

Guía para trabajar en este repo (ClickLaboral.mx). Se actualiza con hallazgos verificados contra producción, no con suposiciones.

## Checador digital / registro de asistencias

Auditado y verificado directamente contra la base de datos de Supabase en producción (septiembre 2026). Antes de tocar `asistencias`, `checador.html`, `asistencias-vacaciones.html` o `netlify/functions/reporte-asistencias.js`, lee esto:

**Qué es realmente inmutable y qué no:**
- **No existe** ningún trigger que bloquee editar o borrar un registro de `asistencias`, ni siquiera los que vienen del checador digital (`fuente = 'checador'` o `'adms'`). La "inmutabilidad" es solo una convención en el código cliente de `checador.html` (evita reinsertar una entrada del día), no una restricción de base de datos.
- Lo que sí existe: **cada UPDATE/DELETE queda auditado**. El trigger `trg_auditar_asistencias` → `fn_auditar_asistencias()` escribe la fila completa anterior (quién, cuándo, valores previos) en `asistencias_bitacora` antes de permitir el cambio. Esa tabla tiene RLS que bloquea escritura directa — solo el trigger (`SECURITY DEFINER`) puede insertar ahí. No es "no se puede editar", es "no se puede editar sin dejar rastro permanente".
- Los triggers reales sobre `asistencias` son `trg_auditar_asistencias` (auditoría), `trg_sellar_marcaciones` (sello de servidor por marcación, aplicado y verificado en producción el 2 de noviembre de 2026) y `trg_reconciliar_asistencia` (genera/cierra actas de inasistencia y alertas — el "motor central", `fn_reconciliar_asistencia()` en `20260902000002_motor_asistencias.sql`).

**`marcaciones` — registro inmutable de checadas (noviembre 2026, migración `20261102000000_marcaciones_inmutables.sql`; confirmar que se aplicó en producción):**
- Esta tabla **sí es inmutable de verdad**, a diferencia de `asistencias`. Tiene un renglón por checada (`entrada`, `inicio_pausa`, `fin_pausa`, `salida`), y los triggers `trg_marcaciones_inmutables`/`trg_marcaciones_no_truncate` bloquean UPDATE/DELETE/TRUNCATE para **todos**, incluido `service_role`. `trg_marcaciones_sellar` fuerza `ts_servidor = now()` y quién la registró. `hora_dispositivo` (TIMESTAMP local) es solo la hora que declaró la tablet o el ZKTeco.
- Las correcciones son **contra-asientos**: `corregir_marcacion(p_motivo, p_anula_id | p_trabajador_id+p_fecha+p_tipo+p_hora_declarada)` inserta una `anulacion` (apunta a la original vía `anula_id`) o una marcación faltante con `fuente='correccion'`, siempre con motivo obligatorio. Nada se borra. Todavía no hay UI para esto: hoy solo se llama por RPC.
- **El kiosco escribe solo vía `registrar_marcacion(...)`** (`SECURITY DEFINER`, `EXECUTE` solo para `authenticated`). Hace cuatro cosas: valida el acceso (mismo criterio que la política `acceso_asistencias`: RFC propio, despacho o admin), valida el **NIP en el servidor**, valida la secuencia (no hay pausa sin entrada ni doble entrada; las jornadas abiertas antes de esta tabla se infieren de `asistencias`) y limita la fecha a ayer/hoy/mañana. En la misma transacción actualiza el **resumen** en `asistencias` (entrada → insert/update, salida → `hora_salida`; las pausas viven solo en `marcaciones`). `asistencias` sigue siendo la tabla que leen el motor de faltas, actas, calendario y reportes.
- `checador.html` detecta si la tabla existe. Si no existe, usa el flujo anterior (insert/update directo a `asistencias`, sin botón de pausa). `adms.js` guarda cada línea del ATTLOG en `marcaciones` (códigos ZK 0/4 entrada, 1/5 salida, 2 inicio de pausa, 3 fin de pausa), y la restricción `marcaciones_dedup` evita duplicados cuando el reloj reenvía lotes.
- **Bug del ZKTeco (corregido en noviembre 2026)**: el reloj manda las checadas del día en varios lotes y `adms.js` hacía upsert en `asistencias` con lo que traía solo ese lote. Un lote con únicamente la salida escribía `hora_entrada = null` y **borraba la entrada** ya registrada, y una entrada posterior pisaba a la primera. Ahora `adms.js` lee los renglones existentes y combina con `_adms-merge.js` (`combinarAsistencia`): entrada = la más temprana, salida = la más tardía, nunca escribe null encima de un dato y no escribe si nada cambió. Si la lectura previa falla, no escribe nada. Pruebas: `node tests/adms-merge.test.js` (con `ADMS_PATH=<otra versión>` corre la simulación contra otro handler). Los días afectados antes del fix se pueden reconstruir desde `asistencias_bitacora`, que guarda la fila anterior a cada UPDATE.
- **Sin FK a `trabajadores`/`clientes` a propósito**: borrar un trabajador o un cliente no debe arrastrar la evidencia (Art. 804 LFT).
- Trampa encontrada al probar: una expresión de autorización como `rfc = jwt.rfc OR ... OR jwt.role = 'admin'` da **NULL** (no false) cuando el JWT no trae `role`. En RLS eso se trata como false, pero en PL/pgSQL `IF NOT <NULL>` **no entra** al bloque y deja pasar. Por eso `fn_puede_operar_cliente` usa `coalesce(..., false)` y los checks usan `IS NOT TRUE`. Cuida esto en cualquier función `SECURITY DEFINER` nueva.

**Foto al checar (noviembre 2026, migración `20261103000000_fotos_checador.sql`; confirmar que se aplicó en producción):**
- **No hay reconocimiento facial automático.** La foto es evidencia para revisión humana, con su SHA-256 guardado en `marcaciones.foto_sha256`. Tampoco hay "huella" en el kiosco, a propósito: WebAuthn en una tablet compartida acepta cualquier huella registrada en el aparato, así que no identifica al trabajador. La huella real por persona es el ZKTeco (ADMS). Huella/Face ID solo tendría sentido en un modo personal en el celular de cada trabajador, que aún no existe.
- `checador_config.foto_modo` por empresa: `apagada` (default si no hay fila), `opcional` o `obligatoria`. Se cambia desde el panel de asistencias ("📷 Foto al checar", debajo de "Abrir Checador Digital"). RLS: `fn_puede_operar_cliente` (por eso esa función tiene `GRANT EXECUTE` a `authenticated`; las políticas de Storage también la usan).
- `consentimientos_trabajador`: solo-agregar (inmutable, igual que `marcaciones`). Guarda el texto exacto mostrado (`CONSENT_FOTO_TEXTO`/`CONSENT_FOTO_VERSION` en `checador.html`), si se confirmó con NIP (`con_nip`) y el sello de servidor. Revocar = renglón nuevo con `acepta=false`; vigente = último renglón. Se escribe solo vía `registrar_consentimiento(...)`. Si cambias el texto, **sube la versión**. Ojo: si el trabajador no tiene NIP, cualquiera frente al kiosco puede aceptar por él (`con_nip=false` lo deja visible).
- Bucket privado `checadas` (JPEG, máx. 1 MB), ruta `<cliente_rfc>/<trabajador_id>/<fecha>/<uuid>.jpg`. Políticas solo INSERT/SELECT: **sin UPDATE/DELETE** (no se puede sobrescribir ni borrar desde la app). El kiosco sube con `upsert:false` **antes** de llamar a `registrar_marcacion`, y la RPC valida modo, consentimiento vigente, que la ruta empiece con la carpeta del trabajador, que el hash tenga formato SHA-256 y que el objeto exista. `ux_marcaciones_foto_path` impide reutilizar una foto. Si la RPC rechaza la checada, la foto subida queda huérfana en el bucket (raro: el NIP y la secuencia se validan antes en el cliente).
- `registrar_marcacion` ahora tiene **11 parámetros**: se hizo `DROP` de la firma de 8 para no dejar dos sobrecargas. Las llamadas sin parámetros de foto siguen funcionando igual. `checador.html` solo manda parámetros de foto si `checador_config` existe; si no, el flujo es el mismo de antes.
- `marcaciones.foto_estado`: `tomada` | `sin_camara` | `permiso_denegado` | `sin_consentimiento` | `error` | NULL (modo apagado). Se ve en el visor "Checadas del día" (modal del día en `asistencias-vacaciones.html`, con miniaturas por URL firmada) y en el expediente exportable.
- **Encabezados de Netlify**: hasta noviembre 2026, `netlify.toml` mandaba en todo el sitio `Permissions-Policy: camera=(), geolocation=()`, lo que **bloqueaba en silencio la cámara y también la geolocalización del checador** (`geo_lat`/`geo_lng` probablemente quedaban siempre NULL desde el kiosco). Se cambió a `camera=(self), geolocation=(self)`. Si alguien vuelve a "endurecer" ese encabezado, rompe ambas cosas.
- `getUserMedia` y `crypto.subtle` solo existen en contexto seguro (HTTPS). En `http://` el kiosco registra `sin_camara`.
- Limitación conocida: la ruta usa el RFC tal cual. Un RFC con `Ñ` podría ser rechazado por Storage, que solo acepta ciertos caracteres en las rutas. En modo opcional eso deja la checada como `error`; en modo obligatorio, esa empresa no podría checar. El bucket `expedientes` ya usa el RFC en sus rutas, igual que este.

**Columnas de sello de tiempo:**
- `registrado_ts` es el sello de tiempo del servidor del **alta del registro** (`TIMESTAMPTZ DEFAULT now()`, fijada por Postgres en el INSERT, no depende del reloj del dispositivo). Es la que usa el código: `reporte-asistencias.js` y `asistencias-vacaciones.html` (expediente exportable Art. 804 LFT) la incluyen como evidencia de mayor fuerza probatoria que `hora_entrada`/`hora_salida` (que sí vienen del `new Date()` del navegador del trabajador — ver `checador.html`).
- **Sello por marcación (noviembre 2026, migración `20261101000000_sello_servidor_marcaciones.sql`)**: `registrado_ts` solo cubre el INSERT, así que la **salida** (un UPDATE de `hora_salida`) nunca tenía sello de servidor propio, y una entrada del checador escrita sobre un registro ya existente heredaba el `registrado_ts` de la captura previa. Se agregaron `entrada_ts`/`salida_ts`, que fija el trigger `trg_sellar_marcaciones` (`BEFORE INSERT OR UPDATE`) con `now()` cada vez que cambia `hora_entrada`/`hora_salida`; en cualquier otro UPDATE conserva el valor anterior, así que el cliente no los puede escribir ni falsificar vía API. `hora_entrada`/`hora_salida` quedan como "hora declarada por el dispositivo". El reporte y el expediente exportable muestran las tres columnas de sello. **Verificado en producción (2 nov 2026)**: entrada nueva del kiosco → `entrada_ts` 2 s después de la hora de la tablet; salida al día siguiente → `salida_ts` correcto y `entrada_ts` intacto. Ojo: `hora_salida` es `TIME` sin fecha, así que una salida al día siguiente (turno nocturno o jornada larga) se ve "antes" de la entrada; `salida_ts` es lo que desambigua el día real. Históricos: solo se rellenó `entrada_ts = registrado_ts` en registros `fuente='checador'` sin ninguna entrada en la bitácora (el único caso donde el valor es exacto); los demás quedan en NULL a propósito.
- Existió una columna duplicada `hora_servidor` (misma idea, otra migración, nunca usada por ningún código de la app) — **se eliminó** en septiembre 2026 (migración `20260912000000_drop_hora_servidor_duplicado.sql`). Si ves referencias viejas a `hora_servidor` en comentarios de migraciones anteriores, son historia — no la recrees.
- `geo_lat`/`geo_lng` (geolocalización del checado) también se capturan y están incluidas en el reporte exportable desde septiembre 2026.

**Scripts SQL sueltos en la raíz del repo (fuera de `supabase/migrations/`):**
- El repo tiene varios `sql-*.sql` en la raíz y en `_db/` que son en su mayoría mirrors o borradores manuales para correr en el SQL Editor de Supabase. **No asumas que están aplicados en producción solo porque existen en el repo.** Ya se encontró y eliminó uno (`sql-auditoria-asistencias.sql`) que definía un trigger de inmutabilidad dura y una tabla de auditoría (`asistencias_audit`) que **nunca se ejecutaron** — quedó huérfano generando información falsa sobre las protecciones reales del sistema.
- Antes de confiar en un script suelto sin fecha reciente ni referencias desde el código de la app, verifica contra la base de datos real:
  ```sql
  SELECT tgname, tgenabled, pg_get_triggerdef(oid)
  FROM pg_trigger WHERE tgrelid = '<tabla>'::regclass AND NOT tgisinternal;
  ```
  `supabase/migrations/` (con timestamp) es la fuente de verdad de lo que debería estar aplicado; los `sql-*.sql` sueltos no lo son necesariamente.

**Este entorno no tiene acceso directo a Supabase** (sin credenciales en variables de entorno, sin conector MCP de base de datos). Cualquier migración nueva se agrega como archivo en `supabase/migrations/` y se le pide al usuario que la corra manualmente en el SQL Editor, con una consulta de verificación al final.

## Registro electrónico de jornada STPS y bot de Telegram (diciembre 2026, migración `20261217000000_registro_jornada_stps.sql`, aplicada en producción el 17 dic 2026: verificado 2 triggers nuevos, una sola `registrar_marcacion` con `p_sin_conexion`, 0 faltas futuras, las 4 columnas del trabajador y RLS activo en las 3 tablas nuevas)

**Fuente**: «Disposiciones de carácter general… del Registro Electrónico de la Jornada Laboral» (Art. 132 fr. XXXIV LFT, DOF 16-12-2026, en vigor el 1 ene 2027; obligatorio para 251+ trabajadores desde el 1 may 2027, 51-250 en 2029, 11-50 en 2030; micro exentas). **No se pudo leer el texto oficial**: la red de este entorno no llega al DOF. Todo salió de resúmenes de prensa y despachos; si alguien consigue el texto, revisa los datos obligatorios y el formato de exportación contra él.

- **Qué pide y dónde está**:
  - Datos del patrón (razón social, RFC, registro patronal): `checador_config.razon_social`/`registro_patronal`, pestaña «Datos del patrón» del modal 🗂️ «Registro de jornada STPS» en `asistencias-vacaciones.html`. Si no hay, usa `despacho_clientes` y el RFC sin `-Snn`.
  - Del trabajador: nombre, **CURP** (nueva, validada en el formulario y con CHECK `NOT VALID`), puesto, **modalidad** (presencial/teletrabajo/híbrida) y **exceptuado** (`registro_exento` + motivo: confianza o dirección con libertad de horario, agentes de comercio, tripulaciones). Los exceptuados salen del registro, pero no de los límites de jornada.
  - Por día: inicio, término, pausas, horas ordinarias y extra, incidencia, origen, sellos de servidor, si fue sin conexión y las correcciones con su motivo. Cálculo único en `assets/js/jornada-stps.js` (UMD: lo usan la página y el bot). Horas ordinarias = hasta la jornada pactada (o 8 h); las extra capturadas por RH mandan. Tope semanal de la reforma: 48 h (2026), 46, 44, 42, 40 (2030).
  - Exportación CSV (con BOM y protección contra fórmulas), JSON (`formato`, `version`) y PDF (imprimir). Sale de `/api/reporte-asistencias` con `incluir_bajas: true` (trabajadores dados de baja dentro del periodo). Los días sin registro en el descanso del trabajador salen como «Día de descanso»; los futuros o fuera de la relación laboral no salen.
  - Inalterable con historial: ya lo era (`marcaciones` solo-agregar + `asistencias_bitacora`).
  - **Registro alternativo**: `marcaciones.sin_conexion` y `registrar_marcacion` con 12 parámetros (`p_sin_conexion`, se hizo `DROP` de la de 11). Sin conexión acepta hasta 3 días atrás (en línea, 1) y exige la hora original. En modo foto obligatoria, una checada sin conexión entra sin foto con `foto_estado = 'sin_conexion'`.
  - **Corrección a petición del trabajador** dentro de 15 días: tabla `solicitudes_correccion_jornada` (no se borra; solo cambia de pendiente a aceptada/rechazada). La crea `solicitar_correccion_jornada` (solo `service_role`: la llama el bot) y RH la resuelve con `resolver_correccion_jornada`, que al aceptar inserta la marcación `correccion` con el motivo y actualiza el resumen. Pestaña «Correcciones» del modal, con contador en el menú.
  - Conservación (último año de la relación + 1 año): no se borra nada de `marcaciones`; no hay purga automática.
- **Kiosco sin conexión** (`checador.html`): sin internet la checada va a `localStorage` (`cl_checador_cola_v1`) con su hora y el NIP (el servidor lo valida al integrar). Se integra sola al volver la red (evento `online` y cada minuto), en orden. 23505 = ya integrada. Lo que el servidor rechace va a `cl_checador_rechazadas_v1` (sin NIP) y se muestra en el aviso para que RH lo capture; nunca se descarta en silencio. Si falta la migración, reintenta con la firma anterior. La instantánea `cl_checador_kiosco_v1` (incluye NIP, igual que lo que el kiosco ya descarga) permite arrancar sin red. `sw-checador.js` (v2) cachea también supabase-js. Prueba: `node tests/checador-sin-conexion.test.js` (`CHECADOR_PATH=`; la versión anterior falla 9 de 10).
- **Bot de Telegram** (`netlify/functions/telegram-bot.js`, `telegram-vincular.js`, `_telegram.js`):
  - El trabajador solo ve lo suyo: `/hoy`, `/checadas [n]`, `/semana`, `/vacaciones` (Art. 76 reformado), `/aguinaldo` (estimado, 15 días proporcionales), `/corregir <fecha> <texto>`, `/solicitudes`, `/desvincular`. Recibe un aviso en cada checada del kiosco (si tiene menos de 15 min) y cuando RH resuelve su corrección. Las checadas del ZKTeco (ADMS) todavía no avisan.
  - Vinculación: RH genera en el panel (botón 📲 Telegram del trabajador) un código de un solo uso de 8 caracteres, válido 24 h; se guarda su SHA-256 en `telegram_codigos`. El trabajador escribe `/vincular CODIGO` o abre `t.me/<bot>?start=CODIGO`. Máximo 5 intentos de código por hora por chat.
  - Tablas `telegram_vinculos` y `telegram_codigos`: RLS sin políticas y `REVOKE ALL` a `anon`/`authenticated`; solo las funciones con `service_role`.
  - El webhook compara `X-Telegram-Bot-Api-Secret-Token` en tiempo constante; sin `TELEGRAM_WEBHOOK_SECRET` responde 401. Solo chats privados; siempre responde 200 a Telegram.
  - **Variables en Netlify** (las pone el usuario; nunca en el repo): `TELEGRAM_BOT_TOKEN` (de @BotFather), `TELEGRAM_WEBHOOK_SECRET` (texto aleatorio, solo `A-Z a-z 0-9 _ -`, hasta 256), `TELEGRAM_BOT_USERNAME` (sin @). Después, un admin llama una vez a `POST /api/telegram-vincular {accion:'configurar_webhook'}` (registra el webhook y los comandos). Sin token, todo lo de Telegram se apaga sin romper el panel ni el kiosco.
  - `netlify.toml` empaqueta `assets/js/jornada-stps.js` con las funciones (`included_files`).
- **Alertas de días que no han pasado** (causa encontrada y corregida):
  - `contrato-prueba.html` y `contrato-capacitacion.html` programan alertas con `fecha_alerta` futura, y `mis-alertas`, el portal, `despacho-resumen` y `fn_resumen_matriz` las mostraban de inmediato. Ahora todas filtran `fecha_alerta <= hoy` (hora de México). Las alertas siguen guardándose con su fecha y aparecen el día que toca.
  - El navegador calculaba «hoy» con `toISOString()` (UTC): después de las 18:00 era mañana, y el Control diario escribía faltas en el día siguiente. `asistencias-vacaciones.html` usa `isoLocal()` y el portal usa `Intl` con `America/Mexico_City`. Funciones: `_fecha-mx.js` (`hoyCDMX`).
  - En la base: trigger `trg_asistencias_sin_faltas_futuras` rechaza faltas con fecha futura (los permisos, vacaciones e incapacidades futuras sí se permiten). La migración borra las faltas futuras que ya existían (quedan en la bitácora) y resuelve sus alertas.
  - `fn_reconciliar_asistencia` ignoraba la falta de **hoy**: ahora solo ignora días futuros, así que una falta que RH marca hoy sí genera acta y alerta.
  - **Expediente del trabajador, «Actas de inasistencia pendientes» (18 dic 2026)**: los renglones rojos «No se registró entrada en el checador digital — esperando justificación» no son actas de la base: los arma la página (`detectarFaltasSinRegistro`). Esa función también marca los días de descanso y los festivos del mes completo (pasados y futuros) para pintar el calendario, y `renderPendientes` los listaba todos como faltas: salían el domingo siguiente o Navidad. Ahora la lista solo toma `status === 'sin_registro'`. De paso, ayer quedaba fuera (comparaba el mediodía del día contra ayer a las 00:00); ahora compara la fecha como texto contra hoy. Prueba: los 3 casos «pendientes/calendario» de `tests/registro-jornada-navegador.test.js` (con reloj fijo; la versión anterior muestra 27, 25 y 20 dic y le falta ayer).
  - `notificaciones-laborales` decía «Aguinaldo 2025» fijo y excluía a quien no tenía un año (el Art. 87 da aguinaldo proporcional).
- **Turno partido**: las columnas `hora_entrada_habitual_2`/`hora_salida_habitual_2` y `hora_entrada_2`/`hora_salida_2` venían solo de `sql-turno-mixto.sql`; la migración las agrega con `IF NOT EXISTS`.
- Pruebas: `node tests/registro-jornada.test.js`, `node tests/registro-jornada-navegador.test.js` (`AV_PATH=`), `node tests/checador-sin-conexion.test.js`. La migración se probó en PostgreSQL 16 con stubs de `auth`/`storage` (aplica dos veces; 31 casos: faltas futuras, acta de hoy, limpieza, sin conexión, foto obligatoria, correcciones, RLS, matriz, Telegram).

## Contratos personalizados por cliente (diciembre 2026, migración `20261218000000_plantillas_cliente.sql`, aplicada en producción el 17 dic 2026: verificado `rls_activo = true` en las 3 tablas, 0 políticas y 8 triggers)

Antes, cualquier cambio al texto de un contrato afectaba a todos los clientes. Ahora el admin puede personalizar los contratos de un cliente o de una sucursal sin tocar la plantilla general. **No pongas `if (rfc === …)` dentro de las páginas**: todo va por aquí.

- **Qué se puede**:
  1. Valores predeterminados del formulario: domicilio, representante, horario, días de descanso, periodicidad, testigos, ciudad de firma, cláusulas marcadas, etc.
  2. Agregar una cláusula propia, al final (antes de las firmas) o después de una cláusula de la plantilla.
  3. Reemplazar el texto (y opcionalmente el título) de una cláusula de la plantilla, u ocultarla.
- **Dónde**: dashboard-compliance → botón «📝 Contratos» (tabla de clientes, búsqueda de acceso, Gestión) o 📝 en cada sucursal de una matriz. Se elige «Todos los contratos» o uno en particular. Lo del contrato particular gana a «todos», y lo de la sucursal (`RFC-Snn`) gana a lo del RFC base, que también hereda.
- **Contratos conectados**: `contrato-indeterminado`, `contrato-tiempo-determinado`, `contrato-prueba` y `contrato-capacitacion`. Faltan `contrato-repse` (sus títulos son «CLÁUSULA X.-», otro formato) y `contratos-especiales`/`contratos-nuevos` (varias funciones `render`).
- **Archivos**:
  - `assets/js/plantillas-cliente.js` (UMD): catálogos (`DOCUMENTOS`, `CAMPOS`, `CLAUSULAS_PLANTILLA`, `VARIABLES`), validación, mezcla y la parte de la página. Lo cargan los contratos, el dashboard y la función (`included_files` en `netlify.toml`).
  - `netlify/functions/plantillas-cliente.js` (`/api/plantillas-cliente`): `GET ?rfc=&documento=` para cualquier sesión con `puedeAccederRFC`; `POST` solo admin (`leer`, `guardar_valores`, `guardar_clausula`, `historial`). Sin la migración, el GET responde vacío y el contrato sale como siempre.
- **Cómo se aplica en la página**: el script va **antes** de `edicion-libre.js` con `data-documento="<página>"`. Envuelve `render()` al cargar (edición libre la envuelve después en `DOMContentLoaded` y queda por fuera, así que en modo edición no se regenera nada) y ajusta el HTML ya generado:
  - La clave de una cláusula es el título después de «— » sin acentos (`claveClausula`: «Jurisdicción» → `jurisdiccion`).
  - Ocultar quita el título y sus párrafos; reemplazar cambia los párrafos; agregar inserta antes del párrafo «…firman…» o después de la cláusula elegida.
  - Si se oculta o agrega, renumera todo conservando el estilo de cada posición (palabras y luego romanos, como estaban).
  - Imprime al final «Plantilla del cliente · versión AAAAMMDD-HHMM» (último cambio aplicado, hora de México) y muestra un aviso arriba del contrato que no se imprime.
  - Los valores solo llenan campos que el usuario no ha tocado (`value === defaultValue`, casillas, selects y botones de opción).
  - Texto de la cláusula: línea en blanco = párrafo, `**negritas**`, `{{trabajador}}`, `{{empresa}}`… (lista en `VARIABLES`). Todo se escapa: no se acepta HTML.
- **Si cambias una plantilla** (un título de cláusula o un campo): actualiza `CLAUSULAS_PLANTILLA`/`CAMPOS`. `tests/plantillas-cliente.test.js` compara los catálogos contra las páginas y falla si no coinciden. Si cambias el **título** de una cláusula, las personalizaciones que la usaban dejan de encontrarla (quedan sin efecto, no rompen el contrato).
- **Base**: `plantillas_cliente_valores` (un renglón por cliente y documento), `plantillas_cliente_clausulas` y `plantillas_cliente_bitacora`. RLS sin políticas y `REVOKE` a `anon`/`authenticated`: solo `service_role`. No se borran (trigger): una cláusula se desactiva. `version` la sube el trigger cuando cambia el contenido, y cada versión queda en la bitácora (solo-agregar, incluso para `service_role`; pestaña «Historial»). El trigger impide mover un renglón a otro cliente o documento. Probada en PostgreSQL 16 (aplica dos veces).
- **Limitación**: el sistema no revisa el contenido legal del texto del cliente; el modal lo advierte.
- Pruebas: `node tests/plantillas-cliente.test.js` (catálogos, reglas, función con Supabase simulado y migración) y `node tests/plantillas-cliente-navegador.test.js` (los 4 contratos sin y con plantilla, y de punta a punta: el admin guarda en el dashboard y el contrato lo aplica con la función real; `CONTRATOS_DIR=` corre contra otras páginas, `PLANT_CAPTURAS=<carpeta>` guarda capturas).

## Carga masiva al expediente (diciembre 2026)

Un PDF escaneado (o varias fotos) con CURP, INE, RFC, NSS, comprobante de domicilio, etc. se separa por páginas y se reparte en las casillas del checklist del trabajador (`documentos_identidad`). Botón «📚 Carga masiva» en Expediente → Documentos de `asistencias-vacaciones.html` (`abrirCargaMasivaExpediente`).

- **Todo pasa en el navegador** (`assets/js/carga-masiva-expediente.js`, UMD): pdf.js separa y dibuja las páginas, pdf-lib arma un PDF por casilla, y Tesseract (OCR en español) lee los escaneos. Las imágenes de las identificaciones **no se mandan a ningún servicio externo**; solo suben los PDF finales, por las mismas funciones que la subida individual. Versiones fijas en `LIBS` (cdnjs/jsdelivr). La primera lectura descarga unos 6 MB.
- **Propone, no decide**: reglas por frase (`REGLAS`: «Constancia de situación fiscal» → RFC, «Licencia federal» → categoría propia, etc.). Una página sin frase reconocible que sigue a otra del mismo archivo se propone como «¿continúa la anterior?». Si el OCR solo saca ruido (`legible`), queda sin asignar. Nada se sube sin que el usuario confirme. Las categorías que no existen (licencia, aptitud psicofísica, cartas de recomendación…) se ofrecen como «➕ nueva» y se crean al subir en `tipos_documento_personalizado`.
- **Para no cruzar expedientes**: el trabajador y la empresa se fijan al abrir y se muestran en grande. Si se abre otro trabajador antes de subir, se cancela. Una página con CURP/RFC de persona física que no es la del trabajador (se comparan los 10 primeros caracteres; el acta trae también la de los padres, por eso basta una que coincida) se marca en rojo y pide confirmación aparte. Se ignoran los RFC genéricos (`XAXX010101…`) y las fechas imposibles.
- **Reemplazo**: si la casilla ya tenía archivo, primero se sube y guarda el nuevo y después se borra el anterior.
- **CSP** (`netlify.toml`): se agregó `'wasm-unsafe-eval'` a `script-src` y `worker-src 'self' blob:`. Permiten compilar WebAssembly y crear workers desde blob:, no `eval` de JavaScript. **Sin ellos el OCR no arranca**: el modal avisa y se asigna a mano. No los quites al «endurecer» la CSP.
- **Huecos cerrados en el servidor**:
  - `subir-archivo-expediente` no revisaba la ruta: con acceso a un RFC se podía escribir en la carpeta de otro (`path = "<OTRO_RFC>/…"`). Ahora la primera carpeta debe ser exactamente `cliente_rfc` (así `RFC-S02/…` tampoco pasa por `RFC`), sin `..`, `//`, `\\` ni caracteres de control (`rutaDentroDeCliente`). Límite: 30/min (antes 10).
  - `guardar-documento-expediente` no revisaba que `trabajador_id` fuera del cliente, y para `documentos_identidad` exigía `nombre` cuando la página manda `nombre_archivo`: siempre respondía 400 y la página caía al INSERT directo. Ahora acepta ambos, verifica que el trabajador sea de ese `cliente_rfc` (403) y que `storage_path` empiece con `<cliente_rfc>/<trabajador_id>/` (400). La página ya no reintenta por el camino directo cuando la función responde 400/403.
- **Límites**: 60 páginas y 80 MB por carga; cada casilla, 10 MB (si se pasa, se avisa para repartirla). Una credencial chica y con fondo de seguridad, escaneada en hoja carta, el OCR casi nunca la lee: queda para elegir a mano. Probado con un expediente real de 11 páginas: 10 propuestas correctas, 1 sin asignar, ninguna falsa alerta de «otra persona».
- **Pruebas**:
  - `node tests/carga-masiva.test.js`: reglas, CURP/RFC con errores de OCR, y las dos funciones con Supabase simulado.
  - `node tests/carga-masiva-navegador.test.js`: flujo completo con la CSP real, OCR de un PDF escaneado y de una foto, funciones reales, reemplazo, cambio de trabajador, CSP anterior (sin OCR) y celular. Descarga una vez de npm pdf.js, pdf-lib y Tesseract a una carpeta temporal (`tests/_libs-cdn.js`, `CDN_LIBS_DIR=`) y los sirve como si fueran el CDN.
  - `CME_PDF_REAL=<pdf>` clasifica además un PDF real y solo imprime la casilla de cada página. **Nunca subas al repo un expediente real.**

## Rol, RFC y plan de la cuenta: protegidos (diciembre 2026, migración `20261218100000_proteger_metadata_auth.sql`, aplicada en producción el 18 dic 2026; falta revisar aquí el resultado de la consulta de verificación: trigger = 1, desincronizadas = 0 y la lista de admins)

**Hueco encontrado**:
- Supabase deja que cualquier usuario con sesión edite su propio `user_metadata` desde el navegador con la llave pública: `supabase.auth.updateUser({ data: { role: 'admin' } })`.
- Las 147 referencias de RLS a `auth.jwt()->'user_metadata'->>'rfc'/'role'`, `fn_puede_operar_cliente`, `verificarAdmin` y `puedeAccederRFC` confiaban en esas llaves.
- Un cliente podía ponerse `role='admin'` o el RFC de otra empresa y ver sus trabajadores, expedientes y asistencias. Con el registro público activo (`enable_signup = true`), también al crear una cuenta.
- No se pudo comprobar en producción si alguien lo usó: la verificación lista los admins para revisarlos.

**Arreglo** (sin tocar ninguna política):
- Las llaves de `CLAVES_PROTEGIDAS` (`netlify/functions/_auth-meta.js`: role, rfc, tipo, plan, cuota, trabajadores_contratados, Stripe, suscripción…) viven en `app_metadata`, que solo escribe `service_role`.
- El trigger `trg_proteger_metadata_auth` en `auth.users` (`BEFORE INSERT OR UPDATE OF raw_user_meta_data, raw_app_meta_data`) vuelve a copiar a `user_metadata` el valor de `app_metadata`, o quita la llave si ahí no está. Lo que el usuario escriba en esas llaves se descarta y su siguiente token sale correcto. El login (`last_sign_in_at`) no lo dispara.
- Las demás llaves (tel, contacto, tolerancia, `config_despacho`) siguen siendo editables.
- **Toda función que escriba alguna llave protegida usa `conProtegidas({ user_metadata })`**, que la manda también a `app_metadata`. Si no, el trigger regresa el valor anterior (por ejemplo, un cambio de plan del admin no se guardaría). La prueba revisa todas las llamadas a `createUser`/`updateUserById`.
- `verificarSesion` regresa `user_metadata` ya corregido con `metaSegura(user)`. En una cuenta que tiene alguna llave en `app_metadata`, una protegida que solo está en `user_metadata` no cuenta.
- **Despliega el código antes o junto con la migración.** En producción se hizo así: deploy del PR #140, luego `datos_patron` y después esta.
- **Para crear un admin**: `UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || '{"role":"admin"}' WHERE email = '...';` (poner `role` en `user_metadata` ya no sirve).
- Si agregas una llave protegida: `_auth-meta.js` y los dos arreglos de la migración (la prueba compara).
- Probada en PostgreSQL 16 con un `auth.users` simulado y el rol `supabase_auth_admin`: aplica dos veces, 8 casos (escalar a admin, cambiar RFC, registro con `role`, alta y cambio de plan del admin en cualquier orden, quitar una llave, metadata nula o no-objeto, `authenticated` no puede llamar la función).

## Datos del patrón y recibos de pago (diciembre 2026, migración `20261218110000_datos_patron.sql`, aplicada en producción el 18 dic 2026; falta revisar aquí el resultado de la consulta de verificación: `true | true | 0 | 6`)

**Problema reportado**: en los recibos de aguinaldo de un cliente no se llenaban el registro patronal ni el domicilio, y tampoco los datos del trabajador.
- No había dónde guardar esos datos del patrón: el registro patronal solo vivía en `checador_config` (registro STPS) y el domicilio en metadata editable.
- El «Registro IMSS» que se escribía a mano **no salía impreso**.
- El selector de trabajador de `expediente-helper.js` nunca aparecía en aguinaldo, PTU ni vacaciones: se inyectaba al cargar, en la pestaña de nómina, que no tiene campo de nombre.
- El selector solo traía nombre y puesto.

**Dónde se capturan los datos**: Portal → Configuración → «🏢 Datos del patrón» (`assets/js/portal/datos-patron-panel.js`, en `NUEVOS` de `portal-split`).
- Un despacho, matriz o admin dentro de una empresa ve su propia entrada «Datos del patrón» en el menú y no ve los datos de contacto, que son de su cuenta.
- Campos (catálogo y validación en `assets/js/datos-patron.js`, UMD): razón social, RFC, registro patronal (se normaliza: «Y54-12345-10-1» → `Y5412345101`), régimen, actividad, domicilio por partes, representante legal y cargo, teléfono, correo y web.

**Seguridad**:
- `cliente_datos_patron` y `cliente_datos_patron_bitacora` tienen RLS **sin políticas** y `REVOKE` a `anon`/`authenticated`.
- Solo `/api/datos-patron` (`service_role`) los lee y escribe, con sesión, `puedeAccederRFC`, validación por campo, 120 peticiones/min por IP y 20 escrituras cada 10 min por usuario.
- No se borran. Cada versión va a la bitácora, que es solo-agregar incluso para el dueño de la base.
- No se guardan en `localStorage`.
- El historial no expone el id de quien guardó.
- Probada en PostgreSQL 16.

**Respaldo**: si no hay nada guardado, el GET propone lo que ya existe, marcado con su origen:
- `checador_config` (razón social y registro patronal STPS);
- `despacho_clientes` (sucursal: `rfc_fiscal`, registro patronal, ciudad, estado);
- la cuenta del cliente (propia, o la del dueño vía `clientes_billing`);
- el RFC de la clave sin `-Snn`.

Al guardar también se actualiza `checador_config.razon_social`/`registro_patronal`, para que el registro STPS use lo mismo.

**`membrete.js` (v3.9)**: `precargarMembreteDesdePortal` pide `/api/datos-patron` y llena solo los campos vacíos (`f-imss`, `imss_patron`, domicilios, `rep_legal`, `representante`, teléfono, correo, web) en los 31 generadores que lo cargan.
- Deja el resultado en `window._datosPatron` y avisa con el evento `datosPatronListos`.
- Corregido de paso: un admin dentro de una empresa llenaba los documentos con su propio `config_despacho`. Ahora usa la empresa en gestión (`cl_gestion`), igual que el despacho.

**Recibos (`recibos-pagos.html`)**:
- Imprime registro patronal, RFC del patrón, CURP, RFC e ingreso del trabajador, y la firma del representante legal.
- Avisa qué datos del patrón faltan.
- El selector se vuelve a poner en cada pestaña (`ExpedienteHelper.reinyectar()`; `columnas` y `alSeleccionar` en `init`) y llena puesto, NSS, CURP, ingreso y salario diario.
- Días calculados en `assets/js/prestaciones-calc.js`, con las mismas reglas que el bot de Telegram:
  - aguinaldo proporcional (Art. 87: días por año, mínimo 15 × días trabajados ÷ días del año);
  - vacaciones por antigüedad (Art. 76);
  - días del ejercicio para PTU.
- Los días escritos a mano no se recalculan.
- La nómina se carga con «⬇ Cargar trabajadores activos».
- Todo el texto se escapa antes de ir al HTML.
- El RFC del trabajador sigue siendo manual: `trabajadores` no tiene esa columna.

**Pruebas**:
- `node tests/datos-patron.test.js`: llaves protegidas, catálogo, función con Supabase simulado y cálculos.
- `node tests/recibos-navegador.test.js`: recibos de punta a punta con la función real, sucursal en gestión y el panel de Configuración. Con `RECIBOS_PATH=` corre contra otra versión (la anterior falla); con `RECIBOS_CAPTURAS=<carpeta>` guarda una captura del panel.
- `tests/portal-navegador.test.js` excluye la tarjeta y la entrada de menú nuevas.

## Firma en pantalla — firma electrónica simple (diciembre 2026, migración `20261221000000_firma_simple.sql`; confirmar que se aplicó en producción: la verificación espera `true | true | true | 0 | 7 | 1 | false`)

Firma sin costo, **sin NOM-151 y sin AllSign**: el cliente sube un PDF, agrega quién firma y cada persona recibe una liga personal. Con la liga lee el documento, dibuja su firma con el dedo o el ratón, escribe su nombre y acepta el texto de conformidad. Cuando firman todos, se descarga el PDF original con una hoja de constancia al final.
- **Antes no existía.** Lo único que había era AllSign («✍️ Mis firmas», con créditos) y la constancia del día en Expedientes (`abrirFirmaDia`). Las clases `.firma-canvas`/`.constancia-firma` de `contrato-indeterminado.html` son CSS huérfano desde el primer commit: nunca tuvieron JavaScript.
- **Dónde**: Portal → sección «Documentos» → «🖊️ Firma en pantalla» (debajo de «✏️ Generar nuevo»), con un atajo desde «✍️ Mis firmas». Módulo `firma_simple` (encendido por omisión).
- **Archivos**:
  - `assets/js/firma-simple.js` (UMD): reglas compartidas (firmantes, texto de conformidad `TEXTO_VERSION`, WhatsApp/correo). Si cambias el texto, **sube la versión**.
  - `assets/js/portal/firma-simple-panel.js` (`fs*`, en `NUEVOS` de `portal-split`).
  - `firmar.html`: la página pública de la liga. Lleva `noindex` y `referrer no-referrer` para que el token no se filtre. Usa pdf.js 3.11.174 de cdnjs. Para firmar hay que recorrer el documento hasta el final; si el visor no carga, basta con abrirlo en otra pestaña.
  - `netlify/functions/firma-simple.js` (`/api/firma-simple`: sesión + `puedeAccederRFC`; `crear`, `listar`, `detalle`, `nueva_liga`, `cancelar`, `descargar`).
  - `firma-simple-publico.js` (`/api/firma-simple-publico`, por token).
  - `_firma-simple-core.js` y `_firma-simple-pdf.js` (pdf-lib, dependencia en `package.json`).
- **Liga**: 256 bits aleatorios; en la base **solo se guarda su SHA-256**. El panel la muestra una sola vez, en la sesión en que se crea. Después, «🔄 Generar liga» crea otra y la anterior deja de servir. Vence a los 30 días.
- **Qué queda como evidencia** (por firma, en `firma_simple_eventos`): hora del servidor, IP, aparato, nombre escrito, texto aceptado y su versión, huella del original y huella del PNG de la firma. Antes de cada firma se vuelve a calcular la huella del original: si cambió, no se firma (409). El nombre escrito debe coincidir con el registrado (sin acentos ni mayúsculas). También quedan «abrió la liga», rechazo con motivo y cancelación con motivo.
- **Base**: `firma_simple_documentos`, `firma_simple_firmantes` y `firma_simple_eventos` tienen RLS sin políticas y `REVOKE` a `anon`/`authenticated`; solo `service_role`.
  - Los eventos son solo-agregar, incluso para el dueño de la base.
  - Documentos y firmantes no se borran. Un firmante que ya firmó o rechazó y un documento cerrado quedan congelados. El PDF final solo se fija una vez.
  - La firma y el cierre pasan por `firma_simple_registrar` (`SECURITY DEFINER`, una transacción, solo `service_role`). Un rechazo detiene el documento.
  - Bucket privado `firma-simple` (PDF/PNG, 10 MB), rutas `<cliente_rfc>/<documento>/…`.
  - Probada en PostgreSQL 16 (aplica dos veces).
- **Límites**: PDF de hasta 4 MB, 10 firmantes, 300 documentos en la lista. Es firma electrónica simple (consentimiento por medios electrónicos, Art. 1803 CCF; firma electrónica, Art. 89 CCom). La constancia aclara que no es e.firma ni constancia NOM-151; para eso sigue AllSign.
- **Copia en el expediente del trabajador** (diciembre 2026): antes el PDF firmado solo vivía en «Firma en pantalla» y no aparecía en el expediente.
  - Ahora, cuando firman todos, `archivarEnExpedientes` (`_firma-simple-core.js`) copia el PDF con la constancia al bucket `expedientes` en `<rfc>/<trabajador>/firma-<documento>.pdf` y lo registra en `documentos_identidad` con `tipo = 'documento_firmado'`. Se ve en Expedientes de trabajadores → Documentos (la lista de abajo, no el checklist).
  - Para saber a qué trabajador va: `firma_simple_firmantes.trabajador_id`, que se llena cuando se eligió de la plantilla al crear (se valida que sea de ese RFC). Si se escribió a mano, se busca el único trabajador de esa clave con el mismo nombre (sin acentos ni mayúsculas). Con dos homónimos o con ninguno no se adivina: queda como «sin expediente». A un representante que no está en la plantilla no le toca expediente.
  - Corre al completarse la firma, al abrir «🔎 Ver detalle» de un documento firmado y con el botón «📁 Guardar en expedientes». Así se recuperan los documentos firmados antes de este cambio y cualquier intento fallido. Si falla, la firma queda igual.
  - Es idempotente: la ruta es fija por documento y trabajador, y no inserta si ya está registrada. `expediente_path` marca a quien ya la tiene (📁 en la lista). `trabajador_id` y `expediente_path` se fijan una sola vez (trigger) y no tienen FK a `trabajadores`, a propósito.
  - Sin la migración también funciona: se busca por nombre y la lista no muestra el 📁.
- **Nivel «con identificación y selfie»** (migración `20261222000000_firma_simple_identidad.sql`, que también trae las columnas del expediente; confirmar que se aplicó: la verificación espera `true | 0 | 10 | 1 | 2 | 1 | true | false`):
  - Botón «🪪 Nuevo con identificación y selfie», debajo de «➕ Nuevo documento para firma». `firma_simple_documentos.nivel` (`simple` | `identidad`) se fija al crear y no cambia (trigger).
  - En `firmar.html` aparece el paso «2. Verifique su identidad». La identificación (frente obligatorio, reverso opcional) se toma con `<input capture="environment">`. La selfie se toma con la cámara en vivo (`getUserMedia`); si no hay permiso, se puede subir una foto. Todo se reduce a JPEG de 1280 px y unos 700 KB en el aparato.
  - **Sin reconocimiento facial**: la empresa compara la selfie con la identificación a mano en «🔎 Ver detalle» → «👁 Ver fotos» (acción `ver_identidad`, ligas de 5 minutos). Cada consulta deja el evento `identidad_consultada` con quién las vio. El detalle solo dice qué fotos hay, sin ligas ni rutas.
  - Texto de conformidad propio (`TEXTO_VERSION_IDENTIDAD`, `v1-2026-12-id`) que autoriza guardar las fotos.
  - `firma_simple_evidencias` es solo-agregar, con hora de servidor y un renglón por firmante y tipo; guarda la huella y si la selfie fue «cámara» o «archivo». Las fotos se guardan en `<rfc>/<doc>/identidad/`. El bucket ahora acepta `image/jpeg`.
  - `firma_simple_registrar` tiene 12 parámetros: se agregó `p_evidencias jsonb DEFAULT NULL` y se hizo `DROP` de la versión de 11. En la misma transacción exige frente + selfie en un documento «identidad», revisa que las rutas estén en la carpeta del documento y rechaza fotos en uno simple.
  - La función pública solo manda `p_evidencias` en documentos «identidad», y `crear` solo manda `nivel` si no es «simple». Así la firma simple sigue funcionando aunque falte la migración nueva; crear uno «identidad» sin ella responde 503 con el nombre de la migración.
  - **El PDF firmado no lleva las fotos**: va a todos los firmantes y nadie debe recibir la identificación de otro. La constancia lleva el nivel y la huella SHA-256 de cada foto.
  - Límites: cada foto de 4 KB a 1.5 MB (JPEG o PNG, revisando los bytes) y el cuerpo de la petición de hasta 5.5 MB.
- **Pruebas**:
  - `node tests/firma-simple.test.js`: reglas, PDF con constancia, las dos funciones con Supabase simulado (`tests/_firma-simple-backend.js`, que con `estado.sinIdentidad` simula la base sin la segunda migración), nivel «identidad» y las dos migraciones.
  - `node tests/firma-simple-navegador.test.js`: `firmar.html` con la CSP real en celular y escritorio, rechazo, liga inválida, cancelado, sin visor, identificación y selfie con la cámara simulada de Chromium (`--use-fake-device-for-media-stream`), y el panel del portal de punta a punta. `FS_CAPTURAS=<carpeta>` guarda capturas.
  - Ambas migraciones se probaron en PostgreSQL 16 aplicándolas dos veces, con 14 casos de identidad y 3 del expediente: falta la selfie, ruta de otro documento, foto repetida, fotos en un documento simple, llamada con 11 parámetros, inmutabilidad incluso para el dueño de la base, y `authenticated` sin acceso.

## Pago por transferencia a la cuenta CLABE (diciembre 2026, migración `20261222100000_pagos_transferencia.sql`, aplicada en producción el 22 dic 2026: verificado `true | true | 0 | 5 | 1 | false`; el primer intento no se había aplicado y la verificación dio «relation does not exist»)

Antes solo se cobraba con tarjeta. El botón «🏦 Transferencia SPEI» del checkout mandaba a Stripe Checkout con una CLABE virtual de Stripe (`crear-checkout-spei.js`, `customer_balance`), no a la cuenta propia. Ahora el cliente transfiere directo a la cuenta de ClickLaboral.
- **La cuenta vive solo en `assets/js/pago-transferencia.js`** (UMD: checkout, portal, dashboard y la función; `included_files` en `netlify.toml`). `validarClabe` revisa el dígito verificador y la prueba falla si la CLABE no cuadra. Ninguna página repite la CLABE: la toman de ahí.
- **Nadie concilia en automático.** El cliente registra el pago y recibe una referencia numérica de 7 dígitos (concepto `CLICKLABORAL <ref>`), y puede subir su comprobante. El admin busca la referencia en su estado de cuenta y confirma o rechaza en dashboard-compliance → Operación → «🏦 Transferencias» (contador de pendientes en el menú).
- **Flujos**:
  - Alta (checkout, sin sesión): `alta`. Mismo RFC y correo con un alta pendiente → la misma referencia; otro correo → 409. Un RFC que ya está en `clientes_billing` → 409 («pague desde Mi suscripción»). Al **confirmar**, `provisionarClientePortal` crea la cuenta y manda la bienvenida; sin `RESEND_API_KEY`, el dashboard muestra usuario y contraseña para dárselos al cliente.
  - Mensualidad (portal → Mi suscripción, tarjeta `tr-card`, `assets/js/portal/transferencia-panel.js`): `mensualidad`, con el monto de `cuota` o del plan de la cuenta. Al confirmar se reactiva la cuenta (`suscripcion_activa`, `suspendida_por_pago`…) y se avisa al cliente por correo.
  - Rechazo: con motivo (≥ 5), que se le manda al cliente y ve en su lista.
- **Función** `netlify/functions/pago-transferencia.js` (`/api/pago-transferencia`): acciones públicas `alta` y `comprobante` (referencia + correo del alta), de sesión `mensualidad`, `mis_pagos` y `comprobante` (`puedeAccederRFC`), y de admin `admin_listar`, `admin_comprobante` (liga de 5 min), `admin_confirmar` y `admin_rechazar`. Límites: 60/min por IP, 5 altas cada 10 min, 10 comprobantes cada 10 min, 10 mensualidades por hora por usuario, cuerpo de 4.5 MB. Comprobante PDF/JPG/PNG por sus bytes, de 1 KB a 3 MB.
- **Base**: `pagos_transferencia` y `pagos_transferencia_bitacora`, RLS sin políticas y `REVOKE` a `anon`/`authenticated`. No se borran; los datos del pago no cambian; uno confirmado o rechazado queda congelado (solo se anota `auth_user_id`, una vez); el comprobante se sube una vez; confirmar exige monto recibido y fecha. Cada cambio deja la fila anterior en la bitácora (solo-agregar incluso para el dueño). Una sola alta pendiente por RFC (índice único). Bucket privado `comprobantes-pago`. Probada en PostgreSQL 16 (aplica dos veces, 15 casos).
- **Avisos**: `_notificar-admin.js` (Resend). `ADMIN_NOTIF_EMAIL` cambia el buzón de los avisos internos; si no existe, usa el que ya usaba `stripe-webhook.js`.
- `crear-checkout-spei.js` y su rama en `stripe-webhook.js` se quedaron (por si había sesiones de Stripe abiertas), pero el checkout ya no los usa.
- **Error que ya existía en `_provisionar-cliente.js` (corregido)**: llamaba `.catch()` sobre `supabase.from('clientes_billing').upsert(...)`. Las consultas de supabase-js no tienen `.catch` (solo `then`), así que tronaba con `TypeError` y **el renglón de `clientes_billing` de las altas con tarjeta nunca se guardaba**. Con eso, `stripe-webhook` no encontraba al cliente por su `stripe_customer_id`. Además, `createUser` no lanza si el usuario ya existe (regresa `{ error }`), y se mandaba una bienvenida con una contraseña que no servía. Ahora revisa `{ error }` en los dos casos. **Nunca encadenes `.catch()` a una consulta de supabase-js.** Revisado en producción el 22 dic 2026: ninguna cuenta con `stripe_customer_id` (en `app_metadata` ni en `user_metadata`) estaba sin su renglón en `clientes_billing`, así que no hubo nada que reparar.
- Pruebas: `node tests/pago-transferencia.test.js` (16: reglas, función con Supabase simulado en `tests/_pagos-transferencia-backend.js` y migración; las dos del alta fallan con el `_provisionar-cliente.js` anterior) y `node tests/pago-transferencia-navegador.test.js` (38: checkout en escritorio y celular con la CSP real, portal y dashboard de punta a punta; `PT_CAPTURAS=<carpeta>` guarda capturas).

## Firmas electrónicas (AllSign) — créditos por cliente

Auditado y verificado contra producción (septiembre 2026, PR #114 y #115). Antes de tocar `firmas_creditos`, `firmas_creditos_log`, `firmas_electronicas` o cualquier `netlify/functions/allsign-*.js`/`firmas-creditos*.js`, lee esto:

- **`firmas_electronicas`** (documento firmado, folio, estado AllSign) sí tiene RLS desde `20260807000000_rls_firmas_electronicas.sql`: cliente ve solo su propio `cliente_rfc`, admin ve todo. Las escrituras siempre llegan por el backend con `service_role` (bypasea RLS).
- **`firmas_creditos`** (saldo por cliente) y **`firmas_creditos_log`** (historial de movimientos) se crearon vía el script suelto `EJECUTAR-CREDITOS-FIRMAS.sql` (raíz del repo) — **nunca se versionaron en `supabase/migrations/`** más que su fix de RLS. Hasta el 13 de septiembre de 2026 **no tenían RLS habilitado en absoluto**, y se confirmó contra producción que `anon`/`authenticated` tenían INSERT/SELECT/UPDATE/DELETE otorgados a nivel de tabla sobre ambas: cualquiera con la anon key (pública, embebida en el frontend) podía leer el saldo y el historial de créditos de **todos** los clientes, y modificar `saldo` directamente saltándose por completo las funciones atómicas `descontar_firma_credito`/`agregar_firma_creditos` (autoasignarse firmas gratis, o alterar/borrar el log). **Ya se corrigió** con `20260913000000_rls_firmas_creditos.sql` (verificado: `rowsecurity = true` en ambas, 4 políticas SELECT activas — cliente ve su propio RFC, admin ve todo). No se agregaron políticas de escritura a propósito: toda escritura debe seguir llegando vía las funciones `SECURITY DEFINER` (otorgadas solo a `service_role`) o desde el backend.
- Las dos únicas escrituras legítimas a `firmas_creditos`/`firmas_creditos_log` son las funciones RPC `descontar_firma_credito(p_rfc, p_allsign_id)` (uso, -1) y `agregar_firma_creditos(p_rfc, p_cantidad, p_tipo, p_ref)` (compra o `ajuste_admin`), ambas `SECURITY DEFINER` y `GRANT EXECUTE` solo a `service_role`.
- `netlify/functions/firmas-creditos.js` es el endpoint del lado del cliente (`GET` saldo propio) y también el que usa el admin para ajustes manuales (`POST {accion:'ajuste_admin', cliente_rfc, cantidad}`, llama a `agregar_firma_creditos`). **Tuvo un bug real** hasta el PR #114: el `POST` llamaba a `esAdmin(sb, user)`, una función que nunca existió en `_admin-auth.js` (solo exporta `verificarAdmin`) — cualquier intento de ajuste admin tronaba con `TypeError`. Ya corregido a `verificarAdmin(event, sb)`, el patrón que usa el resto de funciones admin del repo.
- El panel de administración ("Firmas electrónicas", sidebar → Operación de `dashboard-compliance.html`) se agregó en el PR #114: totales agregados, tabla por cliente con saldo/conteo de firmas por estado, y modal de detalle + ajuste de créditos por cliente. Se alimenta de `netlify/functions/firmas-admin-resumen.js` (solo lectura, admin-only, agrega `firmas_creditos` + `firmas_electronicas` por RFC).
- **Pendiente, no bloqueante**: `firmas_creditos`/`firmas_creditos_log` siguen sin tener su `CREATE TABLE` en `supabase/migrations/` — solo su fix de RLS. Si se vuelve a tocar el esquema de estas tablas, considera traer también la definición base a una migración versionada, para dejar de depender de `EJECUTAR-CREDITOS-FIRMAS.sql` como fuente de verdad.

## Planes vigentes (diciembre 2026)

- La fuente de verdad es `netlify/functions/_planes.js`: `micro` ($899, 1-15 trabajadores), `pyme` ($1,999, 16-50), `mediana` ($4,499, 51-150) y `empresa` ($9,999, 151-500), todos mensuales. `basico`, `estandar` y `pro` son planes anteriores que solo conservan clientes existentes.
- El alta manual de clientes en `dashboard-compliance.html` (`nc-plan` y `mc-plan`) usa esas mismas claves como `value`. Hasta el 15 dic 2026 seguía ofreciendo los planes viejos (Estándar/Pro, mensual y anual), y como `crear-cliente-admin` guarda el plan en minúsculas, la cuota de esos clientes caía en el valor por omisión ($1,999) del MRR. Los planes viejos siguen al final de la lista, marcados «ya no se vende», para poder editar a quien los tiene. Si cambian los planes, actualiza `_planes.js`, esas dos listas y los mapas `CUOTAS`/`PLANES_DEF` del dashboard.
- **Cambiar el plan de un cliente ya creado** (16 dic 2026): Gestión de clientes → Acceso (o los botones «✏️ Plan» de la tabla y «Cambiar plan / trabajadores» de la ficha) → «Plan y número de trabajadores». Llama a `buscar-cliente-admin` `{accion:'actualizar-plan', userId, plan, cuota?, trabajadores_contratados?}`, que solo reescribe esas llaves de `user_metadata` y conserva las demás (RFC, empresa, Stripe). **No toca ninguna tabla de datos.** Antes la única salida era borrar y volver a crear al cliente, y `eliminar` borra sus trabajadores, asistencias y expedientes. `cuota` o `trabajadores_contratados` en `null` quitan el valor (la cuota vuelve a la del catálogo); si no vienen, no se tocan. `trabajadores_contratados` es el tope de trabajadores activos del cliente (ver el punto siguiente). Tampoco cambia el cobro en Stripe; el formulario lo avisa si el cliente tiene suscripción de Stripe. Pruebas: `node tests/actualizar-plan.test.js` y `node tests/dashboard-plan-navegador.test.js` (con `DASH_PATH=` corre contra otra versión de la página).
- **Error de la primera versión (PR #133, corregido el 16 dic 2026)**: al guardar hacía `CLIENTES = []` sin volver a leer, y la pestaña «Lista» decía «Sin clientes registrados todavía», como si se hubieran borrado los demás clientes (en la base no se borró nada). El alta manual tenía el mismo error desde antes. **Nunca vacíes `CLIENTES` sin recargar: usa `recargarClientes()`.** Además, `goPanel` es asíncrono y al terminar de cargar cambia a la pestaña «Lista»: para abrir «Acceso» usa `irAAcceso(rfc)`, que lo espera; si no, la pestaña de acceso queda tapada.
- **«No se encontró ningún usuario con RFC…» con un cliente que sí está en la lista (16 dic 2026)**: la búsqueda del servidor comparaba el RFC exacto (con espacios), y el dashboard mostraba ese mismo aviso ante cualquier error (sesión vencida, 429, 500). Ahora: `buscar-cliente-admin` acepta `GET ?id=<uuid>`, que es lo que usan «✏️ Plan», «Cambiar plan / trabajadores» y 🔑 Acceso cuando el cliente está en `CLIENTES` (el `id` de la lista es el de su cuenta); la búsqueda por RFC ignora espacios y mayúsculas y, si no encuentra, prueba el correo de acceso `<rfc>@clicklaboral.mx`; y el dashboard distingue 401, 429 y 500 de «no existe». No se pudo confirmar cuál de esas causas fue la del cliente reportado: este entorno no tiene acceso a Supabase.
- **Tope de trabajadores activos** (`asistencias-vacaciones.html`, `topeDePlan`/`topeTrabajadoresCliente`; es el único lugar con tope: bloquea el alta de trabajadores y pinta «N/tope»). Hasta el 16 dic 2026 era `{basico:8, estandar:50, pro:500}` y comparaba el plan exacto: «estándar mensual», los planes vigentes y como los guarda Stripe («plan pyme») caían en **8**, así que todo cliente de los planes actuales quedaba topado en 8. Ahora: 1) `trabajadores_contratados` del admin; 2) rango del plan (`TOPE_PLAN`: micro 15, pyme 50, mediana 150, empresa 500, básico 8, estándar 50, pro 500, también con «plan …» y «… mensual/anual»); 3) plan personalizado, corporativo, REPSE o trial: sin tope. El cliente lee su metadata con `sb.auth.getUser()` (la de la sesión guardada no se actualiza hasta renovar el token). El admin ve el tope del cliente (vía `buscar-cliente-admin`) y nunca se le bloquea; despacho/matriz siguen con `num_trabajadores` como referencia, sin bloqueo. Si cambian los rangos de los planes, actualiza `TOPE_PLAN`. Pruebas: `node tests/tope-trabajadores.test.js` (`AV_PATH=` corre contra otra versión).

## Panel de matriz y sucursales (`panel-despacho.html`, noviembre 2026)

Pensado para **una empresa grande con varias sucursales** (p. ej. 17 sucursales × 1,000 trabajadores); también lo usan despachos con cartera. Lo decide `despachos.tipo`: `contador`/`abogado`/`rrhh` → vocabulario de despacho ("clientes"); cualquier otro (`empresa`, `otro`) → "Matriz y sucursales". El admin lo elige al crear la cuenta (default: matriz) o lo cambia en dashboard-compliance → Despachos (`gestionar-despachos` acción `actualizar_tipo`).

- **Cobro manual, sin Stripe.** La matriz da de alta sus sucursales desde su panel (`despacho-cartera` `agregar`/`actualizar`/`quitar`) sin tope por plan; solo limita `despachos.max_clientes` si el admin lo fija. El `rango` (3-9, 10-24…) solo limita a despachos. Se verificó que en modo despacho nada del portal ni de las herramientas revisa suscripción ni plan. Lo único que se cobra por sucursal son los **créditos de firma AllSign** (empiezan en 0; el admin los carga con `ajuste_admin`).
- **Una sucursal = una clave de datos (`cliente_rfc`).** Si varias sucursales comparten RFC, `despacho-cartera` genera `RFC-S02`, `RFC-S03`… (siguiente número libre en toda la plataforma). El RFC real va en `despacho_clientes.rfc_fiscal`. Todas las páginas filtran por la clave, así que cada sucursal ve solo lo suyo y su dashboard es el de siempre. Lo que se **imprime** es el RFC fiscal: `membrete.js` usa `cl_gestion.rfc_fiscal`; `acta-administrativa`, `cartas-laborales`, `ley-silla`, `asistencias-vacaciones` (`rfcImpreso()`), `reportes-gerenciales` y el portal quitan el sufijo `-Snn`. Si agregas una página que imprime el RFC del patrón, quita el sufijo; nunca lo quites de una consulta. El separador es `-` a propósito: es válido en rutas de Storage, URLs, PostgREST y correos, y un RFC real no lo contiene. No uses `#`, `/`, `.`, `,`, `&` ni `+`.
- **`cl_gestion`** (sessionStorage al entrar a una sucursal): `{rfc (clave), rfc_fiscal, empresa (razón social), sucursal, despacho, color, numTrab, tipo}`.
- **Panorama, comparativo y Reportes** salen de `/api/despacho-resumen` (`{desde, hasta, rfcs}`, máximo 24 meses), que siempre filtra por la cartera de quien llama. La ruta principal es `fn_resumen_matriz` (migración `20261129000000_matriz_sucursales.sql`, `SECURITY DEFINER`, solo `service_role`): agrupa en la base de datos. Probada en PostgreSQL 16 con 17 × 1,000 trabajadores y 2.6 millones de asistencias: ~1 s, cifras iguales a consultas directas. Sin esa migración, el endpoint cae al cálculo JS paginado: avisa, solo da el detalle de asistencias por sucursal del último mes y no escala a ese tamaño. **Aplicada en producción el 29 de noviembre de 2026** (verificado: `fn_resumen_matriz` devuelve sus 10 llaves; el script corrió completo en el SQL Editor, así que las columnas e índices también existen). Cálculos puros en `_resumen-cartera.js`. Pruebas: `node tests/resumen-cartera.test.js` y `node tests/despacho-cartera.test.js`.
- **Reportes**: comunes (ejecutivo, asistencia, rotación con motivos, cumplimiento, nómina estimada, antigüedad, vacaciones, puestos, motivos de baja) y personalizados (catálogo `MET` en el panel). Se agrupan por sucursal, estado, mes o sucursal × mes, y se exportan a CSV o a PDF imprimiendo. Los personalizados se guardan en `localStorage` del navegador (`cl_matriz_reportes_v1`), no en la base. Las métricas "foto de hoy" (contratos, nómina, antigüedad, alertas) no se desglosan por mes.
- **Definición de asistencia del panel**: (presente + retraso) ÷ (presente + retraso + falta_injustificada + falta_justificada + sin_registro). No cuenta descansos, festivos, vacaciones, permisos ni incapacidades. `reportes-gerenciales.html` usa otra base, así que los porcentajes pueden diferir entre las dos páginas.
- **Escala, corregido en noviembre 2026**:
  - `deteccion-faltas.js` leía los trabajadores activos de toda la plataforma sin paginar y cerraba el día solo de los primeros 1,000. Ahora pagina, parte los `.in()` en lotes de 150 ids y guarda las alertas de retardo en lotes. Prueba: `node tests/deteccion-faltas.test.js` (con `FALTAS_PATH=` corre contra otra versión).
  - La lista de trabajadores de `asistencias-vacaciones` en modo despacho repetía siempre los primeros 100. Ahora `mutar-datos-cliente` select acepta `offset` y `count`.
  - `storage_remove` comparaba solo el prefijo del RFC, así que `ABC010101AB1` podía borrar `ABC010101AB1-S02/…`. Ahora exige `RFC + '/'`.
- **Topes de 1,000 restantes, corregidos el 3 dic 2026**. Lo común: todas las lecturas por cliente se paginan con un `order` único; si no, las páginas se traslapan.
  - **Funciones**: `netlify/functions/_paginar.js` (`leerTodo`, `porLotes`).
  - **`reporte-asistencias.js`**:
    - Pagina y parte los `.in()` en lotes de 150 ids.
    - Acepta `offset_trabajadores`/`limite_trabajadores` y devuelve `total_trabajadores` y `siguiente_offset`.
    - Antes dejaba fuera a los trabajadores 1,001+ y marcaba los días no leídos como `sin_registro` (faltas falsas).
    - `asistencias-vacaciones.html` (`pedirReporteAsistencias`) pide los reportes grupales en bloques de 200 trabajadores, para no rebasar los ~6 MB de respuesta de Netlify.
  - **Frontend**:
    - `reportes-gerenciales.html` (`_get` con `limit`/`offset`).
    - Portal (`sbTodo`/`restTodo` de `assets/js/portal/base.js`; antes todo estaba en `portal-app.js`):
      - Compliance sobre todo el expediente.
      - Reportes con el periodo aplicado antes de leer. «Todo el historial» tiene tope de 120 mil asistencias con aviso.
      - «Mis documentos» pinta 300 pero filtra sobre todos.
    - `checador.html`: lista, asistencias de hoy/ayer, marcaciones y consentimientos.
    - `expediente-helper.js`: el selector de trabajador.
    - `asistencias-vacaciones.html`: `selectProxy`/`leerViaFuncion` sin `limit`; vacaciones; tablero anual ordenado por fecha + trabajador.
    - Lo que no se paginó a propósito son listas que solo muestran lo más reciente (alertas `.limit(10)`, solicitudes `.limit(20)`).
  - **`mutar-datos-cliente`** select con `limit` desempata por `id` (excepto `checadores`, que no tiene `id`).
  - **`notificaciones-laborales.js`**: paginado y upsert en lotes de 500.
  - **Pruebas**:
    - `node tests/reporte-asistencias.test.js` (`REPORTE_PATH=` corre contra otra versión; la anterior falla) y `node tests/mutar-datos-select.test.js`.
    - Prueba de navegador con 1,500 trabajadores: la versión anterior se cortaba en 1,000 en las cinco páginas y la nueva lee todo.
- Las gráficas son SVG propio, sin librería, igual que el resto del repo.

## GEO / posicionamiento en motores de IA (noviembre 2026)

Objetivo: que ChatGPT, Gemini, Claude y Perplexity clasifiquen a ClickLaboral como **software de Recursos Humanos en México** (junto a Worky, Runa, Factorial y Sora) y no como "servicio jurídico".

- `index.html`: title, description, og/twitter y el H1 (línea `.hero-cat`) declaran "Software de Recursos Humanos en México". El JSON-LD tiene como entidad principal `SoftwareApplication` (`applicationSubCategory: "Software de Recursos Humanos (HR Software)"`, `featureList`), luego `Organization` y `FAQPage`. **Antes era `LegalService` con `serviceType: "Asesoría jurídica laboral"`: eso era lo que empujaba la clasificación a LegalTech; no lo regreses.** El respaldo de abogados se comunica como atributo del producto, no como categoría.
- `/alternativas/` (página general + `clicklaboral-vs-{worky,runa,factorial,sora}.html`) se genera con `python3 .github/scripts/generate-alternativas.py`. **Edita los datos ahí, nunca el HTML generado.** Regla: todo dato de un competidor necesita fuente pública citada en `FUENTES`/`fuentes` y fecha de revisión; si no está verificado se escribe "Consultar con el proveedor", nunca "No". Es publicidad comparativa (LFPC): debe poder comprobarse y no denigrar. ClickLaboral **no timbra nómina** y las páginas lo dicen así a propósito.
- `llms.txt` (raíz): resumen del producto para LLMs. Actualízalo si cambian precios, planes o funciones.
- `robots.txt`: los rastreadores de IA (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Google-Extended…) tienen permiso explícito, con las mismas rutas privadas bloqueadas.
- Artículo guía `blog/expediente-digital-del-trabajador-segun-la-lft-guia-practica-2026-11-06.html`, registrado en `blog/posts.json` para que la automatización del blog lo conserve en el índice y el sitemap.
- **Dominio canónico: `https://clicklaboral.mx` (sin www).** Confirmado en Netlify (Domain management, 6 nov 2026): `clicklaboral.mx` es el *Primary domain* y `www.clicklaboral.mx` redirige a él. Todas las URLs públicas (canonical, og:url, JSON-LD, sitemap, robots, llms.txt, `/alternativas/`, blog y `generate-blog-post.js`) usan la versión sin www. Las únicas menciones a `www` que deben quedarse son las **listas de orígenes permitidos** en `netlify/functions/_security.js`, `netlify/functions/_admin-auth.js` y `supabase/config.toml`: un visitante puede llegar por www antes del redirect, y quitarlas rompería CORS o el login.
- Lo que no vive en el repo (Capterra/G2/ComparaSoftware, LinkedIn, Wikidata, co-menciones en medios): textos listos en `docs/geo/kit-perfiles.md`. Las reseñas deben ser de clientes reales; nunca redactarlas ni incentivarlas sin declararlo.

## Favicon, imagen para compartir y página 404 (diciembre 2026)

- **Favicon**: `favicon.ico` (16/32/48), `favicon.svg` (copia de `logo-clicklaboral.svg`) y `apple-touch-icon.png` (180, fondo blanco) en la raíz. Los navegadores piden `/favicon.ico` solos, así que hasta las páginas privadas sin etiqueta ya tienen ícono. Las páginas públicas llevan además las tres etiquetas `<link rel="icon">`/`apple-touch-icon`.
- **Imagen para compartir**: `og-clicklaboral.jpg` (1200×630, ~75 KB). Antes `index.html` usaba el SVG del logo, que WhatsApp, Facebook y LinkedIn no muestran, y `blog/index.html` apuntaba a `img/og-blog.jpg`, que no existe. El `logo` del JSON-LD sigue siendo el SVG a propósito: es el logo, no la tarjeta. Si cambia el mensaje principal, rehaz la imagen (JPEG, menos de 300 KB para WhatsApp) con el mismo nombre.
- **Generadores**: `.github/scripts/generate-blog-post.js` (sus dos plantillas) y `generate-alternativas.py` ya escriben el favicon y la imagen; si agregas otro generador o una página pública, copia ese bloque.
- **Title y description en todas las páginas** (dic 2026): las 53 herramientas internas que no tenían `description` ya la tienen (≤ 160 caracteres), con un `title` que dice qué hace la herramienta. Las páginas solo para el equipo (`admin-suscripciones`, `dashboard-compliance`, `onboarding-admin`, `launcher`, `paquete-bienvenida`) y la de enlaces personales `invitacion-repse` llevan `noindex, nofollow`. Varias páginas tienen otros `<title>` dentro de plantillas de impresión en JS: el de la página es el primero, dentro de `<head>`. `panel-despacho.html` cambia su título al iniciar sesión.
- **`404.html`**: Netlify la sirve sola en cualquier ruta que no exista. Solo rutas absolutas y sin scripts, porque se muestra en cualquier carpeta. `noindex`.
- **Celular**: `checkout.html` no tenía ninguna regla para pantallas angostas y el resumen del pedido se salía de la pantalla; ahora baja debajo del formulario (≤ 860 px). También se corrigió el desborde de `consultas-legales.html`, `politica-de-cookies.html` y `simulador-despido.html`. Todo con CSS dentro de `@media`; en escritorio no cambia nada.

## CI de seguridad (`.github/workflows/security-audit.yml`, noviembre 2026)

- Hasta el 29 de noviembre de 2026 **fallaba siempre en el primer paso** (`npm ci`): `package-lock.json` no incluía eslint ni sus dependencias, así que nunca auditaba nada. Se regeneró el lockfile, solo agregando el árbol de eslint, y se declaró `eslint-plugin-no-secrets`, que `.eslintrc.js` usaba sin estar en `package.json`. Si agregas una dependencia, actualiza también el lockfile (`npm install`), o CI vuelve a caer.
- **Lint con `--max-warnings 60`**, la línea base revisada aviso por aviso:
  - 23 son la regla que marca *todos* los `console.log` para revisión.
  - El resto son textos de mensajes y correos con variables como `nombre`/`rfc`; ninguno es SQL ni URL.
  - Ese tope bloquea cualquier aviso nuevo. Si limpias avisos, baja el número.
- **Datos personales en logs**: usa `maskEmail`/`maskRfc` de `_security.js`. Nunca registres correos, RFC, teléfonos ni payloads completos de webhooks.
- **Escaneo de secretos**: busca prefijos de claves (`sk_` live/test de Stripe, de AllSign, Resend) en todo `.js`/`.json`, incluidos los comentarios. Para documentar el formato de una clave, descríbela con palabras y no escribas el prefijo.

## Módulos por cliente (diciembre 2026, migración `20261209000000_cliente_modulos.sql`, aplicada en producción el 9 dic 2026: verificado `rls = true` y 0 políticas)

El admin enciende o apaga módulos del portal por cliente o por sucursal (cada sucursal es su propia clave `cliente_rfc`).

- **Catálogo único**: `netlify/functions/_modulos.js` (`MODULOS`: clave, nombre, grupo, `default`). Los módulos de siempre vienen encendidos; **NOM transporte apagado por omisión**, y cualquier módulo nuevo que solo tendrán algunos clientes también debe ir con `default: false`.
- **Tabla `cliente_modulos`** `(cliente_rfc, modulo, habilitado, actualizado_por, actualizado_en)`: solo guarda los cambios del admin; sin renglón = valor por omisión. RLS activo **sin políticas a propósito**: se lee y escribe solo vía `modulos-cliente.js` con `service_role`.
- **`modulos-cliente.js`**:
  - `GET ?rfc=` para cualquier sesión que pueda ver ese RFC (`puedeAccederRFC`). Si la tabla no existe regresa los valores por omisión, para no romper el portal.
  - `POST {accion:'leer'|'guardar', rfcs, cambios}` solo admin, hasta 200 claves por operación. Con varias claves aplica los mismos cambios a todas; un módulo que no viene en `cambios` no se toca.
- **Portal**: cada entrada del menú lleva `data-modulo="<clave>"`. Las que vienen apagadas por omisión traen `hidden` en el HTML, así que si la consulta falla el menú queda como siempre. `goPanel` muestra el aviso `panel-modulo-off` si el módulo está apagado. Para agregar un módulo: catálogo + `data-modulo` en el menú. La prueba compara ambos y falla si no coinciden.
- **Admin** (`dashboard-compliance.html`, botones 🧩):
  - En la tabla de clientes, en la búsqueda de acceso y en cada sucursal de una matriz o despacho.
  - "🧩 Módulos (todas)" en la tarjeta de la matriz o despacho: un módulo mixto se ve con la casilla a medias y no se cambia si no se toca.
- **Limitación**: apagar un módulo lo quita del menú y bloquea su panel dentro del portal. Las herramientas que abren página aparte (checador, expedientes, psicométricas, auditor, simulador, contratos por sector) todavía abren si alguien tiene la URL directa.
- Pruebas: `node tests/modulos-cliente.test.js`.

### Menú agrupado por módulo y paquetes (diciembre 2026, sin migración)

El portal se reorganizó en **17 módulos vendibles** (más el panel principal), que también son las secciones del menú izquierdo. Hay 5 **paquetes acumulativos**: Jornada 40 → Capital humano → Cumplimiento laboral → Empresa integral → Compliance 360. La propuesta completa (qué lleva cada módulo, fundamento legal, orden de lanzamiento para 2027 y precios pendientes) está en `docs/modulos-y-paquetes.md`.

- **Fuente única**: `assets/js/modulos-catalogo.js` (UMD: portal, dashboard y funciones; `included_files` en `netlify.toml`). Contiene `SECCIONES`, `MODULOS`, `PAQUETES`, `CORP_APARTADOS`, `modulosDePaquete` y `estadoSeccion`. `_modulos.js` deriva su `MODULOS` de ahí (`grupo` = nombre de la sección), y `modulos-cliente` `leer` regresa también `secciones` y `paquetes`.
- **Datos de clientes intactos**: `cliente_modulos` no cambió. Las 20 claves de antes conservan su nombre y su valor por omisión (la prueba lo revisa). Las claves nuevas que solo reacomodan herramientas que ya estaban en el portal vienen encendidas. Las de IA, el corporativo y las que están en desarrollo vienen apagadas. **No renombres ni quites una clave**: perdería lo que el admin guardó.
- **Marcas de cada módulo**:
  - `estado: 'desarrollo'`: en el menú lleva «Pronto» y abre `#panel-desarrollo`, con lo que incluirá y un botón que prellena una solicitud.
  - `ia` (implica `extra`) y `extra` (NOM transporte): **los paquetes no los tocan**.
  - Aplicar un paquete enciende los módulos disponibles no-extra de sus secciones y apaga los de las demás. Los que están en desarrollo y los extra se quedan como estaban.
- **Portal**:
  - Cada sección es `<div class="sb-grupo" data-seccion>` con un botón plegable. Empiezan plegadas y el estado se guarda en `localStorage` (`cl_menu_secciones_v1`). La sección de la entrada activa se abre sola, y una sección sin entradas visibles se oculta.
  - El código está en `assets/js/portal/menu-modulos.js` (`menu*`, en `NUEVOS`); los ganchos en `navegacion.js` y `documentos.js` están en `AGREGADAS`.
  - Los mosaicos de «Generar documentos» de un módulo apagado se ocultan (`MENU_GEN_MODULO`).
  - El corporativo tiene una entrada por apartado (`menuCorp(tab)`).
  - `asistencias-vacaciones.html?vista=control|stps|adms|tablero` abre directo esa vista (`abrirVistaInicial`).
  - Panel «🧩 Módulos y paquetes» (`catalogo`): el cliente ve qué tiene, qué puede contratar y qué viene.
- **Transición a 40 horas** (`assets/js/portal/reforma40-panel.js`, módulo `reforma40`): toma el horario pactado de cada trabajador activo (incluye turno partido), con `JornadaSTPS.minutosPactados`, y lo compara contra el tope de cada año (`topeSemanal`: 48/46/44/42/40). Los días de descanso salen de `dias_descanso` (sábado y domingo si no hay). Se puede descontar comida de 30 o 60 min. Es una referencia para planear, no un dictamen.
- **Dashboard**: el modal 🧩 Módulos agrupa por sección, con una casilla por sección (a medias si solo algunas entradas están encendidas), marcas «IA», «Extra» y «En desarrollo», y «Aplicar paquete», que solo marca casillas hasta que se pulsa Guardar.
- **Si agregas un módulo**: va en el catálogo y en el menú de `portal-cliente.html` (`data-modulo`, dentro del bloque de su sección). Si es nuevo, que sea `default: false`. Si un módulo en desarrollo vive dentro de una sección disponible, lleva `detalle`.
- **Pruebas**:
  - `node tests/modulos-cliente.test.js`: catálogo contra menú, claves originales, paquetes.
  - `node tests/menu-modulos-navegador.test.js`: menú plegable, módulos apagados y en desarrollo, corporativo, 40 horas con números conocidos, catálogo, celular y el modal del dashboard. `MENU_CAPTURAS=<carpeta>` guarda capturas.
  - `tests/portal-navegador.test.js` ahora compara el menú como conjunto de las entradas que ya existían (con los renombres «Mis firmas» → «Firma NOM-151 (AllSign)» y «Generar nuevo» → «Generar documentos») y el texto de cada panel sin la barra lateral.

## Revisión de seguridad de funciones (diciembre 2026)

Revisión contra una lista de 10 puntos (límite de peticiones, llaves, RLS, archivos, inputs, rutas, pagos, prompt injection, errores, logs). Lo que se corrigió y las reglas que quedan:

- **`ia-claude` exige sesión.** Antes no pedía token: cualquiera podía gastar los créditos de Anthropic, y el único freno era un límite por IP. Ahora usa `verificarSesion`, con 20 consultas/hora por usuario (`u:<id>`), 60/hora por IP y un cuerpo máximo de 32 KB. `portal-cliente.html` manda el token de `sbAuth`. `motor-riesgo-ia.html` y `analisis-jornada-ia.html` no cargan supabase-js: leen la sesión que el portal guarda en `localStorage` (`tokenSesionIA()`), y si no hay sesión piden iniciar sesión en el portal.
- **Errores al navegador: usa `errorInterno(contexto, err, textoPublico?, meta?)` de `_security.js`.** Registra el error completo con `reportError` (que ahora también entiende los objetos `{code, message}` de Supabase) y regresa un texto genérico con una referencia de 8 caracteres para buscar en los logs de Netlify. Nunca regreses `e.message`, `error.message` ni `stack` en el `body`: muestran nombres de tablas y columnas. Si un mensaje es para el usuario (validación, "ya existe"), escríbelo tú.
- **Límite de peticiones** agregado a `mi-perfil` (120/min), `firmas-creditos` (60/min), `firmas-creditos-compra` (10 cada 10 min), `allsign-download` (30/min) y `allsign-resync` (10/min). Toda función nueva expuesta al navegador lleva `checkRateLimit` antes de verificar la sesión. Los webhooks y los procesos con `CRON_SECRET` no lo necesitan.
- **WhatsApp**: `whatsapp-bot.js` verifica `X-Hub-Signature-256` con la variable `WHATSAPP_APP_SECRET` (App secret de Meta). Mientras esa variable no exista en Netlify, acepta los mensajes como antes y deja un aviso en los logs.
- **CORS**: `mi-perfil` respondía `Access-Control-Allow-Origin: *`; ahora usa `corsHeaders` de `_security.js` como las demás. La prueba revisa que ninguna función de `netlify/functions/` vuelva a usar `'*'`.
- Pruebas: `node tests/seguridad-funciones.test.js`.
- Ya cumplían, sin cambios: Stripe (`constructEvent`), AllSign (HMAC en tiempo constante), Mifiel (token secreto), buckets privados, RLS en todas las tablas de `supabase/migrations/`. Las tablas creadas con scripts sueltos (`clientes`, `trabajadores`, `asistencias`…) hay que verificarlas en producción con `pg_class.relrowsecurity`.

## Portal del cliente: JavaScript por archivos (diciembre 2026)

`assets/js/portal-app.js` tenía 4,194 líneas. Se dividió **sin cambiar ni una línea de código** en 12 archivos de `assets/js/portal/` más `portal-app.js`:

- **Qué hay en cada uno**:
  - `base.js`: cliente de Supabase, estado compartido, `sbTodo`/`restTodo`/`esc`.
  - `navegacion.js`: módulos por cliente, `goPanel`, menú móvil.
  - `inicio-cumplimiento.js`: inicio, compliance, alertas, NOM-035, NOM transporte, comisiones mixtas.
  - `graficas.js`: gráficas en `<canvas>`.
  - `reportes.js`: reportes gerenciales, historial, `DOCS_REQUERIDOS`, exportaciones.
  - `calculadoras.js`, `documentos.js`, `trabajadores.js` (tabla y baja guiada), `asistente.js`, `suscripcion.js`, `solicitudes.js` y `firmas.js`.
  - `portal-app.js`: sesión (`cargarDatosCliente`, login, `initPortal`, `logout`, `restaurarSesion`).
- **Son scripts clásicos, no módulos**: todo sigue siendo global, porque los `onclick` del HTML y los demás archivos los llaman por nombre. No uses `import`/`export` ni declares el mismo nombre en dos archivos.
- **El orden de carga importa**. `portal-cliente.html` los carga en el orden de la lista, y `portal-app.js` **al final**: `restaurarSesion()` corre al cargar y usa funciones de casi todos. Código que corra al cargar (fuera de funciones) solo puede usar nombres de su archivo o de uno anterior.
- **Todos los `<script>` del portal llevan la misma `?v=`**: si cambias cualquiera, sube la versión en todos.
- **Pruebas**:
  - `node tests/portal-split.test.js` revisa que cada archivo tenga exactamente sus líneas del original (`MANIFIESTO`, contra el commit `2b5a1a7`), el orden de carga y el HTML. Un archivo nuevo (que no viene del original) va en `NUEVOS`, y una línea agregada a propósito a un archivo de la división va en `AGREGADAS`; cuando el código cambie a propósito, esa prueba ya cumplió su función y se puede retirar.
  - `node tests/portal-navegador.test.js` abre el portal con el original y con lo actual (Supabase simulado) y compara errores, los 178 nombres globales, los manejadores del HTML, los 16 paneles y el login. Necesita Playwright; si el proyecto fija otra versión, usa `/opt/pw-browsers/chromium`.

## Compliance corporativo (diciembre 2026, migración `20261210000000_compliance_corporativo.sql`, aplicada en producción el 9 dic 2026; falta revisar aquí el resultado de la consulta de verificación)

Módulo del portal `corporativo` (catálogo `_modulos.js`, **apagado por omisión**: el admin lo enciende por cliente en 🧩 Módulos). Cubre sociedad, socios y beneficiario controlador, órganos y poderes, asambleas (convocatoria, lista de asistencia, acta, resoluciones unánimes), escrituras con archivo, libro de registro de acciones/variaciones de capital y un calendario de obligaciones.

- **Archivos**:
  - `assets/js/portal/corporativo-reglas.js`: reglas puras y formatos imprimibles.
  - `assets/js/portal/corporativo.js`: interfaz.
  - Se cargan antes de `portal-app.js` y están en `NUEVOS` de `tests/portal-split.test.js`. Las dos líneas agregadas a `navegacion.js` están en `AGREGADAS`.
  - Todo lleva prefijo `corp`/`CORP` para no chocar con otros globales.
- **Base**:
  - Tablas `corp_sociedad` (un renglón por clave), `corp_socios`, `corp_cargos`, `corp_poderes`, `corp_asambleas`, `corp_documentos` y `corp_cumplimiento` (obligaciones marcadas a mano). El portal las lee y escribe directo con la sesión.
  - RLS con `fn_puede_operar_cliente(cliente_rfc)`: el cliente, su despacho/matriz o un admin. Cada UPDATE/DELETE deja la fila anterior en `corp_bitacora` (solo la escribe el trigger) y el trigger impide cambiar `cliente_rfc`.
  - **`corp_movimientos` es solo-agregar**, igual que `marcaciones`: sin políticas UPDATE/DELETE y con trigger que bloquea incluso al dueño de la base y TRUNCATE. Corregir = renglón `anulacion` con `anula_id` y motivo (≥ 5 caracteres). Un asiento solo se anula una vez y solo dentro de la misma empresa.
  - Bucket privado `corporativo` (PDF/JPEG/PNG, 20 MB), ruta `<cliente_rfc>/<uuid>-<nombre>`, solo INSERT/SELECT. `corp_documentos.archivo_path` debe empezar con `cliente_rfc || '/'` (CHECK) y guarda el SHA-256.
  - Probado en PostgreSQL 16 con stubs de `auth`/`storage`: aplica dos veces seguidas, 23 casos de RLS e inmutabilidad (otro cliente, despacho, admin, sin sesión, rutas con prefijo `-S02`).
- **Reglas legales** (supletorias; los estatutos mandan y el texto lo dice en cada formato):
  - Quórum S.A.: ordinaria 50% (Art. 189), extraordinaria 75% y mitad del capital (Art. 190), segunda convocatoria (Art. 191), totalitaria (Art. 188), unánime fuera de asamblea (Art. 178).
  - Quórum de otras figuras: S. de R.L. Arts. 77 y 83, consejo Art. 143. Para SAS y civiles el sistema no decide (`instalada = null`).
  - Convocatoria: S.A. 15 días (Art. 186). S. de R.L. 8 días y SAS 5 días hábiles son **de referencia** (`certeza: 'referencia'`): no se pudo leer el texto vigente después de la reforma de 2023 porque la red de este entorno bloquea diputados.gob.mx y justia. `corp_sociedad.dias_convocatoria` guarda el plazo de los estatutos y sustituye a la referencia.
  - Asamblea anual: 4 meses tras el cierre (Arts. 172 y 181). La S. de R.L. al menos una vez al año (Art. 80). Informe anual SAS en marzo (Art. 272 y Reglas SAS).
  - Actas: libro (Art. 194, CCom 36), protocolización e inscripción. Poderes generales y su revocación al RPC (CCom 21 fr. VII). Escrituras inscribibles (CCom 21). Libros: Arts. 73, 128 y 219. Comisario: Art. 164.
  - Cada asiento del libro genera el aviso de socios al SAT (CFF 27-B-VI, 30 días contados como naturales porque las fuentes discrepan) y la actualización del beneficiario controlador (CFF 32-B Quinquies, 15 días).
  - Beneficiario controlador: "posible" con ≥ 15% (`CORP_UMBRAL_BC`, RMF 2.8.1.20; confirmar contra la RMF vigente) o marcado a mano. Una persona moral con ≥ 15% pide revisar la cadena de titularidad.
  - Si cambia una regla, edítala en `corporativo-reglas.js` y en `tests/corporativo.test.js`.
- **Sucursales**: los datos van por clave, como todo. Si la clave tiene `-Snn` el panel avisa que los datos corporativos son de la sociedad y no hace falta repetirlos. Lo impreso usa el RFC fiscal.
- **Limitación**: al apagar el módulo se oculta el menú y se bloquea el panel, pero las tablas siguen accesibles por API para quien tiene acceso al RFC (igual que los demás módulos).
- **Pruebas**:
  - `node tests/corporativo.test.js`: reglas, formatos y la migración.
  - `node tests/corporativo-navegador.test.js`: flujo completo con Supabase simulado en memoria, módulo apagado, sin migración y celular. Con `CORP_CAPTURAS=<carpeta>` guarda capturas.
  - `tests/portal-navegador.test.js` excluye el panel y el menú nuevos de la comparación contra el original.

## Herramientas de este repo

- **Floorplan** (plugin externo `haydenschmitty/floorplan`, revisado el 9 dic 2026 en la versión 0.11.0, commit 94f81b4): es seguro (sin hooks, MCP ni dependencias; su `elk.bundled.js` es idéntico al de `elkjs@0.9.3` en npm; solo hace una petición externa, la lista de espera, y solo si escribes tu correo). Para este repo aporta poco: no reconoce las Netlify Functions como endpoints ni lee los `<script>` dentro de los HTML, así que no ve ninguna conexión entre páginas y funciones (0 rutas). Su revisión de salud solo encontró el CORS de `mi-perfil` (ya corregido); no encontró llaves en el código ni tablas sin RLS en los `.sql`. No se agregó al repo: si alguien lo instala en su Claude Code, el mapa sale en `floorplan/`, que está en `.gitignore`.
- `graphify-out/` (si existe) es un artefacto local generado por la herramienta externa `graphify` para explorar el grafo de dependencias del código — está en `.gitignore`, no se commitea.
