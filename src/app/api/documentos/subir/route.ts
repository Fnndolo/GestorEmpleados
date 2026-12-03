import { NextResponse, type NextRequest } from 'next/server'
import { headers } from 'next/headers'
import { obtenerSesion } from '@/server/sesion'
import { tienePermiso } from '@/server/sesion'
import { documentoDeSubidaPrevia, guardarDocumento } from '@/server/documentos'
import { z } from 'zod'
import { ejecutarConContexto } from '@/server/contexto'
import { prisma } from '@/lib/db'
import { avisarPorRol } from '@/server/notificaciones/avisar'
import { nombreCorto } from '@/lib/notificaciones/texto'
import { obtenerArchivoAdjunto, borrarPdfTemporal } from '@/server/archivos-temporales'
import { ErrorNegocio } from '@/server/accion'

export const runtime = 'nodejs'
const MAX_BYTES = 25 * 1024 * 1024 // 25 MB

export async function POST(req: NextRequest) {
  const usuario = await obtenerSesion()
  if (!usuario) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  let form: FormData
  try { form = await req.formData() }
  catch { return NextResponse.json({ error: 'No se recibió completo el archivo. Vuelve a enviarlo.' }, { status: 400 }) }
  const archivo = form.get('archivo')
  // Lo que pasa de 4 MB no cabe en el cuerpo de una función de Vercel: el
  // navegador lo deja antes en el depósito temporal y aquí llega su referencia.
  const archivoRef = String(form.get('archivoRef') ?? '')
  if (!(archivo instanceof File) && !archivoRef) {
    return NextResponse.json({ error: 'Falta el archivo' }, { status: 400 })
  }
  if (archivo instanceof File && archivo.size > MAX_BYTES) {
    return NextResponse.json({ error: 'El archivo supera 25 MB' }, { status: 413 })
  }

  const entidadTipo = String(form.get('entidadTipo') ?? '')
  const entidadId = String(form.get('entidadId') ?? '')
  const subidaId = String(form.get('subidaId') ?? '')
  if (subidaId && !z.uuid().safeParse(subidaId).success) {
    return NextResponse.json({ error: 'La referencia de subida no es válida. Vuelve a adjuntar el archivo.' }, { status: 400 })
  }
  if (!entidadTipo || !entidadId) {
    return NextResponse.json({ error: 'Faltan datos de la entidad' }, { status: 400 })
  }

  // Permiso: RR.HH./documentos, o el propio colaborador adjuntando a SU proceso disciplinario
  // (proceso o una de sus etapas: descargos, apelación), el soporte de SU solicitud de
  // autoservicio, la planilla PILA de SU cuenta de cobro o un documento a SU propia ficha.
  let permitido = tienePermiso(usuario, 'documentos', 'CREAR') || tienePermiso(usuario, 'colaboradores', 'EDITAR')
  // El decreto que sustenta un parámetro de nómina lo adjunta quien configura,
  // que no tiene por qué tener permiso sobre los documentos del personal.
  if (!permitido && entidadTipo === 'VigenciaParametro') {
    permitido = tienePermiso(usuario, 'configuracion', 'EDITAR')
  }
  // Las facturas de un cumpleaños las gestiona Bienestar, no el expediente del personal.
  if (!permitido && entidadTipo === 'CelebracionCumpleanos') {
    permitido = tienePermiso(usuario, 'bienestar', 'EDITAR')
  }
  let esAporteDelColaborador = false
  // Las excepciones "de dueño" exigen poder ACTUAR en autoservicio: un usuario
  // en Solo consulta (o con el rol "Consulta (retirado)") no puede subir nada.
  const puedeActuarEnAutoservicio = tienePermiso(usuario, 'autoservicio', 'CREAR')
  if (!permitido && puedeActuarEnAutoservicio && usuario.colaboradorId && entidadTipo === 'Colaborador' && entidadId === usuario.colaboradorId) {
    permitido = true
    esAporteDelColaborador = true
  }
  if (!permitido && puedeActuarEnAutoservicio && usuario.colaboradorId) {
    if (entidadTipo === 'ProcesoDisciplinario') {
      const proc = await prisma.procesoDisciplinario.findUnique({ where: { id: entidadId }, select: { colaboradorId: true } })
      if (proc?.colaboradorId === usuario.colaboradorId) permitido = true
    } else if (entidadTipo === 'EtapaProceso') {
      const etapa = await prisma.etapaProceso.findUnique({ where: { id: entidadId }, select: { proceso: { select: { colaboradorId: true } } } })
      if (etapa?.proceso.colaboradorId === usuario.colaboradorId) permitido = true
    } else if (entidadTipo === 'Solicitud') {
      const sol = await prisma.solicitud.findUnique({ where: { id: entidadId }, select: { colaboradorId: true } })
      if (sol?.colaboradorId === usuario.colaboradorId) permitido = true
    } else if (entidadTipo === 'Permiso') {
      // El comprobante de asistencia de SU permiso.
      const permiso = await prisma.permiso.findUnique({ where: { id: entidadId }, select: { colaboradorId: true } })
      if (permiso?.colaboradorId === usuario.colaboradorId) permitido = true
    } else if (entidadTipo === 'CuentaCobroOps') {
      // El contratista adjunta la planilla PILA a SU cuenta de cobro.
      const cuenta = await prisma.cuentaCobroOps.findUnique({
        where: { id: entidadId },
        select: { colaboradorId: true, contratoOps: { select: { colaboradorId: true } } },
      })
      const dueno = cuenta?.colaboradorId ?? cuenta?.contratoOps?.colaboradorId
      if (dueno === usuario.colaboradorId) permitido = true
    } else if (entidadTipo === 'CelebracionCumpleanos') {
      // El encargado sube las facturas del cumpleaños que tiene a cargo, mientras no esté cerrado.
      const cel = await prisma.celebracionCumpleanos.findUnique({ where: { id: entidadId }, select: { encargadoId: true, estado: true } })
      if (cel?.encargadoId === usuario.colaboradorId && cel.estado !== 'CERRADA') permitido = true
    }
  }
  if (!permitido) return NextResponse.json({ error: 'Sin permiso' }, { status: 403 })
  if (subidaId) {
    try {
      const previo = await documentoDeSubidaPrevia(subidaId, usuario.id, { entidadTipo, entidadId })
      // También cuando el temporal se retiró después de guardar y se perdió la respuesta.
      if (previo) return NextResponse.json({ ok: true, id: previo.id })
    } catch (error) {
      if (error instanceof ErrorNegocio) return NextResponse.json({ error: error.message }, { status: 409 })
      throw error
    }
  }

  let datosArchivo: { nombre: string; mimeType: string; contenido: Buffer }
  if (archivo instanceof File) {
    datosArchivo = { nombre: archivo.name, mimeType: archivo.type || 'application/octet-stream', contenido: Buffer.from(await archivo.arrayBuffer()) }
  } else {
    try {
      const a = await obtenerArchivoAdjunto({ pdfRef: archivoRef }, usuario.id)
      datosArchivo = { nombre: String(form.get('archivoNombre') ?? '') || a.nombre || 'documento', mimeType: a.mimeType, contenido: a.contenido }
    } catch (e) {
      return NextResponse.json({ error: e instanceof ErrorNegocio ? e.message : 'No se pudo leer el archivo subido.' }, { status: 400 })
    }
  }
  const hdrs = await headers()
  const ip = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null

  try {
    const doc = await ejecutarConContexto(
      { userId: usuario.id, userEmail: usuario.email, ip },
      () =>
        guardarDocumento(
          usuario,
          {
            subidaId: subidaId || undefined,
            entidadTipo,
            entidadId,
            tipoDocumentoId: (form.get('tipoDocumentoId') as string) || null,
            nombre: (form.get('nombre') as string) || datosArchivo.nombre,
            descripcion: (form.get('descripcion') as string) || null,
            fechaVencimiento: (form.get('fechaVencimiento') as string) || null,
            sedeId: (form.get('sedeId') as string) || null,
            // Solo Talento Humano lo oculta: lo que aporta el propio colaborador es suyo y lo ve.
            ocultoAutoservicio: !esAporteDelColaborador && form.get('ocultoAutoservicio') === '1',
          },
          datosArchivo,
        ),
    )
    // Documento aportado por el propio colaborador a su ficha: avisar a Talento
    // Humano para que lo revise y clasifique (queda auditado quién lo subió).
    if (archivoRef) await borrarPdfTemporal(archivoRef, usuario.id).catch(() => {})
    if (esAporteDelColaborador && !('reutilizado' in doc)) {
      const colab = await prisma.colaborador.findUnique({ where: { id: entidadId }, select: { nombres: true, apellidos: true } })
      await avisarPorRol(['Recursos Humanos', 'Administrador'], {
        evento: 'documento_aportado',
        colaboradorId: entidadId,
        titulo: `${nombreCorto(colab?.nombres, colab?.apellidos)} subió un documento`,
        mensaje: `"${doc.nombre}" · Revísalo y clasifícalo si corresponde.`,
        enlace: `/colaboradores/${entidadId}`,
        llamadoAccion: 'Ver el expediente',
      }).catch(() => {})
    }

    return NextResponse.json({ ok: true, id: doc.id })
  } catch (e) {
    if (e instanceof ErrorNegocio) return NextResponse.json({ error: e.message }, { status: 400 })
    console.error('Error subiendo documento:', e)
    return NextResponse.json({ error: 'No se pudo guardar el documento' }, { status: 500 })
  }
}
