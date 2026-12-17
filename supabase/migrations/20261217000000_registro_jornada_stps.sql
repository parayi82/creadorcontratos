-- ═══════════════════════════════════════════════════════════════════════════
-- REGISTRO ELECTRÓNICO DE LA JORNADA (STPS, DOF 16-12-2026) + ALERTAS
-- Art. 132 fr. XXXIV LFT y Disposiciones de carácter general de la STPS.
--
-- 1. Alertas de días que aún no pasan:
--    • Ninguna falta (injustificada o justificada) puede guardarse en una fecha
--      futura (trigger). Antes el "Control diario" del panel tomaba la fecha en
--      UTC y desde las 18:00 escribía las faltas en el día siguiente.
--    • Se borran las faltas futuras que ya existan (queda copia en
--      asistencias_bitacora) y se resuelven sus alertas.
--    • fn_reconciliar_asistencia: una falta de HOY marcada por RH sí genera acta
--      (antes solo se ignoraba, y el acta no se generaba nunca).
--    • fn_vacaciones_autorizadas_reconciliar usaba CURRENT_DATE (UTC).
--    • fn_resumen_matriz ya no cuenta alertas programadas a futuro.
-- 2. Datos que pide el registro: CURP, modalidad (presencial / teletrabajo /
--    híbrida) y exención por puesto de confianza en trabajadores; razón social
--    y registro patronal del patrón en checador_config.
-- 3. Registro alternativo: marcaciones.sin_conexion y registrar_marcacion()
--    con p_sin_conexion (12 parámetros; se elimina la firma de 11).
-- 4. Consulta y corrección por el trabajador (15 días):
--    solicitudes_correccion_jornada + solicitar_correccion_jornada() (backend)
--    + resolver_correccion_jornada() (RH).
-- 5. Telegram del trabajador: telegram_vinculos y telegram_codigos (solo
--    backend con service_role; RLS sin políticas).
--
-- Requiere: 20260902000002, 20261102000000, 20261103000000, 20261129000000.
-- Ejecutar completo en Supabase → SQL Editor. Idempotente (re-ejecutable).
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1a. Sin faltas en días futuros ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION fn_asistencias_sin_faltas_futuras()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.status IN ('falta_injustificada','falta_justificada')
     AND NEW.fecha > (now() AT TIME ZONE 'America/Mexico_City')::date THEN
    RAISE EXCEPTION 'No se puede registrar una falta en una fecha que aún no llega (%)', NEW.fecha
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_asistencias_sin_faltas_futuras ON asistencias;
CREATE TRIGGER trg_asistencias_sin_faltas_futuras
  BEFORE INSERT OR UPDATE OF status, fecha ON asistencias
  FOR EACH ROW EXECUTE FUNCTION fn_asistencias_sin_faltas_futuras();

-- ── 1b. Motor de asistencias: faltas de hoy sí generan acta ───────────────
CREATE OR REPLACE FUNCTION fn_reconciliar_asistencia()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_trab_nombre TEXT;
  v_hoy         DATE := (now() AT TIME ZONE 'America/Mexico_City')::date;
  v_status      TEXT;
  v_trab        UUID;
  v_fecha       DATE;
  v_rfc         TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_status := NULL; v_trab := OLD.trabajador_id; v_fecha := OLD.fecha; v_rfc := OLD.cliente_rfc;
  ELSE
    v_status := NEW.status; v_trab := NEW.trabajador_id; v_fecha := NEW.fecha; v_rfc := NEW.cliente_rfc;
  END IF;

  -- Un día futuro nunca genera acta ni alerta (trg_asistencias_sin_faltas_futuras
  -- ya impide guardarlo). HOY sí: si RH marca la falta en el control diario,
  -- el acta y la alerta se crean al momento y se limpian solas si después
  -- llega la checada. Antes "hoy" se ignoraba y esa falta nunca generaba acta.
  IF v_fecha > v_hoy AND v_status = 'falta_injustificada' THEN
    RETURN NULL;
  END IF;

  -- ── A. Falta injustificada → acta provisional + alerta ──────────────────
  IF v_status = 'falta_injustificada' THEN
    -- Si el día tiene vacaciones autorizadas, NO es falta: corregimos la fuente de verdad
    IF fn_dia_con_vacaciones_autorizadas(v_trab, v_fecha) THEN
      UPDATE asistencias SET status = 'vacaciones', fuente = 'programacion',
             notas = 'Reconciliado: día cubierto por periodo de vacaciones autorizado.'
       WHERE id = NEW.id;
      RETURN NULL; -- el UPDATE re-dispara este trigger con status='vacaciones'
    END IF;

    SELECT nombre INTO v_trab_nombre FROM trabajadores WHERE id = v_trab;

    INSERT INTO actas_inasistencia
      (trabajador_id, cliente_rfc, fecha, tipo, motivo, observaciones, estado)
    VALUES
      (v_trab, v_rfc, v_fecha, 'injustificada',
       'No se registró entrada en el checador digital.',
       'Generada automáticamente el ' || v_hoy || '. Actualice el motivo si la ausencia fue justificada.',
       'provisional')
    ON CONFLICT (trabajador_id, fecha) DO NOTHING; -- respeta actas ya trabajadas por RH

    INSERT INTO alertas_laborales
      (cliente_rfc, tipo, trabajador_nombre, trabajador_id, fecha_evento, fecha_alerta, mensaje, urgencia, leida, resuelta)
    VALUES
      (v_rfc, 'falta_injustificada', v_trab_nombre, v_trab, v_fecha, v_hoy,
       v_trab_nombre || ' no registró entrada el ' || to_char(v_fecha, 'DD/MM/YYYY') ||
       '. Se generó un acta de inasistencia provisional. Si la ausencia fue justificada, cambie el status del día en Control de Asistencias.',
       'alta', false, false)
    ON CONFLICT (cliente_rfc, tipo, trabajador_nombre, fecha_alerta) DO UPDATE
      SET trabajador_id = EXCLUDED.trabajador_id,
          fecha_evento  = EXCLUDED.fecha_evento,
          resuelta      = false, resuelta_en = NULL, resuelta_motivo = NULL;
    RETURN NULL;
  END IF;

  -- ── B. Falta justificada → acta justificada, alerta resuelta ────────────
  IF v_status = 'falta_justificada' THEN
    INSERT INTO actas_inasistencia
      (trabajador_id, cliente_rfc, fecha, tipo, motivo, estado)
    VALUES (v_trab, v_rfc, v_fecha, 'justificada', 'Ausencia justificada por el patrón.', 'cerrada')
    ON CONFLICT (trabajador_id, fecha) DO UPDATE
      SET tipo = 'justificada', estado = 'cerrada', updated_at = now();
    PERFORM fn_resolver_alertas_falta(v_trab, v_fecha, 'Falta justificada por RH');
    RETURN NULL;
  END IF;

  -- ── C. Incapacidad → acta justificada cerrada, alerta resuelta ──────────
  IF v_status = 'incapacidad' THEN
    UPDATE actas_inasistencia
       SET tipo = 'justificada', estado = 'cerrada',
           motivo = COALESCE(NULLIF(motivo, 'No se registró entrada en el checador digital.'), 'Incapacidad médica'),
           updated_at = now()
     WHERE trabajador_id = v_trab AND fecha = v_fecha;
    PERFORM fn_resolver_alertas_falta(v_trab, v_fecha, 'Incapacidad médica');
    RETURN NULL;
  END IF;

  -- ── D. Cualquier otro estado (presente/retraso/vacaciones/permiso/festivo/
  --      sin_registro) o borrado → el día NO es falta: limpiar acta provisional
  --      y resolver alertas. Las actas 'cerradas' son documentos formales: se
  --      conservan.
  DELETE FROM actas_inasistencia
   WHERE trabajador_id = v_trab AND fecha = v_fecha
     AND estado = 'provisional' AND tipo = 'injustificada';
  PERFORM fn_resolver_alertas_falta(v_trab, v_fecha,
    'Día reconciliado como ' || COALESCE(v_status, 'sin registro'));
  RETURN NULL;
END;
$$;

-- ── 1c. Vacaciones autorizadas: "ayer" en hora de México ─────────────────
CREATE OR REPLACE FUNCTION fn_vacaciones_autorizadas_reconciliar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d     DATE;
  v_hoy DATE := (now() AT TIME ZONE 'America/Mexico_City')::date;
BEGIN
  IF NEW.estado NOT IN ('autorizada','gozada') THEN RETURN NULL; END IF;
  FOR d IN SELECT generate_series(NEW.fecha_inicio, LEAST(NEW.fecha_fin, v_hoy - 1), '1 day')::date LOOP
    IF NOT NEW.incluye_finde AND EXTRACT(ISODOW FROM d) >= 6 THEN CONTINUE; END IF;
    UPDATE asistencias SET status = 'vacaciones', fuente = 'programacion',
           notas = COALESCE(NEW.notas, 'Periodo de vacaciones autorizado')
     WHERE trabajador_id = NEW.trabajador_id AND fecha = d
       AND status IN ('sin_registro','falta_injustificada');
  END LOOP;
  RETURN NULL;
END;
$$;

-- ── 1d. Resumen de matriz: sin alertas programadas a futuro ───────────────
CREATE OR REPLACE FUNCTION fn_resumen_matriz(p_rfcs TEXT[], p_desde DATE, p_hasta DATE)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
WITH
meses AS (
  SELECT gs::date AS ini,
         LEAST((gs + interval '1 month - 1 day')::date, p_hasta) AS fin,
         to_char(gs, 'YYYY-MM') AS mes
  FROM generate_series(date_trunc('month', p_desde), date_trunc('month', p_hasta), interval '1 month') gs
),
t AS (
  SELECT id, cliente_rfc, puesto, fecha_ingreso, fecha_baja, motivo_baja, salario_diario,
         (activo IS NOT FALSE AND fecha_baja IS NULL) AS es_activo,
         activo
  FROM trabajadores WHERE cliente_rfc = ANY(p_rfcs)
),
asist AS (
  SELECT rfc, to_char(m, 'YYYY-MM') AS mes, status, n FROM (
    SELECT cliente_rfc AS rfc, date_trunc('month', fecha) AS m, status, count(*) AS n
    FROM asistencias
    WHERE cliente_rfc = ANY(p_rfcs) AND fecha BETWEEN p_desde AND p_hasta
    GROUP BY 1, 2, 3
  ) g
),
trab AS (
  SELECT r.rfc, m.mes,
    count(t.id) FILTER (WHERE t.fecha_ingreso <= m.fin
      AND (CASE WHEN t.fecha_baja IS NOT NULL THEN t.fecha_baja > m.fin ELSE t.activo IS NOT FALSE END)) AS plantilla,
    count(t.id) FILTER (WHERE t.fecha_ingreso <= m.ini - 1
      AND (CASE WHEN t.fecha_baja IS NOT NULL THEN t.fecha_baja > m.ini - 1 ELSE t.activo IS NOT FALSE END)) AS plantilla_inicio,
    count(t.id) FILTER (WHERE t.fecha_ingreso BETWEEN m.ini AND m.fin) AS altas,
    count(t.id) FILTER (WHERE t.fecha_baja BETWEEN m.ini AND m.fin) AS bajas
  FROM unnest(p_rfcs) AS r(rfc)
  CROSS JOIN meses m
  LEFT JOIN t ON t.cliente_rfc = r.rfc
  GROUP BY r.rfc, m.mes
),
contrato AS (
  SELECT DISTINCT trabajador_id FROM documentos_expediente
  WHERE cliente_rfc = ANY(p_rfcs) AND trabajador_id IS NOT NULL AND tipo ILIKE '%contrato%'
),
actual AS (
  SELECT t.cliente_rfc AS rfc,
    count(*) AS activos,
    count(*) FILTER (WHERE c.trabajador_id IS NOT NULL) AS con_contrato,
    count(*) FILTER (WHERE t.salario_diario > 0) AS con_salario,
    coalesce(sum(t.salario_diario) FILTER (WHERE t.salario_diario > 0), 0) AS suma_sd,
    count(*) FILTER (WHERE t.fecha_ingreso > p_hasta - interval '1 year') AS ant_0_1,
    count(*) FILTER (WHERE t.fecha_ingreso <= p_hasta - interval '1 year' AND t.fecha_ingreso > p_hasta - interval '3 years') AS ant_1_3,
    count(*) FILTER (WHERE t.fecha_ingreso <= p_hasta - interval '3 years' AND t.fecha_ingreso > p_hasta - interval '5 years') AS ant_3_5,
    count(*) FILTER (WHERE t.fecha_ingreso <= p_hasta - interval '5 years' AND t.fecha_ingreso > p_hasta - interval '10 years') AS ant_5_10,
    count(*) FILTER (WHERE t.fecha_ingreso <= p_hasta - interval '10 years') AS ant_10
  FROM t LEFT JOIN contrato c ON c.trabajador_id = t.id
  WHERE t.es_activo
  GROUP BY t.cliente_rfc
)
SELECT jsonb_build_object(
  'asist', coalesce((SELECT jsonb_agg(to_jsonb(a)) FROM asist a), '[]'::jsonb),
  'trab',  coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM trab x), '[]'::jsonb),
  'actual', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM actual x), '[]'::jsonb),
  'puestos', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, coalesce(nullif(trim(puesto), ''), 'Sin puesto') AS puesto, count(*) AS n
      FROM t WHERE es_activo GROUP BY 1, 2) x), '[]'::jsonb),
  'motivos', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, coalesce(nullif(trim(motivo_baja), ''), 'Sin motivo') AS motivo, count(*) AS n
      FROM t WHERE fecha_baja BETWEEN p_desde AND p_hasta GROUP BY 1, 2) x), '[]'::jsonb),
  'docs', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, count(*) AS n FROM documentos_expediente
      WHERE cliente_rfc = ANY(p_rfcs) AND fecha BETWEEN p_desde AND p_hasta GROUP BY 1) x), '[]'::jsonb),
  'alertas', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, count(*) AS total, count(*) FILTER (WHERE urgencia = 'alta') AS alta
      FROM alertas_laborales WHERE cliente_rfc = ANY(p_rfcs) AND resuelta IS NOT TRUE
        AND fecha_alerta <= (now() AT TIME ZONE 'America/Mexico_City')::date GROUP BY 1) x), '[]'::jsonb),
  'actas', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, count(*) AS n FROM actas_inasistencia
      WHERE cliente_rfc = ANY(p_rfcs) AND estado = 'provisional' GROUP BY 1) x), '[]'::jsonb),
  'firmas', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, count(*) AS n FROM firmas_electronicas
      WHERE cliente_rfc = ANY(p_rfcs) AND coalesce(allsign_estado, estado, 'pendiente') = 'pendiente' GROUP BY 1) x), '[]'::jsonb),
  'vacaciones', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cliente_rfc AS rfc, estado, count(*) AS n, coalesce(sum(dias), 0) AS dias FROM vacaciones_programadas
      WHERE cliente_rfc = ANY(p_rfcs) AND fecha_inicio <= p_hasta AND fecha_fin >= p_desde GROUP BY 1, 2) x), '[]'::jsonb)
);
$$;

REVOKE ALL ON FUNCTION fn_resumen_matriz(TEXT[], DATE, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_resumen_matriz(TEXT[], DATE, DATE) TO service_role;

-- ── 1e. Limpieza: faltas ya guardadas en días que no han llegado ──────────
--   El DELETE queda en asistencias_bitacora (trg_auditar_asistencias) y
--   trg_reconciliar_asistencia borra el acta provisional y resuelve la alerta.
DELETE FROM asistencias
 WHERE status IN ('falta_injustificada','falta_justificada')
   AND fecha > (now() AT TIME ZONE 'America/Mexico_City')::date;

UPDATE alertas_laborales
   SET resuelta = true, resuelta_en = now(), leida = true,
       resuelta_motivo = 'La fecha del evento aún no llegaba (falta registrada por error en un día futuro)'
 WHERE tipo IN ('falta_injustificada','retraso') AND resuelta = false
   AND fecha_evento > (now() AT TIME ZONE 'America/Mexico_City')::date;

-- ── 2. Datos del registro: trabajador y patrón ────────────────────────────
ALTER TABLE trabajadores
  ADD COLUMN IF NOT EXISTS curp                   TEXT,
  ADD COLUMN IF NOT EXISTS modalidad              TEXT NOT NULL DEFAULT 'presencial',
  ADD COLUMN IF NOT EXISTS registro_exento        BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS registro_exento_motivo TEXT;

ALTER TABLE trabajadores DROP CONSTRAINT IF EXISTS trabajadores_modalidad_chk;
ALTER TABLE trabajadores ADD CONSTRAINT trabajadores_modalidad_chk
  CHECK (modalidad IN ('presencial','teletrabajo','hibrida'));
-- Formato CURP (18 caracteres). NOT VALID: no revisa renglones viejos.
ALTER TABLE trabajadores DROP CONSTRAINT IF EXISTS trabajadores_curp_chk;
ALTER TABLE trabajadores ADD CONSTRAINT trabajadores_curp_chk
  CHECK (curp IS NULL OR curp = '' OR curp ~ '^[A-Z][AEIOUX][A-Z]{2}[0-9]{6}[HMX][A-Z]{5}[0-9A-Z][0-9]$') NOT VALID;

COMMENT ON COLUMN trabajadores.curp IS 'CURP del trabajador (dato obligatorio del registro electrónico de jornada, STPS DOF 16-12-2026).';
COMMENT ON COLUMN trabajadores.modalidad IS 'presencial | teletrabajo | hibrida. En esquemas híbridos se registran las horas presenciales y las de teletrabajo.';
COMMENT ON COLUMN trabajadores.registro_exento IS 'Exceptuado del registro electrónico (p. ej. confianza o dirección con libertad real de horario). No lo exime de los límites de jornada, descansos ni tiempo extra.';

-- Jornada partida (dos bloques). Venía solo del script suelto
-- sql-turno-mixto.sql; aquí queda versionada (IF NOT EXISTS: no cambia nada
-- si ya se había corrido). El registro STPS suma los dos bloques.
ALTER TABLE trabajadores
  ADD COLUMN IF NOT EXISTS hora_entrada_habitual_2 TIME,
  ADD COLUMN IF NOT EXISTS hora_salida_habitual_2  TIME;
ALTER TABLE asistencias
  ADD COLUMN IF NOT EXISTS hora_entrada_2 TIME,
  ADD COLUMN IF NOT EXISTS hora_salida_2  TIME;

ALTER TABLE checador_config
  ADD COLUMN IF NOT EXISTS razon_social      TEXT,
  ADD COLUMN IF NOT EXISTS registro_patronal TEXT;

-- ── 3. Registro alternativo (sin conexión) ────────────────────────────────
ALTER TABLE marcaciones
  ADD COLUMN IF NOT EXISTS sin_conexion BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN marcaciones.sin_conexion IS
  'La checada se tomó sin internet y se integró después. hora_dispositivo es la hora original; ts_servidor, la de integración.';

-- Sin internet no se puede subir la foto. En modo «obligatoria» la checada
-- se acepta igual (el registro alternativo no puede perderse) con este estado.
ALTER TABLE marcaciones DROP CONSTRAINT IF EXISTS marcaciones_foto_estado_chk;
ALTER TABLE marcaciones ADD CONSTRAINT marcaciones_foto_estado_chk CHECK (
  foto_estado IS NULL OR foto_estado IN
    ('tomada','sin_camara','permiso_denegado','sin_consentimiento','error','sin_conexion')
);

DROP FUNCTION IF EXISTS registrar_marcacion(UUID,TEXT,DATE,TIMESTAMP,TEXT,NUMERIC,NUMERIC,TEXT,TEXT,TEXT,TEXT);

CREATE OR REPLACE FUNCTION registrar_marcacion(
  p_trabajador_id    UUID,
  p_tipo             TEXT,
  p_fecha            DATE,
  p_hora_dispositivo TIMESTAMP DEFAULT NULL,
  p_nip              TEXT      DEFAULT NULL,
  p_geo_lat          NUMERIC   DEFAULT NULL,
  p_geo_lng          NUMERIC   DEFAULT NULL,
  p_status           TEXT      DEFAULT 'presente',
  p_foto_path        TEXT      DEFAULT NULL,
  p_foto_sha256      TEXT      DEFAULT NULL,
  p_foto_estado      TEXT      DEFAULT NULL,
  p_sin_conexion     BOOLEAN   DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t         RECORD;
  v_hoy     DATE := (now() AT TIME ZONE 'America/Mexico_City')::date;
  v_ultimo  TEXT;
  v_hora    TIME;
  v_id      BIGINT;
  v_ts      TIMESTAMPTZ;
  a         RECORD;
  v_modo    TEXT;
  v_fpath   TEXT;
  v_fsha    TEXT;
  v_festado TEXT;
BEGIN
  IF p_tipo NOT IN ('entrada','inicio_pausa','fin_pausa','salida') THEN
    RAISE EXCEPTION 'Tipo de marcación no válido: %', p_tipo;
  END IF;

  SELECT id, cliente_rfc, nip, activo INTO t FROM trabajadores WHERE id = p_trabajador_id;
  IF NOT FOUND OR NOT coalesce(t.activo, false) THEN
    RAISE EXCEPTION 'Trabajador no encontrado o inactivo';
  END IF;
  IF fn_puede_operar_cliente(t.cliente_rfc) IS NOT TRUE THEN
    RAISE EXCEPTION 'Sin permiso para registrar asistencia de este trabajador'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- NIP validado en el servidor (si el trabajador tiene uno)
  IF nullif(trim(coalesce(t.nip,'')),'') IS NOT NULL
     AND trim(coalesce(p_nip,'')) <> trim(t.nip) THEN
    RAISE EXCEPTION 'NIP incorrecto';
  END IF;

  -- La jornada debe ser de ayer/hoy/mañana (cubre zonas horarias de MX y
  -- turno nocturno); impide fabricar checadas de fechas pasadas.
  -- Registro alternativo (STPS): la checada que el kiosco guardó sin internet
  -- llega después con su hora original y queda marcada sin_conexion = true;
  -- se aceptan hasta 3 días atrás.
  IF p_fecha IS NULL OR p_fecha > v_hoy + 1
     OR p_fecha < v_hoy - (CASE WHEN coalesce(p_sin_conexion, false) THEN 3 ELSE 1 END) THEN
    RAISE EXCEPTION 'Fecha de jornada fuera de rango: %', p_fecha;
  END IF;
  IF coalesce(p_sin_conexion, false) AND p_hora_dispositivo IS NULL THEN
    RAISE EXCEPTION 'Una checada sin conexión debe traer la hora en que se tomó';
  END IF;

  -- ── Foto ──
  v_modo := coalesce((SELECT foto_modo FROM checador_config WHERE cliente_rfc = t.cliente_rfc), 'apagada');
  IF p_foto_path IS NOT NULL THEN
    IF v_modo = 'apagada' THEN
      RAISE EXCEPTION 'La foto al checar no está activada para esta empresa';
    END IF;
    IF NOT fn_consentimiento_vigente(p_trabajador_id, 'foto_checador') THEN
      RAISE EXCEPTION 'El trabajador no ha autorizado la foto al checar';
    END IF;
    IF NOT starts_with(p_foto_path, t.cliente_rfc || '/' || p_trabajador_id::text || '/')
       OR p_foto_path !~ '\.jpg$' OR position('..' IN p_foto_path) > 0 THEN
      RAISE EXCEPTION 'Ruta de foto no válida';
    END IF;
    IF coalesce(p_foto_sha256,'') !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Huella SHA-256 de la foto no válida';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o
                    WHERE o.bucket_id = 'checadas' AND o.name = p_foto_path) THEN
      RAISE EXCEPTION 'La foto no se encontró en el almacenamiento';
    END IF;
    v_fpath := p_foto_path; v_fsha := p_foto_sha256; v_festado := 'tomada';
  ELSE
    IF coalesce(p_sin_conexion, false) AND v_modo IN ('opcional','obligatoria') THEN
      v_festado := 'sin_conexion';
    ELSIF v_modo = 'obligatoria' THEN
      RAISE EXCEPTION 'Esta empresa requiere foto para checar';
    ELSIF v_modo = 'opcional' THEN
      v_festado := CASE WHEN p_foto_estado IN ('sin_camara','permiso_denegado','sin_consentimiento','error')
                        THEN p_foto_estado ELSE 'error' END;
    END IF;  -- apagada → NULL
  END IF;

  -- Serializar checadas del mismo trabajador (doble toque)
  PERFORM pg_advisory_xact_lock(hashtext('marcacion:' || p_trabajador_id::text));

  v_ultimo := fn_ultima_marcacion(p_trabajador_id, p_fecha);
  IF v_ultimo IS NULL THEN
    -- Jornadas abiertas antes de existir la tabla marcaciones: inferir del resumen
    SELECT hora_entrada, hora_salida INTO a
      FROM asistencias WHERE trabajador_id = p_trabajador_id AND fecha = p_fecha;
    IF FOUND AND a.hora_entrada IS NOT NULL THEN
      v_ultimo := CASE WHEN a.hora_salida IS NULL THEN 'entrada' ELSE 'salida' END;
    END IF;
  END IF;

  IF p_tipo = 'entrada' AND v_ultimo IS NOT NULL THEN
    RAISE EXCEPTION 'Ya hay una entrada registrada para esta jornada';
  ELSIF p_tipo = 'inicio_pausa' AND coalesce(v_ultimo,'') NOT IN ('entrada','fin_pausa') THEN
    RAISE EXCEPTION 'No se puede iniciar pausa: el trabajador no está dentro';
  ELSIF p_tipo = 'fin_pausa' AND coalesce(v_ultimo,'') <> 'inicio_pausa' THEN
    RAISE EXCEPTION 'No hay una pausa abierta';
  ELSIF p_tipo = 'salida' AND coalesce(v_ultimo,'') NOT IN ('entrada','inicio_pausa','fin_pausa') THEN
    RAISE EXCEPTION 'No hay una entrada abierta para registrar la salida';
  END IF;

  INSERT INTO marcaciones (trabajador_id, cliente_rfc, fecha, tipo, hora_dispositivo,
                           fuente, geo_lat, geo_lng, foto_path, foto_sha256, foto_estado, sin_conexion)
  VALUES (p_trabajador_id, t.cliente_rfc, p_fecha, p_tipo, p_hora_dispositivo,
          'checador', p_geo_lat, p_geo_lng, v_fpath, v_fsha, v_festado, coalesce(p_sin_conexion, false))
  RETURNING id, ts_servidor INTO v_id, v_ts;

  -- Resumen diario en asistencias (hora declarada por el dispositivo;
  -- entrada_ts/salida_ts las sella trg_sellar_marcaciones).
  v_hora := date_trunc('second', coalesce(p_hora_dispositivo, now() AT TIME ZONE 'America/Mexico_City'))::time;

  IF p_tipo = 'entrada' THEN
    INSERT INTO asistencias (trabajador_id, cliente_rfc, fecha, status, hora_entrada,
                             fuente, notas, geo_lat, geo_lng)
    VALUES (p_trabajador_id, t.cliente_rfc, p_fecha,
            CASE WHEN p_status = 'retraso' THEN 'retraso' ELSE 'presente' END,
            v_hora, 'checador', 'Registrado vía checador digital', p_geo_lat, p_geo_lng)
    ON CONFLICT (trabajador_id, fecha) DO UPDATE
      SET status       = EXCLUDED.status,
          hora_entrada = EXCLUDED.hora_entrada,
          geo_lat      = EXCLUDED.geo_lat,
          geo_lng      = EXCLUDED.geo_lng;
  ELSIF p_tipo = 'salida' THEN
    UPDATE asistencias SET hora_salida = v_hora
     WHERE trabajador_id = p_trabajador_id AND fecha = p_fecha;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'tipo', p_tipo, 'fecha', p_fecha,
                            'ts_servidor', v_ts, 'foto_estado', v_festado,
                            'sin_conexion', coalesce(p_sin_conexion, false));
END;
$$;

REVOKE ALL ON FUNCTION registrar_marcacion(UUID,TEXT,DATE,TIMESTAMP,TEXT,NUMERIC,NUMERIC,TEXT,TEXT,TEXT,TEXT,BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION registrar_marcacion(UUID,TEXT,DATE,TIMESTAMP,TEXT,NUMERIC,NUMERIC,TEXT,TEXT,TEXT,TEXT,BOOLEAN) TO authenticated;

-- ── 4. Solicitudes de corrección del trabajador (15 días) ─────────────────
CREATE TABLE IF NOT EXISTS solicitudes_correccion_jornada (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cliente_rfc      TEXT        NOT NULL,
  trabajador_id    UUID        NOT NULL,     -- sin FK: la evidencia no se arrastra al borrar
  fecha            DATE        NOT NULL,     -- día de la jornada que se pide corregir
  descripcion      TEXT        NOT NULL CHECK (length(trim(descripcion)) BETWEEN 5 AND 1000),
  origen           TEXT        NOT NULL DEFAULT 'telegram'
                     CHECK (origen IN ('telegram','kiosco','portal','rh')),
  estado           TEXT        NOT NULL DEFAULT 'pendiente'
                     CHECK (estado IN ('pendiente','aceptada','rechazada')),
  respuesta        TEXT,
  marcacion_id     BIGINT,                   -- contra-asiento creado al aceptar
  creada_ts        TIMESTAMPTZ NOT NULL DEFAULT now(),
  resuelta_ts      TIMESTAMPTZ,
  resuelta_por_uid UUID,
  CONSTRAINT scj_respuesta_chk CHECK (estado = 'pendiente' OR length(trim(coalesce(respuesta,''))) >= 3)
);
CREATE INDEX IF NOT EXISTS idx_scj_cliente_estado ON solicitudes_correccion_jornada (cliente_rfc, estado, creada_ts DESC);
CREATE INDEX IF NOT EXISTS idx_scj_trabajador     ON solicitudes_correccion_jornada (trabajador_id, creada_ts DESC);

-- Evidencia: no se borra, y una vez resuelta no cambia. Solo pasa de
-- 'pendiente' a 'aceptada'/'rechazada' y nunca cambian trabajador, día ni texto.
CREATE OR REPLACE FUNCTION fn_scj_proteger()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Las solicitudes de corrección no se pueden borrar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.estado <> 'pendiente' THEN
    RAISE EXCEPTION 'La solicitud ya fue resuelta' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.cliente_rfc IS DISTINCT FROM OLD.cliente_rfc OR NEW.trabajador_id IS DISTINCT FROM OLD.trabajador_id
     OR NEW.fecha IS DISTINCT FROM OLD.fecha OR NEW.descripcion IS DISTINCT FROM OLD.descripcion
     OR NEW.origen IS DISTINCT FROM OLD.origen OR NEW.creada_ts IS DISTINCT FROM OLD.creada_ts THEN
    RAISE EXCEPTION 'Solo se puede resolver la solicitud, no cambiarla' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.resuelta_ts := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_scj_proteger ON solicitudes_correccion_jornada;
CREATE TRIGGER trg_scj_proteger
  BEFORE UPDATE OR DELETE ON solicitudes_correccion_jornada
  FOR EACH ROW EXECUTE FUNCTION fn_scj_proteger();

ALTER TABLE solicitudes_correccion_jornada ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON solicitudes_correccion_jornada FROM anon, authenticated;
GRANT SELECT ON solicitudes_correccion_jornada TO authenticated;
DROP POLICY IF EXISTS "scj_select" ON solicitudes_correccion_jornada;
CREATE POLICY "scj_select" ON solicitudes_correccion_jornada FOR SELECT
  USING (fn_puede_operar_cliente(cliente_rfc));

-- Alta (la llama el backend del bot de Telegram con service_role)
CREATE OR REPLACE FUNCTION solicitar_correccion_jornada(
  p_trabajador_id UUID, p_fecha DATE, p_descripcion TEXT, p_origen TEXT DEFAULT 'telegram'
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t     RECORD;
  v_hoy DATE := (now() AT TIME ZONE 'America/Mexico_City')::date;
  v_id  BIGINT;
BEGIN
  SELECT id, cliente_rfc INTO t FROM trabajadores WHERE id = p_trabajador_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trabajador no encontrado'; END IF;
  IF p_fecha IS NULL OR p_fecha > v_hoy OR p_fecha < v_hoy - 15 THEN
    RAISE EXCEPTION 'Solo se puede pedir corrección de los últimos 15 días';
  END IF;
  IF length(trim(coalesce(p_descripcion,''))) < 5 THEN
    RAISE EXCEPTION 'Describe qué hay que corregir (mínimo 5 caracteres)';
  END IF;
  IF (SELECT count(*) FROM solicitudes_correccion_jornada
       WHERE trabajador_id = p_trabajador_id AND estado = 'pendiente') >= 10 THEN
    RAISE EXCEPTION 'Tienes 10 solicitudes pendientes; espera a que RH las resuelva';
  END IF;
  INSERT INTO solicitudes_correccion_jornada (cliente_rfc, trabajador_id, fecha, descripcion, origen)
  VALUES (t.cliente_rfc, p_trabajador_id, p_fecha, left(trim(p_descripcion), 1000),
          CASE WHEN p_origen IN ('telegram','kiosco','portal','rh') THEN p_origen ELSE 'telegram' END)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'fecha', p_fecha);
END;
$$;
REVOKE ALL ON FUNCTION solicitar_correccion_jornada(UUID, DATE, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION solicitar_correccion_jornada(UUID, DATE, TEXT, TEXT) TO service_role;

-- Resolución por RH. Al aceptar puede agregar la checada faltante
-- (contra-asiento con motivo en marcaciones) y ajustar el resumen del día.
CREATE OR REPLACE FUNCTION resolver_correccion_jornada(
  p_id        BIGINT,
  p_aceptar   BOOLEAN,
  p_respuesta TEXT,
  p_tipo      TEXT DEFAULT NULL,   -- entrada | inicio_pausa | fin_pausa | salida
  p_hora      TIME DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s      RECORD;
  v_mid  BIGINT;
BEGIN
  SELECT * INTO s FROM solicitudes_correccion_jornada WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada'; END IF;
  IF fn_puede_operar_cliente(s.cliente_rfc) IS NOT TRUE THEN
    RAISE EXCEPTION 'Sin permiso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.estado <> 'pendiente' THEN RAISE EXCEPTION 'La solicitud ya fue resuelta'; END IF;
  IF length(trim(coalesce(p_respuesta,''))) < 3 THEN
    RAISE EXCEPTION 'Escribe la respuesta para el trabajador';
  END IF;

  IF p_aceptar IS TRUE AND p_tipo IS NOT NULL THEN
    IF p_tipo NOT IN ('entrada','inicio_pausa','fin_pausa','salida') OR p_hora IS NULL THEN
      RAISE EXCEPTION 'Para agregar la checada indica tipo y hora';
    END IF;
    INSERT INTO marcaciones (trabajador_id, cliente_rfc, fecha, tipo, hora_dispositivo, fuente, motivo)
    VALUES (s.trabajador_id, s.cliente_rfc, s.fecha, p_tipo, s.fecha + p_hora, 'correccion',
            left('Solicitud del trabajador #' || s.id || ': ' || s.descripcion || ' — RH: ' || trim(p_respuesta), 2000))
    RETURNING id INTO v_mid;
    IF p_tipo = 'entrada' THEN
      INSERT INTO asistencias (trabajador_id, cliente_rfc, fecha, status, hora_entrada, fuente, notas)
      VALUES (s.trabajador_id, s.cliente_rfc, s.fecha, 'presente', p_hora, 'correccion',
              'Corrección solicitada por el trabajador (#' || s.id || ')')
      ON CONFLICT (trabajador_id, fecha) DO UPDATE
        SET hora_entrada = EXCLUDED.hora_entrada,
            status = CASE WHEN asistencias.status IN ('falta_injustificada','sin_registro') THEN 'presente' ELSE asistencias.status END,
            fuente = 'correccion',
            notas  = coalesce(asistencias.notas || ' · ', '') || EXCLUDED.notas;
    ELSIF p_tipo = 'salida' THEN
      UPDATE asistencias SET hora_salida = p_hora, fuente = 'correccion',
             notas = coalesce(notas || ' · ', '') || 'Corrección solicitada por el trabajador (#' || s.id || ')'
       WHERE trabajador_id = s.trabajador_id AND fecha = s.fecha;
    END IF;
  END IF;

  UPDATE solicitudes_correccion_jornada
     SET estado = CASE WHEN p_aceptar IS TRUE THEN 'aceptada' ELSE 'rechazada' END,
         respuesta = left(trim(p_respuesta), 1000),
         marcacion_id = v_mid,
         resuelta_por_uid = auth.uid()
   WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', CASE WHEN p_aceptar IS TRUE THEN 'aceptada' ELSE 'rechazada' END,
                            'marcacion_id', v_mid);
END;
$$;
REVOKE ALL ON FUNCTION resolver_correccion_jornada(BIGINT, BOOLEAN, TEXT, TEXT, TIME) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION resolver_correccion_jornada(BIGINT, BOOLEAN, TEXT, TEXT, TIME) TO authenticated;

-- ── 5. Telegram del trabajador ────────────────────────────────────────────
-- Un chat de Telegram = un trabajador. Se vincula con un código de un solo uso
-- (24 h) que genera RH; se guarda solo su SHA-256.
CREATE TABLE IF NOT EXISTS telegram_vinculos (
  chat_id        BIGINT PRIMARY KEY,
  trabajador_id  UUID        NOT NULL,
  cliente_rfc    TEXT        NOT NULL,
  vinculado_ts   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ultimo_uso_ts  TIMESTAMPTZ,
  activo         BOOLEAN     NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_telegram_trabajador_activo
  ON telegram_vinculos (trabajador_id) WHERE activo;
CREATE INDEX IF NOT EXISTS idx_telegram_cliente ON telegram_vinculos (cliente_rfc);

CREATE TABLE IF NOT EXISTS telegram_codigos (
  codigo_hash    TEXT PRIMARY KEY,              -- SHA-256 del código
  trabajador_id  UUID        NOT NULL,
  cliente_rfc    TEXT        NOT NULL,
  creado_por_uid UUID,
  creado_ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expira_ts      TIMESTAMPTZ NOT NULL,
  usado_ts       TIMESTAMPTZ,
  intentos       INT         NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_telegram_codigos_trab ON telegram_codigos (trabajador_id);

-- Solo el backend (service_role). RLS activo sin políticas, a propósito.
ALTER TABLE telegram_vinculos ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_codigos  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON telegram_vinculos, telegram_codigos FROM anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN (correr después de aplicar)
-- 1) Triggers nuevos:
--   SELECT tgname FROM pg_trigger WHERE tgname IN
--     ('trg_asistencias_sin_faltas_futuras','trg_scj_proteger');          → 2 renglones
-- 2) Una sola versión de registrar_marcacion, con 12 parámetros:
--   SELECT pg_get_function_identity_arguments(oid) FROM pg_proc WHERE proname = 'registrar_marcacion';
-- 3) Ya no hay faltas en días futuros:
--   SELECT count(*) FROM asistencias
--    WHERE status LIKE 'falta%' AND fecha > (now() AT TIME ZONE 'America/Mexico_City')::date;   → 0
-- 4) Columnas y tablas nuevas:
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name = 'trabajadores' AND column_name IN ('curp','modalidad','registro_exento');  → 3
--   SELECT relname, relrowsecurity FROM pg_class
--    WHERE relname IN ('solicitudes_correccion_jornada','telegram_vinculos','telegram_codigos');  → 3, true
-- 5) Una falta en el futuro se rechaza (se revierte sola):
--   DO $$ BEGIN
--     INSERT INTO asistencias (trabajador_id, cliente_rfc, fecha, status)
--     SELECT id, cliente_rfc, current_date + 5, 'falta_injustificada' FROM trabajadores LIMIT 1;
--     RAISE EXCEPTION 'FALLO: se aceptó una falta futura';
--   EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK: falta futura rechazada';
--   END $$;
-- ═══════════════════════════════════════════════════════════════════════════
