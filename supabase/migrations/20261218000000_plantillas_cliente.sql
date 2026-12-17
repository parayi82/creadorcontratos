-- 20261218000000_plantillas_cliente.sql
--
-- Contratos personalizados por cliente (o por sucursal: cada sucursal tiene
-- su propia clave cliente_rfc; el servidor busca primero la clave y después
-- el RFC sin el sufijo -Snn).
--
--   plantillas_cliente_valores    valores predeterminados del formulario
--                                 (domicilio, horario, testigos, cláusulas
--                                 marcadas…) por cliente y documento.
--   plantillas_cliente_clausulas  cláusulas propias del cliente: agregar una
--                                 nueva, reemplazar el texto de una cláusula
--                                 de la plantilla u ocultarla.
--   plantillas_cliente_bitacora   cada versión que se guarda (alta y cambios).
--                                 Solo la escribe el trigger.
--
-- `documento` es la página del contrato ('contrato-indeterminado'…) o
-- 'contratos' para aplicar a todos los contratos del cliente.
--
-- Nada se borra: una cláusula se desactiva (activo = false) y los valores se
-- vacían. `version` sube sola cuando cambia el texto, el título, la acción o
-- los valores; el documento generado imprime la referencia de versión.
--
-- RLS activo y SIN políticas a propósito, igual que cliente_modulos: todo
-- pasa por netlify/functions/plantillas-cliente.js con service_role, que
-- valida que el usuario pueda ver ese RFC (lectura) o que sea admin (escritura).

CREATE TABLE IF NOT EXISTS public.plantillas_cliente_valores (
  cliente_rfc      text        NOT NULL CHECK (cliente_rfc ~ '^[A-ZÑ&0-9-]{10,20}$'),
  documento        text        NOT NULL CHECK (documento ~ '^[a-z0-9-]{3,60}$'),
  valores          jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(valores) = 'object'),
  version          integer     NOT NULL DEFAULT 1,
  actualizado_por  uuid,
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cliente_rfc, documento)
);

CREATE TABLE IF NOT EXISTS public.plantillas_cliente_clausulas (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_rfc      text        NOT NULL CHECK (cliente_rfc ~ '^[A-ZÑ&0-9-]{10,20}$'),
  documento        text        NOT NULL CHECK (documento ~ '^[a-z0-9-]{3,60}$'),
  accion           text        NOT NULL CHECK (accion IN ('agregar', 'reemplazar', 'ocultar')),
  -- Cláusula de la plantilla (clave del título, p. ej. 'confidencialidad').
  -- Obligatoria para reemplazar/ocultar; en agregar, opcional: la nueva va
  -- después de esa cláusula, o antes de las firmas si viene vacía.
  clausula_base    text        CHECK (clausula_base IS NULL OR clausula_base ~ '^[a-z0-9-]{2,80}$'),
  titulo           text        CHECK (titulo IS NULL OR char_length(titulo) BETWEEN 2 AND 200),
  texto            text        CHECK (texto IS NULL OR char_length(texto) BETWEEN 5 AND 20000),
  orden            integer     NOT NULL DEFAULT 100,
  activo           boolean     NOT NULL DEFAULT true,
  version          integer     NOT NULL DEFAULT 1,
  creado_por       uuid,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_por  uuid,
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plantillas_clausula_completa CHECK (
    (accion = 'agregar'    AND titulo IS NOT NULL AND texto IS NOT NULL) OR
    (accion = 'reemplazar' AND clausula_base IS NOT NULL AND texto IS NOT NULL) OR
    (accion = 'ocultar'    AND clausula_base IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS ix_plantillas_clausulas_rfc
  ON public.plantillas_cliente_clausulas (cliente_rfc, documento) WHERE activo;

CREATE TABLE IF NOT EXISTS public.plantillas_cliente_bitacora (
  id           bigserial   PRIMARY KEY,
  tabla        text        NOT NULL,
  operacion    text        NOT NULL,
  cliente_rfc  text        NOT NULL,
  documento    text        NOT NULL,
  registro_id  text        NOT NULL,
  version      integer     NOT NULL,
  datos        jsonb       NOT NULL,
  hecho_por    uuid,
  hecho_en     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_plantillas_bitacora_rfc
  ON public.plantillas_cliente_bitacora (cliente_rfc, documento, hecho_en DESC);

-- ── Versiones ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_plantillas_versionar()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- La clave del registro no se mueve de cliente ni de documento
  IF NEW.cliente_rfc IS DISTINCT FROM OLD.cliente_rfc OR NEW.documento IS DISTINCT FROM OLD.documento THEN
    RAISE EXCEPTION 'No se puede cambiar el cliente ni el documento de una plantilla' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'plantillas_cliente_valores' THEN
    IF NEW.valores IS DISTINCT FROM OLD.valores THEN
      NEW.version := OLD.version + 1;
    ELSE
      NEW.version := OLD.version;
    END IF;
  ELSE
    NEW.creado_por := OLD.creado_por;
    NEW.creado_en  := OLD.creado_en;
    IF NEW.texto IS DISTINCT FROM OLD.texto OR NEW.titulo IS DISTINCT FROM OLD.titulo
       OR NEW.accion IS DISTINCT FROM OLD.accion OR NEW.clausula_base IS DISTINCT FROM OLD.clausula_base
       OR NEW.activo IS DISTINCT FROM OLD.activo OR NEW.orden IS DISTINCT FROM OLD.orden THEN
      NEW.version := OLD.version + 1;
    ELSE
      NEW.version := OLD.version;
    END IF;
  END IF;
  NEW.actualizado_en := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_plantillas_valores_version ON public.plantillas_cliente_valores;
CREATE TRIGGER trg_plantillas_valores_version
  BEFORE UPDATE ON public.plantillas_cliente_valores
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_versionar();

DROP TRIGGER IF EXISTS trg_plantillas_clausulas_version ON public.plantillas_cliente_clausulas;
CREATE TRIGGER trg_plantillas_clausulas_version
  BEFORE UPDATE ON public.plantillas_cliente_clausulas
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_versionar();

-- ── Bitácora: cada versión guardada ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_plantillas_bitacora()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Las plantillas del cliente no se borran: desactive la cláusula o vacíe los valores' USING ERRCODE = '42501';
  END IF;
  -- UPDATE sin cambios reales (misma versión y mismos datos): no se registra
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'actualizado_en' = to_jsonb(OLD) - 'actualizado_en' THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'plantillas_cliente_valores' THEN
    v_id := NEW.cliente_rfc || '/' || NEW.documento;
  ELSE
    v_id := NEW.id::text;
  END IF;
  INSERT INTO public.plantillas_cliente_bitacora
    (tabla, operacion, cliente_rfc, documento, registro_id, version, datos, hecho_por)
  VALUES
    (TG_TABLE_NAME, TG_OP, NEW.cliente_rfc, NEW.documento, v_id, NEW.version, to_jsonb(NEW), NEW.actualizado_por);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_plantillas_valores_bitacora ON public.plantillas_cliente_valores;
CREATE TRIGGER trg_plantillas_valores_bitacora
  AFTER INSERT OR UPDATE ON public.plantillas_cliente_valores
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_bitacora();

DROP TRIGGER IF EXISTS trg_plantillas_valores_no_delete ON public.plantillas_cliente_valores;
CREATE TRIGGER trg_plantillas_valores_no_delete
  BEFORE DELETE ON public.plantillas_cliente_valores
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_bitacora();

DROP TRIGGER IF EXISTS trg_plantillas_clausulas_bitacora ON public.plantillas_cliente_clausulas;
CREATE TRIGGER trg_plantillas_clausulas_bitacora
  AFTER INSERT OR UPDATE ON public.plantillas_cliente_clausulas
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_bitacora();

DROP TRIGGER IF EXISTS trg_plantillas_clausulas_no_delete ON public.plantillas_cliente_clausulas;
CREATE TRIGGER trg_plantillas_clausulas_no_delete
  BEFORE DELETE ON public.plantillas_cliente_clausulas
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_bitacora();

-- La bitácora es solo-agregar, incluso para service_role
CREATE OR REPLACE FUNCTION public.fn_plantillas_bitacora_inmutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La bitácora de plantillas no se modifica ni se borra' USING ERRCODE = '42501';
END $$;

DROP TRIGGER IF EXISTS trg_plantillas_bitacora_inmutable ON public.plantillas_cliente_bitacora;
CREATE TRIGGER trg_plantillas_bitacora_inmutable
  BEFORE UPDATE OR DELETE ON public.plantillas_cliente_bitacora
  FOR EACH ROW EXECUTE FUNCTION public.fn_plantillas_bitacora_inmutable();

DROP TRIGGER IF EXISTS trg_plantillas_bitacora_no_truncate ON public.plantillas_cliente_bitacora;
CREATE TRIGGER trg_plantillas_bitacora_no_truncate
  BEFORE TRUNCATE ON public.plantillas_cliente_bitacora
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_plantillas_bitacora_inmutable();

-- ── Acceso: solo service_role ────────────────────────────────────────────────
ALTER TABLE public.plantillas_cliente_valores   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plantillas_cliente_clausulas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plantillas_cliente_bitacora  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plantillas_cliente_valores   FROM anon, authenticated;
REVOKE ALL ON public.plantillas_cliente_clausulas FROM anon, authenticated;
REVOKE ALL ON public.plantillas_cliente_bitacora  FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.plantillas_cliente_bitacora_id_seq FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_plantillas_bitacora() FROM PUBLIC;

COMMENT ON TABLE public.plantillas_cliente_valores IS
  'Valores predeterminados de los contratos por cliente_rfc y documento. Acceso solo vía service_role (plantillas-cliente.js).';
COMMENT ON TABLE public.plantillas_cliente_clausulas IS
  'Cláusulas propias del cliente: agregar, reemplazar u ocultar. No se borran (activo=false). Acceso solo vía service_role.';
COMMENT ON TABLE public.plantillas_cliente_bitacora IS
  'Cada versión guardada de valores y cláusulas por cliente. Solo-agregar; la escribe el trigger.';

-- Verificación: rls_activo = true en las 3, 0 políticas, 8 triggers
SELECT
  (SELECT bool_and(c.relrowsecurity) FROM pg_class c
     WHERE c.oid IN ('public.plantillas_cliente_valores'::regclass,
                     'public.plantillas_cliente_clausulas'::regclass,
                     'public.plantillas_cliente_bitacora'::regclass)) AS rls_activo,
  (SELECT count(*) FROM pg_policies p
     WHERE p.schemaname = 'public' AND p.tablename LIKE 'plantillas_cliente_%') AS politicas,
  (SELECT count(*) FROM pg_trigger t
     WHERE t.tgrelid IN ('public.plantillas_cliente_valores'::regclass,
                         'public.plantillas_cliente_clausulas'::regclass,
                         'public.plantillas_cliente_bitacora'::regclass)
       AND NOT t.tgisinternal) AS triggers;
