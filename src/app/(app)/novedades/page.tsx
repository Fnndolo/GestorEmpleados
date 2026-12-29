import { requerirPermiso, tienePermiso } from '@/server/sesion'
import { prisma } from '@/lib/db'
import { BotonVolver } from '@/components/shell/volver'
import { NovedadesCliente, BuscadorNovedades } from './novedades-cliente'
import { filtroBusquedaColaborador, whereColaboradores } from '@/server/consultas/colaboradores'
import { formatFechaISO, formatFechaCorta, hoyBogota } from '@/lib/fechas'
import { situacionComprobante } from '@/lib/comprobante-permiso'
import Link from 'next/link'
import { Inbox } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { urlFoto } from '@/lib/foto'
import { filtrosRangoNovedades, leerRangoNovedades } from '@/lib/novedades-fechas'
import { FiltroFechasNovedades } from './filtro-fechas'
import { descifrarCampo } from '@/server/cifrado'

export const metadata = { title: 'Novedades · Smart Gadgets RH' }

export default async function NovedadesPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; desde?: string; hasta?: string }> }) {
  const usuario = await requerirPermiso('novedades', 'VER')
  const { tab = 'permisos', q = '', desde = '', hasta = '' } = await searchParams
  const fechas = filtrosRangoNovedades(desde, hasta)
  const errorFechas = leerRangoNovedades(desde, hasta).error
  const puedeCrear = tienePermiso(usuario, 'novedades', 'CREAR')
  const puedeEditar = tienePermiso(usuario, 'novedades', 'EDITAR')
  const puedeEliminar = tienePermiso(usuario, 'novedades', 'ELIMINAR')
  // El soporte de una incapacidad es dato de salud (Ley 1581): el enlace solo
  // se le muestra a quien tiene ese permiso (un jefe ve la incapacidad, no el certificado).
  const puedeVerSalud = tienePermiso(usuario, 'colaboradores_salud', 'VER')
  // Alcance del permiso de Novedades (un jefe: solo su equipo; sedes asignadas;
  // toda la empresa) + la sede activa + la búsqueda. Antes solo se filtraba por
  // sede, y un jefe veía las novedades de toda la empresa (incapacidades incluidas).
  const filtroColab = await whereColaboradores(usuario, filtroBusquedaColaborador(q), { modulo: 'novedades', accion: 'VER' })
  const filtroSede = { colaborador: filtroColab }
  const incCol = { colaborador: { select: { nombres: true, apellidos: true, id: true, fotoPath: true } } }

  // Acceso directo a la bandeja de aprobaciones para RRHH (icono junto al título):
  // la página vive en /autoservicio/aprobaciones (los jefes llegan por
  // Autoservicio), pero desde aquí se muestra el conteo de pendientes.
  const puedeAprobar = tienePermiso(usuario, 'autoservicio', 'APROBAR')
  const aprobacionesPendientes = puedeAprobar
    ? await prisma.solicitud.count({
        where: {
          estado: 'EN_APROBACION', pasos: { some: { estado: 'PENDIENTE' } },
          // Solo las de su alcance de aprobación (un jefe: su equipo).
          colaborador: await whereColaboradores(usuario, {}, { modulo: 'autoservicio', accion: 'APROBAR' }),
        },
      })
    : 0

  const [vacaciones, incapacidades, licencias, permisos, bonificaciones, horasExtra, sedes, areas] = await Promise.all([
    prisma.vacaciones.findMany({ where: { ...filtroSede, ...fechas.periodo }, include: incCol, orderBy: { creadoEn: 'desc' }, take: 100 }),
    prisma.incapacidad.findMany({ where: { ...filtroSede, ...fechas.periodo }, include: incCol, orderBy: { creadoEn: 'desc' }, take: 100 }),
    prisma.licencia.findMany({ where: { ...filtroSede, ...fechas.periodo }, include: incCol, orderBy: { creadoEn: 'desc' }, take: 100 }),
    prisma.permiso.findMany({ where: { ...filtroSede, ...fechas.puntual }, include: incCol, orderBy: { creadoEn: 'desc' }, take: 100 }),
    prisma.bonificacion.findMany({ where: { ...filtroSede, ...fechas.bonificacion }, include: incCol, orderBy: { creadoEn: 'desc' }, take: 100 }),
    // Horas extra autorizadas desde autoservicio (la autorización, no el pago).
    prisma.autorizacionHorasExtra.findMany({ where: { ...filtroSede, ...fechas.puntual }, include: incCol, orderBy: { fecha: 'desc' }, take: 100 }),
    // Para las vacaciones colectivas (toda la empresa, una sede o un área).
    prisma.sede.findMany({ where: { activa: true }, select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } }),
    prisma.area.findMany({ select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } }),
  ])

  // Soportes adjuntos por el empleado en la solicitud de autoservicio que originó la novedad
  const solicitudIds = [...vacaciones, ...incapacidades, ...permisos, ...horasExtra].map((x) => x.solicitudId).filter((id): id is string => !!id)
  const docs = solicitudIds.length
    ? await prisma.documento.findMany({ where: { entidadTipo: 'Solicitud', entidadId: { in: solicitudIds } }, select: { id: true, entidadId: true } })
    : []
  const docPorSolicitud = new Map<string, string>()
  for (const d of docs) if (!docPorSolicitud.has(d.entidadId)) docPorSolicitud.set(d.entidadId, d.id)
  const soporte = (solId: string | null) => (solId ? docPorSolicitud.get(solId) ?? null : null)

  // Comprobantes de asistencia subidos por el colaborador (entidadTipo "Permiso"): el más reciente de cada permiso.
  const docsComprobante = permisos.length
    ? await prisma.documento.findMany({
        where: { entidadTipo: 'Permiso', entidadId: { in: permisos.map((p) => p.id) } },
        orderBy: { creadoEn: 'desc' },
        select: { id: true, entidadId: true },
      })
    : []
  const comprobantePorPermiso = new Map<string, string>()
  for (const d of docsComprobante) if (!comprobantePorPermiso.has(d.entidadId)) comprobantePorPermiso.set(d.entidadId, d.id)
  const hoy = hoyBogota()

  // Soportes que adjuntó Talento Humano al registrar o editar (entidad "Incapacidad").
  const docsIncapacidad = incapacidades.length
    ? await prisma.documento.findMany({
        where: { entidadTipo: 'Incapacidad', entidadId: { in: incapacidades.map((x) => x.id) } },
        orderBy: { creadoEn: 'desc' },
        select: { id: true, entidadId: true },
      })
    : []
  const soporteIncapacidad = new Map<string, string>()
  for (const d of docsIncapacidad) if (!soporteIncapacidad.has(d.entidadId)) soporteIncapacidad.set(d.entidadId, d.id)

  const nombre = (c: { nombres: string; apellidos: string }) => `${c.nombres} ${c.apellidos}`

  return (
    <div className="max-w-7xl">
      <header className="mb-4 flex items-center gap-1.5 sm:gap-3" data-testid="cabecera-novedades">
        <div className="flex shrink-0 items-center gap-1">
          <BotonVolver className="-ml-2 h-8 w-6 sm:w-8" />
          <h1 className="whitespace-nowrap text-lg font-semibold tracking-tight sm:text-2xl">Novedades</h1>
        </div>
        <div className="min-w-0 flex-1 sm:max-w-sm"><BuscadorNovedades tab={tab} busqueda={q} /></div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <FiltroFechasNovedades key={`${desde}:${hasta}`} desde={desde} hasta={hasta} errorServidor={errorFechas} bonificaciones={tab === 'bonificaciones'} />
          {puedeAprobar && (
          // Bandeja de aprobaciones como icono, con el conteo encima (como la campana):
          // la tarjeta con texto ocupaba una fila entera aunque no hubiera nada pendiente.
          <Button asChild variant="outline" size="icon" className="relative size-8 rounded-md">
            <Link
              href="/autoservicio/aprobaciones"
              title={aprobacionesPendientes > 0 ? `${aprobacionesPendientes} por aprobar` : 'Bandeja de aprobaciones'}
              aria-label={aprobacionesPendientes > 0 ? `Bandeja de aprobaciones: ${aprobacionesPendientes} por aprobar` : 'Bandeja de aprobaciones'}
            >
              <Inbox className="size-5" />
              {aprobacionesPendientes > 0 && (
                <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-white">
                  {aprobacionesPendientes > 9 ? '9+' : aprobacionesPendientes}
                </span>
              )}
            </Link>
          </Button>
          )}
        </div>
      </header>
      <NovedadesCliente
        tab={tab}
        busqueda={q}
        desde={desde}
        hasta={hasta}
        puedeCrear={puedeCrear}
        puedeEditar={puedeEditar}
        puedeEliminar={puedeEliminar}
        catalogos={{ sedes, areas }}
        datos={{
          vacaciones: vacaciones.map((x) => ({
            id: x.id, colaborador: nombre(x.colaborador), colaboradorId: x.colaborador.id, fotoUrl: urlFoto(x.colaborador.id, x.colaborador.fotoPath, true),
            fechaInicio: formatFechaISO(x.fechaInicio), fechaFin: formatFechaISO(x.fechaFin), dias: Number(x.diasHabiles), estado: x.estado,
            observaciones: x.observaciones, desdeAutoservicio: !!x.solicitudId, soporteDocId: soporte(x.solicitudId),
            // Interrumpidas (RIT art. 36): la constancia queda en las observaciones y es lo que permite reanudarlas.
            interrumpidas: x.observaciones?.includes('RIT art. 36') === true && !x.observaciones.startsWith('Reanudación'),
            pagadasAnticipado: !!x.pagoAnticipadoPeriodoId,
          })),
          incapacidades: incapacidades.map((x) => {
            const doc = soporteIncapacidad.get(x.id) ?? soporte(x.solicitudId)
            return {
              id: x.id, colaborador: nombre(x.colaborador), colaboradorId: x.colaborador.id, fotoUrl: urlFoto(x.colaborador.id, x.colaborador.fotoPath, true),
              tipo: x.tipo, fechaInicio: formatFechaISO(x.fechaInicio), fechaFin: formatFechaISO(x.fechaFin), dias: x.dias,
              entidad: x.entidad, diagnosticoCie10: puedeVerSalud ? descifrarCampo(x.diagnosticoCie10) : null, esProrroga: x.esProrroga, observaciones: x.observaciones,
              desdeAutoservicio: !!x.solicitudId, soporteDocId: puedeVerSalud ? doc : null, conSoporte: !!doc,
            }
          }),
          licencias: licencias.map((x) => ({ id: x.id, colaborador: nombre(x.colaborador), colaboradorId: x.colaborador.id, fotoUrl: urlFoto(x.colaborador.id, x.colaborador.fotoPath, true), tipo: x.tipo, fechaInicio: formatFechaISO(x.fechaInicio), fechaFin: formatFechaISO(x.fechaFin), dias: x.dias, remunerada: x.remunerada, desdeAutoservicio: !!x.solicitudId })),
          permisos: permisos.map((x) => ({
            id: x.id, colaborador: nombre(x.colaborador), colaboradorId: x.colaborador.id, fotoUrl: urlFoto(x.colaborador.id, x.colaborador.fotoPath, true),
            fecha: formatFechaISO(x.fecha), diaCompleto: x.diaCompleto, horas: x.horas ? Number(x.horas) : null, motivo: x.motivo,
            horaInicio: x.horaInicio, horaFin: x.horaFin, remunerado: x.remunerado,
            desdeAutoservicio: !!x.solicitudId, soporteDocId: soporte(x.solicitudId),
            comprobante: {
              situacion: situacionComprobante(x.comprobanteEstado, x.comprobanteVence, hoy),
              vence: x.comprobanteVence ? formatFechaCorta(x.comprobanteVence) : null,
              entregadoEn: x.comprobanteEntregadoEn ? formatFechaCorta(x.comprobanteEntregadoEn) : null,
              nota: x.comprobanteNota,
              docId: comprobantePorPermiso.get(x.id) ?? null,
            },
          })),
          horasExtra: horasExtra.map((x) => ({
            id: x.id, colaborador: nombre(x.colaborador), colaboradorId: x.colaborador.id, fotoUrl: urlFoto(x.colaborador.id, x.colaborador.fotoPath, true),
            fecha: formatFechaISO(x.fecha), horaInicio: x.horaInicio, horaFin: x.horaFin, horas: Number(x.horas),
            motivo: x.motivo, posterior: x.posterior, soporteDocId: soporte(x.solicitudId),
          })),
          bonificaciones: bonificaciones.map((x) => ({
            id: x.id, colaborador: nombre(x.colaborador), colaboradorId: x.colaborador.id, fotoUrl: urlFoto(x.colaborador.id, x.colaborador.fotoPath, true),
            concepto: x.concepto, valor: Number(x.valor), constitutivoSalario: x.constitutivoSalario, estadoPago: x.estadoPago,
            fechaPago: x.fechaPago ? formatFechaISO(x.fechaPago) : null, observaciones: x.observaciones, pagadaPorNomina: !!x.periodoId,
          })),
        }}
      />
    </div>
  )
}
