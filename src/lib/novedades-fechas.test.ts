import { describe, expect, it } from 'vitest'
import { filtrosRangoNovedades, leerRangoNovedades } from './novedades-fechas'

describe('rango de fechas de Novedades', () => {
  it('sin límites conserva la consulta completa', () => {
    expect(filtrosRangoNovedades()).toEqual({ puntual: {}, periodo: {}, bonificacion: {} })
  })

  it('rechaza fechas que JavaScript normalizaría a otro mes', () => {
    expect(leerRangoNovedades('2026-02-31').error).toBeTruthy()
    expect(leerRangoNovedades('2026-13-01').error).toBeTruthy()
    expect(leerRangoNovedades('2028-02-29').error).toBeNull()
  })

  it('rechaza rangos invertidos sin ampliar accidentalmente los resultados', () => {
    expect(leerRangoNovedades('2026-12-02', '2026-12-01').error).toBeTruthy()
    const f = filtrosRangoNovedades('2026-12-02', '2026-12-01')
    for (const where of [f.puntual, f.periodo, f.bonificacion]) expect(where).toEqual({ id: { in: [] } })
  })

  it('incluye ambos extremos incluso cuando se busca un solo día', () => {
    const fecha = new Date(Date.UTC(2026, 11, 1))
    expect(filtrosRangoNovedades('2026-12-01', '2026-12-01').puntual).toEqual({ fecha: { gte: fecha, lte: fecha } })
  })

  it('incluye ausencias iniciadas antes del rango que aún no han terminado', () => {
    expect(filtrosRangoNovedades('2026-12-01', '2026-12-10').periodo).toEqual({ fechaFin: { gte: new Date(Date.UTC(2026, 11, 1)) }, fechaInicio: { lte: new Date(Date.UTC(2026, 11, 10)) } })
  })

  it('permite buscar solo desde una fecha o solo hasta una fecha', () => {
    expect(filtrosRangoNovedades('2026-12-01').periodo).toEqual({ fechaFin: { gte: new Date(Date.UTC(2026, 11, 1)) } })
    expect(filtrosRangoNovedades('', '2026-12-01').periodo).toEqual({ fechaInicio: { lte: new Date(Date.UTC(2026, 11, 1)) } })
  })

  it('las bonificaciones sin fecha de pago usan el día completo de Bogotá', () => {
    const f = filtrosRangoNovedades('2026-12-01', '2026-12-01')
    expect(f.bonificacion).toEqual({ OR: [
      { fechaPago: { gte: new Date(Date.UTC(2026, 11, 1)), lte: new Date(Date.UTC(2026, 11, 1)) } },
      { fechaPago: null, creadoEn: { gte: new Date(Date.UTC(2026, 11, 1, 5)), lt: new Date(Date.UTC(2026, 11, 2, 5)) } },
    ] })
  })
})
