import 'server-only'
import { prisma } from '@/lib/db'
import { Prisma } from '@/generated/prisma/client'
import { saldoVacaciones } from '@/server/vacaciones'
import { saldoVisibleEnAutoservicio } from '@/lib/vacaciones-config'

/**
 * Resumen de lo propio para el Inicio: contrato vigente, trámites en curso,
 * lo que espera su firma, vacaciones y último pago. Solo lectura y solo de la
 * ficha del usuario.
 */
export async function resumenPersonal(colaboradorId: string) {
  const [colab, contrato, enCurso, ultimaSolicitud, ops, otrosis, horasExtra, descuentos, dotacion, actas, epp, pago] = await Promise.all([
    prisma.colaborador.findUnique({ where: { id: colaboradorId }, select: { nombres: true, vacacionesHistorialCompletoEn: true, cargo: { select: { nombre: true } } } }),
    prisma.contrato.findFirst({
      where: { colaboradorId, estado: 'ACTIVO' },
      select: { numero: true, tipo: true, fechaInicio: true, fechaFin: true, cargo: { select: { nombre: true } } },
      orderBy: { fechaInicio: 'desc' },
    }),
    prisma.solicitud.count({ where: { colaboradorId, estado: { in: ['PENDIENTE', 'EN_APROBACION', 'EN_NEGOCIACION', 'DEVUELTA'] } } }),
    prisma.solicitud.findFirst({ where: { colaboradorId }, select: { tipo: true, estado: true, creadoEn: true }, orderBy: { creadoEn: 'desc' } }),
    prisma.contratoOps.count({ where: { colaboradorId, firmaContratistaPath: null, contenidoPdf: { not: Prisma.DbNull }, estado: { in: ['BORRADOR', 'ACTIVO'] } } }),
    prisma.otrosiContrato.count({ where: { contrato: { colaboradorId }, requiereFirma: true, firmaEmpleadoPath: null } }),
    prisma.pagoHorasExtra.count({ where: { colaboradorId, estado: 'ENVIADA_A_FIRMA' } }),
    prisma.prestamo.count({
      where: {
        colaboradorId,
        OR: [
          { requiereFirma: true, acuerdoDocId: { not: null }, firmaEmpleadoFecha: null },
          { documentos: { some: { requiereFirma: true, firmaEmpleadoFecha: null } } },
        ],
      },
    }),
    prisma.entregaDotacion.count({ where: { colaboradorId, firmadoEn: null } }),
    prisma.asignacionActivo.count({ where: { colaboradorId, fechaDevolucion: null, firmaEntregaEn: null } }),
    prisma.entregaEpp.count({ where: { colaboradorId, firmadoEn: null } }),
    prisma.liquidacionNomina.findFirst({
      where: { colaboradorId },
      select: { neto: true, periodo: { select: { fechaInicio: true, fechaFin: true } } },
      orderBy: { periodo: { fechaFin: 'desc' } },
    }),
  ])
  const vacVisible = saldoVisibleEnAutoservicio(colab?.vacacionesHistorialCompletoEn)
  const vacaciones = vacVisible ? await saldoVacaciones(colaboradorId).catch(() => null) : null

  const porFirmar = [
    { cantidad: ops + otrosis, texto: 'contrato u otrosí', plural: 'contratos u otrosíes', href: '/autoservicio/contratos' },
    { cantidad: horasExtra, texto: 'orden de horas extra', plural: 'órdenes de horas extra', href: '/autoservicio/horas-extra' },
    { cantidad: descuentos, texto: 'acuerdo de descuento', plural: 'acuerdos de descuento', href: '/autoservicio/descuentos' },
    { cantidad: dotacion + actas + epp, texto: 'entrega de dotación o equipos', plural: 'entregas de dotación o equipos', href: '/autoservicio/dotacion' },
  ].filter((p) => p.cantidad > 0)

  return {
    nombre: colab?.nombres ?? '',
    cargo: contrato?.cargo?.nombre ?? colab?.cargo?.nombre ?? null,
    contrato,
    enCurso,
    ultimaSolicitud,
    porFirmar,
    totalPorFirmar: porFirmar.reduce((a, p) => a + p.cantidad, 0),
    vacaciones: vacaciones ? vacaciones.saldoEntero : null,
    pago: pago ? { neto: Number(pago.neto), fechaFin: pago.periodo.fechaFin } : null,
  }
}
