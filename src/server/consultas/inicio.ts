import { puedeResolverPaso, jefeConCuenta, selectJefeCuenta } from '@/lib/aprobacion-regla'
import 'server-only'
import { prisma } from '@/lib/db'
import { alcanceDe, tienePermiso, type UsuarioSesion } from '@/lib/permisos/tipos'
import type { ModuloClave } from '@/lib/permisos/modulos'
import type { Prisma } from '@/generated/prisma/client'
import { hoyBogota } from '@/lib/fechas'

/** La sede seleccionada estrecha el alcance; nunca lo reemplaza. */
export function personasDelInicio(usuario: UsuarioSesion, modulo: ModuloClave, sedeId: string | null, accion: 'VER' | 'APROBAR' = 'VER'): Prisma.ColaboradorWhereInput {
  const alcance = alcanceDe(usuario, modulo, accion)
  let permitido: Prisma.ColaboradorWhereInput = { id: { in: [] } }
  if (alcance === 'TODAS_SEDES') permitido = {}
  if (alcance === 'SEDES_ASIGNADAS') permitido = { sedeId: { in: usuario.sedeIds } }
  if (alcance === 'EQUIPO' && usuario.colaboradorId) permitido = { jefeInmediatoId: usuario.colaboradorId }
  if (alcance === 'PROPIO' && usuario.colaboradorId) permitido = { id: usuario.colaboradorId }
  return { AND: [permitido, ...(sedeId ? [{ sedeId }] : [])] }
}

export function vencimientosDelInicio(usuario: UsuarioSesion, sedeId: string | null): Prisma.VencimientoWhereInput {
  const alcance = alcanceDe(usuario, 'vencimientos', 'VER')
  let permitido: Prisma.VencimientoWhereInput = { id: { in: [] } }
  if (alcance === 'TODAS_SEDES') permitido = {}
  if (alcance === 'SEDES_ASIGNADAS') permitido = { sedeId: { in: usuario.sedeIds } }
  // Sin relación directa entre vencimiento y equipo: en alcances personales
  // solo se muestran los asignados explícitamente al usuario.
  if (alcance === 'EQUIPO' || alcance === 'PROPIO') permitido = { responsables: { some: { userId: usuario.id } } }
  return { AND: [{ estado: { notIn: ['RESUELTO', 'CANCELADO'] } }, permitido, ...(sedeId ? [{ sedeId }] : [])] }
}

type Aprobacion = {
  colaborador: { jefeInmediatoId: string | null; jefeInmediato?: { usuario: { estado: string } | null } | null }
  pasos: { estado: string; usaJefeInmediato: boolean; rolAprobador: string | null }[]
}

/** Misma decisión sobre el primer paso pendiente que la bandeja. */
export function aprobacionDelInicio(usuario: UsuarioSesion, solicitud: Aprobacion): boolean {
  if (!tienePermiso(usuario, 'autoservicio', 'APROBAR')) return false
  const paso = solicitud.pasos.find((p) => p.estado === 'PENDIENTE')
  if (!paso) return false
  return puedeResolverPaso(usuario, paso, { jefeInmediatoId: solicitud.colaborador.jefeInmediatoId, jefeConCuenta: jefeConCuenta(solicitud.colaborador) })
}

export async function consultarInicio(usuario: UsuarioSesion, sedeId: string | null) {
  const hoy = hoyBogota()
  const en30 = new Date(hoy)
  en30.setUTCDate(en30.getUTCDate() + 30)
  const verVencimientos = tienePermiso(usuario, 'vencimientos', 'VER')
  const puedeAprobar = tienePermiso(usuario, 'autoservicio', 'APROBAR')
  const verNomina = tienePermiso(usuario, 'nomina', 'VER')
  const verContratos = tienePermiso(usuario, 'contratos', 'VER')
  const verRetiros = tienePermiso(usuario, 'terminaciones', 'VER')
  const verFormacion = tienePermiso(usuario, 'capacitaciones', 'VER')
  const baseVencimientos = vencimientosDelInicio(usuario, sedeId)
  const filtroVencidos: Prisma.VencimientoWhereInput = { AND: [baseVencimientos, { OR: [{ fechaVencimiento: { lt: hoy } }, { estado: 'VENCIDO' }] }] }
  const filtroProximos: Prisma.VencimientoWhereInput = { AND: [baseVencimientos, { estado: { not: 'VENCIDO' }, fechaVencimiento: { gte: hoy, lte: en30 } }] }
  const camposVencimiento = { id: true, titulo: true, origen: true, fechaVencimiento: true, responsables: { select: { rol: true, userId: true, esPrincipal: true } } } as const
  // Los períodos son globales. Con un alcance o sede limitados, solo se
  // incluyen los que ya tienen liquidaciones de personas visibles.
  const filtroNomina: Prisma.PeriodoNominaWhereInput = {
    estado: { notIn: ['CERRADA', 'PAGADA'] },
    ...(alcanceDe(usuario, 'nomina', 'VER') === 'TODAS_SEDES' && !sedeId ? {} : { liquidaciones: { some: { colaborador: personasDelInicio(usuario, 'nomina', sedeId) } } }),
  }
  const filtroContratos: Prisma.ContratoWhereInput = { estado: 'BORRADOR', colaborador: personasDelInicio(usuario, 'contratos', sedeId) }
  const alcanceContratos = alcanceDe(usuario, 'contratos', 'VER')
  const filtroOps: Prisma.ContratoOpsWhereInput = {
    estado: 'BORRADOR',
    // Un aspirante OPS puede no tener ficha: su borrador se filtra por sede.
    ...(alcanceContratos === 'TODAS_SEDES'
      ? (sedeId ? { sedeId } : {})
      : alcanceContratos === 'SEDES_ASIGNADAS'
        ? { AND: [{ sedeId: { in: usuario.sedeIds } }, ...(sedeId ? [{ sedeId }] : [])] }
        : { colaborador: personasDelInicio(usuario, 'contratos', sedeId) }),
  }
  const filtroFormacion: Prisma.CapacitacionWhereInput = {
    fecha: { gte: hoy, lte: en30 },
    ...(alcanceDe(usuario, 'capacitaciones', 'VER') === 'TODAS_SEDES' && !sedeId ? {} : { asistencias: { some: { colaborador: personasDelInicio(usuario, 'capacitaciones', sedeId) } } }),
  }
  const [vencidos, proximos, vencimientos, agendaVencimientos, solicitudes, nomina, contratos, ops, retiros, formacion] = await Promise.all([
    verVencimientos ? prisma.vencimiento.count({ where: filtroVencidos }) : 0,
    verVencimientos ? prisma.vencimiento.count({ where: filtroProximos }) : 0,
    verVencimientos ? prisma.vencimiento.findMany({ where: filtroVencidos, select: camposVencimiento, orderBy: [{ fechaVencimiento: 'asc' }, { id: 'asc' }], take: 4 }) : [],
    verVencimientos ? prisma.vencimiento.findMany({ where: filtroProximos, select: camposVencimiento, orderBy: [{ fechaVencimiento: 'asc' }, { id: 'asc' }], take: 4 }) : [],
    puedeAprobar ? prisma.solicitud.findMany({
      where: { estado: 'EN_APROBACION', pasos: { some: { estado: 'PENDIENTE' } }, colaborador: personasDelInicio(usuario, 'autoservicio', sedeId, 'APROBAR') },
      select: { id: true, tipo: true, creadoEn: true, colaborador: { select: { nombres: true, apellidos: true, jefeInmediatoId: true, ...selectJefeCuenta, sede: { select: { nombre: true } } } }, pasos: { orderBy: { orden: 'asc' }, select: { estado: true, usaJefeInmediato: true, rolAprobador: true } } },
      orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
    }) : [],
    verNomina ? prisma.periodoNomina.count({ where: filtroNomina }) : 0,
    verContratos ? prisma.contrato.count({ where: filtroContratos }) : 0,
    verContratos ? prisma.contratoOps.count({ where: filtroOps }) : 0,
    verRetiros ? prisma.terminacion.count({ where: { estado: { not: 'CERRADA' }, colaborador: personasDelInicio(usuario, 'terminaciones', sedeId) } }) : 0,
    verFormacion ? prisma.capacitacion.findMany({ where: filtroFormacion, select: { id: true, titulo: true, fecha: true }, orderBy: [{ fecha: 'asc' }, { id: 'asc' }], take: 3 }) : [],
  ])
  const aprobaciones = solicitudes.filter((s) => aprobacionDelInicio(usuario, s))
  const sede = sedeId ? await prisma.sede.findUnique({ where: { id: sedeId }, select: { nombre: true } }) : null
  return {
    hoy, sede: sede?.nombre ?? (sedeId ? 'Sede seleccionada' : 'Todas las sedes'),
    verVencimientos, puedeAprobar, verNomina, verContratos, verRetiros, verFormacion,
    vencidos, proximos, vencimientos, agendaVencimientos,
    porAprobar: aprobaciones.length, aprobaciones: aprobaciones.slice(0, 3),
    procesos: { nomina, contratos: contratos + ops, retiros }, formacion,
  }
}
