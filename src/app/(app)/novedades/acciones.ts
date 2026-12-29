'use server'

import { revalidatePath } from 'next/cache'
import { esOps } from '@/lib/tramites-vinculo'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { dbAuditado, auditar } from '@/lib/auditoria'
import { accion, ErrorNegocio } from '@/server/accion'
import { horasEntreHoras } from '@/lib/horas-extra-solicitud'
import { alcanceDe } from '@/server/sesion'
import { exigirColaboradorEnAlcance } from '@/server/consultas/colaboradores'
import {
  incapacidadSchema, licenciaSchema, permisoSchema, vacacionesSchema, bonificacionSchema,
} from '@/lib/validaciones/novedades'
import { parseFechaISO, formatFechaISO, hoyBogota } from '@/lib/fechas'
import { esDiaHabil } from '@/lib/dias-habiles'
import { cargarFestivos } from '@/server/vencimientos/festivos'
import { DIAS_PREAVISO_EMPRESA, fechaMinimaPreaviso } from '@/server/vacaciones-reglas'
import { liquidarVacaciones, desgloseHtml } from '@/server/vacaciones-liquidacion'
import { avisar, usuarioDeColaborador } from '@/server/notificaciones/avisar'
import { fechaBreve, rangoBreve, dias as diasTexto } from '@/lib/notificaciones/texto'
import { saldoVacaciones } from '@/server/vacaciones'
import { comprobanteExigido, avisarComprobanteRequerido, avisarComprobanteRevisado } from '@/server/comprobante-permiso'
import { validarFechasIncapacidad, exigirNoLiquidadaEnNominaCerrada, guardarSoporteIncapacidad } from '@/server/incapacidades'
import { eliminarDocumento } from '@/server/documentos'
import { cifrarCampo } from '@/server/cifrado'

const v = (s: string | undefined | null) => (s && s !== '' ? s : null)

function diasCalendario(ini: string, fin: string): number {
  const a = parseFechaISO(ini)!, b = parseFechaISO(fin)!
  return Math.floor((b.getTime() - a.getTime()) / 86_400_000) + 1
}

/** Cuenta días hábiles en [ini, fin] inclusive. */
export async function diasHabilesRango(ini: string, fin: string): Promise<number> {
  const a = parseFechaISO(ini)!, b = parseFechaISO(fin)!
  const empresa = await prisma.configuracionEmpresa.findFirst()
  const festivos = await cargarFestivos(a.getUTCFullYear() - 1, b.getUTCFullYear() + 1)
  let n = 0
  const d = new Date(a)
  while (d <= b) {
    if (esDiaHabil(d, festivos, empresa?.sabadoHabil ?? true)) n++
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return n
}

/** Soporte que adjunta Talento Humano al registrar o editar (PDF o imagen, como data URI). */
const soporteSchema = z.object({ dataUri: z.string().startsWith('data:'), nombre: z.string().max(200) }).optional()

export const registrarIncapacidad = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: incapacidadSchema.extend({ soporte: soporteSchema }) },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await exigirVinculoLaboral(d.colaboradorId, 'incapacidad')
    const inicio = parseFechaISO(d.fechaInicio)!, fin = parseFechaISO(d.fechaFin)!
    await validarFechasIncapacidad({ colaboradorId: d.colaboradorId, inicio, fin })
    const inc = await dbAuditado.incapacidad.create({
      data: {
        colaboradorId: d.colaboradorId, tipo: d.tipo, fechaInicio: inicio, fechaFin: fin,
        dias: diasCalendario(d.fechaInicio, d.fechaFin),
        diagnosticoCie10: cifrarCampo(v(d.diagnosticoCie10)), entidad: v(d.entidad),
        esProrroga: d.esProrroga, observaciones: v(d.observaciones),
      },
    })
    if (d.soporte) {
      await guardarSoporteIncapacidad({ incapacidadId: inc.id, colaboradorId: d.colaboradorId, dataUri: d.soporte.dataUri, nombreArchivo: d.soporte.nombre, usuarioId: usuario.id })
    }
    // El colaborador se entera de que quedó registrada (y de sus fechas).
    const uid = await usuarioDeColaborador(d.colaboradorId)
    if (uid) {
      await avisar(uid, {
        evento: 'incapacidad_reportada',
        titulo: 'Talento Humano registró tu incapacidad',
        mensaje: `${fechaBreve(inicio)} a ${fechaBreve(fin)} · ${diasTexto(inc.dias)}`,
        enlace: '/autoservicio',
      }).catch(() => {})
    }
    revalidatePath('/novedades')
  },
)

/**
 * Corregir una incapacidad (fechas, tipo, datos) o adjuntarle el soporte. No se
 * cambia la persona, y no se toca si ya se pagó en una nómina cerrada.
 */
export const editarIncapacidad = accion(
  { modulo: 'novedades', accion: 'EDITAR', schema: incapacidadSchema.omit({ colaboradorId: true }).extend({ id: z.uuid(), soporte: soporteSchema }) },
  async (d, usuario) => {
    const actual = await prisma.incapacidad.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, actual.colaboradorId, 'novedades', 'EDITAR')
    const inicio = parseFechaISO(d.fechaInicio)!, fin = parseFechaISO(d.fechaFin)!
    const cambiaLoPagado = actual.tipo !== d.tipo || actual.fechaInicio.getTime() !== inicio.getTime() || actual.fechaFin.getTime() !== fin.getTime()
    if (cambiaLoPagado) {
      await exigirNoLiquidadaEnNominaCerrada(actual)
      await validarFechasIncapacidad({ colaboradorId: actual.colaboradorId, inicio, fin, excluirId: actual.id })
    }
    await dbAuditado.incapacidad.update({
      where: { id: d.id },
      data: {
        tipo: d.tipo, fechaInicio: inicio, fechaFin: fin, dias: diasCalendario(d.fechaInicio, d.fechaFin),
        diagnosticoCie10: cifrarCampo(v(d.diagnosticoCie10)), entidad: v(d.entidad), esProrroga: d.esProrroga, observaciones: v(d.observaciones),
      },
    })
    if (d.soporte) {
      await guardarSoporteIncapacidad({ incapacidadId: actual.id, colaboradorId: actual.colaboradorId, dataUri: d.soporte.dataUri, nombreArchivo: d.soporte.nombre, usuarioId: usuario.id })
    }
    revalidatePath('/novedades')
  },
)

/**
 * Borrar una incapacidad mal registrada, con el motivo (queda en auditoría). Si
 * venía de autoservicio, la solicitud queda anulada con ese motivo y el
 * colaborador lo ve en su actividad.
 */
export const eliminarIncapacidad = accion(
  { modulo: 'novedades', accion: 'ELIMINAR', schema: z.object({ id: z.uuid(), motivo: z.string().trim().min(5, 'Explica por qué se borra.').max(300) }) },
  async (d, usuario) => {
    const inc = await prisma.incapacidad.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, inc.colaboradorId, 'novedades', 'ELIMINAR')
    await exigirNoLiquidadaEnNominaCerrada(inc)
    const soportes = await prisma.documento.findMany({ where: { entidadTipo: 'Incapacidad', entidadId: inc.id }, select: { id: true } })
    await dbAuditado.incapacidad.delete({ where: { id: inc.id } })
    for (const doc of soportes) await eliminarDocumento(doc.id).catch(() => {})
    if (inc.solicitudId) {
      await dbAuditado.solicitud.update({ where: { id: inc.solicitudId }, data: { estado: 'CANCELADA', resultado: `Anulada por Talento Humano: ${d.motivo}` } })
    }
    revalidatePath('/novedades')
  },
)

const anulacionSchema = z.object({ id: z.uuid(), motivo: z.string().trim().min(5, 'Explica por qué se anula.').max(300) })

/**
 * Lo común de anular una novedad que vino de autoservicio: la solicitud queda
 * anulada con el motivo (el colaborador lo ve en su actividad) y se le avisa,
 * porque contaba con ese día libre.
 */
async function avisarAnulacion(opts: { colaboradorId: string; solicitudId: string | null; motivo: string; que: string }) {
  if (opts.solicitudId) {
    await dbAuditado.solicitud.update({
      where: { id: opts.solicitudId },
      data: { estado: 'CANCELADA', resultado: `Anulada por Talento Humano: ${opts.motivo}` },
    })
  }
  const uid = await usuarioDeColaborador(opts.colaboradorId)
  if (uid) {
    await avisar(uid, {
      evento: 'solicitud_resuelta',
      titulo: `Talento Humano anuló tu ${opts.que}`,
      mensaje: `Motivo: ${opts.motivo}`,
      enlace: '/autoservicio',
    }).catch(() => {})
  }
  revalidatePath('/novedades')
  revalidatePath('/autoservicio')
}

/**
 * Anular un permiso ya registrado (aprobado por error, o que la persona al final
 * no tomó), con el motivo: queda en auditoría. No se puede si una nómina
 * cerrada ya lo tuvo en cuenta (un no remunerado ya se descontó).
 */
export const anularPermiso = accion(
  { modulo: 'novedades', accion: 'ELIMINAR', schema: anulacionSchema },
  async (d, usuario) => {
    const p = await prisma.permiso.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, p.colaboradorId, 'novedades', 'ELIMINAR')
    await exigirNoLiquidadaEnNominaCerrada({ colaboradorId: p.colaboradorId, fechaInicio: p.fecha, fechaFin: p.fecha }, 'Este permiso')
    const comprobantes = await prisma.documento.findMany({ where: { entidadTipo: 'Permiso', entidadId: p.id }, select: { id: true } })
    await dbAuditado.permiso.delete({ where: { id: p.id } })
    for (const doc of comprobantes) await eliminarDocumento(doc.id).catch(() => {})
    await avisarAnulacion({ colaboradorId: p.colaboradorId, solicitudId: p.solicitudId, motivo: d.motivo, que: `permiso del ${fechaBreve(p.fecha)}` })
  },
)

/** Anular una licencia ya registrada, con el mismo criterio que un permiso. */
export const anularLicencia = accion(
  { modulo: 'novedades', accion: 'ELIMINAR', schema: anulacionSchema },
  async (d, usuario) => {
    const l = await prisma.licencia.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, l.colaboradorId, 'novedades', 'ELIMINAR')
    await exigirNoLiquidadaEnNominaCerrada(l, 'Esta licencia')
    await dbAuditado.licencia.delete({ where: { id: l.id } })
    await avisarAnulacion({ colaboradorId: l.colaboradorId, solicitudId: l.solicitudId, motivo: d.motivo, que: `licencia (${rangoBreve(l.fechaInicio, l.fechaFin)})` })
  },
)

export const registrarLicencia = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: licenciaSchema },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await dbAuditado.licencia.create({
      data: {
        colaboradorId: d.colaboradorId, tipo: d.tipo,
        fechaInicio: parseFechaISO(d.fechaInicio)!, fechaFin: parseFechaISO(d.fechaFin)!,
        dias: diasCalendario(d.fechaInicio, d.fechaFin),
        remunerada: d.remunerada, observaciones: v(d.observaciones),
      },
    })
    revalidatePath('/novedades')
  },
)

/**
 * Impide registrarle a un contratista OPS una novedad que solo existe en la
 * relación laboral. Además de ser inaplicable, dejar el registro sería prueba
 * escrita de subordinación en un eventual proceso por contrato realidad.
 */
async function exigirVinculoLaboral(colaboradorId: string, novedad: 'vacaciones' | 'permiso' | 'incapacidad'): Promise<void> {
  const c = await prisma.colaborador.findUnique({ where: { id: colaboradorId }, select: { tipoVinculo: true } })
  if (esOps(c?.tipoVinculo)) {
    const que = { vacaciones: 'vacaciones', permiso: 'permisos', incapacidad: 'incapacidades' }[novedad]
    throw new ErrorNegocio(
      `No se pueden registrar ${que} a un contratista de prestación de servicios: no hay relación laboral${novedad === 'incapacidad' ? ' (la tramita él con su EPS o ARL)' : ''}.`,
    )
  }
}

export const registrarPermiso = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: permisoSchema },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await exigirVinculoLaboral(d.colaboradorId, 'permiso')
    const fecha = parseFechaISO(d.fecha)!
    // Comprobante de asistencia: se pide salvo que quien registra lo desmarque.
    const comprobante = d.exigirComprobante === false ? null : await comprobanteExigido(fecha)
    await dbAuditado.permiso.create({
      data: {
        colaboradorId: d.colaboradorId, fecha,
        horas: d.diaCompleto ? null : d.horas ?? null, diaCompleto: d.diaCompleto,
        motivo: d.motivo, remunerado: d.remunerado,
        ...(comprobante ?? {}),
      },
    })
    if (comprobante) await avisarComprobanteRequerido(d.colaboradorId, fecha, comprobante.comprobanteVence)
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
  },
)

/**
 * Corregir un permiso ya registrado (fecha, modalidad, horas, motivo, si es
 * remunerado). No se toca si una nómina cerrada ya lo tuvo en cuenta, ni se
 * mueve a una fecha que una nómina cerrada ya liquidó.
 */
export const editarPermiso = accion(
  {
    modulo: 'novedades',
    accion: 'EDITAR',
    schema: permisoSchema.omit({ colaboradorId: true, exigirComprobante: true }).extend({
      id: z.uuid(),
      horaInicio: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
      horaFin: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
    }),
  },
  async (d, usuario) => {
    const p = await prisma.permiso.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, p.colaboradorId, 'novedades', 'EDITAR')
    const fecha = parseFechaISO(d.fecha)!
    await exigirNoLiquidadaEnNominaCerrada({ colaboradorId: p.colaboradorId, fechaInicio: p.fecha, fechaFin: p.fecha }, 'Este permiso')
    if (fecha.getTime() !== p.fecha.getTime()) {
      await exigirNoLiquidadaEnNominaCerrada({ colaboradorId: p.colaboradorId, fechaInicio: fecha, fechaFin: fecha }, 'La nueva fecha del permiso')
    }
    const porHoras = !d.diaCompleto && !!d.horaInicio && !!d.horaFin
    const horas = d.diaCompleto ? null : porHoras ? horasEntreHoras(d.horaInicio!, d.horaFin!) : d.horas ?? null
    if (!d.diaCompleto && (!horas || horas <= 0)) throw new ErrorNegocio('Indica las horas del permiso (o el rango de hora inicio y fin).')
    await dbAuditado.permiso.update({
      where: { id: p.id },
      data: {
        fecha, diaCompleto: d.diaCompleto, horas,
        horaInicio: porHoras ? d.horaInicio : null, horaFin: porHoras ? d.horaFin : null,
        motivo: d.motivo, remunerado: d.remunerado,
      },
    })
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
    return { ok: true }
  },
)

/**
 * Talento Humano revisa el comprobante de asistencia que subió el colaborador:
 * lo acepta (VERIFICADO) o lo devuelve con motivo (vuelve a PENDIENTE con la
 * misma fecha límite; si ya venció, el cron sigue avisando).
 */
export const verificarComprobantePermiso = accion(
  {
    modulo: 'novedades', accion: 'EDITAR',
    schema: z.object({ permisoId: z.uuid(), valido: z.boolean(), nota: z.string().trim().max(300).optional() }),
  },
  async (d, usuario) => {
    const p = await prisma.permiso.findUniqueOrThrow({ where: { id: d.permisoId } })
    await exigirColaboradorEnAlcance(usuario, p.colaboradorId, 'novedades', 'EDITAR')
    if (p.comprobanteEstado !== 'ENTREGADO') throw new ErrorNegocio('Este permiso no tiene un comprobante por verificar.')
    const nota = v(d.nota)
    if (!d.valido && !nota) throw new ErrorNegocio('Explica por qué el comprobante no sirve, para que el colaborador sepa qué subir.')
    if (d.valido) {
      await dbAuditado.permiso.update({
        where: { id: p.id },
        data: { comprobanteEstado: 'VERIFICADO', comprobanteVerificadoEn: new Date(), comprobanteVerificadoPorId: usuario.id, comprobanteNota: nota },
      })
    } else {
      await dbAuditado.permiso.update({
        where: { id: p.id },
        data: { comprobanteEstado: 'PENDIENTE', comprobanteEntregadoEn: null, comprobanteNota: nota },
      })
    }
    await avisarComprobanteRevisado(p.colaboradorId, p.fecha, d.valido, nota)
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
    return { ok: true }
  },
)

/**
 * Pedir el comprobante a un permiso que no lo exigía, o dejar de exigirlo (por
 * ejemplo, porque el colaborador lo mostró en persona). Al dejar de exigirlo se
 * apaga también la alerta de plazo vencido.
 */
export const cambiarExigenciaComprobante = accion(
  { modulo: 'novedades', accion: 'EDITAR', schema: z.object({ permisoId: z.uuid(), exigir: z.boolean() }) },
  async (d, usuario) => {
    const p = await prisma.permiso.findUniqueOrThrow({ where: { id: d.permisoId } })
    await exigirColaboradorEnAlcance(usuario, p.colaboradorId, 'novedades', 'EDITAR')
    if (d.exigir) {
      if (p.comprobanteEstado !== 'NO_REQUERIDO') throw new ErrorNegocio('Este permiso ya exige comprobante.')
      const comprobante = await comprobanteExigido(p.fecha)
      await dbAuditado.permiso.update({ where: { id: p.id }, data: { ...comprobante, comprobanteNota: null } })
      await avisarComprobanteRequerido(p.colaboradorId, p.fecha, comprobante.comprobanteVence)
    } else {
      if (p.comprobanteEstado === 'NO_REQUERIDO') throw new ErrorNegocio('Este permiso no exige comprobante.')
      if (p.comprobanteEstado === 'VERIFICADO') throw new ErrorNegocio('El comprobante ya fue verificado; no hay nada que dejar de exigir.')
      await dbAuditado.permiso.update({
        where: { id: p.id },
        data: { comprobanteEstado: 'NO_REQUERIDO', comprobanteVence: null, comprobanteEntregadoEn: null, comprobanteNota: null },
      })
    }
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
    return { ok: true }
  },
)

export const registrarVacaciones = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: vacacionesSchema },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await exigirVinculoLaboral(d.colaboradorId, 'vacaciones')
    // Cuando la empresa fija la época de vacaciones debe notificar al trabajador con
    // al menos 15 días de anticipación (RIT art. 34, en concordancia con el art. 187 CST).
    const inicio = parseFechaISO(d.fechaInicio)!
    const minimo = await fechaMinimaPreaviso()
    if (inicio < minimo) {
      throw new ErrorNegocio(
        `La fecha de inicio debe ser al menos ${DIAS_PREAVISO_EMPRESA} días hábiles después de hoy: la empresa debe notificar las vacaciones con esa anticipación (RIT art. 34).`,
      )
    }
    const dias = await diasHabilesRango(d.fechaInicio, d.fechaFin)
    await dbAuditado.vacaciones.create({
      data: {
        colaboradorId: d.colaboradorId,
        fechaInicio: parseFechaISO(d.fechaInicio)!, fechaFin: parseFechaISO(d.fechaFin)!,
        diasHabiles: dias, estado: 'APROBADA', observaciones: v(d.observaciones),
      },
    })
    // Notificación oficial por escrito al trabajador (RIT art. 34) con el
    // desglose del pago (RIT art. 42), enviada al programarlas la empresa.
    const usuarioId = await usuarioDeColaborador(d.colaboradorId)
    if (usuarioId) {
      const liq = await liquidarVacaciones(d.colaboradorId, dias)
      await avisar(usuarioId, {
        titulo: `La empresa programó tus vacaciones: ${rangoBreve(d.fechaInicio, d.fechaFin)}`,
        mensaje: liq
          ? desgloseHtml(liq, d.fechaInicio, d.fechaFin).replace('fueron aprobadas', 'fueron programadas por la empresa con el preaviso legal de 15 días (RIT art. 34)')
          : `${diasTexto(dias, true)} · Preaviso legal de 15 días (RIT art. 34).`,
        enlace: '/autoservicio', llamadoAccion: 'Ver mis vacaciones', evento: 'vacaciones_programadas',
      })
    }
    revalidatePath('/novedades')
    return { dias }
  },
)

/**
 * Unas vacaciones que una nómina cerrada ya tuvo en cuenta (las pagó por
 * adelantado, o cubrió sus días) no se cambian ni se anulan: es un ajuste.
 */
async function exigirVacacionesSinNominaCerrada(vac: { id: string; colaboradorId: string; fechaInicio: Date; fechaFin: Date; pagoAnticipadoPeriodoId: string | null }): Promise<void> {
  if (vac.pagoAnticipadoPeriodoId) {
    const periodo = await prisma.periodoNomina.findUnique({ where: { id: vac.pagoAnticipadoPeriodoId }, select: { nombre: true, estado: true } })
    if (periodo && (periodo.estado === 'CERRADA' || periodo.estado === 'PAGADA')) {
      throw new ErrorNegocio(`Estas vacaciones ya se pagaron por adelantado en la nómina cerrada "${periodo.nombre}": no se pueden cambiar ni anular.`)
    }
  }
  await exigirNoLiquidadaEnNominaCerrada(vac, 'Estas vacaciones')
}

/**
 * Corregir las fechas u observaciones de unas vacaciones solicitadas o
 * aprobadas (los días hábiles se recalculan). Las que ya se están disfrutando
 * se corrigen con "Interrumpir"; las disfrutadas o canceladas no se mueven.
 */
export const editarVacaciones = accion(
  { modulo: 'novedades', accion: 'EDITAR', schema: vacacionesSchema.omit({ colaboradorId: true }).extend({ id: z.uuid() }) },
  async (d, usuario) => {
    const vac = await prisma.vacaciones.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, vac.colaboradorId, 'novedades', 'EDITAR')
    if (vac.estado !== 'SOLICITADA' && vac.estado !== 'APROBADA') {
      throw new ErrorNegocio('Solo se corrigen vacaciones solicitadas o aprobadas que aún no empezaron. Las que están en disfrute se interrumpen; las disfrutadas no se cambian.')
    }
    const inicio = parseFechaISO(d.fechaInicio)!, fin = parseFechaISO(d.fechaFin)!
    if (fin < inicio) throw new ErrorNegocio('La fecha de fin no puede ser anterior a la de inicio.')
    const cambianFechas = inicio.getTime() !== vac.fechaInicio.getTime() || fin.getTime() !== vac.fechaFin.getTime()
    if (cambianFechas) {
      await exigirVacacionesSinNominaCerrada(vac)
      await exigirNoLiquidadaEnNominaCerrada({ colaboradorId: vac.colaboradorId, fechaInicio: inicio, fechaFin: fin }, 'El nuevo rango de vacaciones')
      const cruce = await prisma.vacaciones.findFirst({
        where: {
          id: { not: vac.id }, colaboradorId: vac.colaboradorId,
          estado: { in: ['SOLICITADA', 'APROBADA', 'EN_DISFRUTE', 'DISFRUTADA'] },
          fechaInicio: { lte: fin }, fechaFin: { gte: inicio },
        },
      })
      if (cruce) throw new ErrorNegocio('Ya hay otras vacaciones registradas que se cruzan con esas fechas.')
    }
    const dias = cambianFechas ? await diasHabilesRango(d.fechaInicio, d.fechaFin) : Number(vac.diasHabiles)
    if (dias === 0) throw new ErrorNegocio('El rango elegido no contiene días hábiles.')
    await dbAuditado.vacaciones.update({
      where: { id: vac.id },
      data: { fechaInicio: inicio, fechaFin: fin, diasHabiles: dias, observaciones: v(d.observaciones) },
    })
    if (cambianFechas) {
      const uid = await usuarioDeColaborador(vac.colaboradorId)
      if (uid) {
        await avisar(uid, {
          evento: 'vacaciones_programadas',
          titulo: `Talento Humano corrigió las fechas de tus vacaciones: ${rangoBreve(d.fechaInicio, d.fechaFin)}`,
          mensaje: `${diasTexto(dias, true)}. Antes: ${rangoBreve(vac.fechaInicio, vac.fechaFin)}.`,
          enlace: '/autoservicio', llamadoAccion: 'Ver mis vacaciones',
        }).catch(() => {})
      }
    }
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
    return { dias }
  },
)

/**
 * Anular unas vacaciones registradas por error (solicitadas o aprobadas), con
 * el motivo: el registro se borra, los días vuelven al saldo, la solicitud de
 * origen queda anulada y al colaborador se le avisa.
 */
export const anularVacaciones = accion(
  { modulo: 'novedades', accion: 'ELIMINAR', schema: anulacionSchema },
  async (d, usuario) => {
    const vac = await prisma.vacaciones.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, vac.colaboradorId, 'novedades', 'ELIMINAR')
    if (vac.estado !== 'SOLICITADA' && vac.estado !== 'APROBADA') {
      throw new ErrorNegocio('Solo se anulan vacaciones solicitadas o aprobadas que aún no empezaron. Las que están en disfrute se interrumpen (RIT art. 36).')
    }
    await exigirVacacionesSinNominaCerrada(vac)
    await dbAuditado.vacaciones.delete({ where: { id: vac.id } })
    await auditar('ELIMINAR', 'Vacaciones', { registroId: vac.id, descripcion: `Anulado: ${d.motivo}` })
    await avisarAnulacion({ colaboradorId: vac.colaboradorId, solicitudId: vac.solicitudId, motivo: d.motivo, que: `vacaciones (${rangoBreve(vac.fechaInicio, vac.fechaFin)})` })
    revalidatePath(`/colaboradores/${vac.colaboradorId}`)
    return { ok: true }
  },
)

/**
 * Vacaciones que ya se disfrutaron y no quedaron en el sistema: las de antes de
 * la plataforma, o las que se tomaron sin registrarlas. Talento Humano las anota
 * desde la ficha para que descuenten del saldo. No hay preaviso ni aviso al
 * trabajador porque ya pasaron; las futuras van por `registrarVacaciones`.
 */
export const registrarVacacionesDisfrutadas = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: vacacionesSchema },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await exigirVinculoLaboral(d.colaboradorId, 'vacaciones')
    const inicio = parseFechaISO(d.fechaInicio)!
    const fin = parseFechaISO(d.fechaFin)!
    if (fin < inicio) throw new ErrorNegocio('La fecha de fin no puede ser anterior a la de inicio.')
    if (fin > hoyBogota()) {
      throw new ErrorNegocio('Aquí solo se registran vacaciones que ya pasaron. Para programar unas futuras usa Novedades → Vacaciones.')
    }
    // No se duplica lo que ya está registrado (pedido, programado o disfrutado).
    const cruce = await prisma.vacaciones.findFirst({
      where: {
        colaboradorId: d.colaboradorId,
        estado: { in: ['SOLICITADA', 'APROBADA', 'EN_DISFRUTE', 'DISFRUTADA'] },
        fechaInicio: { lte: fin }, fechaFin: { gte: inicio },
      },
    })
    if (cruce) throw new ErrorNegocio('Ya hay vacaciones registradas que se cruzan con esas fechas.')
    const dias = await diasHabilesRango(d.fechaInicio, d.fechaFin)
    if (dias === 0) throw new ErrorNegocio('El rango elegido no contiene días hábiles.')

    await dbAuditado.vacaciones.create({
      data: {
        colaboradorId: d.colaboradorId,
        fechaInicio: inicio, fechaFin: fin,
        diasHabiles: dias, estado: 'DISFRUTADA',
        observaciones: v(d.observaciones) ?? 'Registradas por Talento Humano como ya disfrutadas',
      },
    })
    revalidatePath(`/colaboradores/${d.colaboradorId}`)
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
    return { dias }
  },
)

/**
 * Talento Humano confirma que ya cargó el historial de vacaciones de la persona
 * (las que tomó antes de la plataforma). Desde ese momento su saldo es confiable
 * y se le muestra en Autoservicio; antes se ve "—". Se puede deshacer si se
 * marcó por error o aparece un disfrute sin registrar.
 */
export const marcarHistorialVacaciones = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: z.object({ colaboradorId: z.uuid(), completo: z.boolean() }) },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await exigirVinculoLaboral(d.colaboradorId, 'vacaciones')
    await dbAuditado.colaborador.update({
      where: { id: d.colaboradorId },
      data: d.completo
        ? { vacacionesHistorialCompletoEn: new Date(), vacacionesHistorialCompletoPorId: usuario.id }
        : { vacacionesHistorialCompletoEn: null, vacacionesHistorialCompletoPorId: null },
    })
    revalidatePath(`/colaboradores/${d.colaboradorId}`)
    revalidatePath('/autoservicio')
    return { completo: d.completo }
  },
)

/**
 * Vacaciones colectivas (Flujo 2B) — RIT art. 34: "La empresa establecerá la época
 * de vacaciones, ya sea de manera individual o colectiva… notificará al trabajador
 * la fecha de inicio con al menos quince (15) días de anticipación".
 * RRHH selecciona toda la empresa, una sede o un área; el sistema calcula por
 * persona si salen con días causados o anticipados (RIT art. 33), crea los
 * registros en lote (RIT art. 35) y dispara la notificación masiva con el
 * desglose del pago (RIT art. 42).
 */
export const registrarVacacionesColectivas = accion(
  {
    modulo: 'novedades',
    accion: 'CREAR',
    schema: z.object({
      alcance: z.enum(['EMPRESA', 'SEDE', 'AREA']),
      sedeId: z.uuid().optional(),
      areaId: z.uuid().optional(),
      fechaInicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      fechaFin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      observaciones: z.string().max(500).optional(),
    }),
  },
  async (d, usuario) => {
    if (d.alcance === 'SEDE' && !d.sedeId) throw new ErrorNegocio('Selecciona la sede.')
    const alcanceUsuario = alcanceDe(usuario, 'novedades', 'CREAR')
    if (alcanceUsuario !== 'TODAS_SEDES') {
      if (alcanceUsuario !== 'SEDES_ASIGNADAS' || d.alcance !== 'SEDE' || !d.sedeId || !usuario.sedeIds.includes(d.sedeId)) {
        throw new ErrorNegocio('Las vacaciones colectivas de toda la empresa o de un área solo las registra Talento Humano; con sedes asignadas, solo para una de tus sedes.')
      }
    }
    if (d.alcance === 'AREA' && !d.areaId) throw new ErrorNegocio('Selecciona el área.')
    const inicio = parseFechaISO(d.fechaInicio)!
    const fin = parseFechaISO(d.fechaFin)!
    if (fin < inicio) throw new ErrorNegocio('La fecha de fin no puede ser anterior a la de inicio.')

    // Preaviso legal (RIT art. 34), contado en días hábiles.
    const minimo = await fechaMinimaPreaviso()
    if (inicio < minimo) {
      throw new ErrorNegocio(
        `Las vacaciones colectivas deben notificarse con al menos ${DIAS_PREAVISO_EMPRESA} días hábiles de anticipación (RIT art. 34).`,
      )
    }

    const dias = await diasHabilesRango(d.fechaInicio, d.fechaFin)
    if (dias === 0) throw new ErrorNegocio('El rango elegido no contiene días hábiles.')

    const colaboradores = await prisma.colaborador.findMany({
      where: {
        estado: 'ACTIVO',
        // Los contratistas OPS no entran en la vacación colectiva: no tienen
        // vacaciones que disfrutar y programárselas sería tratarlos como empleados.
        tipoVinculo: { not: 'OPS' },
        ...(d.alcance === 'SEDE' ? { sedeId: d.sedeId } : {}),
        ...(d.alcance === 'AREA' ? { areaId: d.areaId } : {}),
      },
      select: { id: true, usuarioId: true },
    })
    if (colaboradores.length === 0) throw new ErrorNegocio('No hay colaboradores activos con vínculo laboral en el alcance elegido.')

    let creados = 0, anticipados = 0, omitidos = 0
    for (const c of colaboradores) {
      // Quien ya tiene vacaciones que se cruzan con el rango no se duplica.
      const cruce = await prisma.vacaciones.findFirst({
        where: {
          colaboradorId: c.id,
          estado: { in: ['SOLICITADA', 'APROBADA', 'EN_DISFRUTE'] },
          fechaInicio: { lte: fin }, fechaFin: { gte: inicio },
        },
      })
      if (cruce) { omitidos++; continue }

      // Causadas vs. anticipadas por persona (RIT art. 33).
      const { saldoEntero } = await saldoVacaciones(c.id)
      const esAnticipada = dias > saldoEntero
      if (esAnticipada) anticipados++

      await dbAuditado.vacaciones.create({
        data: {
          colaboradorId: c.id,
          fechaInicio: inicio, fechaFin: fin, diasHabiles: dias, estado: 'APROBADA',
          observaciones: [
            `Vacaciones colectivas fijadas por la empresa (RIT art. 34).`,
            // Con saldo negativo (ya debía días) los anticipados son los de esta salida, no más.
            esAnticipada ? `Salida anticipada: ${dias - Math.max(saldoEntero, 0)} día(s) aún sin causar (RIT art. 33).` : null,
            v(d.observaciones),
          ].filter(Boolean).join(' '),
        },
      })
      creados++

      // Notificación oficial por escrito con el desglose del pago (RIT arts. 34 y 42).
      if (c.usuarioId) {
        const liq = await liquidarVacaciones(c.id, dias)
        await avisar(c.usuarioId, {
          titulo: `Vacaciones colectivas: ${rangoBreve(d.fechaInicio, d.fechaFin)}`,
          mensaje: liq
            ? desgloseHtml(liq, d.fechaInicio, d.fechaFin).replace('fueron aprobadas', 'fueron fijadas como vacaciones colectivas por la empresa, con el preaviso legal de 15 días (RIT art. 34)')
            : `${diasTexto(dias, true)} · Preaviso legal de 15 días (RIT art. 34).`,
          enlace: '/autoservicio', llamadoAccion: 'Ver mis vacaciones', evento: 'vacaciones_colectivas',
        })
      }
    }

    revalidatePath('/novedades')
    return { creados, anticipados, omitidos, dias }
  },
)

/**
 * Interrupción de vacaciones en curso — RIT art. 36: "Si durante el período de
 * vacaciones se presenta una interrupción justificada (por accidente, calamidad o
 * fuerza mayor), el trabajador conservará el derecho a reanudar los días restantes.
 * Este hecho deberá quedar debidamente registrado."
 * El registro original se recorta a los días efectivamente disfrutados; los días
 * restantes vuelven al saldo del colaborador (RIT arts. 33 y 35) para reanudarlos.
 */
export const interrumpirVacaciones = accion(
  {
    modulo: 'novedades',
    accion: 'EDITAR',
    schema: z.object({
      vacacionesId: z.uuid(),
      fechaInterrupcion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      motivo: z.string().min(5).max(500),
    }),
  },
  async (d, usuario) => {
    const vac = await prisma.vacaciones.findUniqueOrThrow({
      where: { id: d.vacacionesId },
      include: { colaborador: { select: { usuarioId: true } } },
    })
    await exigirColaboradorEnAlcance(usuario, vac.colaboradorId, 'novedades', 'EDITAR')
    if (vac.estado !== 'EN_DISFRUTE' && vac.estado !== 'APROBADA') {
      throw new ErrorNegocio('Solo se pueden interrumpir vacaciones aprobadas o en disfrute.')
    }
    const corte = parseFechaISO(d.fechaInterrupcion)!
    if (corte < vac.fechaInicio || corte > vac.fechaFin) {
      throw new ErrorNegocio('La fecha de interrupción debe estar dentro del período de vacaciones.')
    }

    // Días efectivamente disfrutados: desde el inicio hasta el día ANTERIOR a la interrupción.
    const diaAntes = new Date(corte)
    diaAntes.setUTCDate(diaAntes.getUTCDate() - 1)
    const disfrutados = diaAntes < vac.fechaInicio
      ? 0
      : await diasHabilesRango(formatFechaISO(vac.fechaInicio)!, formatFechaISO(diaAntes)!)
    const restantes = Math.round((Number(vac.diasHabiles) - disfrutados) * 100) / 100

    const constancia = `Interrumpidas el ${d.fechaInterrupcion} (RIT art. 36): ${d.motivo}. Días disfrutados: ${disfrutados}; conserva ${restantes} día(s) hábiles para reanudar.`
    await dbAuditado.vacaciones.update({
      where: { id: vac.id },
      data: disfrutados === 0
        // No alcanzó a disfrutar nada: el registro se cancela y todo el derecho vuelve al saldo.
        ? { estado: 'CANCELADA', diasHabiles: 0, observaciones: [vac.observaciones, constancia].filter(Boolean).join(' ') }
        : {
            estado: 'DISFRUTADA', fechaFin: diaAntes, diasHabiles: disfrutados,
            observaciones: [vac.observaciones, constancia].filter(Boolean).join(' '),
          },
    })

    if (vac.colaborador.usuarioId) {
      await avisar(vac.colaborador.usuarioId, {
        titulo: 'Tus vacaciones fueron interrumpidas',
        mensaje: `${fechaBreve(d.fechaInterrupcion)} · ${d.motivo} · Conservas ${diasTexto(restantes, true)} para reanudar (RIT art. 36).`,
        enlace: '/autoservicio', llamadoAccion: 'Ver mis vacaciones', evento: 'vacaciones_interrumpidas',
      })
    }
    revalidatePath('/novedades')
    return { disfrutados, restantes }
  },
)

/**
 * Reanudación de vacaciones interrumpidas — RIT art. 36. No aplica el preaviso de
 * 15 días del art. 34 porque no es una nueva imposición de la empresa, sino la
 * continuación de un descanso ya concedido e interrumpido por causa justificada.
 */
export const reanudarVacaciones = accion(
  {
    modulo: 'novedades',
    accion: 'CREAR',
    schema: z.object({
      vacacionesId: z.uuid(), // registro interrumpido de origen
      fechaInicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      fechaFin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
  },
  async (d, usuario) => {
    const origen = await prisma.vacaciones.findUniqueOrThrow({
      where: { id: d.vacacionesId },
      include: { colaborador: { select: { usuarioId: true } } },
    })
    await exigirColaboradorEnAlcance(usuario, origen.colaboradorId, 'novedades', 'CREAR')
    if (!origen.observaciones?.includes('RIT art. 36')) {
      throw new ErrorNegocio('Este registro no corresponde a unas vacaciones interrumpidas.')
    }
    if (parseFechaISO(d.fechaFin)! < parseFechaISO(d.fechaInicio)!) {
      throw new ErrorNegocio('La fecha de fin no puede ser anterior a la de inicio.')
    }
    const dias = await diasHabilesRango(d.fechaInicio, d.fechaFin)
    if (dias === 0) throw new ErrorNegocio('El rango elegido no contiene días hábiles.')
    const { saldoEntero } = await saldoVacaciones(origen.colaboradorId)
    if (dias > saldoEntero) {
      throw new ErrorNegocio(`La reanudación (${dias} días hábiles) supera el saldo disponible del colaborador (${saldoEntero}).`)
    }

    await dbAuditado.vacaciones.create({
      data: {
        colaboradorId: origen.colaboradorId,
        fechaInicio: parseFechaISO(d.fechaInicio)!, fechaFin: parseFechaISO(d.fechaFin)!,
        diasHabiles: dias, estado: 'APROBADA',
        observaciones: `Reanudación de las vacaciones interrumpidas el ${formatFechaISO(origen.fechaFin)} (RIT art. 36).`,
      },
    })

    if (origen.colaborador.usuarioId) {
      const liq = await liquidarVacaciones(origen.colaboradorId, dias)
      await avisar(origen.colaborador.usuarioId, {
        titulo: `Tus vacaciones se reanudan: ${rangoBreve(d.fechaInicio, d.fechaFin)}`,
        mensaje: liq
          ? desgloseHtml(liq, d.fechaInicio, d.fechaFin).replace('fueron aprobadas', 'quedaron programadas como reanudación de tu descanso interrumpido (RIT art. 36)')
          : `${diasTexto(dias, true)} (RIT art. 36).`,
        enlace: '/autoservicio', llamadoAccion: 'Ver mis vacaciones', evento: 'vacaciones_reanudadas',
      })
    }
    revalidatePath('/novedades')
    return { dias }
  },
)

export const registrarBonificacion = accion(
  { modulo: 'novedades', accion: 'CREAR', schema: bonificacionSchema },
  async (d, usuario) => {
    await exigirColaboradorEnAlcance(usuario, d.colaboradorId, 'novedades', 'CREAR')
    await dbAuditado.bonificacion.create({
      data: {
        colaboradorId: d.colaboradorId, concepto: d.concepto, valor: d.valor,
        constitutivoSalario: d.constitutivoSalario, estadoPago: 'PENDIENTE',
        observaciones: v(d.observaciones),
      },
    })
    revalidatePath('/novedades')
  },
)

export const marcarBonificacionPagada = accion(
  { modulo: 'novedades', accion: 'EDITAR', schema: z.object({ id: z.uuid() }) },
  async ({ id }, usuario) => {
    const bono = await prisma.bonificacion.findUniqueOrThrow({ where: { id }, select: { colaboradorId: true } })
    await exigirColaboradorEnAlcance(usuario, bono.colaboradorId, 'novedades', 'EDITAR')
    await dbAuditado.bonificacion.update({
      where: { id },
      data: { estadoPago: 'PAGADO', fechaPago: hoyBogota() },
    })
    revalidatePath('/novedades')
  },
)

/**
 * ¿La pagó un periodo de nómina ya cerrado? Entonces no se toca: salió en un
 * desprendible. Si se marcó pagada a mano (sin periodo), sí se puede corregir.
 */
async function exigirBonificacionFueraDeNominaCerrada(bono: { periodoId: string | null }, que: string): Promise<void> {
  if (!bono.periodoId) return
  const periodo = await prisma.periodoNomina.findUnique({ where: { id: bono.periodoId }, select: { nombre: true, estado: true } })
  if (periodo && (periodo.estado === 'CERRADA' || periodo.estado === 'PAGADA')) {
    throw new ErrorNegocio(`${que} ya se pagó en la nómina cerrada "${periodo.nombre}": no se puede cambiar ni anular. Corrígela con un periodo de ajuste.`)
  }
}

/** Corregir una bonificación que todavía no se ha pagado. */
export const editarBonificacion = accion(
  { modulo: 'novedades', accion: 'EDITAR', schema: bonificacionSchema.omit({ colaboradorId: true }).extend({ id: z.uuid() }) },
  async (d, usuario) => {
    const bono = await prisma.bonificacion.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, bono.colaboradorId, 'novedades', 'EDITAR')
    if (bono.estadoPago !== 'PENDIENTE') {
      throw new ErrorNegocio('Esta bonificación ya está pagada: devuélvela a pendiente primero (si la nómina que la pagó no está cerrada).')
    }
    await dbAuditado.bonificacion.update({
      where: { id: bono.id },
      data: { concepto: d.concepto, valor: d.valor, constitutivoSalario: d.constitutivoSalario, observaciones: v(d.observaciones) },
    })
    revalidatePath('/novedades')
    return { ok: true }
  },
)

/**
 * Borrar una bonificación registrada por error, con el motivo (queda en
 * auditoría). Una que ya pagó una nómina cerrada no se borra.
 */
export const eliminarBonificacion = accion(
  { modulo: 'novedades', accion: 'ELIMINAR', schema: anulacionSchema },
  async (d, usuario) => {
    const bono = await prisma.bonificacion.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, bono.colaboradorId, 'novedades', 'ELIMINAR')
    if (bono.estadoPago === 'PAGADO') await exigirBonificacionFueraDeNominaCerrada(bono, 'Esta bonificación')
    await dbAuditado.bonificacion.delete({ where: { id: bono.id } })
    await auditar('ELIMINAR', 'Bonificacion', { registroId: bono.id, descripcion: `Anulado: ${d.motivo}` })
    revalidatePath('/novedades')
    return { ok: true }
  },
)

/**
 * Devolver a pendiente una bonificación marcada como pagada por error. Si la
 * pagó un periodo de nómina todavía abierto, se suelta de él (al recalcular
 * la vuelve a tomar); si ese periodo ya está cerrado, no se toca.
 */
export const devolverBonificacionAPendiente = accion(
  { modulo: 'novedades', accion: 'EDITAR', schema: z.object({ id: z.uuid() }) },
  async ({ id }, usuario) => {
    const bono = await prisma.bonificacion.findUniqueOrThrow({ where: { id } })
    await exigirColaboradorEnAlcance(usuario, bono.colaboradorId, 'novedades', 'EDITAR')
    if (bono.estadoPago !== 'PAGADO') throw new ErrorNegocio('Esta bonificación ya está pendiente.')
    await exigirBonificacionFueraDeNominaCerrada(bono, 'Esta bonificación')
    await dbAuditado.bonificacion.update({ where: { id }, data: { estadoPago: 'PENDIENTE', periodoId: null, fechaPago: null } })
    revalidatePath('/novedades')
    return { ok: true }
  },
)

const horaSchema = z.string().regex(/^\d{2}:\d{2}$/, 'Hora inválida')

/**
 * Corregir una autorización de horas extra (la que vino de autoservicio o se
 * registró al aprobar): fecha, horario y motivo. Las horas salen del rango,
 * como al aprobar la solicitud. El pago no sale de aquí (viene de las
 * marcaciones), así que no hay nómina que bloquee.
 */
export const editarAutorizacionHorasExtra = accion(
  {
    modulo: 'novedades',
    accion: 'EDITAR',
    schema: z.object({
      id: z.uuid(),
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida'),
      horaInicio: horaSchema,
      horaFin: horaSchema,
      motivo: z.string().trim().min(3).max(300),
    }),
  },
  async (d, usuario) => {
    const a = await prisma.autorizacionHorasExtra.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, a.colaboradorId, 'novedades', 'EDITAR')
    const horas = horasEntreHoras(d.horaInicio, d.horaFin)
    if (horas <= 0) throw new ErrorNegocio('La hora de fin debe ser posterior a la de inicio.')
    await dbAuditado.autorizacionHorasExtra.update({
      where: { id: a.id },
      data: { fecha: parseFechaISO(d.fecha)!, horaInicio: d.horaInicio, horaFin: d.horaFin, horas, motivo: d.motivo },
    })
    revalidatePath('/novedades')
    revalidatePath('/autoservicio')
    return { horas }
  },
)

/**
 * Anular una autorización de horas extra, con el motivo: la solicitud de origen
 * queda anulada y al colaborador se le avisa (contaba con quedarse).
 */
export const eliminarAutorizacionHorasExtra = accion(
  { modulo: 'novedades', accion: 'ELIMINAR', schema: anulacionSchema },
  async (d, usuario) => {
    const a = await prisma.autorizacionHorasExtra.findUniqueOrThrow({ where: { id: d.id } })
    await exigirColaboradorEnAlcance(usuario, a.colaboradorId, 'novedades', 'ELIMINAR')
    await dbAuditado.autorizacionHorasExtra.delete({ where: { id: a.id } })
    await auditar('ELIMINAR', 'AutorizacionHorasExtra', { registroId: a.id, descripcion: `Anulado: ${d.motivo}` })
    await avisarAnulacion({ colaboradorId: a.colaboradorId, solicitudId: a.solicitudId, motivo: d.motivo, que: `autorización de horas extra del ${fechaBreve(a.fecha)} (${a.horaInicio}–${a.horaFin})` })
    return { ok: true }
  },
)
