-- ════════════════════════════════════════════════════════════════════
-- Firma en pantalla (firma electrónica simple) — diciembre 2026
--
-- El cliente sube un PDF, agrega a quién lo firma y el sistema genera una
-- liga personal por firmante. El firmante abre la liga (en su celular o en la
-- pantalla de la oficina), revisa el documento, escribe su nombre, dibuja su
-- firma y acepta el texto de conformidad. Al firmar todos, se arma un PDF con
-- el original más una hoja de constancia (firmas, fechas de servidor, IP,
-- aparato y huella SHA-256 del documento).
--
-- No es NOM-151 ni e.firma, y no consume créditos de AllSign: es evidencia
-- de firma electrónica simple. La conservación NOM-151 sigue en AllSign.
--
-- Seguridad:
--   · RLS activo SIN políticas y REVOKE a anon/authenticated en las tres
--     tablas: solo /api/firma-simple (sesión + puedeAccederRFC) y
--     /api/firma-simple-publico (liga con token) las usan, con service_role.
--   · La liga es un token aleatorio de 256 bits; solo se guarda su SHA-256.
--   · firma_simple_eventos es solo-agregar incluso para service_role: cada
--     apertura, firma, rechazo y cancelación queda con hora de servidor
--     (la fija el trigger, el cliente no la puede mandar).
--   · Documentos y firmantes no se borran, no cambian de cliente, el archivo
--     y su huella no se cambian, y una firma o un rechazo no se deshacen.
--   · Bucket privado firma-simple sin políticas: solo service_role sube y
--     da ligas firmadas de lectura.
-- Se puede correr más de una vez.
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.firma_simple_documentos (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc     text        NOT NULL CHECK (cliente_rfc ~ '^[A-ZÑ&0-9-]{10,20}$'),
  titulo          text        NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 200),
  archivo_path    text        NOT NULL,
  archivo_sha256  text        NOT NULL CHECK (archivo_sha256 ~ '^[0-9a-f]{64}$'),
  archivo_bytes   integer     CHECK (archivo_bytes > 0),
  paginas         integer     CHECK (paginas > 0),
  estado          text        NOT NULL DEFAULT 'pendiente'
                              CHECK (estado IN ('pendiente','completo','rechazado','cancelado')),
  creado_por      uuid,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  cerrado_en      timestamptz,
  motivo_cierre   text        CHECK (motivo_cierre IS NULL OR char_length(motivo_cierre) <= 500),
  final_path      text,
  final_sha256    text        CHECK (final_sha256 IS NULL OR final_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT firma_simple_archivo_en_su_carpeta CHECK (archivo_path LIKE cliente_rfc || '/%'),
  CONSTRAINT firma_simple_final_en_su_carpeta CHECK (final_path IS NULL OR final_path LIKE cliente_rfc || '/%')
);
CREATE INDEX IF NOT EXISTS ix_firma_simple_docs_rfc
  ON public.firma_simple_documentos (cliente_rfc, creado_en DESC);

CREATE TABLE IF NOT EXISTS public.firma_simple_firmantes (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  documento_id   uuid        NOT NULL REFERENCES public.firma_simple_documentos(id),
  orden          smallint    NOT NULL DEFAULT 1,
  nombre         text        NOT NULL CHECK (char_length(nombre) BETWEEN 2 AND 150),
  rol            text        CHECK (rol IS NULL OR char_length(rol) <= 80),
  email          text        CHECK (email IS NULL OR char_length(email) <= 200),
  telefono       text        CHECK (telefono IS NULL OR char_length(telefono) <= 30),
  token_sha256   text        NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  token_expira   timestamptz NOT NULL,
  estado         text        NOT NULL DEFAULT 'pendiente'
                             CHECK (estado IN ('pendiente','firmado','rechazado')),
  firmado_en     timestamptz
);
CREATE INDEX IF NOT EXISTS ix_firma_simple_firmantes_doc
  ON public.firma_simple_firmantes (documento_id, orden);

CREATE TABLE IF NOT EXISTS public.firma_simple_eventos (
  id                 bigserial   PRIMARY KEY,
  documento_id       uuid        NOT NULL REFERENCES public.firma_simple_documentos(id),
  firmante_id        uuid        REFERENCES public.firma_simple_firmantes(id),
  tipo               text        NOT NULL CHECK (tipo IN
                       ('creado','liga_generada','abierto','firmado','rechazado','cancelado','completado')),
  ts                 timestamptz NOT NULL DEFAULT now(),
  ip                 text        CHECK (ip IS NULL OR char_length(ip) <= 64),
  user_agent         text        CHECK (user_agent IS NULL OR char_length(user_agent) <= 400),
  documento_sha256   text        CHECK (documento_sha256 IS NULL OR documento_sha256 ~ '^[0-9a-f]{64}$'),
  firma_path         text,
  firma_sha256       text        CHECK (firma_sha256 IS NULL OR firma_sha256 ~ '^[0-9a-f]{64}$'),
  nombre_escrito     text        CHECK (nombre_escrito IS NULL OR char_length(nombre_escrito) <= 150),
  texto_conformidad  text        CHECK (texto_conformidad IS NULL OR char_length(texto_conformidad) <= 2000),
  texto_version      text        CHECK (texto_version IS NULL OR char_length(texto_version) <= 20),
  motivo             text        CHECK (motivo IS NULL OR char_length(motivo) <= 500),
  hecho_por          uuid
);
CREATE INDEX IF NOT EXISTS ix_firma_simple_eventos_doc
  ON public.firma_simple_eventos (documento_id, ts);

-- ── Documentos: no se borran ni se cambia lo que se firmó ───────────────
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
     OR NEW.creado_en IS DISTINCT FROM OLD.creado_en THEN
    RAISE EXCEPTION 'No se puede cambiar el archivo, la huella ni el cliente de un documento de firma' USING ERRCODE = '42501';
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

DROP TRIGGER IF EXISTS trg_firma_simple_doc_guard ON public.firma_simple_documentos;
CREATE TRIGGER trg_firma_simple_doc_guard
  BEFORE UPDATE OR DELETE ON public.firma_simple_documentos
  FOR EACH ROW EXECUTE FUNCTION public.fn_firma_simple_doc_guard();

-- ── Firmantes: una firma o un rechazo no se deshacen ────────────────────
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
  IF NEW.estado = 'firmado' AND OLD.estado = 'pendiente' THEN
    NEW.firmado_en := now();
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_firma_simple_firmante_guard ON public.firma_simple_firmantes;
CREATE TRIGGER trg_firma_simple_firmante_guard
  BEFORE UPDATE OR DELETE ON public.firma_simple_firmantes
  FOR EACH ROW EXECUTE FUNCTION public.fn_firma_simple_firmante_guard();

-- ── Eventos: solo-agregar, hora de servidor ─────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_firma_simple_evento_sello()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.ts := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_firma_simple_evento_sello ON public.firma_simple_eventos;
CREATE TRIGGER trg_firma_simple_evento_sello
  BEFORE INSERT ON public.firma_simple_eventos
  FOR EACH ROW EXECUTE FUNCTION public.fn_firma_simple_evento_sello();

CREATE OR REPLACE FUNCTION public.fn_firma_simple_inmutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El registro de firmas no se modifica, no se borra ni se vacía' USING ERRCODE = '42501';
END $$;

DROP TRIGGER IF EXISTS trg_firma_simple_eventos_inmutables ON public.firma_simple_eventos;
CREATE TRIGGER trg_firma_simple_eventos_inmutables
  BEFORE UPDATE OR DELETE ON public.firma_simple_eventos
  FOR EACH ROW EXECUTE FUNCTION public.fn_firma_simple_inmutable();

DROP TRIGGER IF EXISTS trg_firma_simple_eventos_no_truncate ON public.firma_simple_eventos;
CREATE TRIGGER trg_firma_simple_eventos_no_truncate
  BEFORE TRUNCATE ON public.firma_simple_eventos
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_firma_simple_inmutable();

DROP TRIGGER IF EXISTS trg_firma_simple_docs_no_truncate ON public.firma_simple_documentos;
CREATE TRIGGER trg_firma_simple_docs_no_truncate
  BEFORE TRUNCATE ON public.firma_simple_documentos
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_firma_simple_inmutable();

DROP TRIGGER IF EXISTS trg_firma_simple_firmantes_no_truncate ON public.firma_simple_firmantes;
CREATE TRIGGER trg_firma_simple_firmantes_no_truncate
  BEFORE TRUNCATE ON public.firma_simple_firmantes
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_firma_simple_inmutable();

-- ── Firmar o rechazar: todo en una transacción ──────────────────────────
-- Bloquea el documento y el firmante, cambia el estado del firmante, deja el
-- evento y, si ya firmaron todos, cierra el documento. Así dos firmas al mismo
-- tiempo no dejan un firmante «firmado» sin su evento ni dos cierres.
-- Regresa {resultado: 'ok'|'ya_cerrado'|'documento_cerrado', completo: bool}.
CREATE OR REPLACE FUNCTION public.firma_simple_registrar(
  p_firmante uuid, p_tipo text, p_ip text, p_user_agent text, p_documento_sha256 text,
  p_firma_path text, p_firma_sha256 text, p_nombre_escrito text, p_texto text, p_texto_version text, p_motivo text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_doc uuid;
  v_estado_doc text;
  v_estado_firmante text;
  v_pendientes integer;
BEGIN
  IF p_tipo NOT IN ('firmado','rechazado') THEN
    RAISE EXCEPTION 'Tipo de registro inválido' USING ERRCODE = '22023';
  END IF;
  SELECT documento_id INTO v_doc FROM firma_simple_firmantes WHERE id = p_firmante;
  IF v_doc IS NULL THEN
    RAISE EXCEPTION 'Firmante no encontrado' USING ERRCODE = 'P0002';
  END IF;
  SELECT estado INTO v_estado_doc FROM firma_simple_documentos WHERE id = v_doc FOR UPDATE;
  SELECT estado INTO v_estado_firmante FROM firma_simple_firmantes WHERE id = p_firmante FOR UPDATE;
  IF v_estado_firmante <> 'pendiente' THEN
    RETURN jsonb_build_object('resultado', 'ya_cerrado', 'estado', v_estado_firmante, 'completo', v_estado_doc = 'completo');
  END IF;
  IF v_estado_doc <> 'pendiente' THEN
    RETURN jsonb_build_object('resultado', 'documento_cerrado', 'estado', v_estado_doc, 'completo', v_estado_doc = 'completo');
  END IF;

  UPDATE firma_simple_firmantes SET estado = p_tipo WHERE id = p_firmante;
  INSERT INTO firma_simple_eventos (documento_id, firmante_id, tipo, ip, user_agent, documento_sha256,
                                    firma_path, firma_sha256, nombre_escrito, texto_conformidad, texto_version, motivo)
  VALUES (v_doc, p_firmante, p_tipo, p_ip, p_user_agent, p_documento_sha256,
          p_firma_path, p_firma_sha256, p_nombre_escrito, p_texto, p_texto_version, p_motivo);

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

REVOKE ALL ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.firma_simple_registrar(uuid, text, text, text, text, text, text, text, text, text, text) TO service_role;
  END IF;
END $$;

-- ── RLS y permisos: solo service_role ───────────────────────────────────
ALTER TABLE public.firma_simple_documentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.firma_simple_firmantes  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.firma_simple_eventos    ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.firma_simple_documentos, public.firma_simple_firmantes, public.firma_simple_eventos FROM anon;
    REVOKE ALL ON SEQUENCE public.firma_simple_eventos_id_seq FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.firma_simple_documentos, public.firma_simple_firmantes, public.firma_simple_eventos FROM authenticated;
    REVOKE ALL ON SEQUENCE public.firma_simple_eventos_id_seq FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE ON public.firma_simple_documentos, public.firma_simple_firmantes TO service_role;
    GRANT SELECT, INSERT ON public.firma_simple_eventos TO service_role;
    GRANT USAGE ON SEQUENCE public.firma_simple_eventos_id_seq TO service_role;
  END IF;
END $$;

-- ── Bucket privado (sin políticas: solo service_role) ───────────────────
DO $$ BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('firma-simple', 'firma-simple', false, 10485760, ARRAY['application/pdf', 'image/png'])
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════
-- Verificación (correr aparte). Espera: true | true | true | 0 | 7 | 1 | false
-- SELECT
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.firma_simple_documentos'::regclass) AS rls_docs,
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.firma_simple_firmantes'::regclass)  AS rls_firmantes,
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.firma_simple_eventos'::regclass)    AS rls_eventos,
--   (SELECT count(*) FROM pg_policies WHERE tablename LIKE 'firma_simple_%') AS politicas,
--   (SELECT count(*) FROM pg_trigger WHERE tgrelid IN ('public.firma_simple_documentos'::regclass,
--      'public.firma_simple_firmantes'::regclass, 'public.firma_simple_eventos'::regclass) AND NOT tgisinternal) AS triggers,
--   (SELECT count(*) FROM storage.buckets WHERE id = 'firma-simple' AND public = false) AS bucket,
--   has_function_privilege('authenticated', 'public.firma_simple_registrar(uuid,text,text,text,text,text,text,text,text,text,text)', 'EXECUTE') AS authenticated_puede_registrar;
-- ════════════════════════════════════════════════════════════════════
