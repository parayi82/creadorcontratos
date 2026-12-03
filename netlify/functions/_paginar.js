// netlify/functions/_paginar.js
//
// Lecturas completas desde PostgREST, que regresa máximo 1,000 renglones por
// respuesta (max_rows). Sin paginar, una empresa con más de 1,000 trabajadores
// o un mes de asistencias de una plantilla grande se cortaba en silencio.
//
//   leerTodo(crear, opts)  → todos los renglones de la consulta
//     crear: () => query builder NUEVO con un .order() estable (único), p. ej.
//            () => sb.from('asistencias').select(cols).eq(...).order('trabajador_id').order('fecha')
//     opts.pagina    renglones por página (1000, el máximo de PostgREST)
//     opts.paralelo  páginas a la vez después de la primera (4)
//     opts.maxFilas  tope de seguridad; si se rebasa lanza error code 'DEMASIADOS'
//
//   porLotes(ids, fn, tam, paralelo) → corre fn(lote) por lotes de ids y concatena
//     (un .in() con miles de UUID no cabe en la URL; 150 UUID ≈ 5.5 KB)

async function leerTodo(crear, { pagina = 1000, paralelo = 4, maxFilas = 200000 } = {}) {
  const leer = async (desde) => {
    const { data, error } = await crear().range(desde, desde + pagina - 1);
    if (error) throw error;
    return data || [];
  };
  // Primera página sola: la mayoría de las consultas caben en ella
  const filas = await leer(0);
  if (filas.length < pagina) return filas;
  for (let base = pagina; ; base += pagina * paralelo) {
    if (base >= maxFilas) {
      throw Object.assign(new Error(`La consulta rebasa ${maxFilas.toLocaleString('es-MX')} renglones.`), { code: 'DEMASIADOS' });
    }
    const ola = await Promise.all(Array.from({ length: paralelo }, (_, k) => leer(base + k * pagina)));
    for (const datos of ola) {
      filas.push(...datos);
      if (datos.length < pagina) return filas;
    }
  }
}

async function porLotes(ids, fn, tam = 150, paralelo = 4) {
  const lotes = [];
  for (let i = 0; i < ids.length; i += tam) lotes.push(ids.slice(i, i + tam));
  const out = [];
  for (let i = 0; i < lotes.length; i += paralelo) {
    const res = await Promise.all(lotes.slice(i, i + paralelo).map(fn));
    res.forEach(r => out.push(...r));
  }
  return out;
}

module.exports = { leerTodo, porLotes };
