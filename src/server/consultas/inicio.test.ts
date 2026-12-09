import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsuarioSesion } from '@/lib/permisos/tipos'

const db = vi.hoisted(() => ({
  vencimiento: { count: vi.fn(), findMany: vi.fn() }, solicitud: { findMany: vi.fn() },
  periodoNomina: { count: vi.fn() }, contrato: { count: vi.fn() }, contratoOps: { count: vi.fn() },
  terminacion: { count: vi.fn() }, capacitacion: { findMany: vi.fn() }, sede: { findUnique: vi.fn() },
}))
vi.mock('@/lib/db', () => ({ prisma: db }))
import { aprobacionDelInicio, consultarInicio, personasDelInicio, vencimientosDelInicio } from './inicio'

function usuario(permisos: UsuarioSesion['permisos'] = [], extra: Partial<UsuarioSesion> = {}): UsuarioSesion {
  return { id: 'usuario', nombre: 'Prueba', email: 'prueba@ejemplo.local', rolId: 'rol', rolNombre: 'Administrador', rolNombres: ['Administrador'], estado: 'ACTIVO', debeCambiarPassword: false, colaboradorId: null, sedeIds: ['sede-a'], permisos, ...extra }
}

beforeEach(() => {
  vi.resetAllMocks()
  for (const model of [db.vencimiento, db.periodoNomina, db.contrato, db.contratoOps, db.terminacion]) model.count.mockResolvedValue(0)
  for (const model of [db.vencimiento, db.solicitud, db.capacitacion]) model.findMany.mockResolvedValue([])
  db.sede.findUnique.mockResolvedValue({ nombre: 'Sede A' })
})

describe('inicio según el acceso del usuario', () => {
  it('no consulta datos operativos cuando el usuario solo tiene autoservicio', async () => {
    const datos = await consultarInicio(usuario([{ modulo: 'autoservicio', accion: 'VER', alcance: 'PROPIO' }]), null)
    expect(datos.vencidos).toBe(0)
    expect(datos.porAprobar).toBe(0)
    expect(datos.vencimientos).toEqual([])
    for (const model of [db.vencimiento, db.periodoNomina, db.contrato, db.contratoOps, db.terminacion]) expect(model.count).not.toHaveBeenCalled()
    for (const model of [db.vencimiento, db.solicitud, db.capacitacion]) expect(model.findMany).not.toHaveBeenCalled()
  })

  it('mantiene el total real aunque la vista previa solo muestre cuatro vencimientos', async () => {
    db.vencimiento.count.mockResolvedValueOnce(29).mockResolvedValueOnce(7)
    const muestra = Array.from({ length: 4 }, (_, i) => ({ id: String(i), titulo: 'Documento', origen: 'DOCUMENTO', fechaVencimiento: new Date(Date.UTC(2026, 0, 1)), responsables: [] }))
    db.vencimiento.findMany.mockResolvedValueOnce(muestra).mockResolvedValueOnce([])
    const datos = await consultarInicio(usuario([{ modulo: 'vencimientos', accion: 'VER', alcance: 'TODAS_SEDES' }]), null)
    expect(datos.vencidos).toBe(29)
    expect(datos.proximos).toBe(7)
    expect(datos.vencimientos).toHaveLength(4)
  })

  it('una sede seleccionada no sustituye las sedes autorizadas', () => {
    const u = usuario([{ modulo: 'contratos', accion: 'VER', alcance: 'SEDES_ASIGNADAS' }])
    expect(personasDelInicio(u, 'contratos', 'sede-ajena')).toEqual({ AND: [{ sedeId: { in: ['sede-a'] } }, { sedeId: 'sede-ajena' }] })
    const v = usuario([{ modulo: 'vencimientos', accion: 'VER', alcance: 'SEDES_ASIGNADAS' }])
    expect(vencimientosDelInicio(v, 'sede-ajena').AND).toEqual(expect.arrayContaining([{ sedeId: { in: ['sede-a'] } }, { sedeId: 'sede-ajena' }]))
  })

  it('un alcance de equipo sin ficha no puede consultar todo el personal', () => {
    const u = usuario([{ modulo: 'terminaciones', accion: 'VER', alcance: 'EQUIPO' }])
    expect(personasDelInicio(u, 'terminaciones', null)).toEqual({ AND: [{ id: { in: [] } }] })
  })

  it('limita los procesos de un jefe a sus colaboradores directos', () => {
    const u = usuario([{ modulo: 'contratos', accion: 'VER', alcance: 'EQUIPO' }], { colaboradorId: 'jefe' })
    expect(personasDelInicio(u, 'contratos', null)).toEqual({ AND: [{ jefeInmediatoId: 'jefe' }] })
  })

  it('limita los vencimientos personales a la asignación explícita', () => {
    const u = usuario([{ modulo: 'vencimientos', accion: 'VER', alcance: 'PROPIO' }])
    expect(vencimientosDelInicio(u, null).AND).toEqual(expect.arrayContaining([{ responsables: { some: { userId: u.id } } }]))
  })

  it('no ofrece la solicitud a un rol cuyo turno todavía no ha llegado', () => {
    const u = usuario([{ modulo: 'autoservicio', accion: 'APROBAR', alcance: 'EQUIPO' }], { rolNombre: 'Jefe de área', colaboradorId: 'otro-jefe' })
    expect(aprobacionDelInicio(u, { colaborador: { jefeInmediatoId: 'jefe-correcto' }, pasos: [{ estado: 'PENDIENTE', usaJefeInmediato: true, rolAprobador: null }, { estado: 'PENDIENTE', usaJefeInmediato: false, rolAprobador: 'Jefe de área' }] })).toBe(false)
  })

  it('dos fichas nulas no convierten a un usuario en jefe inmediato', () => {
    const u = usuario([{ modulo: 'autoservicio', accion: 'APROBAR', alcance: 'EQUIPO' }], { rolNombre: 'Jefe de área' })
    expect(aprobacionDelInicio(u, { colaborador: { jefeInmediatoId: null }, pasos: [{ estado: 'PENDIENTE', usaJefeInmediato: true, rolAprobador: null }] })).toBe(false)
  })
})
