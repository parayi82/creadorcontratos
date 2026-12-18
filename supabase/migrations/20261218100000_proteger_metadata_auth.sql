-- ════════════════════════════════════════════════════════════════════
-- Rol, RFC, tipo y plan de la cuenta: que el usuario no los pueda cambiar
-- (diciembre 2026)
--
-- El problema:
--   Supabase deja que cualquier usuario con sesión edite su propio
--   user_metadata desde el navegador, con la llave pública:
--       supabase.auth.updateUser({ data: { role: 'admin' } })
--   Y las políticas RLS (auth.jwt() -> 'user_metadata' ->> 'rfc' / 'role'),
--   fn_puede_operar_cliente, verificarAdmin y puedeAccederRFC confían en esas
--   llaves. Un cliente podía ponerse role='admin' (ver y cambiar todo) o el RFC
--   de otra empresa (ver sus trabajadores, expedientes y asistencias). Con el
--   registro público activo, también al crear una cuenta nueva.
--
-- El arreglo, sin tocar ninguna política:
--   1. Se copian las llaves protegidas de user_metadata a app_metadata
--      (raw_app_meta_data), que solo puede escribir service_role.
--   2. El trigger trg_proteger_metadata_auth, en cada INSERT/UPDATE de
--      auth.users, vuelve a poner en user_metadata el valor de app_metadata
--      (o quita la llave si app_metadata no la tiene). Lo que el usuario
--      escriba en esas llaves se descarta; el siguiente token ya sale con el
--      valor correcto.
--   Las demás llaves (tel, contacto, tolerancia, config_despacho…) siguen
--   siendo editables por el usuario.
--
-- Las funciones de Netlify ya escriben estas llaves también en app_metadata
-- (netlify/functions/_auth-meta.js, conProtegidas). Despliega ese código
-- ANTES o al mismo tiempo que esta migración: si no, un plan que cambie el
-- admin quedaría revertido por el trigger.
--
-- Para crear un admin nuevo de ahora en adelante:
--   UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || '{"role":"admin"}'
--   WHERE email = '...';
--
-- Si agregas una llave, agrégala también en _auth-meta.js (CLAVES_PROTEGIDAS)
-- y en los dos arreglos de abajo. Se puede correr más de una vez.
-- ════════════════════════════════════════════════════════════════════

-- 1. Copiar a app_metadata las llaves que todavía no estén ahí.
--    Una llave que ya existe en app_metadata no se toca (manda app_metadata).
UPDATE auth.users u
SET raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || c.faltantes
FROM (
  SELECT u2.id, jsonb_object_agg(k, u2.raw_user_meta_data -> k) AS faltantes
  FROM auth.users u2,
       unnest(ARRAY[
         'role','rfc','tipo','tipo_despacho','rango_clientes',
         'plan','cuota','trabajadores_contratados','trial','trial_expires',
         'suscripcion_activa','suspendida_por_pago','pago_fallido_intentos','ultimo_pago_fallido',
         'stripe_customer_id','stripe_subscription_id','codigo_referidor'
       ]) AS k
  WHERE jsonb_typeof(u2.raw_user_meta_data) = 'object'
    AND u2.raw_user_meta_data ? k
    AND NOT (coalesce(u2.raw_app_meta_data, '{}'::jsonb) ? k)
  GROUP BY u2.id
) c
WHERE u.id = c.id;

-- 2. Trigger
CREATE OR REPLACE FUNCTION public.fn_proteger_metadata_auth()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  k  text;
  um jsonb := coalesce(NEW.raw_user_meta_data, '{}'::jsonb);
  am jsonb := coalesce(NEW.raw_app_meta_data, '{}'::jsonb);
BEGIN
  -- Sin objeto no hay llaves que proteger; nunca romper el login por esto.
  IF jsonb_typeof(um) <> 'object' THEN RETURN NEW; END IF;
  IF jsonb_typeof(am) <> 'object' THEN am := '{}'::jsonb; END IF;

  FOREACH k IN ARRAY ARRAY[
    'role','rfc','tipo','tipo_despacho','rango_clientes',
    'plan','cuota','trabajadores_contratados','trial','trial_expires',
    'suscripcion_activa','suspendida_por_pago','pago_fallido_intentos','ultimo_pago_fallido',
    'stripe_customer_id','stripe_subscription_id','codigo_referidor'
  ] LOOP
    IF am ? k THEN
      um := um || jsonb_build_object(k, am -> k);
    ELSE
      um := um - k;
    END IF;
  END LOOP;

  IF um IS DISTINCT FROM coalesce(NEW.raw_user_meta_data, '{}'::jsonb) THEN
    NEW.raw_user_meta_data := um;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_proteger_metadata_auth() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.fn_proteger_metadata_auth() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.fn_proteger_metadata_auth() FROM authenticated;
  END IF;
  -- GoTrue escribe auth.users con este rol
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT EXECUTE ON FUNCTION public.fn_proteger_metadata_auth() TO supabase_auth_admin;
  END IF;
END $$;

-- Solo cuando cambia alguna de las dos columnas de metadata: el login
-- (last_sign_in_at) no lo dispara.
DROP TRIGGER IF EXISTS trg_proteger_metadata_auth ON auth.users;
CREATE TRIGGER trg_proteger_metadata_auth
  BEFORE INSERT OR UPDATE OF raw_user_meta_data, raw_app_meta_data ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.fn_proteger_metadata_auth();

-- 3. Dejar user_metadata igual a app_metadata en todas las cuentas
--    (dispara el trigger sin cambiar app_metadata).
UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data
WHERE jsonb_typeof(raw_user_meta_data) = 'object';

-- ════════════════════════════════════════════════════════════════════
-- Verificación (correr aparte). Espera: trigger = 1, desincronizadas = 0.
-- Revisa la lista de admins: si aparece una cuenta que no reconoces, alguien
-- se asignó el rol antes de este arreglo. Quítalo con:
--   UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data - 'role' WHERE email = '...';
--
-- SELECT
--   (SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_proteger_metadata_auth' AND NOT tgisinternal) AS trigger,
--   (SELECT count(*) FROM auth.users
--      WHERE coalesce(raw_user_meta_data->>'rfc','')  IS DISTINCT FROM coalesce(raw_app_meta_data->>'rfc','')
--         OR coalesce(raw_user_meta_data->>'role','') IS DISTINCT FROM coalesce(raw_app_meta_data->>'role','')) AS desincronizadas,
--   (SELECT string_agg(email, ', ') FROM auth.users WHERE raw_app_meta_data->>'role' = 'admin') AS admins;
-- ════════════════════════════════════════════════════════════════════
