-- ════════════════════════════════════════════════════════════════════
-- Firma en pantalla con identificación y selfie — diciembre 2026
--
-- Segundo nivel de la firma en pantalla (20261221000000_firma_simple.sql).
-- Quien envía el documento elige el nivel al crearlo:
--   · simple     → firma dibujada, nombre escrito y texto aceptado.
--   · identidad  → lo mismo, más foto de la identificación oficial (frente
--                  obligatorio, reverso opcional) y una selfie.
--
-- No hay reconocimiento facial ni lectura automática de la identificación:
-- las fotos son evidencia para revisión humana, con su SHA-256. Solo las ve
-- la empresa que envió el documento (por /api/firma-simple, y cada consulta
-- queda en la bitácora). No se meten en el PDF firmado, para que un firmante
-- no reciba la identificación de los demás; la constancia lleva sus huellas.
--
-- Seguridad:
--   · firma_simple_evidencias: RLS sin políticas, REVOKE a anon/authenticated,
--     solo-agregar incluso para service_role, hora de servidor.
--   · Las fotos entran en la misma transacción que la firma
--     (firma_simple_registrar con p_evidencias): si falta la identificación o
--     la selfie en un documento «identidad», la firma no se registra.
--   · El nivel de un documento no se cambia después de crearlo.
--
-- Expediente del trabajador: cuando firman todos, el PDF con la constancia se
-- copia al expediente de cada trabajador que firmó (bucket «expedientes» +
-- documentos_identidad, tipo «documento_firmado»). firma_simple_firmantes
-- guarda a qué trabajador corresponde (trabajador_id, elegido de la plantilla
-- o encontrado por nombre) y la ruta de la copia (expediente_path). Las dos se
-- fijan una sola vez. Sin FK a trabajadores, a propósito: dar de baja a un
-- trabajador no debe tocar la evidencia de la firma.
-- Se puede correr más de una vez.
-- ════════════════════════════════════════════════════════════════════

ALTER TABLE public.firma_simple_documentos
  ADD COLUMN IF NOT EXISTS nivel text NOT NULL DEFAULT 'simple'
  CONSTRAINT firma_simple_nivel_valido CHECK (nivel IN ('simple','identidad'));

ALTER TABLE public.firma_simple_firmantes ADD COLUMN IF NOT EXISTS trabajador_id uuid;
ALTER TABLE public.firma_simple_firmantes ADD COLUMN IF NOT EXISTS expediente_path text;
CREATE INDEX IF NOT EXISTS ix_firma_simple_firmantes_trabajador
  ON public.firma_simple_firmantes (trabajador_id) WHERE trabajador_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_firma_simple_firmante_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los firmantes no se borran' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.documento_id IS DISTINCT FROM OLD.documento_id
     OR NEW.nombre IS DISTINCT FROM OLD.nombre THEN
    RAISE EXCEPTION 'No se puede cambiar el documento ni el nombre de un firmante' USING ERRCODE = '42501';
  END IF;
  IF OLD.estado <> 'pendiente' AND (NEW.estado IS DISTINCT FROM OLD.estado
                                    OR NEW.firmado_en IS DISTINCT FROM OLD.firmado_en
                                    OR NEW.token_sha256 IS DISTINCT FROM OLD.token_sha256) THEN
    RAISE EXCEPTION 'Este firmante ya quedó como % y no se puede cambiar', OLD.estado USING ERRCODE = '42501';
  END IF;
  -- A qué trabajador corresponde y dónde quedó su copia: se fijan una sola vez
  IF (OLD.trabajador_id IS NOT NULL AND NEW.trabajador_id IS DISTINCT FROM OLD.trabajador_id)
     OR (OLD.expediente_path IS NOT NULL AND NEW.expediente_path IS DISTINCT FROM OLD.expediente_path) THEN
    RAISE EXCEPTION 'El trabajador y la copia en su expediente no se cambian' USING ERRCODE = '42501';
  END IF;
  IF NEW.estado = 'firmado' AND OLD.estado = 'pendiente' THEN
    NEW.firmado_en := now();
  END IF;
  RETURN NEW;
END $$;

-- Quién consultó las fotos de identidad
ALTER TABLE public.firma_simple_eventos DROP CONSTRAINT IF EXISTS firma_simple_eventos_tipo_check;
ALTER TABLE public.firma_simple_eventos ADD CONSTRAINT firma_simple_eventos_tipo_check CHECK (tipo IN
  ('creado','liga_generada','abierto','firmado','rechazado','cancelado','completado','identidad_consultada'));

CREATE TABLE IF NOT EXISTS public.firma_simple_evidencias (
  id            bigserial   PRIMARY KEY,
  documento_id  uuid        NOT NULL REFERENCES public.firma_simple_documentos(id),
  firmante_id   uuid        NOT NULL REFERENCES public.firma_simple_firmantes(id),
  tipo          text        NOT NULL CHECK (tipo IN ('identificacion_frente','identificacion_reverso','selfie')),
  origen        text        NOT NULL CHECK (origen IN ('camara','archivo')),
  path          text        NOT NULL,
  sha256        text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes         integer     CHECK (bytes > 0),
  mime          text        NOT NULL CHECK (mime IN ('image/jpeg','image/png')),
  ts            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT firma_simple_evidencia_unica UNIQUE (firmante_id, tipo),
  CONSTRAINT firma_simple_evidencia_path_unico UNIQUE (path)
);
CREATE INDEX IF NOT EXISTS ix_firma_simple_evidencias_doc
  ON public.firma_simple_evidencias (documento_id, firmante_id);

-- ── El nivel tampoco cambia (misma guarda, con «nivel») ─────────────────
CREATE OR REPLACE FUNCTION public.fn_firma_simple_doc_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los documentos de firma no se borran: cancélelos' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.cliente_rfc IS DISTINCT FROM OLD.cliente_rfc
     OR NEW.archivo_path IS DISTINCT FROM OLD.archivo_path
     OR NEW.archivo_sha256 IS DISTINCT FROM OLD.archivo_sha256
     OR NEW.creado_por IS DISTINCT FROM OLD.creado_por
     OR NEW.creado_en IS DISTINCT FROM OLD.creado_en
     OR NEW.nivel IS DISTINCT FROM OLD.nivel THEN
    RAISE EXCEPTION 'No se puede cambiar el archivo, la huella, el nivel ni el cliente de un documento de firma' USING ERRCODE = '42501';
  END IF;
  IF OLD.estado <> 'pendiente' AND NEW.estado IS DISTINCT FROM OLD.estado THEN
    RAISE EXCEPTION 'Un documento % ya no cambia de estado', OLD.estado USING ERRCODE = '42501';
  END IF;
  IF OLD.final_path IS NOT NULL AND (NEW.final_path IS DISTINCT FROM OLD.final_path
                                     OR NEW.final_sha256 IS DISTINCT FROM OLD.final_sha256) THEN
    RAISE EXCEPTION 'El PDF firmado ya se generó y no se reemplaza' USING ERRCODE = '42501';
  END IF;
  IF NEW.estado <> 'pendiente' AND OLD.estado = 'pendiente' THEN
    NEW.cerrado_en := now();
  END IF;
  RETURN NEW;
END $$;

-- ── Evidencias: solo-agregar, hora de servidor ──────────────────────────
DROP TRIGGER IF EXISTS trg_firma_simple_evidencia_sello ON public.firma_simple_evidencias;
CREATE TRIGGER trg_firma_simple_evidencia_sello
  BEFORE INSERT ON public.firma_simple_evidencias
  FOR EACH ROW EXECUTE FUNCTION public.fn_firma_simple_evento_sello();

DROP TRIGGER IF EXISTS trg_firma_simple_evidencias_inmutables ON public.firma_simple_evidencias;
CREATE TRIGGER trg_firma_simple_evidencias_inmutables
  BEFORE UPDATE OR DELETE ON public.firma_simple_evidencias
  FOR EACH ROW EXECUTE FUNCTION public.fn_firma_simple_inmutable();

DROP TRIGGER IF EXISTS trg_firma_simple_evidencias_no_truncate ON public.firma_simple_evidencias;
CREATE TRIGGER trg_firma_simple_evidencias_no_truncate
  BEFORE TRUNCATE ON public.firma_simple_evidencias
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_firma_simple_inmutable();

-- ── firma_simple_registrar con p_evidencias ─────────────────────────────
-- Se quita la versión de 11 parámetros para no dejar dos sobrecargas. Como
-- p_evidencias tiene DEFAULT NULL, una llamada con los 11 parámetros de antes
-- (el código anterior) sigue funcionando igual.
-- p_evidencias: [{tipo, origen, path, sha256, bytes, mime}, ...]
DROP FUNCTION IF EXISTS public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.firma_simple_registrar(
  p_firmante uuid, p_tipo text, p_ip text, p_user_agent text, p_documento_sha256 text,
  p_firma_path text, p_firma_sha256 text, p_nombre_escrito text, p_texto text, p_texto_version text, p_motivo text,
  p_evidencias jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_doc uuid;
  v_rfc text;
  v_nivel text;
  v_estado_doc text;
  v_estado_firmante text;
  v_pendientes integer;
  v_ev jsonb;
  v_tipos text[] := '{}';
BEGIN
  IF p_tipo NOT IN ('firmado','rechazado') THEN
    RAISE EXCEPTION 'Tipo de registro inválido' USING ERRCODE = '22023';
  END IF;
  SELECT documento_id INTO v_doc FROM firma_simple_firmantes WHERE id = p_firmante;
  IF v_doc IS NULL THEN
    RAISE EXCEPTION 'Firmante no encontrado' USING ERRCODE = 'P0002';
  END IF;
  SELECT estado, cliente_rfc, nivel INTO v_estado_doc, v_rfc, v_nivel FROM firma_simple_documentos WHERE id = v_doc FOR UPDATE;
  SELECT estado INTO v_estado_firmante FROM firma_simple_firmantes WHERE id = p_firmante FOR UPDATE;
  IF v_estado_firmante <> 'pendiente' THEN
    RETURN jsonb_build_object('resultado', 'ya_cerrado', 'estado', v_estado_firmante, 'completo', v_estado_doc = 'completo');
  END IF;
  IF v_estado_doc <> 'pendiente' THEN
    RETURN jsonb_build_object('resultado', 'documento_cerrado', 'estado', v_estado_doc, 'completo', v_estado_doc = 'completo');
  END IF;

  -- Evidencias de identidad: solo al firmar un documento «identidad»
  IF p_tipo = 'firmado' AND v_nivel = 'identidad' THEN
    IF p_evidencias IS NULL OR jsonb_typeof(p_evidencias) <> 'array' THEN
      RAISE EXCEPTION 'Este documento pide foto de la identificación y selfie' USING ERRCODE = '22023';
    END IF;
    FOR v_ev IN SELECT * FROM jsonb_array_elements(p_evidencias) LOOP
      IF (v_ev->>'tipo') IS NULL OR (v_ev->>'tipo') = ANY (v_tipos) THEN
        RAISE EXCEPTION 'Evidencia repetida o sin tipo' USING ERRCODE = '22023';
      END IF;
      IF (v_ev->>'path') IS NULL OR (v_ev->>'path') NOT LIKE v_rfc || '/' || v_doc::text || '/identidad/%' THEN
        RAISE EXCEPTION 'La foto no está en la carpeta del documento' USING ERRCODE = '22023';
      END IF;
      v_tipos := v_tipos || (v_ev->>'tipo');
    END LOOP;
    IF NOT ('identificacion_frente' = ANY (v_tipos) AND 'selfie' = ANY (v_tipos)) THEN
      RAISE EXCEPTION 'Faltan la foto de la identificación o la selfie' USING ERRCODE = '22023';
    END IF;
  ELSIF p_evidencias IS NOT NULL AND jsonb_typeof(p_evidencias) = 'array' AND jsonb_array_length(p_evidencias) > 0 THEN
    RAISE EXCEPTION 'Este documento no lleva fotos de identidad' USING ERRCODE = '22023';
  END IF;

  UPDATE firma_simple_firmantes SET estado = p_tipo WHERE id = p_firmante;
  INSERT INTO firma_simple_eventos (documento_id, firmante_id, tipo, ip, user_agent, documento_sha256,
                                    firma_path, firma_sha256, nombre_escrito, texto_conformidad, texto_version, motivo)
  VALUES (v_doc, p_firmante, p_tipo, p_ip, p_user_agent, p_documento_sha256,
          p_firma_path, p_firma_sha256, p_nombre_escrito, p_texto, p_texto_version, p_motivo);

  IF p_tipo = 'firmado' AND v_nivel = 'identidad' THEN
    INSERT INTO firma_simple_evidencias (documento_id, firmante_id, tipo, origen, path, sha256, bytes, mime)
    SELECT v_doc, p_firmante, e->>'tipo', e->>'origen', e->>'path', e->>'sha256', (e->>'bytes')::integer, e->>'mime'
    FROM jsonb_array_elements(p_evidencias) AS e;
  END IF;

  IF p_tipo = 'rechazado' THEN
    UPDATE firma_simple_documentos SET estado = 'rechazado', motivo_cierre = p_motivo WHERE id = v_doc;
    RETURN jsonb_build_object('resultado', 'ok', 'completo', false);
  END IF;

  SELECT count(*) INTO v_pendientes FROM firma_simple_firmantes WHERE documento_id = v_doc AND estado <> 'firmado';
  IF v_pendientes = 0 THEN
    UPDATE firma_simple_documentos SET estado = 'completo' WHERE id = v_doc;
    INSERT INTO firma_simple_eventos (documento_id, tipo, documento_sha256) VALUES (v_doc, 'completado', p_documento_sha256);
    RETURN jsonb_build_object('resultado', 'ok', 'completo', true);
  END IF;
  RETURN jsonb_build_object('resultado', 'ok', 'completo', false);
END $$;

REVOKE ALL ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- ── RLS y permisos: solo service_role ───────────────────────────────────
ALTER TABLE public.firma_simple_evidencias ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text, jsonb) FROM anon;
    REVOKE ALL ON public.firma_simple_evidencias FROM anon;
    REVOKE ALL ON SEQUENCE public.firma_simple_evidencias_id_seq FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text, jsonb) FROM authenticated;
    REVOKE ALL ON public.firma_simple_evidencias FROM authenticated;
    REVOKE ALL ON SEQUENCE public.firma_simple_evidencias_id_seq FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text, jsonb) TO service_role;
    GRANT SELECT, INSERT ON public.firma_simple_evidencias TO service_role;
    GRANT USAGE ON SEQUENCE public.firma_simple_evidencias_id_seq TO service_role;
  END IF;
END $$;

-- ── El bucket acepta también JPEG (fotos de identidad) ──────────────────
DO $$ BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    UPDATE storage.buckets SET allowed_mime_types = ARRAY['application/pdf', 'image/png', 'image/jpeg']
    WHERE id = 'firma-simple';
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════
-- Verificación (correr aparte). Espera: true | 0 | 10 | 1 | 2 | 1 | true | false
-- SELECT
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.firma_simple_evidencias'::regclass) AS rls_evidencias,
--   (SELECT count(*) FROM pg_policies WHERE tablename LIKE 'firma_simple_%') AS politicas,
--   (SELECT count(*) FROM pg_trigger WHERE tgrelid IN ('public.firma_simple_documentos'::regclass,
--      'public.firma_simple_firmantes'::regclass, 'public.firma_simple_eventos'::regclass,
--      'public.firma_simple_evidencias'::regclass) AND NOT tgisinternal) AS triggers,
--   (SELECT count(*) FROM information_schema.columns WHERE table_name = 'firma_simple_documentos' AND column_name = 'nivel') AS columna_nivel,
--   (SELECT count(*) FROM information_schema.columns WHERE table_name = 'firma_simple_firmantes' AND column_name IN ('trabajador_id','expediente_path')) AS columnas_expediente,
--   (SELECT count(*) FROM pg_proc WHERE proname = 'firma_simple_registrar') AS funciones_registrar,
--   (SELECT 'image/jpeg' = ANY (allowed_mime_types) FROM storage.buckets WHERE id = 'firma-simple') AS bucket_jpeg,
--   has_function_privilege('authenticated', 'public.firma_simple_registrar(uuid,text,text,text,text,text,text,text,text,text,text,jsonb)', 'EXECUTE') AS authenticated_puede_registrar;
-- ════════════════════════════════════════════════════════════════════
