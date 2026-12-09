-- 20261209000000_cliente_modulos.sql
--
-- Módulos del portal habilitados por cliente (o por sucursal: cada sucursal
-- tiene su propia clave cliente_rfc, p. ej. 'ABC010101AB1-S02').
--
-- Solo se guardan los cambios que hace el admin. Lo que no tiene renglón
-- toma el valor por omisión del catálogo en netlify/functions/_modulos.js
-- (los módulos de siempre encendidos; NOM transporte y los nuevos, apagados).
--
-- RLS activo y SIN políticas a propósito: nadie la lee ni la escribe con la
-- llave pública. Todo pasa por netlify/functions/modulos-cliente.js con
-- service_role, que valida que el usuario pueda ver ese RFC (lectura) o que
-- sea admin (escritura).

CREATE TABLE IF NOT EXISTS public.cliente_modulos (
  cliente_rfc      text        NOT NULL,
  modulo           text        NOT NULL CHECK (modulo ~ '^[a-z0-9_]{2,40}$'),
  habilitado       boolean     NOT NULL,
  actualizado_por  uuid,
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cliente_rfc, modulo)
);

ALTER TABLE public.cliente_modulos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cliente_modulos FROM anon, authenticated;

COMMENT ON TABLE public.cliente_modulos IS
  'Módulos del portal encendidos/apagados por cliente_rfc. Solo cambios del admin; el resto toma el default de _modulos.js. Acceso solo vía service_role (modulos-cliente.js).';

-- Verificación: debe regresar rls = true y 0 políticas
SELECT c.relrowsecurity AS rls,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'cliente_modulos') AS politicas
FROM pg_class c
WHERE c.oid = 'public.cliente_modulos'::regclass;
