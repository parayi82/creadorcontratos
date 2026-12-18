-- ════════════════════════════════════════════════════════════════════
-- Datos del patrón por cliente (diciembre 2026)
--
-- Razón social, RFC, registro patronal IMSS, domicilio fiscal, representante
-- legal y contacto de cada empresa (o sucursal: una clave cliente_rfc por
-- sucursal, como todo). Los llenan los recibos, contratos y demás documentos.
-- Antes no había dónde guardarlos: el registro patronal solo existía en
-- checador_config (para el registro STPS) y el domicilio en la metadata de la
-- cuenta, que el usuario puede editar y que no ve el admin ni la matriz.
--
-- Seguridad:
--   · RLS activo SIN políticas y REVOKE a anon/authenticated: nadie lo lee ni
--     lo escribe con la llave pública. Solo la función /api/datos-patron
--     (service_role), que revisa la sesión, que quien llama pueda operar ese
--     RFC (cliente, su despacho/matriz o admin), valida cada campo y limita
--     las peticiones.
--   · No se borra (trigger). Cada versión queda en cliente_datos_patron_bitacora,
--     que es solo-agregar incluso para service_role.
--   · El trigger impide mover el renglón a otro cliente.
-- Se puede correr más de una vez.
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.cliente_datos_patron (
  cliente_rfc      text        PRIMARY KEY CHECK (cliente_rfc ~ '^[A-ZÑ&0-9-]{10,20}$'),
  datos            jsonb       NOT NULL DEFAULT '{}'::jsonb
                                CHECK (jsonb_typeof(datos) = 'object' AND octet_length(datos::text) <= 20000),
  version          integer     NOT NULL DEFAULT 1,
  actualizado_por  uuid,
  actualizado_en   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cliente_datos_patron_bitacora (
  id           bigserial   PRIMARY KEY,
  operacion    text        NOT NULL,
  cliente_rfc  text        NOT NULL,
  version      integer     NOT NULL,
  datos        jsonb       NOT NULL,
  hecho_por    uuid,
  hecho_en     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_datos_patron_bitacora_rfc
  ON public.cliente_datos_patron_bitacora (cliente_rfc, hecho_en DESC);

CREATE OR REPLACE FUNCTION public.fn_datos_patron_versionar()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cliente_rfc IS DISTINCT FROM OLD.cliente_rfc THEN
    RAISE EXCEPTION 'No se puede mover los datos del patrón a otro cliente' USING ERRCODE = '23514';
  END IF;
  IF NEW.datos IS DISTINCT FROM OLD.datos THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  NEW.actualizado_en := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_datos_patron_version ON public.cliente_datos_patron;
CREATE TRIGGER trg_datos_patron_version
  BEFORE UPDATE ON public.cliente_datos_patron
  FOR EACH ROW EXECUTE FUNCTION public.fn_datos_patron_versionar();

CREATE OR REPLACE FUNCTION public.fn_datos_patron_bitacora()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los datos del patrón no se borran: edítelos' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.datos IS NOT DISTINCT FROM OLD.datos THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.cliente_datos_patron_bitacora (operacion, cliente_rfc, version, datos, hecho_por)
  VALUES (TG_OP, NEW.cliente_rfc, NEW.version, NEW.datos, NEW.actualizado_por);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_datos_patron_bitacora ON public.cliente_datos_patron;
CREATE TRIGGER trg_datos_patron_bitacora
  AFTER INSERT OR UPDATE ON public.cliente_datos_patron
  FOR EACH ROW EXECUTE FUNCTION public.fn_datos_patron_bitacora();

DROP TRIGGER IF EXISTS trg_datos_patron_no_delete ON public.cliente_datos_patron;
CREATE TRIGGER trg_datos_patron_no_delete
  BEFORE DELETE ON public.cliente_datos_patron
  FOR EACH ROW EXECUTE FUNCTION public.fn_datos_patron_bitacora();

CREATE OR REPLACE FUNCTION public.fn_datos_patron_bitacora_inmutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La bitácora de datos del patrón no se modifica ni se borra' USING ERRCODE = '42501';
END $$;

DROP TRIGGER IF EXISTS trg_datos_patron_bitacora_inmutable ON public.cliente_datos_patron_bitacora;
CREATE TRIGGER trg_datos_patron_bitacora_inmutable
  BEFORE UPDATE OR DELETE ON public.cliente_datos_patron_bitacora
  FOR EACH ROW EXECUTE FUNCTION public.fn_datos_patron_bitacora_inmutable();

DROP TRIGGER IF EXISTS trg_datos_patron_bitacora_no_truncate ON public.cliente_datos_patron_bitacora;
CREATE TRIGGER trg_datos_patron_bitacora_no_truncate
  BEFORE TRUNCATE ON public.cliente_datos_patron_bitacora
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_datos_patron_bitacora_inmutable();

DROP TRIGGER IF EXISTS trg_datos_patron_no_truncate ON public.cliente_datos_patron;
CREATE TRIGGER trg_datos_patron_no_truncate
  BEFORE TRUNCATE ON public.cliente_datos_patron
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_datos_patron_bitacora_inmutable();

ALTER TABLE public.cliente_datos_patron ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cliente_datos_patron_bitacora ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.cliente_datos_patron, public.cliente_datos_patron_bitacora FROM anon;
    REVOKE ALL ON SEQUENCE public.cliente_datos_patron_bitacora_id_seq FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.cliente_datos_patron, public.cliente_datos_patron_bitacora FROM authenticated;
    REVOKE ALL ON SEQUENCE public.cliente_datos_patron_bitacora_id_seq FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE ON public.cliente_datos_patron TO service_role;
    GRANT SELECT, INSERT ON public.cliente_datos_patron_bitacora TO service_role;
    GRANT USAGE ON SEQUENCE public.cliente_datos_patron_bitacora_id_seq TO service_role;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════
-- Verificación (correr aparte). Espera: true | true | 0 | 6
-- SELECT
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cliente_datos_patron'::regclass) AS rls_datos,
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cliente_datos_patron_bitacora'::regclass) AS rls_bitacora,
--   (SELECT count(*) FROM pg_policies WHERE tablename IN ('cliente_datos_patron','cliente_datos_patron_bitacora')) AS politicas,
--   (SELECT count(*) FROM pg_trigger WHERE tgrelid IN ('public.cliente_datos_patron'::regclass,'public.cliente_datos_patron_bitacora'::regclass) AND NOT tgisinternal) AS triggers;
-- ════════════════════════════════════════════════════════════════════
