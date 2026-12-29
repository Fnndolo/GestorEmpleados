'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { dbAuditado, auditar } from '@/lib/auditoria'
import { accion, ErrorNegocio } from '@/server/accion'
import { parseFechaISO, formatFechaISO, hoyBogota } from '@/lib/fechas'
import { publicarVencimiento, cancelarVencimiento } from '@/server/vencimientos/servicio'
import { eliminarDocumento } from '@/server/documentos'
import { avisar, avisarPorRol, usuarioDeColaborador } from '@/server/notificaciones/avisar'
import { nombreCorto } from '@/lib/notificaciones/texto'
import { sumarDiasHabiles, festivosDeRango } from '@/lib/dias-habiles'
import { cifrarCampo } from '@/server/cifrado'

const v = (s: string | undefined | null) => (s && s !== '' ? s : null)

const motivoAnulacion = z.string().trim().min(5, 'Explica por qué se anula.').max(300)
const FECHA_ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const CATEGORIA_DOC = z.enum(['REGLAMENTO_INTERNO', 'POLITICA', 'CONVENIO_FINANCIERA', 'POLIZA', 'ARRIENDO', 'MARCA', 'DOMINIO_WEB', 'LICENCIA_SOFTWARE', 'ACUERDO_TRANSMISION_DATOS', 'PERMISO_ESTABLECIMIENTO', 'OTRO'])

/** Plazo legal de habeas data en días HÁBILES (Ley 1581): consulta 10, reclamo 15. */
function plazoHabeasData(fechaRad: Date, tipo: 'CONSULTA' | 'RECLAMO'): Date {
  const anio = fechaRad.getUTCFullYear()
  const festivos = festivosDeRango(anio, anio + 1)
  return sumarDiasHabiles(fechaRad, tipo === 'CONSULTA' ? 10 : 15, festivos)
}

/** Plazo de 5 días HÁBILES desde mañana (excluye domingos y festivos nacionales). */
function limite5DiasHabiles(): Date {
  const hoy = hoyBogota()
  const anio = hoy.getUTCFullYear()
  const festivos = festivosDeRango(anio, anio + 1)
  return sumarDiasHabiles(hoy, 5, festivos)
}

const DOC_ORIGEN: Record<string, 'POLIZA' | 'ARRIENDO' | 'CONVENIO_FINANCIERA' | 'MARCA' | 'DOMINIO_WEB' | 'LICENCIA_SOFTWARE'> = {
  POLIZA: 'POLIZA', ARRIENDO: 'ARRIENDO', CONVENIO_FINANCIERA: 'CONVENIO_FINANCIERA',
  MARCA: 'MARCA', DOMINIO_WEB: 'DOMINIO_WEB', LICENCIA_SOFTWARE: 'LICENCIA_SOFTWARE',
}

export const crearDocumentoLegal = accion(
  {
    modulo: 'juridica',
    accion: 'CREAR',
    schema: z.object({
      categoria: CATEGORIA_DOC,
      titulo: z.string().trim().min(2).max(200),
      descripcion: z.string().max(1000).optional(),
      vigenciaFin: FECHA_ISO.optional().or(z.literal('')),
    }),
  },
  async (d) => {
    const doc = await dbAuditado.documentoLegal.create({
      data: { categoria: d.categoria, titulo: d.titulo, descripcion: v(d.descripcion), vigenciaFin: parseFechaISO(d.vigenciaFin || null) },
    })
    // Si tiene vigencia y es de los tipos con vencimiento, publica un Vencimiento
    if (doc.vigenciaFin && DOC_ORIGEN[d.categoria]) {
      await publicarVencimiento({
        origen: DOC_ORIGEN[d.categoria],
        entidadTipo: 'DocumentoLegal',
        entidadId: doc.id,
        titulo: `Vence: ${doc.titulo}`,
        fechaVencimientoISO: d.vigenciaFin as string,
        responsables: [{ rol: 'Jurídica' }],
      })
    }
    revalidatePath('/juridica')
    return { id: doc.id }
  },
)

/**
 * Corrige los datos de un documento legal (categoría, título, descripción,
 * vigencia). Las versiones y sus archivos no se tocan. Si cambia la vigencia o
 * la categoría, la alerta de vencimiento se rehace para que avise en la fecha
 * nueva (o deje de avisar si ya no tiene vigencia).
 */
export const editarDocumentoLegal = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({
      id: z.uuid(),
      categoria: CATEGORIA_DOC,
      titulo: z.string().trim().min(2).max(200),
      descripcion: z.string().max(1000).optional(),
      vigenciaFin: FECHA_ISO.optional().or(z.literal('')),
    }),
  },
  async (d) => {
    await prisma.documentoLegal.findUniqueOrThrow({ where: { id: d.id }, select: { id: true } })
    const vigenciaFin = parseFechaISO(d.vigenciaFin || null)
    await dbAuditado.documentoLegal.update({
      where: { id: d.id },
      data: { categoria: d.categoria, titulo: d.titulo, descripcion: v(d.descripcion), vigenciaFin },
    })
    // El origen del vencimiento depende de la categoría: se cancela el anterior y,
    // si aplica, se publica el nuevo (upsert por entidad + origen).
    await cancelarVencimiento('DocumentoLegal', d.id)
    if (vigenciaFin && DOC_ORIGEN[d.categoria]) {
      await publicarVencimiento({
        origen: DOC_ORIGEN[d.categoria],
        entidadTipo: 'DocumentoLegal',
        entidadId: d.id,
        titulo: `Vence: ${d.titulo}`,
        fechaVencimientoISO: d.vigenciaFin as string,
        responsables: [{ rol: 'Jurídica' }],
      })
    }
    revalidatePath('/juridica')
    return { ok: true }
  },
)

/**
 * Elimina un documento legal registrado por error, con el motivo (queda en
 * auditoría). Se van con él sus versiones, los archivos de cada versión y su
 * alerta de vencimiento.
 */
export const eliminarDocumentoLegal = accion(
  { modulo: 'juridica', accion: 'ELIMINAR', schema: z.object({ id: z.uuid(), motivo: motivoAnulacion }) },
  async (d) => {
    const doc = await prisma.documentoLegal.findUniqueOrThrow({ where: { id: d.id }, include: { versiones: { select: { archivoDocId: true } } } })
    const archivos = await prisma.documento.findMany({ where: { entidadTipo: 'DocumentoLegal', entidadId: d.id }, select: { id: true } })
    const docIds = new Set<string>(archivos.map((a) => a.id))
    for (const ver of doc.versiones) if (ver.archivoDocId) docIds.add(ver.archivoDocId)
    if (doc.documentoId) docIds.add(doc.documentoId)

    await auditar('ELIMINAR', 'DocumentoLegal', { registroId: d.id, descripcion: `Anulado: ${d.motivo} · "${doc.titulo}" (${doc.categoria}, ${doc.versiones.length} versión(es))` })
    await cancelarVencimiento('DocumentoLegal', d.id)
    // Las versiones caen en cascada (onDelete: Cascade).
    await dbAuditado.documentoLegal.delete({ where: { id: d.id } })
    for (const id of docIds) await eliminarDocumento(id).catch(() => {})
    revalidatePath('/juridica')
    return { ok: true }
  },
)

/**
 * Enlaza un archivo (Documento ya subido) como una nueva versión del documento legal:
 * incrementa el número de versión, marca las anteriores como no vigentes y actualiza
 * el archivo "actual" del documento legal. Reutiliza el almacenamiento existente.
 */
export const vincularVersionDocumentoLegal = accion(
  {
    modulo: 'juridica',
    accion: 'CREAR',
    schema: z.object({
      documentoLegalId: z.uuid(),
      documentoId: z.uuid(),
      cambios: z.string().max(500).optional(),
    }),
  },
  async (d) => {
    const legal = await prisma.documentoLegal.findUniqueOrThrow({
      where: { id: d.documentoLegalId },
      include: { versiones: true },
    })
    const version = legal.versiones.length + 1
    await prisma.versionDocumentoLegal.updateMany({
      where: { documentoLegalId: d.documentoLegalId },
      data: { vigente: false },
    })
    await dbAuditado.versionDocumentoLegal.create({
      data: {
        documentoLegalId: d.documentoLegalId,
        version,
        vigente: true,
        archivoDocId: d.documentoId,
        cambios: v(d.cambios),
      },
    })
    await dbAuditado.documentoLegal.update({
      where: { id: d.documentoLegalId },
      data: { documentoId: d.documentoId },
    })
    revalidatePath('/juridica')
    return { version }
  },
)

export const crearProcesoDisciplinario = accion(
  {
    modulo: 'juridica',
    accion: 'CREAR',
    schema: z.object({
      colaboradorId: z.uuid(),
      /** LLAMADO_ATENCION se detiene tras los descargos; PROCESO sigue hasta el acta. */
      clase: z.enum(['LLAMADO_ATENCION', 'PROCESO']).default('PROCESO'),
      asunto: z.string().trim().min(3).max(200),
      descripcion: z.string().max(1000).optional(),
      fechaApertura: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
  },
  async (d) => {
    const esLlamado = d.clase === 'LLAMADO_ATENCION'
    const p = await dbAuditado.procesoDisciplinario.create({
      data: { colaboradorId: d.colaboradorId, clase: d.clase, asunto: d.asunto, descripcion: v(d.descripcion), fechaApertura: parseFechaISO(d.fechaApertura)!, etapa: 'CITACION_DESCARGOS', fechaLimite: limite5DiasHabiles() },
    })
    // Etapa de apertura/citación: los soportes de prueba iniciales se anclan a esta etapa.
    const etapaCitacion = await dbAuditado.etapaProceso.create({
      data: {
        procesoId: p.id,
        etapa: 'CITACION_DESCARGOS',
        fecha: parseFechaISO(d.fechaApertura)!,
        detalle: esLlamado
          ? 'Llamado de atención: se comunica al colaborador y se le da la oportunidad de explicarse'
          : 'Apertura del proceso y citación a descargos',
      },
    })
    // Citación a descargos: avisar al colaborador (app + correo) para que entre y presente descargos
    const userId = await usuarioDeColaborador(d.colaboradorId)
    if (userId) {
      await avisar(userId, {
        evento: 'disciplinario_citacion',
        titulo: esLlamado ? 'Tienes un llamado de atención' : 'Citación a descargos',
        mensaje: esLlamado
          ? `"${d.asunto}" · No es una sanción; puedes explicar lo ocurrido en 5 días hábiles.`
          : `"${d.asunto}" · Tienes 5 días hábiles para presentar tus descargos.`,
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: esLlamado ? 'Ver el llamado' : 'Presentar mis descargos',
      })
    }
    revalidatePath('/juridica')
    return { id: p.id, etapaId: etapaCitacion.id }
  },
)

/**
 * Corrige el asunto, la descripción o la fecha de apertura de un proceso o
 * llamado de atención mientras siga abierto. La etapa de apertura toma la
 * fecha nueva, porque es la misma actuación. Cerrado ya es expediente: no se toca.
 */
export const editarProcesoDisciplinario = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({
      procesoId: z.uuid(),
      asunto: z.string().trim().min(3).max(200),
      descripcion: z.string().max(1000).optional(),
      fechaApertura: FECHA_ISO,
    }),
  },
  async (d) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({
      where: { id: d.procesoId },
      include: { etapas: { where: { etapa: 'CITACION_DESCARGOS' }, orderBy: { creadoEn: 'asc' }, take: 1, select: { id: true } } },
    })
    if (proceso.cerrado) throw new ErrorNegocio('El proceso ya está cerrado: su expediente no se modifica. Si se registró por error, anúlalo.')
    const fechaApertura = parseFechaISO(d.fechaApertura)!
    await dbAuditado.procesoDisciplinario.update({
      where: { id: d.procesoId },
      data: { asunto: d.asunto, descripcion: v(d.descripcion), fechaApertura },
    })
    const apertura = proceso.etapas[0]
    if (apertura && proceso.fechaApertura.getTime() !== fechaApertura.getTime()) {
      await dbAuditado.etapaProceso.update({ where: { id: apertura.id }, data: { fecha: fechaApertura } })
    }
    revalidatePath('/juridica')
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
    revalidatePath(`/colaboradores/${proceso.colaboradorId}`)
    revalidatePath('/autoservicio/disciplinarios')
    return { ok: true }
  },
)

/**
 * Anula un proceso disciplinario o un llamado de atención abierto por error,
 * con el motivo (queda en auditoría). Se van con él sus etapas, los soportes de
 * cada etapa, el acta y las notificaciones que apuntaban a él; al colaborador se
 * le avisa, porque lo tenía como antecedente en su historial.
 *
 * No se anula si ya sustenta una terminación (justa causa): borrar el proceso
 * dejaría la terminación sin debido proceso. Primero se anula la terminación.
 */
export const anularProcesoDisciplinario = accion(
  { modulo: 'juridica', accion: 'ELIMINAR', schema: z.object({ id: z.uuid(), motivo: motivoAnulacion }) },
  async (d) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({
      where: { id: d.id },
      include: { etapas: { select: { id: true } }, terminaciones: { select: { id: true, estado: true } } },
    })
    if (proceso.terminaciones.length > 0) {
      const sancion = proceso.cerrado && proceso.decision
      throw new ErrorNegocio(
        sancion
          ? 'Este proceso ya está cerrado con decisión sancionatoria y sustenta una terminación con justa causa: no se puede anular. Anula primero la terminación si fue un error.'
          : 'Este proceso está ligado a una terminación: anula primero la terminación.',
      )
    }
    const esLlamado = proceso.clase === 'LLAMADO_ATENCION'
    const etapaIds = proceso.etapas.map((e) => e.id)
    const docs = await prisma.documento.findMany({
      where: {
        OR: [
          { entidadTipo: 'ProcesoDisciplinario', entidadId: d.id },
          ...(etapaIds.length ? [{ entidadTipo: 'EtapaProceso', entidadId: { in: etapaIds } }] : []),
        ],
      },
      select: { id: true },
    })
    const docIds = new Set<string>(docs.map((x) => x.id))
    if (proceso.documentoActaId) docIds.add(proceso.documentoActaId)

    await auditar('ELIMINAR', 'ProcesoDisciplinario', {
      registroId: d.id,
      descripcion: `Anulado: ${d.motivo} · ${esLlamado ? 'Llamado de atención' : 'Proceso'} "${proceso.asunto}" (${proceso.etapa}${proceso.cerrado ? ', cerrado' : ''})`,
    })
    // Las notificaciones de RR.HH. enlazan al expediente por su id; sin él quedarían rotas.
    await dbAuditado.notificacion.deleteMany({ where: { enlace: { contains: d.id } } })
    // Las etapas caen en cascada (onDelete: Cascade).
    await dbAuditado.procesoDisciplinario.delete({ where: { id: d.id } })
    for (const id of docIds) await eliminarDocumento(id).catch(() => {})

    const userId = await usuarioDeColaborador(proceso.colaboradorId)
    if (userId) {
      await avisar(userId, {
        evento: 'disciplinario_cerrado',
        titulo: `Talento Humano anuló el ${esLlamado ? 'llamado de atención' : 'proceso disciplinario'} "${proceso.asunto}"`,
        mensaje: `Motivo: ${d.motivo} · Ya no aparece en tu historial.`,
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: 'Ver mi historial',
      }).catch(() => {})
    }
    revalidatePath('/juridica')
    revalidatePath(`/colaboradores/${proceso.colaboradorId}`)
    revalidatePath('/autoservicio/disciplinarios')
    return { ok: true }
  },
)

/** El colaborador (empleado) presenta sus propios descargos en el proceso disciplinario. */
export const presentarDescargos = accion(
  { modulo: 'autoservicio', accion: 'CREAR', schema: z.object({ procesoId: z.uuid(), texto: z.string().trim().min(5).max(4000) }) },
  async (d, usuario) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({ where: { id: d.procesoId }, include: { colaborador: { select: { usuarioId: true, nombres: true, apellidos: true } } } })
    if (proceso.colaborador.usuarioId !== usuario.id) throw new ErrorNegocio('Solo el colaborador citado puede presentar sus descargos.')
    if (proceso.cerrado) throw new ErrorNegocio('El proceso ya está cerrado.')

    const etapaDescargos = await dbAuditado.etapaProceso.create({
      data: { procesoId: d.procesoId, etapa: 'DESCARGOS', fecha: hoyBogota(), detalle: `Descargos del colaborador: ${d.texto}` },
    })
    await dbAuditado.procesoDisciplinario.update({ where: { id: d.procesoId }, data: { etapa: 'DESCARGOS', fechaLimite: null } })

    // Avisar a Jurídica/RRHH que el colaborador presentó descargos
    await avisarPorRol(['Jurídica', 'Recursos Humanos', 'Administrador'], {
      evento: 'disciplinario_descargos',
      colaboradorId: proceso.colaboradorId,
      titulo: `${nombreCorto(proceso.colaborador.nombres, proceso.colaborador.apellidos)} presentó descargos`,
      mensaje: `Proceso "${proceso.asunto}".`,
      enlace: `/juridica/disciplinarios/${d.procesoId}`,
      llamadoAccion: 'Revisar los descargos',
    })
    revalidatePath('/autoservicio/disciplinarios')
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
    return { ok: true, etapaId: etapaDescargos.id }
  },
)

export const avanzarEtapaDisciplinario = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({ procesoId: z.uuid(), etapa: z.enum(['CITACION_DESCARGOS', 'DESCARGOS', 'DECISION', 'RECURSO', 'CERRADO']), fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), detalle: z.string().max(1000).optional() }),
  },
  async (d) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({ where: { id: d.procesoId }, include: { etapas: true, colaborador: { select: { usuarioId: true } } } })
    // Debido proceso: no se puede decidir sin descargos previos
    if (d.etapa === 'DECISION' && !proceso.etapas.some((e) => e.etapa === 'DESCARGOS')) {
      throw new ErrorNegocio('No se puede registrar la decisión sin que consten los descargos (debido proceso).')
    }
    await dbAuditado.etapaProceso.create({ data: { procesoId: d.procesoId, etapa: d.etapa, fecha: parseFechaISO(d.fecha)!, detalle: v(d.detalle) } })
    await dbAuditado.procesoDisciplinario.update({ where: { id: d.procesoId }, data: { etapa: d.etapa, cerrado: d.etapa === 'CERRADO' } })

    // Avisar al colaborador de la nueva actuación (decisión, recurso o cierre)
    const ETAPA_TXT: Record<string, string> = { CITACION_DESCARGOS: 'Citación a descargos', DESCARGOS: 'Descargos', DECISION: 'Decisión', RECURSO: 'Recurso', CERRADO: 'Cierre del proceso' }
    if (proceso.colaborador.usuarioId && d.etapa !== 'DESCARGOS') {
      await avisar(proceso.colaborador.usuarioId, {
        evento: 'disciplinario_avance',
        titulo: `Tu proceso disciplinario: ${ETAPA_TXT[d.etapa].toLowerCase()}`,
        mensaje: `"${proceso.asunto}"${d.detalle ? ` · ${d.detalle}` : ''}`,
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: 'Ver el proceso',
      })
    }
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
  },
)

/** Fase 2: RRHH registra la decisión (requiere descargos previos). Abre plazo de apelación de 5 días hábiles. */
export const registrarDecisionDisciplinario = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ procesoId: z.uuid(), decision: z.string().trim().min(5).max(2000) }) },
  async (d) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({
      where: { id: d.procesoId },
      include: { etapas: true, colaborador: { select: { usuarioId: true } } },
    })
    if (proceso.cerrado) throw new ErrorNegocio('El proceso ya está cerrado.')
    if (proceso.clase === 'LLAMADO_ATENCION') {
      throw new ErrorNegocio('Un llamado de atención no lleva decisión sancionatoria: ciérralo, o escálalo a proceso disciplinario si la falta lo amerita.')
    }
    if (!proceso.etapas.some((e) => e.etapa === 'DESCARGOS')) throw new ErrorNegocio('No se puede registrar la decisión sin que consten los descargos (debido proceso).')
    if (proceso.etapa === 'DECISION' || proceso.etapa === 'RECURSO') throw new ErrorNegocio('La decisión ya fue registrada.')
    const etapaDecision = await dbAuditado.etapaProceso.create({ data: { procesoId: d.procesoId, etapa: 'DECISION', fecha: hoyBogota(), detalle: d.decision } })
    await dbAuditado.procesoDisciplinario.update({ where: { id: d.procesoId }, data: { etapa: 'DECISION', decision: d.decision, fechaLimite: limite5DiasHabiles() } })
    if (proceso.colaborador.usuarioId) {
      await avisar(proceso.colaborador.usuarioId, {
        evento: 'disciplinario_decision',
        titulo: 'Hay decisión en tu proceso disciplinario',
        mensaje: 'Puedes apelar en los 5 días hábiles siguientes.',
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: 'Ver la decisión / apelar',
      })
    }
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
    return { etapaId: etapaDecision.id }
  },
)

/** Fase 2: el colaborador apela la decisión (requiere etapa DECISION). */
export const apelarDecisionDisciplinario = accion(
  { modulo: 'autoservicio', accion: 'CREAR', schema: z.object({ procesoId: z.uuid(), texto: z.string().trim().min(5).max(4000) }) },
  async (d, usuario) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({
      where: { id: d.procesoId },
      include: { colaborador: { select: { usuarioId: true, nombres: true, apellidos: true } } },
    })
    if (proceso.colaborador.usuarioId !== usuario.id) throw new ErrorNegocio('Solo el colaborador citado puede apelar.')
    if (proceso.cerrado) throw new ErrorNegocio('El proceso ya está cerrado.')
    if (proceso.etapa !== 'DECISION') throw new ErrorNegocio('Solo puedes apelar una vez que se registra la decisión.')
    const etapaRecurso = await dbAuditado.etapaProceso.create({ data: { procesoId: d.procesoId, etapa: 'RECURSO', fecha: hoyBogota(), detalle: `Recurso de apelación del colaborador: ${d.texto}` } })
    await dbAuditado.procesoDisciplinario.update({ where: { id: d.procesoId }, data: { etapa: 'RECURSO', fechaLimite: null } })
    await avisarPorRol(['Jurídica', 'Recursos Humanos', 'Administrador'], {
      evento: 'disciplinario_apelacion',
      colaboradorId: proceso.colaboradorId,
      titulo: `${nombreCorto(proceso.colaborador.nombres, proceso.colaborador.apellidos)} apeló la decisión`,
      mensaje: `Proceso "${proceso.asunto}".`,
      enlace: `/juridica/disciplinarios/${d.procesoId}`,
      llamadoAccion: 'Resolver el recurso',
    })
    revalidatePath('/autoservicio/disciplinarios')
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
    return { ok: true, etapaId: etapaRecurso.id }
  },
)

/** Cierra el proceso (desde DECISION o RECURSO). Registra la resolución final opcional. */
export const cerrarDisciplinario = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ procesoId: z.uuid(), detalle: z.string().max(2000).optional() }) },
  async (d) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({ where: { id: d.procesoId }, include: { colaborador: { select: { usuarioId: true } } } })
    if (proceso.cerrado) throw new ErrorNegocio('El proceso ya está cerrado.')
    // Un llamado se agota con la explicación del colaborador: no hay decisión
    // que registrar, así que se cierra desde ahí.
    const cierreValido = proceso.clase === 'LLAMADO_ATENCION'
      ? ['CITACION_DESCARGOS', 'DESCARGOS'].includes(proceso.etapa)
      : ['DECISION', 'RECURSO'].includes(proceso.etapa)
    if (!cierreValido) {
      throw new ErrorNegocio(
        proceso.clase === 'LLAMADO_ATENCION'
          ? 'El llamado ya avanzó a proceso disciplinario: ciérralo por la vía del proceso.'
          : 'Solo se puede cerrar después de registrar la decisión.',
      )
    }
    await dbAuditado.etapaProceso.create({ data: { procesoId: d.procesoId, etapa: 'CERRADO', fecha: hoyBogota(), detalle: v(d.detalle) } })
    await dbAuditado.procesoDisciplinario.update({ where: { id: d.procesoId }, data: { etapa: 'CERRADO', cerrado: true, fechaLimite: null } })
    if (proceso.colaborador.usuarioId) {
      await avisar(proceso.colaborador.usuarioId, { evento: 'disciplinario_cerrado', titulo: 'Tu proceso disciplinario se cerró', mensaje: d.detalle ?? '', enlace: '/autoservicio/disciplinarios', llamadoAccion: 'Ver el proceso' })
    }
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
  },
)

/** Enlaza el acta/acuerdo final (Documento ya subido) al proceso disciplinario. */
export const vincularActaDisciplinario = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ procesoId: z.uuid(), documentoId: z.uuid() }) },
  async (d) => {
    await dbAuditado.procesoDisciplinario.update({ where: { id: d.procesoId }, data: { documentoActaId: d.documentoId } })
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
  },
)

// La creación de denuncias anti-acoso se hace desde el autoservicio del colaborador
// (confidencial, sin auditar el autor): ver `autoservicio/juridica-acciones.ts`.
// Aquí solo se gestionan (investigar/resolver/archivar).

/**
 * Clasifica un reporte de la línea ética. Quien reporta ya no elige el tipo:
 * lo decide Jurídica al leerlo, y de eso depende el camino (los de acoso van
 * al Comité de Convivencia con los plazos de la Ley 1010).
 */
export const clasificarDenuncia = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({ id: z.uuid(), tipo: z.enum(['ACOSO_LABORAL', 'ACOSO_SEXUAL', 'CONDUCTA_IRREGULAR', 'SUGERENCIA']) }),
  },
  async (d) => {
    const den = await prisma.denunciaAcoso.findUniqueOrThrow({ where: { id: d.id }, select: { estado: true } })
    if (den.estado === 'RESUELTA' || den.estado === 'ARCHIVADA') throw new ErrorNegocio('La denuncia ya está cerrada.')
    await dbAuditado.denunciaAcoso.update({ where: { id: d.id }, data: { tipo: d.tipo } })
    revalidatePath(`/juridica/denuncias/${d.id}`)
    revalidatePath('/juridica')
  },
)

/** Anti-acoso — paso 1: iniciar investigación (RECIBIDA → EN_INVESTIGACION). */
export const iniciarInvestigacionDenuncia = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ id: z.uuid() }) },
  async (d) => {
    const den = await prisma.denunciaAcoso.findUniqueOrThrow({ where: { id: d.id }, select: { estado: true } })
    if (den.estado !== 'RECIBIDA') throw new ErrorNegocio('Solo se puede iniciar la investigación de una denuncia recién recibida.')
    await dbAuditado.denunciaAcoso.update({ where: { id: d.id }, data: { estado: 'EN_INVESTIGACION' } })
    revalidatePath(`/juridica/denuncias/${d.id}`)
    revalidatePath('/juridica')
  },
)

/** Anti-acoso — paso final: resolver (EN_INVESTIGACION → RESUELTA). Requiere conclusión. */
export const resolverDenuncia = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ id: z.uuid(), resolucion: z.string().trim().min(5).max(2000) }) },
  async (d) => {
    const den = await prisma.denunciaAcoso.findUniqueOrThrow({ where: { id: d.id }, select: { estado: true } })
    if (den.estado !== 'EN_INVESTIGACION') throw new ErrorNegocio('Solo se puede resolver una denuncia que esté en investigación.')
    await dbAuditado.denunciaAcoso.update({ where: { id: d.id }, data: { estado: 'RESUELTA', resolucion: d.resolucion } })
    revalidatePath(`/juridica/denuncias/${d.id}`)
    revalidatePath('/juridica')
  },
)

/** Anti-acoso — archivar (desde RECIBIDA o EN_INVESTIGACION). Requiere motivo. */
export const archivarDenuncia = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ id: z.uuid(), motivo: z.string().trim().min(5).max(2000) }) },
  async (d) => {
    const den = await prisma.denunciaAcoso.findUniqueOrThrow({ where: { id: d.id }, select: { estado: true } })
    if (den.estado === 'RESUELTA' || den.estado === 'ARCHIVADA') throw new ErrorNegocio('La denuncia ya está cerrada.')
    await dbAuditado.denunciaAcoso.update({ where: { id: d.id }, data: { estado: 'ARCHIVADA', resolucion: d.motivo } })
    revalidatePath(`/juridica/denuncias/${d.id}`)
    revalidatePath('/juridica')
  },
)

/**
 * Elimina un reporte de la línea ética que entró por error (una prueba, un
 * duplicado), con el motivo en auditoría. Se borran sus evidencias y el acuerdo.
 * Una denuncia RESUELTA es expediente del Comité de Convivencia: no se elimina.
 * Una archivada sí (archivar es justamente "no procede").
 */
export const eliminarDenuncia = accion(
  { modulo: 'juridica', accion: 'ELIMINAR', schema: z.object({ id: z.uuid(), motivo: motivoAnulacion }) },
  async (d) => {
    const den = await prisma.denunciaAcoso.findUniqueOrThrow({ where: { id: d.id }, select: { codigo: true, estado: true, tipo: true, documentoResolucionId: true } })
    if (den.estado === 'RESUELTA') throw new ErrorNegocio('La denuncia ya está resuelta: su resolución es expediente del Comité de Convivencia y no se elimina.')
    const docs = await prisma.documento.findMany({ where: { entidadTipo: 'DenunciaAcoso', entidadId: d.id }, select: { id: true } })
    const docIds = new Set<string>(docs.map((x) => x.id))
    if (den.documentoResolucionId) docIds.add(den.documentoResolucionId)

    await auditar('ELIMINAR', 'DenunciaAcoso', { registroId: d.id, descripcion: `Anulado: ${d.motivo} · Reporte ${den.codigo} (${den.tipo}, ${den.estado})` })
    await dbAuditado.notificacion.deleteMany({ where: { enlace: { contains: d.id } } })
    await dbAuditado.denunciaAcoso.delete({ where: { id: d.id } })
    for (const id of docIds) await eliminarDocumento(id).catch(() => {})
    revalidatePath('/juridica')
    return { ok: true }
  },
)

/** Enlaza el acuerdo/resolución final (Documento ya subido) a la denuncia. */
export const vincularResolucionDenuncia = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ id: z.uuid(), documentoId: z.uuid() }) },
  async (d) => {
    await dbAuditado.denunciaAcoso.update({ where: { id: d.id }, data: { documentoResolucionId: d.documentoId } })
    revalidatePath(`/juridica/denuncias/${d.id}`)
  },
)

export const registrarAutorizacionDatos = accion(
  { modulo: 'juridica', accion: 'CREAR', schema: z.object({ colaboradorId: z.uuid(), finalidad: z.string().trim().min(3).max(500), fechaAutorizacion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) },
  async (d) => {
    const creada = await dbAuditado.autorizacionDatos.create({ data: { colaboradorId: d.colaboradorId, finalidad: d.finalidad, fechaAutorizacion: parseFechaISO(d.fechaAutorizacion)! } })
    revalidatePath('/juridica')
    return { id: creada.id }
  },
)

export const crearConsultaReclamo = accion(
  {
    modulo: 'juridica',
    accion: 'CREAR',
    schema: z.object({ tipo: z.enum(['CONSULTA', 'RECLAMO']), titular: z.string().trim().min(2).max(150), descripcion: z.string().trim().min(5).max(1000), fechaRadicacion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  },
  async (d) => {
    const fechaRad = parseFechaISO(d.fechaRadicacion)!
    await dbAuditado.consultaReclamoDatos.create({
      data: { tipo: d.tipo, titular: d.titular, descripcion: cifrarCampo(d.descripcion)!, fechaRadicacion: fechaRad, fechaLimite: plazoHabeasData(fechaRad, d.tipo), estado: 'ABIERTO' },
    })
    revalidatePath('/juridica')
  },
)

/**
 * Corrige una consulta o reclamo (tipo, titular, descripción, fecha de
 * radicación). El plazo legal se recalcula con la fecha y el tipo nuevos. Una
 * vez respondida ya no se edita: la respuesta y su fecha son la prueba del plazo.
 */
export const editarConsultaReclamo = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({ id: z.uuid(), tipo: z.enum(['CONSULTA', 'RECLAMO']), titular: z.string().trim().min(2).max(150), descripcion: z.string().trim().min(5).max(1000), fechaRadicacion: FECHA_ISO }),
  },
  async (d) => {
    const c = await prisma.consultaReclamoDatos.findUniqueOrThrow({ where: { id: d.id }, select: { estado: true } })
    if (c.estado === 'RESUELTO') throw new ErrorNegocio('Esta solicitud ya fue respondida: no se modifica. Si hay un error, anúlala y regístrala de nuevo.')
    const fechaRad = parseFechaISO(d.fechaRadicacion)!
    await dbAuditado.consultaReclamoDatos.update({
      where: { id: d.id },
      data: { tipo: d.tipo, titular: d.titular, descripcion: cifrarCampo(d.descripcion)!, fechaRadicacion: fechaRad, fechaLimite: plazoHabeasData(fechaRad, d.tipo) },
    })
    revalidatePath('/juridica')
    revalidatePath('/autoservicio/juridica')
    return { ok: true }
  },
)

/**
 * Elimina una consulta o reclamo registrado por error, con el motivo en
 * auditoría. Si la radicó un colaborador desde su autoservicio, se le avisa.
 */
export const eliminarConsultaReclamo = accion(
  { modulo: 'juridica', accion: 'ELIMINAR', schema: z.object({ id: z.uuid(), motivo: motivoAnulacion }) },
  async (d) => {
    const c = await prisma.consultaReclamoDatos.findUniqueOrThrow({ where: { id: d.id } })
    await auditar('ELIMINAR', 'ConsultaReclamoDatos', { registroId: d.id, descripcion: `Anulado: ${d.motivo} · ${c.tipo} de ${c.titular} (${c.estado})` })
    await dbAuditado.consultaReclamoDatos.delete({ where: { id: d.id } })
    if (c.colaboradorId) {
      const uid = await usuarioDeColaborador(c.colaboradorId)
      if (uid) {
        await avisar(uid, {
          evento: 'habeas_data_respuesta',
          titulo: `Talento Humano anuló tu ${c.tipo === 'CONSULTA' ? 'consulta' : 'reclamo'} de habeas data`,
          mensaje: `Motivo: ${d.motivo}`,
          enlace: '/autoservicio/juridica?vista=habeas-data',
        }).catch(() => {})
      }
    }
    revalidatePath('/juridica')
    revalidatePath('/autoservicio/juridica')
    return { ok: true }
  },
)

/**
 * Jurídica responde una consulta o reclamo de habeas data. La respuesta queda
 * escrita en la solicitud con su fecha (prueba del plazo) y, si la radicó un
 * colaborador desde su autoservicio, se le avisa y la puede leer allí mismo.
 */
export const responderConsultaReclamo = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({ id: z.uuid(), respuesta: z.string().trim().min(5, 'Escribe la respuesta.').max(3000) }),
  },
  async (d) => {
    const c = await prisma.consultaReclamoDatos.findUniqueOrThrow({ where: { id: d.id } })
    if (c.estado === 'RESUELTO') throw new ErrorNegocio('Esta solicitud ya fue respondida.')
    await dbAuditado.consultaReclamoDatos.update({
      where: { id: d.id },
      data: { respuesta: d.respuesta, estado: 'RESUELTO', respondidaEn: new Date() },
    })
    if (c.colaboradorId) {
      const uid = await usuarioDeColaborador(c.colaboradorId)
      if (uid) {
        await avisar(uid, {
          titulo: `Respondieron tu ${c.tipo === 'CONSULTA' ? 'consulta' : 'reclamo'} de habeas data`,
          mensaje: d.respuesta.length > 160 ? `${d.respuesta.slice(0, 157)}…` : d.respuesta,
          enlace: '/autoservicio/juridica?vista=habeas-data',
          llamadoAccion: 'Leer la respuesta',
          evento: 'habeas_data_respuesta',
        }).catch(() => {})
      }
    }
    revalidatePath('/juridica')
    revalidatePath('/autoservicio/juridica')
    return { ok: true }
  },
)

/**
 * Registra un llamado de atención: medida correctiva, no una sanción.
 *
 * No abre descargos ni plazos —eso es lo que lo distingue del proceso
 * disciplinario (art. 115 CST, que exige oír al trabajador antes de sancionar)—.
 * Su valor está en quedar como antecedente: tres llamados por lo mismo son lo
 * que después sustenta que la falta fue reiterada. Por eso solo se notifica al
 * colaborador; no se le pide firma.
 */
export const crearLlamadoAtencion = accion(
  {
    modulo: 'juridica',
    accion: 'CREAR',
    schema: z.object({
      colaboradorId: z.uuid(),
      tipo: z.enum(['VERBAL', 'ESCRITO']),
      motivo: z.string().trim().min(3).max(200),
      detalle: z.string().max(2000).optional(),
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
  },
  async (d, usuario) => {
    const colab = await prisma.colaborador.findUniqueOrThrow({
      where: { id: d.colaboradorId },
      select: { nombres: true, tipoVinculo: true },
    })
    // El poder disciplinario es el indicio más fuerte de subordinación: dejarlo
    // registrado contra un contratista es prueba en contra en un pleito por
    // contrato realidad. El botón ya lo bloquea, pero la regla vive aquí.
    if (colab.tipoVinculo === 'OPS') {
      throw new ErrorNegocio('En prestación de servicios no se registran llamados de atención: los incumplimientos se manejan por las cláusulas del contrato.')
    }
    const ll = await dbAuditado.llamadoAtencion.create({
      data: {
        colaboradorId: d.colaboradorId,
        tipo: d.tipo,
        motivo: d.motivo,
        detalle: v(d.detalle),
        fecha: parseFechaISO(d.fecha)!,
        creadoPorId: usuario.id,
      },
    })
    const userId = await usuarioDeColaborador(d.colaboradorId)
    if (userId) {
      await avisar(userId, {
        evento: 'llamado_atencion',
        titulo: `Tienes un llamado de atención ${d.tipo === 'VERBAL' ? 'verbal' : 'escrito'}`,
        mensaje: `"${d.motivo}" · No es una sanción; queda en tu historial.`,
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: 'Ver mi historial',
      })
    }
    revalidatePath(`/colaboradores/${d.colaboradorId}`)
    revalidatePath('/juridica')
    return { id: ll.id }
  },
)

/**
 * Borra un llamado de atención registrado por equivocación.
 *
 * Se permite porque un llamado no tiene etapas ni actos del colaborador de por
 * medio: no hay nada que se pierda al borrarlo, salvo el antecedente mismo. La
 * auditoría conserva el rastro de quién lo quitó.
 */
export const eliminarLlamadoAtencion = accion(
  { modulo: 'juridica', accion: 'ELIMINAR', schema: z.object({ id: z.uuid() }) },
  async (d) => {
    const ll = await prisma.llamadoAtencion.findUniqueOrThrow({ where: { id: d.id }, select: { colaboradorId: true } })
    await dbAuditado.llamadoAtencion.delete({ where: { id: d.id } })
    revalidatePath(`/colaboradores/${ll.colaboradorId}`)
    revalidatePath('/juridica')
  },
)

/**
 * Deja constancia de que venció el plazo de descargos sin que el colaborador
 * respondiera, y con eso habilita la decisión.
 *
 * Sin esto el proceso quedaba trabado para siempre: registrar la decisión exige
 * que conste la etapa de descargos, y si la persona guarda silencio esa etapa
 * nunca llegaba. Legalmente es al revés — citado en debida forma y no
 * compareció, se deja constancia de la inasistencia y se continúa.
 *
 * Solo se permite DESPUÉS de que el plazo haya vencido de verdad. Cerrarlo
 * antes sería recortarle el derecho de defensa, que es justamente lo que hace
 * defendible la sanción.
 */
export const registrarVencimientoDescargos = accion(
  { modulo: 'juridica', accion: 'EDITAR', schema: z.object({ procesoId: z.uuid() }) },
  async ({ procesoId }) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({
      where: { id: procesoId },
      include: { etapas: true, colaborador: { select: { usuarioId: true } } },
    })
    if (proceso.cerrado) throw new ErrorNegocio('El proceso ya está cerrado.')
    if (proceso.etapa !== 'CITACION_DESCARGOS') {
      throw new ErrorNegocio('El proceso ya avanzó: esta constancia solo aplica mientras se esperan los descargos.')
    }
    if (proceso.etapas.some((e) => e.etapa === 'DESCARGOS')) {
      throw new ErrorNegocio('El colaborador ya presentó descargos.')
    }
    if (!proceso.fechaLimite) throw new ErrorNegocio('El proceso no tiene plazo registrado.')
    const hoy = hoyBogota()
    if (proceso.fechaLimite >= hoy) {
      throw new ErrorNegocio(
        `El plazo vence el ${formatFechaISO(proceso.fechaLimite)}. Hasta entonces el colaborador conserva su derecho a presentar descargos.`,
      )
    }

    // Se registra como etapa DESCARGOS porque eso es lo que ocupa ese lugar en
    // el expediente: el momento de defensa, ejercido o no. El detalle dice cuál
    // de los dos fue.
    const etapa = await dbAuditado.etapaProceso.create({
      data: {
        procesoId,
        etapa: 'DESCARGOS',
        fecha: hoy,
        detalle: `Venció el plazo de 5 días hábiles (${formatFechaISO(proceso.fechaLimite)}) sin que el colaborador presentara descargos. Se deja constancia y el proceso continúa.`,
      },
    })
    await dbAuditado.procesoDisciplinario.update({
      where: { id: procesoId },
      data: { etapa: 'DESCARGOS', fechaLimite: null },
    })
    if (proceso.colaborador.usuarioId) {
      await avisar(proceso.colaborador.usuarioId, {
        evento: 'disciplinario_avance',
        titulo: 'Venció tu plazo para presentar descargos',
        mensaje: `"${proceso.asunto}" · El proceso continúa; se te notificará la decisión.`,
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: 'Ver el proceso',
      })
    }
    revalidatePath(`/juridica/disciplinarios/${procesoId}`)
    revalidatePath('/autoservicio/disciplinarios')
    return { etapaId: etapa.id }
  },
)

/**
 * Convierte un llamado de atención en proceso disciplinario.
 *
 * Es el mismo expediente: conserva la fecha de apertura, los soportes y los
 * descargos que ya se dieron, y a partir de aquí habilita decisión, recurso y
 * acta. Reabrir el caso desde cero perdería esa historia, que es justamente lo
 * que sustenta que la falta fue reiterada o más grave de lo que parecía.
 *
 * No se pide volver a citar a descargos: el colaborador ya tuvo su oportunidad
 * de explicarse sobre estos mismos hechos. Si aparecen hechos nuevos, lo que
 * corresponde es abrir otro proceso, no escalar este.
 */
export const escalarAProcesoDisciplinario = accion(
  {
    modulo: 'juridica',
    accion: 'EDITAR',
    schema: z.object({ procesoId: z.uuid(), motivo: z.string().trim().min(5).max(1000) }),
  },
  async (d) => {
    const proceso = await prisma.procesoDisciplinario.findUniqueOrThrow({
      where: { id: d.procesoId },
      include: { etapas: true, colaborador: { select: { usuarioId: true, nombres: true } } },
    })
    if (proceso.clase !== 'LLAMADO_ATENCION') throw new ErrorNegocio('Esto ya es un proceso disciplinario.')
    if (proceso.cerrado) throw new ErrorNegocio('El llamado ya está cerrado: si la conducta se repitió, abre un proceso nuevo.')

    await dbAuditado.procesoDisciplinario.update({
      where: { id: d.procesoId },
      data: { clase: 'PROCESO' },
    })
    // Queda como actuación propia para que en el expediente se lea cuándo dejó
    // de ser un llamado y por qué.
    const etapa = await dbAuditado.etapaProceso.create({
      data: {
        procesoId: d.procesoId,
        etapa: proceso.etapa,
        fecha: hoyBogota(),
        detalle: `Escalado a proceso disciplinario: ${d.motivo}`,
      },
    })
    if (proceso.colaborador.usuarioId) {
      await avisar(proceso.colaborador.usuarioId, {
        evento: 'disciplinario_avance',
        titulo: 'Tu llamado de atención pasó a proceso disciplinario',
        mensaje: `"${proceso.asunto}" · ${d.motivo}`,
        enlace: '/autoservicio/disciplinarios',
        llamadoAccion: 'Ver el proceso',
      })
    }
    revalidatePath(`/juridica/disciplinarios/${d.procesoId}`)
    revalidatePath('/autoservicio/disciplinarios')
    revalidatePath(`/colaboradores/${proceso.colaboradorId}`)
    return { etapaId: etapa.id }
  },
)
