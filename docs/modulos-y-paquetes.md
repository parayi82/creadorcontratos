# Módulos y paquetes de ClickLaboral (propuesta, diciembre 2026)

Este documento explica cómo quedó organizado el portal en módulos que se pueden vender por separado o en paquetes. También dice qué lleva cada módulo, qué ya existe y qué falta construir, y propone un orden de lanzamiento empezando por 2027.

La definición vive en un solo archivo: `assets/js/modulos-catalogo.js`. De ahí salen:
- el menú izquierdo del portal;
- el panel «🧩 Módulos y paquetes» que ve el cliente;
- el modal 🧩 Módulos del dashboard de administración;
- la función `/api/modulos-cliente`.

Si cambia un módulo, se cambia ahí y en el menú de `portal-cliente.html`. La prueba `tests/modulos-cliente.test.js` revisa que los dos coincidan.

## Qué no cambió (datos de clientes)

- **No se borró ni se modificó ningún dato.** La tabla `cliente_modulos` es la misma y las 20 claves de módulo que ya existían siguen con el mismo nombre y el mismo valor por omisión.
- Un cliente sin cambios del admin ve lo mismo de antes, ahora agrupado por secciones.
- Los módulos nuevos que solo reacomodan herramientas que ya estaban en el portal (por ejemplo, vacaciones, nómina, Ley Silla o REPSE) vienen **encendidos** por omisión, así que nadie pierde acceso a nada.
- Los módulos nuevos que todavía no existen, los de IA y el corporativo vienen **apagados**.
- Aplicar un paquete en el dashboard solo marca casillas. No se guarda nada hasta pulsar «Guardar», y antes se muestra cuántos módulos se encenderán y cuántos se apagarán.

## Los 17 módulos

Estado: ✅ disponible · 🟡 disponible con partes en desarrollo · 🔜 en desarrollo (se ve con la etiqueta «Pronto» y abre una página que explica qué incluirá, con un botón para pedir información).

| # | Módulo | Estado | Qué incluye |
|---|---|---|---|
| 0 | **Panel principal** | siempre incluido | Inicio con semáforo de cumplimiento, alertas, Mi cuenta |
| 1 | **Reloj checador y jornada laboral** | ✅ | Checador digital (NIP, foto, geolocalización, sin internet), relojes ZKTeco, control de asistencias, registro de jornada STPS, **Transición a 40 horas** (nuevo), análisis con IA (opcional) |
| 2 | **Trabajadores y expedientes** | ✅ | Expediente digital y carga masiva, vacaciones (Art. 76), nómina y recibos |
| 3 | **Contratos y documentos laborales** | ✅ | Generadores de contratos y cartas, contratos por sector, políticas y reglamentos, plantillas por cliente, cláusulas con IA (opcional) |
| 4 | **Administración y Recursos Humanos** | ✅ | Auditor virtual, pruebas psicométricas, calculadora laboral, historial de plantilla |
| 5 | **Firmas electrónicas** | ✅ | Firma NOM-151 (AllSign, por créditos), firma en pantalla sin costo, nivel con identificación y selfie |
| 6 | **Cumplimiento NOM y STPS** | 🟡 | NOM-035, comisiones mixtas, NOM-037 teletrabajo, Ley Silla, NOM transporte (extra). Pronto: capacitación y DC-3 |
| 7 | **REPSE y proveedores especializados** | ✅ | ¿Necesito REPSE?, contrato REPSE, gestor de proveedores |
| 8 | **Gobierno corporativo** | ✅ | Calendario de obligaciones, sociedad, socios y beneficiario controlador, gobierno y poderes, actas de asamblea, verificación de actas y escrituras, libros de la empresa |
| 9 | **Protección de activos** | 🟡 | Resguardo de bienes, cobranza (pagarés, mutuo, cartas poder), confidencialidad y secretos. Pronto: marcas y propiedad intelectual (IMPI) |
| 10 | **Asesoría legal e IA** | ✅ | Consultas legales con IA, solicitudes al abogado |
| 11 | **Dirección y reportes gerenciales** | 🟡 | Mi compliance, reportes gerenciales, diagnóstico, simulador de riesgo, exposición por despido, motor de riesgo con IA (opcional). Pronto: ROI del cumplimiento |
| 12 | **Seguridad social: IMSS e INFONAVIT** | 🔜 | Movimientos afiliatorios y plazos, integración del SBC, prima de riesgo anual, incapacidades, créditos INFONAVIT |
| 13 | **Contabilidad y estrategia financiera** | 🔜 | Costo laboral real, provisiones (NIF D-3), calendario fiscal SAT, costo de la transición a 40 horas, presupuesto de personal. *No timbra nómina ni lleva la contabilidad.* |
| 14 | **Protección de datos personales** | 🔜 | Avisos de privacidad, inventario de datos sensibles, consentimientos, derechos ARCO, encargados y vulneraciones (nueva LFPDPPP, DOF 20-03-2025) |
| 15 | **Prevención de lavado de dinero** | 🔜 | ¿Actividad vulnerable? (Art. 17 LFPIORPI), expediente del cliente y del beneficiario controlador, umbrales en UMA, avisos del día 17, listas bloqueadas, manual |
| 16 | **Compliance penal y ética** | 🔜 | Mapa de riesgos penales, código de ética, canal de denuncias, investigación interna, debida diligencia, política de integridad (CNPP 421, CPF 11 Bis, LGRA 24-25) |
| 17 | **Compliance ambiental y ESG** | 🔜 | Diagnóstico por giro, LAU y COA, residuos peligrosos, descargas y emisiones, protección civil, indicadores ESG |

La lista completa de entradas de cada módulo y su fundamento legal está en `assets/js/modulos-catalogo.js` (`SECCIONES` e `incluye`, `base`, `proximamente`).

### Extras (se venden aparte de cualquier paquete)

Tres herramientas usan IA de pago y tienen un costo por consulta: el análisis de jornada, las cláusulas con IA y el motor de riesgo. A esas se suma NOM transporte, que solo interesa a un sector. Todas van apagadas y los paquetes no las tocan: el admin las enciende a mano.

## Paquetes (cada uno incluye el anterior)

| Paquete | Módulos | Para quién |
|---|---|---|
| ⏱ **Jornada 40** | Reloj checador | Entrada para 2027 |
| 👥 **Capital humano** | + Trabajadores, Contratos, Asesoría legal | Pymes que quieren el expediente y los contratos en orden |
| 🛡 **Cumplimiento laboral** | + Firmas, NOM y STPS, Administración de RH, Gerencial | Lo que hoy tiene un cliente estándar |
| 🏢 **Empresa integral** | + Gobierno corporativo, REPSE, Protección de activos | Empresas medianas o con varias sociedades |
| 🌐 **Compliance 360** | + IMSS, Contabilidad, Datos, Antilavado, Penal, Ambiental (al liberarse) | Corporativos y grupos |

Un cliente con los valores de siempre queda dentro de «Cumplimiento laboral», y así lo ve en su panel «Módulos y paquetes».

## Lanzamiento propuesto para 2027

1. **Enero a abril de 2027: Jornada 40.**
   - El argumento de venta: la jornada máxima baja a 46 horas en 2027 y llega a 40 en 2030, y el registro electrónico de jornada es obligatorio desde el 1 de mayo de 2027 para empresas de 251 trabajadores o más.
   - Lo que se entrega: checador (tablet o ZKTeco), registro STPS exportable y el análisis «Transición a 40 horas», que muestra con los horarios de la empresa quién excede el tope de cada año.
   - Es el gancho: precio bajo y alta en un día.
2. **Subir a Capital humano.** Una vez que el checador está en uso, la plantilla ya está capturada: el expediente digital, los contratos y las vacaciones se venden solos.
3. **Subir a Cumplimiento laboral.** Firmas (los recibos y contratos firmados se guardan en el expediente), NOM-035 y los reportes para la dirección.
4. **Empresa integral y venta cruzada.** Gobierno corporativo, REPSE y protección de activos para clientes con más estructura.
5. **Compliance 360.** Se lanza cada módulo nuevo conforme se desarrolle. Mientras tanto, el botón «Me interesa» de cada módulo en desarrollo genera una solicitud, que sirve para medir la demanda antes de construirlo.

### Orden sugerido para desarrollar los módulos nuevos

1. **IMSS e INFONAVIT**: usa los datos que ya existen (expediente, salario, asistencias, incapacidades) y es lo que más piden las pymes.
2. **Contabilidad y estrategia financiera**, empezando por el costo laboral y el costo de pasar a 40 horas, que refuerza la venta de Jornada 40.
3. **Protección de datos personales**: el checador ya guarda fotos y consentimientos, así que el aviso y el inventario de datos sensibles son el siguiente paso natural.
4. **Capacitación y DC-3** (dentro de NOM y STPS).
5. **Compliance penal** (canal de denuncias y código de ética), **antilavado** y **ambiental**: son más especializados y conviene validarlos con clientes interesados primero.

## Otros servicios que se pueden ofrecer más adelante

- **Clima laboral y desempeño**: encuestas, evaluaciones 90/180/360 y planes de desarrollo. Se puede apoyar en los resultados de la NOM-035.
- **Reclutamiento**: vacantes, candidatos y pruebas psicométricas antes de la contratación.
- **Portal del trabajador**: el bot de Telegram ya existe; podría crecer a una app con recibos, vacaciones y constancias.
- **Seguridad e higiene**: más NOM de la STPS por giro (NOM-001, 002, 017, 019, 030), con evidencias para inspecciones.
- **Defensa ante inspecciones y juicios**: expediente de defensa armado a partir de lo que ya está en el sistema (Art. 804 LFT).

## Precios

**Decisión (24 dic 2026): opción (a).** Cada paquete tiene un precio mensual por rango de trabajadores, y cada módulo suelto un precio adicional.

Los montos de abajo son una **propuesta para confirmar** y todavía no se cobran. Toman como referencia los planes vigentes (`netlify/functions/_planes.js`): «Cumplimiento laboral» cuesta lo mismo que el plan actual de cada rango, así ningún cliente actual paga más ni menos. Precios mensuales en MXN, más IVA.

| Paquete | 1-15 | 16-50 | 51-150 | 151-500 |
|---|---|---|---|---|
| ⏱ Jornada 40 | $399 | $899 | $1,999 | $3,999 |
| 👥 Capital humano | $649 | $1,499 | $3,299 | $6,999 |
| 🛡 Cumplimiento laboral (= plan actual) | $899 | $1,999 | $4,499 | $9,999 |
| 🏢 Empresa integral | $1,299 | $2,899 | $6,299 | $13,999 |
| 🌐 Compliance 360 | a cotizar | a cotizar | a cotizar | a cotizar |

Módulos sueltos que se agregan a cualquier paquete:

| Módulo | Precio mensual propuesto |
|---|---|
| Gobierno corporativo | $699 por sociedad |
| REPSE y proveedores | $499 |
| Protección de activos | $299 |
| Firmas electrónicas | firma en pantalla incluida; NOM-151 por créditos, como hoy |
| NOM transporte | $499 |
| Herramientas con IA (análisis de jornada, cláusulas, motor de riesgo) | $299 cada una, con un tope de consultas |
| Módulos nuevos (IMSS, contabilidad, datos, antilavado, penal, ambiental) | se fijan al liberarse |

**Qué falta para cobrar así**:
- Confirmar o ajustar los montos de las dos tablas.
- Pasarlos a `_planes.js`, al checkout y a la página de precios.

Mientras tanto, el admin ya puede armar cualquier combinación por cliente con 🧩 Módulos.
