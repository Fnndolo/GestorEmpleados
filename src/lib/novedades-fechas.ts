import { formatFechaISO, parseFechaISO } from '@/lib/fechas'

export function leerRangoNovedades(desde = '', hasta = '') {
  const inicio = parseFechaISO(desde)
  const fin = parseFechaISO(hasta)
  let error: string | null = null
  if ((desde && (!inicio || formatFechaISO(inicio) !== desde)) || (hasta && (!fin || formatFechaISO(fin) !== hasta))) {
    error = 'Introduce fechas válidas en Desde y Hasta.'
  } else if (inicio && fin && inicio > fin) {
    error = 'La fecha Hasta debe ser igual o posterior a Desde.'
  }
  return { inicio, fin, error }
}

/** Límites inclusivos para DATE y solapamiento para novedades de varios días. */
export function filtrosRangoNovedades(desde = '', hasta = '') {
  const { inicio, fin, error } = leerRangoNovedades(desde, hasta)
  if (error) {
    const ninguno = { id: { in: [] as string[] } }
    return { puntual: ninguno, periodo: ninguno, bonificacion: ninguno }
  }
  if (!inicio && !fin) return { puntual: {}, periodo: {}, bonificacion: {} }
  const fecha = { ...(inicio ? { gte: inicio } : {}), ...(fin ? { lte: fin } : {}) }
  const periodo = { ...(inicio ? { fechaFin: { gte: inicio } } : {}), ...(fin ? { fechaInicio: { lte: fin } } : {}) }
  // creadoEn tiene hora real; los límites del día de Bogotá corresponden a
  // 05:00 UTC y el límite superior es exclusivo para incluir el día completo.
  const creadoEn = {
    ...(inicio ? { gte: new Date(inicio.getTime() + 5 * 60 * 60 * 1000) } : {}),
    ...(fin ? { lt: new Date(fin.getTime() + 29 * 60 * 60 * 1000) } : {}),
  }
  return {
    puntual: { fecha }, periodo,
    bonificacion: { OR: [{ fechaPago: fecha }, { fechaPago: null, creadoEn }] },
  }
}
