-- ════════════════════════════════════════════════════════════════════
-- Pago por transferencia SPEI a la cuenta de ClickLaboral (diciembre 2026)
--
-- Hasta ahora solo se cobraba con tarjeta (Stripe). Con esto el cliente puede
-- transferir directo a la CLABE de assets/js/pago-transferencia.js:
--   1. Registra su pago (alta desde checkout.html o mensualidad desde el
--      portal) y recibe una referencia numérica de 7 dígitos para el concepto.
--   2. Puede subir su comprobante (PDF, JPG o PNG, hasta 3 MB).
--   3. El admin revisa su estado de cuenta y confirma o rechaza en el
--      dashboard («🏦 Transferencias»). Al confirmar un alta se crea el acceso
--      al portal y se manda el correo de bienvenida.
-- Nadie concilia el dinero en automático: la confirmación es manual.
--
-- Seguridad:
--   * RLS sin políticas y REVOKE a anon/authenticated: solo service_role
--     (netlify/functions/pago-transferencia.js).
--   * No se borran. Un pago confirmado o rechazado queda congelado. Los datos
--     del pago (referencia, RFC, monto, plan) no cambian nunca.
--   * Cada cambio deja la fila anterior en pagos_transferencia_bitacora,
--     solo-agregar incluso para el dueño de la base.
--   * Bucket privado comprobantes-pago (PDF/JPEG/PNG, 3 MB).
-- Se puede correr dos veces.
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.pagos_transferencia (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referencia          text NOT NULL UNIQUE CONSTRAINT pagos_transferencia_referencia_valida CHECK (referencia ~ '^[0-9]{7}$'),
  tipo                text NOT NULL CONSTRAINT pagos_transferencia_tipo_valido CHECK (tipo IN ('alta','mensualidad')),
  cliente_rfc         text NOT NULL,
  empresa             text,
  contacto            text,
  email               text,
  plan                text,
  monto               numeric(12,2) NOT NULL CONSTRAINT pagos_transferencia_monto_valido CHECK (monto > 0 AND monto <= 1000000),
  codigo_referido     text,
  estado              text NOT NULL DEFAULT 'pendiente'
                      CONSTRAINT pagos_transferencia_estado_valido CHECK (estado IN ('pendiente','confirmado','rechazado')),
  comprobante_path    text,
  comprobante_sha256  text CONSTRAINT pagos_transferencia_sha_valido CHECK (comprobante_sha256 IS NULL OR comprobante_sha256 ~ '^[0-9a-f]{64}$'),
  comprobante_en      timestamptz,
  monto_recibido      numeric(12,2),
  fecha_pago          date,
  clave_rastreo       text,
  nota                text,
  motivo_rechazo      text,
  resuelto_por        uuid,
  resuelto_en         timestamptz,
  auth_user_id        uuid,
  registrado_por      uuid,
  ip                  text,
  creado_en           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_pagos_transferencia_estado ON public.pagos_transferencia (estado, creado_en DESC);
CREATE INDEX IF NOT EXISTS ix_pagos_transferencia_rfc ON public.pagos_transferencia (cliente_rfc, creado_en DESC);
-- Una sola alta por confirmar por RFC (si el cliente vuelve a intentar, recibe la misma referencia)
CREATE UNIQUE INDEX IF NOT EXISTS ux_pagos_transferencia_alta_pendiente
  ON public.pagos_transferencia (cliente_rfc) WHERE tipo = 'alta' AND estado = 'pendiente';

CREATE TABLE IF NOT EXISTS public.pagos_transferencia_bitacora (
  id          bigserial PRIMARY KEY,
  pago_id     uuid NOT NULL,
  antes       jsonb NOT NULL,
  estado      text NOT NULL,
  hecho_por   uuid,
  hecho_en    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_pagos_transferencia_bitacora_pago ON public.pagos_transferencia_bitacora (pago_id, hecho_en);

-- ── Reglas del pago ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_pagos_transferencia_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los pagos por transferencia no se borran' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.estado <> 'pendiente' OR NEW.resuelto_en IS NOT NULL OR NEW.resuelto_por IS NOT NULL
       OR NEW.monto_recibido IS NOT NULL OR NEW.fecha_pago IS NOT NULL THEN
      RAISE EXCEPTION 'Un pago nuevo entra como pendiente' USING ERRCODE = '42501';
    END IF;
    NEW.creado_en := now();
    NEW.comprobante_en := CASE WHEN NEW.comprobante_path IS NULL THEN NULL ELSE now() END;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.referencia IS DISTINCT FROM OLD.referencia
     OR NEW.tipo IS DISTINCT FROM OLD.tipo OR NEW.cliente_rfc IS DISTINCT FROM OLD.cliente_rfc
     OR NEW.monto IS DISTINCT FROM OLD.monto OR NEW.plan IS DISTINCT FROM OLD.plan
     OR NEW.empresa IS DISTINCT FROM OLD.empresa OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.contacto IS DISTINCT FROM OLD.contacto OR NEW.codigo_referido IS DISTINCT FROM OLD.codigo_referido
     OR NEW.registrado_por IS DISTINCT FROM OLD.registrado_por OR NEW.ip IS DISTINCT FROM OLD.ip
     OR NEW.creado_en IS DISTINCT FROM OLD.creado_en THEN
    RAISE EXCEPTION 'Los datos del pago no se cambian' USING ERRCODE = '42501';
  END IF;

  -- La cuenta del cliente se anota una sola vez (también después de confirmar)
  IF OLD.auth_user_id IS NOT NULL AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'La cuenta del pago ya quedó anotada' USING ERRCODE = '42501';
  END IF;

  IF OLD.estado <> 'pendiente' THEN
    IF (to_jsonb(NEW) - 'auth_user_id') IS DISTINCT FROM (to_jsonb(OLD) - 'auth_user_id') THEN
      RAISE EXCEPTION 'Este pago ya quedó como % y no se puede cambiar', OLD.estado USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- El comprobante se sube una sola vez
  IF OLD.comprobante_path IS NOT NULL AND (NEW.comprobante_path IS DISTINCT FROM OLD.comprobante_path
                                           OR NEW.comprobante_sha256 IS DISTINCT FROM OLD.comprobante_sha256) THEN
    RAISE EXCEPTION 'El comprobante ya se subió' USING ERRCODE = '42501';
  END IF;
  IF OLD.comprobante_path IS NULL AND NEW.comprobante_path IS NOT NULL THEN
    NEW.comprobante_en := now();
  ELSE
    NEW.comprobante_en := OLD.comprobante_en;
  END IF;

  IF NEW.estado <> 'pendiente' THEN
    IF NEW.resuelto_por IS NULL THEN
      RAISE EXCEPTION 'Falta quién resolvió el pago' USING ERRCODE = '23514';
    END IF;
    IF NEW.estado = 'confirmado' AND (NEW.monto_recibido IS NULL OR NEW.monto_recibido <= 0 OR NEW.fecha_pago IS NULL) THEN
      RAISE EXCEPTION 'Para confirmar hacen falta el monto recibido y la fecha del pago' USING ERRCODE = '23514';
    END IF;
    IF NEW.estado = 'rechazado' AND length(btrim(coalesce(NEW.motivo_rechazo, ''))) < 5 THEN
      RAISE EXCEPTION 'Para rechazar hace falta el motivo' USING ERRCODE = '23514';
    END IF;
    NEW.resuelto_en := now();
  ELSE
    IF NEW.resuelto_por IS NOT NULL OR NEW.resuelto_en IS NOT NULL OR NEW.monto_recibido IS NOT NULL
       OR NEW.fecha_pago IS NOT NULL OR NEW.motivo_rechazo IS NOT NULL THEN
      RAISE EXCEPTION 'Un pago pendiente no lleva datos de confirmación' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_pagos_transferencia_guard ON public.pagos_transferencia;
CREATE TRIGGER trg_pagos_transferencia_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.pagos_transferencia
  FOR EACH ROW EXECUTE FUNCTION public.fn_pagos_transferencia_guard();

CREATE OR REPLACE FUNCTION public.fn_pagos_transferencia_no_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Los pagos por transferencia no se borran' USING ERRCODE = '42501';
END $$;

DROP TRIGGER IF EXISTS trg_pagos_transferencia_no_truncate ON public.pagos_transferencia;
CREATE TRIGGER trg_pagos_transferencia_no_truncate
  BEFORE TRUNCATE ON public.pagos_transferencia
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_pagos_transferencia_no_truncate();

-- ── Bitácora: la fila anterior a cada cambio ─────────────────────────
CREATE OR REPLACE FUNCTION public.fn_pagos_transferencia_bitacora()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.pagos_transferencia_bitacora (pago_id, antes, estado, hecho_por)
  VALUES (OLD.id, to_jsonb(OLD), NEW.estado, coalesce(NEW.resuelto_por, NEW.registrado_por));
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_pagos_transferencia_bitacora ON public.pagos_transferencia;
CREATE TRIGGER trg_pagos_transferencia_bitacora
  AFTER UPDATE ON public.pagos_transferencia
  FOR EACH ROW EXECUTE FUNCTION public.fn_pagos_transferencia_bitacora();

CREATE OR REPLACE FUNCTION public.fn_pagos_transferencia_bitacora_inmutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La bitácora de pagos no se modifica ni se borra' USING ERRCODE = '42501';
END $$;

DROP TRIGGER IF EXISTS trg_pagos_transferencia_bitacora_inmutable ON public.pagos_transferencia_bitacora;
CREATE TRIGGER trg_pagos_transferencia_bitacora_inmutable
  BEFORE UPDATE OR DELETE ON public.pagos_transferencia_bitacora
  FOR EACH ROW EXECUTE FUNCTION public.fn_pagos_transferencia_bitacora_inmutable();

DROP TRIGGER IF EXISTS trg_pagos_transferencia_bitacora_no_truncate ON public.pagos_transferencia_bitacora;
CREATE TRIGGER trg_pagos_transferencia_bitacora_no_truncate
  BEFORE TRUNCATE ON public.pagos_transferencia_bitacora
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_pagos_transferencia_bitacora_inmutable();

-- ── Acceso: solo service_role ────────────────────────────────────────
ALTER TABLE public.pagos_transferencia ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_transferencia_bitacora ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pagos_transferencia FROM anon, authenticated;
REVOKE ALL ON public.pagos_transferencia_bitacora FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.pagos_transferencia_bitacora_id_seq FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_pagos_transferencia_bitacora() FROM PUBLIC;

-- ── Comprobantes ─────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('comprobantes-pago', 'comprobantes-pago', false, 3145728, ARRAY['application/pdf', 'image/jpeg', 'image/png'])
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════
-- Verificación (correr aparte). Espera: true | true | 0 | 5 | 1 | false
-- SELECT
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.pagos_transferencia'::regclass) AS rls_pagos,
--   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.pagos_transferencia_bitacora'::regclass) AS rls_bitacora,
--   (SELECT count(*) FROM pg_policies WHERE tablename LIKE 'pagos_transferencia%') AS politicas,
--   (SELECT count(*) FROM pg_trigger WHERE tgrelid IN ('public.pagos_transferencia'::regclass,
--      'public.pagos_transferencia_bitacora'::regclass) AND NOT tgisinternal) AS triggers,
--   (SELECT count(*) FROM storage.buckets WHERE id = 'comprobantes-pago' AND public = false) AS bucket,
--   has_table_privilege('authenticated', 'public.pagos_transferencia', 'SELECT') AS authenticated_puede_leer;
-- ════════════════════════════════════════════════════════════════════
