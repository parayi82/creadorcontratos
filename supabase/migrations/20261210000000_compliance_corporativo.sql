-- ═══════════════════════════════════════════════════════════════════════════
-- COMPLIANCE CORPORATIVO (módulo del portal 'corporativo', apagado por omisión)
-- Sociedad, socios/accionistas y beneficiario controlador, órganos de
-- administración y vigilancia, poderes, asambleas (actas, convocatorias,
-- quórum), escrituras e instrumentos notariales, libro de registro de
-- acciones / partes sociales y variaciones de capital, y control de
-- obligaciones cumplidas.
--
-- • Todas las tablas usan cliente_rfc (la clave de datos; una sucursal con
--   RFC compartido es RFC-Snn) y RLS con fn_puede_operar_cliente(): el propio
--   cliente, su despacho/matriz o un admin.
-- • corp_movimientos (libro de registro) es SOLO-AGREGAR: no se edita ni se
--   borra; una corrección es un renglón tipo 'anulacion' que apunta al
--   original (anula_id), igual que marcaciones.
-- • Lo demás se puede editar, pero cada UPDATE/DELETE deja la fila anterior en
--   corp_bitacora (solo la escribe el trigger SECURITY DEFINER).
-- • Bucket privado 'corporativo' (PDF/JPEG/PNG, 20 MB) en <cliente_rfc>/…, solo
--   INSERT/SELECT: los archivos no se pueden sobrescribir ni borrar desde la app.
--
-- Requiere: 20261102000000_marcaciones_inmutables.sql (fn_puede_operar_cliente)
-- y 20261103000000_fotos_checador.sql (fn_registro_inmutable).
-- Ejecutar completo en Supabase SQL Editor. Idempotente (re-ejecutable).
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 0. Sellos y bitácora comunes ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION fn_corp_sellar()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.actualizado_ts      := now();
  NEW.actualizado_por_uid := auth.uid();
  IF TG_OP = 'UPDATE' THEN
    NEW.cliente_rfc := OLD.cliente_rfc;   -- un registro no cambia de empresa
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS corp_bitacora (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tabla         TEXT        NOT NULL,
  operacion     TEXT        NOT NULL,
  cliente_rfc   TEXT        NOT NULL,
  registro_id   TEXT,
  fila_anterior JSONB       NOT NULL,
  ts_servidor   TIMESTAMPTZ NOT NULL DEFAULT now(),
  por_uid       UUID
);
CREATE INDEX IF NOT EXISTS idx_corp_bitacora_cliente ON corp_bitacora(cliente_rfc, ts_servidor DESC);
ALTER TABLE corp_bitacora ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "corp_bitacora_select" ON corp_bitacora;
CREATE POLICY "corp_bitacora_select" ON corp_bitacora FOR SELECT
  USING (fn_puede_operar_cliente(cliente_rfc));
-- Sin políticas de escritura: solo el trigger (SECURITY DEFINER) inserta.

CREATE OR REPLACE FUNCTION fn_corp_auditar()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_fila JSONB := to_jsonb(OLD);
BEGIN
  INSERT INTO corp_bitacora (tabla, operacion, cliente_rfc, registro_id, fila_anterior, por_uid)
  VALUES (TG_TABLE_NAME, TG_OP, OLD.cliente_rfc,
          coalesce(v_fila ->> 'id', v_fila ->> 'clave', OLD.cliente_rfc), v_fila, auth.uid());
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION fn_corp_auditar() FROM PUBLIC;

-- ── 1. Sociedad (un renglón por clave) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS corp_sociedad (
  cliente_rfc               TEXT PRIMARY KEY,
  razon_social              TEXT,
  tipo_sociedad             TEXT CHECK (tipo_sociedad IN ('sa','sapi','sas','srl','sc','ac','otra')),
  capital_variable          BOOLEAN NOT NULL DEFAULT true,
  fecha_constitucion        DATE,
  escritura_numero          TEXT,
  notario                   TEXT,
  notaria_numero            TEXT,
  notaria_lugar             TEXT,
  folio_mercantil           TEXT,
  domicilio_social          TEXT,
  objeto_social             TEXT,
  duracion                  TEXT,
  capital_fijo              NUMERIC(18,2),
  capital_variable_monto    NUMERIC(18,2),
  valor_nominal             NUMERIC(18,4),
  cierre_ejercicio_mes      SMALLINT NOT NULL DEFAULT 12 CHECK (cierre_ejercicio_mes BETWEEN 1 AND 12),
  organo_administracion     TEXT CHECK (organo_administracion IN ('administrador_unico','consejo','gerente_unico','consejo_gerentes')),
  clausula_extranjeros      TEXT CHECK (clausula_extranjeros IN ('exclusion','admision')),
  -- Días de anticipación de la convocatoria que fijan los estatutos (NULL = regla supletoria)
  dias_convocatoria         SMALLINT CHECK (dias_convocatoria IS NULL OR dias_convocatoria BETWEEN 0 AND 120),
  libro_actas_asambleas     BOOLEAN NOT NULL DEFAULT false,
  libro_actas_consejo       BOOLEAN NOT NULL DEFAULT false,
  libro_registro_acciones   BOOLEAN NOT NULL DEFAULT false,
  libro_variaciones_capital BOOLEAN NOT NULL DEFAULT false,
  inscrita_rnie             BOOLEAN NOT NULL DEFAULT false,
  notas                     TEXT,
  creado_ts                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts            TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid       UUID
);

-- ── 2. Socios / accionistas ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS corp_socios (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc              TEXT NOT NULL,
  nombre                   TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
  rfc_socio                TEXT,
  tipo_persona             TEXT NOT NULL DEFAULT 'fisica' CHECK (tipo_persona IN ('fisica','moral')),
  nacionalidad             TEXT,
  domicilio                TEXT,
  acciones                 NUMERIC(20,4) NOT NULL DEFAULT 0 CHECK (acciones >= 0),
  serie                    TEXT,
  aportacion               NUMERIC(18,2) CHECK (aportacion IS NULL OR aportacion >= 0),
  beneficiario_controlador BOOLEAN NOT NULL DEFAULT false,
  fecha_ingreso            DATE,
  activo                   BOOLEAN NOT NULL DEFAULT true,
  notas                    TEXT,
  creado_ts                TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid      UUID
);
CREATE INDEX IF NOT EXISTS idx_corp_socios_cliente ON corp_socios(cliente_rfc);

-- ── 3. Órganos: administración, consejo, comisarios, directivos ───────────
CREATE TABLE IF NOT EXISTS corp_cargos (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc         TEXT NOT NULL,
  nombre              TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
  cargo               TEXT NOT NULL CHECK (cargo IN ('administrador_unico','presidente_consejo','secretario_consejo',
                        'tesorero','consejero','comisario','gerente','director_general','secretario_no_miembro',
                        'consejo_vigilancia','otro')),
  fecha_nombramiento  DATE,
  fecha_termino       DATE,
  asamblea_id         UUID,
  vigente             BOOLEAN NOT NULL DEFAULT true,
  notas               TEXT,
  creado_ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid UUID
);
CREATE INDEX IF NOT EXISTS idx_corp_cargos_cliente ON corp_cargos(cliente_rfc);

-- ── 4. Escrituras e instrumentos ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS corp_documentos (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc         TEXT NOT NULL,
  tipo                TEXT NOT NULL CHECK (tipo IN ('constitutiva','reforma_estatutos','protocolizacion','poder',
                        'revocacion_poder','aumento_capital','disminucion_capital','transmision_acciones','fusion',
                        'escision','transformacion','disolucion','titulo_accion','acta_libro','otro')),
  titulo              TEXT NOT NULL CHECK (length(trim(titulo)) > 0),
  numero_instrumento  TEXT,
  fecha               DATE,
  notario             TEXT,
  notaria_numero      TEXT,
  notaria_lugar       TEXT,
  folio_mercantil     TEXT,
  inscrito_rpc        BOOLEAN NOT NULL DEFAULT false,
  fecha_inscripcion   DATE,
  asamblea_id         UUID,
  archivo_path        TEXT,
  archivo_nombre      TEXT,
  archivo_sha256      TEXT CHECK (archivo_sha256 IS NULL OR archivo_sha256 ~ '^[0-9a-f]{64}$'),
  notas               TEXT,
  creado_ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid UUID,
  -- El archivo tiene que estar en la carpeta de la misma empresa
  CONSTRAINT corp_documentos_ruta CHECK (
    archivo_path IS NULL OR left(archivo_path, length(cliente_rfc) + 1) = cliente_rfc || '/')
);
CREATE INDEX IF NOT EXISTS idx_corp_documentos_cliente ON corp_documentos(cliente_rfc);

-- ── 5. Poderes ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS corp_poderes (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc         TEXT NOT NULL,
  apoderado           TEXT NOT NULL CHECK (length(trim(apoderado)) > 0),
  facultades          TEXT[] NOT NULL DEFAULT '{}' CHECK (facultades <@ ARRAY['pleitos_cobranzas','administracion',
                        'dominio','titulos_credito','laboral','sustitucion','especial']::TEXT[]),
  mancomunado         BOOLEAN NOT NULL DEFAULT false,
  escritura_numero    TEXT,
  notario             TEXT,
  fecha_otorgamiento  DATE,
  vigencia_hasta      DATE,
  inscrito_rpc        BOOLEAN NOT NULL DEFAULT false,
  revocado            BOOLEAN NOT NULL DEFAULT false,
  fecha_revocacion    DATE,
  documento_id        UUID,
  notas               TEXT,
  creado_ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid UUID
);
CREATE INDEX IF NOT EXISTS idx_corp_poderes_cliente ON corp_poderes(cliente_rfc);

-- ── 6. Asambleas y sesiones de consejo ────────────────────────────────────
CREATE TABLE IF NOT EXISTS corp_asambleas (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc              TEXT NOT NULL,
  tipo                     TEXT NOT NULL CHECK (tipo IN ('ordinaria_anual','ordinaria','extraordinaria','consejo','socios')),
  ejercicio                SMALLINT,
  fecha                    DATE NOT NULL,
  hora                     TEXT,
  lugar                    TEXT,
  convocatoria             TEXT NOT NULL DEFAULT 'primera'
                             CHECK (convocatoria IN ('primera','segunda','totalitaria','unanime_fuera')),
  convocatoria_fecha       DATE,
  convocatoria_medio       TEXT CHECK (convocatoria_medio IN ('psm','carta_certificada','correo','otro')),
  convocatoria_folio       TEXT,
  orden_del_dia            TEXT,
  acciones_presentes       NUMERIC(20,4) CHECK (acciones_presentes IS NULL OR acciones_presentes >= 0),
  acciones_totales         NUMERIC(20,4) CHECK (acciones_totales IS NULL OR acciones_totales >= 0),
  asistentes               JSONB NOT NULL DEFAULT '[]'::jsonb,
  presidente               TEXT,
  secretario               TEXT,
  escrutador               TEXT,
  resoluciones             TEXT,
  estado                   TEXT NOT NULL DEFAULT 'planeada'
                             CHECK (estado IN ('planeada','convocada','celebrada','cancelada')),
  en_libro                 BOOLEAN NOT NULL DEFAULT false,
  requiere_protocolizacion BOOLEAN NOT NULL DEFAULT false,
  protocolizada            BOOLEAN NOT NULL DEFAULT false,
  inscrita_rpc             BOOLEAN NOT NULL DEFAULT false,
  documento_id             UUID,
  notas                    TEXT,
  creado_ts                TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid      UUID,
  CONSTRAINT corp_asambleas_asistentes CHECK (jsonb_typeof(asistentes) = 'array')
);
CREATE INDEX IF NOT EXISTS idx_corp_asambleas_cliente ON corp_asambleas(cliente_rfc, fecha DESC);

-- ── 7. Obligaciones marcadas como cumplidas ───────────────────────────────
-- clave: p. ej. 'sas_informe:2026', 'aviso_socios:15', 'bc:15'
CREATE TABLE IF NOT EXISTS corp_cumplimiento (
  cliente_rfc         TEXT NOT NULL,
  clave               TEXT NOT NULL CHECK (length(clave) BETWEEN 1 AND 120),
  cumplido_fecha      DATE NOT NULL DEFAULT current_date,
  nota                TEXT,
  creado_ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_por_uid UUID,
  PRIMARY KEY (cliente_rfc, clave)
);

-- ── Triggers de sello y bitácora para las tablas editables ────────────────
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['corp_sociedad','corp_socios','corp_cargos','corp_documentos',
                           'corp_poderes','corp_asambleas','corp_cumplimiento'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_sellar ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_sellar BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fn_corp_sellar()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_auditar ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_auditar BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fn_corp_auditar()', t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (fn_puede_operar_cliente(cliente_rfc))', t || '_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (fn_puede_operar_cliente(cliente_rfc))', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (fn_puede_operar_cliente(cliente_rfc)) WITH CHECK (fn_puede_operar_cliente(cliente_rfc))', t || '_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_delete', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE USING (fn_puede_operar_cliente(cliente_rfc))', t || '_delete', t);
  END LOOP;
END $$;

-- ── 8. Libro de registro de acciones / partes sociales y variaciones de capital
-- Solo-agregar. Corregir = renglón 'anulacion' con anula_id.
CREATE TABLE IF NOT EXISTS corp_movimientos (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cliente_rfc        TEXT        NOT NULL,
  fecha              DATE        NOT NULL,
  tipo               TEXT        NOT NULL CHECK (tipo IN ('suscripcion','transmision','aumento_fijo','aumento_variable',
                       'disminucion_fijo','disminucion_variable','amortizacion','canje','anulacion')),
  socio_origen       TEXT,
  socio_destino      TEXT,
  acciones           NUMERIC(20,4) CHECK (acciones IS NULL OR acciones >= 0),
  serie              TEXT,
  titulos            TEXT,
  monto              NUMERIC(18,2),
  asamblea_id        UUID,
  documento_id       UUID,
  anula_id           BIGINT REFERENCES corp_movimientos(id),
  notas              TEXT,
  ts_servidor        TIMESTAMPTZ NOT NULL DEFAULT now(),
  registrado_por_uid UUID,
  CONSTRAINT corp_mov_anulacion CHECK ((tipo = 'anulacion') = (anula_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_corp_mov_cliente ON corp_movimientos(cliente_rfc, fecha, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_corp_mov_anula ON corp_movimientos(anula_id) WHERE anula_id IS NOT NULL;

CREATE OR REPLACE FUNCTION fn_corp_mov_sellar()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_orig corp_movimientos%ROWTYPE;
BEGIN
  NEW.ts_servidor        := now();
  NEW.registrado_por_uid := auth.uid();
  IF NEW.tipo = 'anulacion' THEN
    SELECT * INTO v_orig FROM corp_movimientos WHERE id = NEW.anula_id;
    IF NOT FOUND OR v_orig.cliente_rfc IS DISTINCT FROM NEW.cliente_rfc THEN
      RAISE EXCEPTION 'El movimiento a anular no existe en esta empresa' USING ERRCODE = 'check_violation';
    END IF;
    IF v_orig.tipo = 'anulacion' THEN
      RAISE EXCEPTION 'No se puede anular una anulación' USING ERRCODE = 'check_violation';
    END IF;
    IF length(trim(coalesce(NEW.notas, ''))) < 5 THEN
      RAISE EXCEPTION 'La anulación requiere un motivo en notas' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_corp_mov_sellar ON corp_movimientos;
CREATE TRIGGER trg_corp_mov_sellar BEFORE INSERT ON corp_movimientos
  FOR EACH ROW EXECUTE FUNCTION fn_corp_mov_sellar();
DROP TRIGGER IF EXISTS trg_corp_mov_inmutable ON corp_movimientos;
CREATE TRIGGER trg_corp_mov_inmutable BEFORE UPDATE OR DELETE ON corp_movimientos
  FOR EACH ROW EXECUTE FUNCTION fn_registro_inmutable();
DROP TRIGGER IF EXISTS trg_corp_mov_no_truncate ON corp_movimientos;
CREATE TRIGGER trg_corp_mov_no_truncate BEFORE TRUNCATE ON corp_movimientos
  FOR EACH STATEMENT EXECUTE FUNCTION fn_registro_inmutable();

ALTER TABLE corp_movimientos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "corp_movimientos_select" ON corp_movimientos;
CREATE POLICY "corp_movimientos_select" ON corp_movimientos FOR SELECT
  USING (fn_puede_operar_cliente(cliente_rfc));
DROP POLICY IF EXISTS "corp_movimientos_insert" ON corp_movimientos;
CREATE POLICY "corp_movimientos_insert" ON corp_movimientos FOR INSERT
  WITH CHECK (fn_puede_operar_cliente(cliente_rfc));
-- Sin políticas UPDATE/DELETE a propósito (y el trigger lo bloquea para todos).

-- ── 9. Bucket privado de escrituras y documentos corporativos ─────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('corporativo', 'corporativo', false, 20971520, ARRAY['application/pdf','image/jpeg','image/png'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 20971520,
      allowed_mime_types = ARRAY['application/pdf','image/jpeg','image/png'];

-- Ruta: <cliente_rfc>/<uuid>-<nombre>.pdf
DROP POLICY IF EXISTS "corporativo_insert" ON storage.objects;
CREATE POLICY "corporativo_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'corporativo'
    AND fn_puede_operar_cliente((storage.foldername(name))[1])
  );
DROP POLICY IF EXISTS "corporativo_select" ON storage.objects;
CREATE POLICY "corporativo_select" ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'corporativo'
    AND fn_puede_operar_cliente((storage.foldername(name))[1])
  );
-- Sin políticas UPDATE/DELETE para 'corporativo' a propósito.

-- ═══════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN (correr después; esperado: 9 tablas con rls = true, el número
-- de políticas indicado, los triggers y el bucket privado)
-- ═══════════════════════════════════════════════════════════════════════════
-- SELECT c.relname AS tabla, c.relrowsecurity AS rls,
--        (SELECT count(*) FROM pg_policies p WHERE p.tablename = c.relname) AS politicas
--   FROM pg_class c
--  WHERE c.relname IN ('corp_sociedad','corp_socios','corp_cargos','corp_documentos','corp_poderes',
--                      'corp_asambleas','corp_cumplimiento','corp_movimientos','corp_bitacora')
--    AND c.relkind = 'r'
--  ORDER BY 1;
--   → 7 tablas editables con 4 políticas, corp_movimientos con 2, corp_bitacora con 1.
--
-- SELECT tgrelid::regclass AS tabla, tgname FROM pg_trigger
--  WHERE tgname LIKE 'trg_corp%' AND NOT tgisinternal ORDER BY 1, 2;
--   → 17 triggers (sellar + auditar en 7 tablas, y 3 en corp_movimientos).
--
-- SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'corporativo';
--   → public = false, 20971520, {application/pdf,image/jpeg,image/png}
