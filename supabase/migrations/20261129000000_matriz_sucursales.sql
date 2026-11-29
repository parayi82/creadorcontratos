-- ════════════════════════════════════════════════════════════════════════════
-- Matriz y sucursales (noviembre 2026)
--
-- 1. Datos de cada sucursal en despacho_clientes:
--      rfc_fiscal        RFC real que se imprime en los documentos. Cuando varias
--                        sucursales comparten RFC, cada una tiene su propia clave
--                        interna en cliente_rfc ('ABC010101AB1-S02', '-S03'…) para
--                        que sus datos queden separados; rfc_fiscal guarda el RFC.
--      sucursal          nombre de la sucursal (la razón social sigue en empresa)
--      estado, ciudad    ubicación, para agrupar reportes por entidad
--      registro_patronal registro patronal IMSS de la sucursal (opcional)
--
-- 2. fn_resumen_matriz(p_rfcs, p_desde, p_hasta): todas las métricas del panel
--    de la matriz en UNA consulta con GROUP BY. Con 17 sucursales × 1,000
--    trabajadores (~440 mil asistencias al mes) el cálculo por páginas desde la
--    función de Netlify no cabe en 10 segundos. Solo la llama el backend
--    (service_role) después de verificar que los RFC son de la cartera.
--
-- 3. Índices que faltaban para esas lecturas.
--
-- Todo es idempotente (IF NOT EXISTS / CREATE OR REPLACE). Si esta migración
-- aún no se corre, el panel sigue funcionando con el cálculo anterior.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Columnas de sucursal ──────────────────────────────────────────────────
ALTER TABLE despacho_clientes
  ADD COLUMN IF NOT EXISTS rfc_fiscal        TEXT,
  ADD COLUMN IF NOT EXISTS sucursal          TEXT,
  ADD COLUMN IF NOT EXISTS estado            TEXT,
  ADD COLUMN IF NOT EXISTS ciudad            TEXT,
  ADD COLUMN IF NOT EXISTS registro_patronal TEXT;

COMMENT ON COLUMN despacho_clientes.rfc_fiscal IS
  'RFC real impreso en documentos. cliente_rfc puede ser una clave interna RFC-Snn cuando varias sucursales comparten RFC.';

-- Registros existentes: la clave ES el RFC
UPDATE despacho_clientes SET rfc_fiscal = regexp_replace(cliente_rfc, '-S[0-9]{2,3}$', '')
WHERE rfc_fiscal IS NULL;

-- ── 2. Índices ───────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_firmas_cliente_rfc       ON firmas_electronicas (cliente_rfc);
CREATE INDEX IF NOT EXISTS idx_alertas_cliente_resuelta ON alertas_laborales (cliente_rfc) WHERE resuelta IS NOT TRUE;
CREATE INDEX IF NOT EXISTS idx_dc_rfc_fiscal            ON despacho_clientes (rfc_fiscal) WHERE activo = true;

-- ── 3. Resumen consolidado ───────────────────────────────────────────────────
-- Devuelve:
-- {
--   asist:     [{rfc, mes:'YYYY-MM', status, n}]                 conteo por sucursal, mes y estatus
--   trab:      [{rfc, mes, plantilla, plantilla_inicio, altas, bajas}]   por sucursal y mes
--   actual:    [{rfc, activos, con_contrato, con_salario, suma_sd,
--                ant_0_1, ant_1_3, ant_3_5, ant_5_10, ant_10}]   foto de hoy
--   puestos:   [{rfc, puesto, n}]                                activos por puesto
--   motivos:   [{rfc, motivo, n}]                                bajas del periodo por motivo
--   docs:      [{rfc, n}]                                        documentos generados en el periodo
--   alertas:   [{rfc, total, alta}]                              alertas sin resolver
--   actas:     [{rfc, n}]                                        actas de inasistencia provisionales
--   firmas:    [{rfc, n}]                                        firmas pendientes
--   vacaciones:[{rfc, estado, n, dias}]                          vacaciones programadas que tocan el periodo
-- }
-- "Activo" = activo IS NOT FALSE AND fecha_baja IS NULL (mismo criterio que la app).
-- Plantilla de un mes = en plantilla al cierre del mes; un registro inactivo sin
-- fecha_baja no se cuenta en ningún mes (no se sabe cuándo salió).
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
      FROM alertas_laborales WHERE cliente_rfc = ANY(p_rfcs) AND resuelta IS NOT TRUE GROUP BY 1) x), '[]'::jsonb),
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

-- ── Verificación (correr después de aplicar) ─────────────────────────────────
-- SELECT column_name FROM information_schema.columns
--  WHERE table_name = 'despacho_clientes'
--    AND column_name IN ('rfc_fiscal','sucursal','estado','ciudad','registro_patronal');   -- 5 renglones
-- SELECT proname, prosecdef FROM pg_proc WHERE proname = 'fn_resumen_matriz';            -- prosecdef = true
-- SELECT jsonb_object_keys(fn_resumen_matriz(ARRAY['XAXX010101000'], current_date - 30, current_date));  -- 10 llaves
