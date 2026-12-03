'use client'

import { reducirImagen } from '@/lib/reducir-imagen'
import { useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ChevronDown, Eye, CalendarRange, Clock, ClockPlus, HeartPulse, FileBadge, FileCheck, TriangleAlert, Check, X, CircleDashed, CalendarClock, Paperclip, FileUp, Pencil, Ban } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { VisorPdf } from '@/components/documentos/visor-pdf'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { Pill, type PillTone } from '@/components/ui-kit'
import type { SituacionComprobante } from '@/lib/comprobante-permiso'
import { responderContrapropuesta, corregirMiSoporte, entregarComprobantePermiso, cancelarSolicitud } from './acciones'
import { NuevaSolicitud, type EdicionPermiso } from './nueva-solicitud'
import { idSubidaDocumento, subirDocumentoForm } from '@/lib/subir-documento'
import { mensajeErrorSubida } from '@/lib/errores-subida'

/** El estado se lee de un vistazo por color, no solo por texto. */
const TONO_ESTADO: Record<string, PillTone> = {
  APROBADA: 'ok', DISFRUTADA: 'ok',
  EN_APROBACION: 'warn', PENDIENTE: 'warn', SOLICITADA: 'warn',
  EN_NEGOCIACION: 'accent',
  DEVUELTA: 'warn',
  EN_DISFRUTE: 'info',
  RECHAZADA: 'bad',
  CANCELADA: 'muted', REGISTRADA: 'muted',
}

/** Ícono por tipo de solicitud: los mismos de las tarjetas de trámites, en tinta. El color lo lleva solo el estado. */
const ICONO_SOL: Record<string, React.ElementType> = {
  VACACIONES: CalendarRange,
  PERMISO: Clock,
  HORAS_EXTRA: ClockPlus,
  INCAPACIDAD: HeartPulse,
  LICENCIA: CalendarClock,
  CERTIFICACION_LABORAL: FileBadge,
  OTRA: FileCheck,
}

export type PasoItem = {
  rol: string
  estado: string // PENDIENTE | APROBADO | RECHAZADO | ...
  comentario: string | null
  decididoEn: string | null
}

export type SolicitudItem = {
  id: string
  tipo: string
  estado: string
  estadoEtiqueta: string
  etiqueta: string
  creadoEn: string
  resultado: string | null
  certId: string | null
  /** Detalle ya formateado en el servidor: pares etiqueta → valor. */
  campos: { label: string; valor: string }[]
  advertencias: string[]
  pasos: PasoItem[]
  /** Contrapropuesta de fechas del jefe pendiente de respuesta (solo vacaciones EN_NEGOCIACION). */
  contrapropuesta: { fechaInicio: string; fechaFin: string; comentario: string | null } | null
  /** Liquidación del pago de vacaciones aprobadas (cifras ya formateadas en COP). */
  liquidacion: { filas: { label: string; valor: string }[]; total: string } | null
  /** Comprobante de asistencia del permiso; null cuando no se exige. */
  comprobante?: ComprobanteItem | null
  /** "Programada por la empresa" cuando la novedad no nació de una solicitud propia. */
  origen?: string | null
  /** Datos para corregir el permiso; null cuando ya no se puede (alguien decidió o no es permiso). */
  edicion?: EdicionPermiso | null
  /** Nadie la ha resuelto todavía: el colaborador la puede retirar. */
  cancelable?: boolean
  /** Soportes que se adjuntaron a la solicitud (cita, incapacidad, licencia…). */
  soportes?: { id: string; nombre: string; esImagen: boolean }[]
  /** Se esperaba soporte (EPS/ARL o el de la licencia) y aún no hay ninguno. */
  sinSoporte?: boolean
  /** Sigue abierta (nadie la resolvió): el soporte se puede adjuntar desde aquí. */
  adjuntarSoporte?: boolean
  /** De la última semana o todavía abierta: se ve sin pulsar "Ver más". */
  reciente?: boolean
}

export type ComprobanteItem = {
  permisoId: string
  situacion: SituacionComprobante
  /** Fecha límite ya formateada ("17 sep 2026"). */
  vence: string | null
  /** Motivo con que Talento Humano lo devolvió, u observación al aceptarlo. */
  nota: string | null
  /** Último archivo subido. */
  docId: string | null
}

const ESTADO_PASO: Record<string, { label: string; icono: React.ElementType; clase: string }> = {
  APROBADO: { label: 'Aprobado', icono: Check, clase: 'text-emerald-600 dark:text-emerald-400' },
  RECHAZADO: { label: 'Rechazado', icono: X, clase: 'text-rose-600 dark:text-rose-400' },
  PENDIENTE: { label: 'Pendiente', icono: CircleDashed, clase: 'text-amber-600 dark:text-amber-400' },
}

/**
 * Lista de solicitudes del colaborador con detalle expandible (acordeón):
 * al presionar una fila se abre su detalle y se cierra la que estuviera abierta.
 */
/** Etiquetas de texto libre: van a lo ancho y recortadas, no en media columna. */
const CAMPOS_LARGOS = new Set(['Motivo', 'Observaciones', 'Dirigida a', 'Entidad'])

function CampoLargo({ label, valor }: { label: string; valor: string }) {
  const [abierto, setAbierto] = useState(false)
  // Por debajo de esto cabe en dos líneas de móvil: no vale la pena el botón.
  const largo = valor.length > 90
  return (
    <div className="col-span-full min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn('text-sm', largo && !abierto && 'line-clamp-2')}>{valor}</dd>
      {largo && (
        <button type="button" onClick={() => setAbierto((v) => !v)} className="mt-0.5 text-xs font-medium text-primary hover:underline">
          {abierto ? 'Ver menos' : 'Ver más'}
        </button>
      )}
    </div>
  )
}

/** Archivos elegidos para un soporte, cada uno con su X para quitarlo. */
function ArchivosSoporte({ archivos, onQuitar }: { archivos: File[]; onQuitar: (i: number) => void }) {
  if (archivos.length === 0) return null
  return (
    <ul className="space-y-1 rounded-lg border bg-card p-2">
      {archivos.map((a, i) => (
        <li key={`${a.name}-${i}`} className="flex items-center gap-2">
          <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{a.name}</span>
          <button type="button" aria-label={`Quitar ${a.name}`} className="shrink-0 text-destructive" onClick={() => onQuitar(i)}>
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}

export function MisSolicitudes({ solicitudes }: { solicitudes: SolicitudItem[] }) {
  const router = useRouter()
  const [abierta, setAbierta] = useState<string | null>(null)
  const [respondiendo, setRespondiendo] = useState<string | null>(null)
  const [rechazando, setRechazando] = useState<string | null>(null) // solicitudId con el motivo abierto
  const [motivoRechazo, setMotivoRechazo] = useState('')
  // Soporte de una solicitud: la devuelta por soporte insuficiente (corrección) o
  // la radicada sin soporte (se adjunta después). Un solo selector para toda la
  // lista: se recuerda para qué solicitud se abrió y los archivos se acumulan.
  const inputSoporte = useRef<HTMLInputElement>(null)
  const [soportePara, setSoportePara] = useState<string | null>(null)
  const [archivosSoporte, setArchivosSoporte] = useState<{ solicitudId: string; files: File[] } | null>(null)
  const [corrigiendo, setCorrigiendo] = useState<string | null>(null)
  // Comprobante de asistencia de un permiso. Un solo selector de archivo para toda
  // la lista: se recuerda para qué permiso se abrió, así el archivo elegido no se
  // le cuelga a otro ítem.
  const inputComprobante = useRef<HTMLInputElement>(null)
  const [comprobantePara, setComprobantePara] = useState<string | null>(null)
  // Un comprobante puede ser varios archivos (la cita y la constancia, o las dos caras).
  const [archivosComprobante, setArchivosComprobante] = useState<{ permisoId: string; files: File[] } | null>(null)
  const [enviandoComprobante, setEnviandoComprobante] = useState<string | null>(null)
  const subidos = useRef(new WeakMap<File, Set<string>>())

  async function subirSoporte(file: File, entidadTipo: 'Solicitud' | 'Permiso', entidadId: string, nombre: string) {
    const destino = `${entidadTipo}:${entidadId}`
    if (subidos.current.get(file)?.has(destino)) return
    const fd = new FormData()
    fd.append('archivo', await reducirImagen(file))
    fd.append('subidaId', idSubidaDocumento(file, entidadTipo, entidadId))
    fd.append('entidadTipo', entidadTipo)
    fd.append('entidadId', entidadId)
    fd.append('nombre', nombre)
    const up = await subirDocumentoForm(fd)
    if (!up.ok) {
      const datos = await up.json().catch(() => null) as { error?: string } | null
      throw new Error(datos?.error ?? `No se pudo subir ${file.name}.`)
    }
    const destinos = subidos.current.get(file) ?? new Set<string>()
    destinos.add(destino)
    subidos.current.set(file, destinos)
  }

  async function enviarComprobante(permisoId: string) {
    if (archivosComprobante?.permisoId !== permisoId || archivosComprobante.files.length === 0) { toast.error('Adjunta el comprobante de asistencia.'); return }
    setEnviandoComprobante(permisoId)
    try {
      for (const file of archivosComprobante.files) {
        await subirSoporte(file, 'Permiso', permisoId, `Comprobante de asistencia — ${file.name}`)
      }
      const res = await entregarComprobantePermiso({ permisoId })
      if (!res.ok) throw new Error(res.error)
      toast.success('Comprobante enviado. Talento Humano lo verificará.')
      setArchivosComprobante(null)
      router.refresh()
    } catch (e) {
      toast.error(mensajeErrorSubida(e))
    } finally {
      setEnviandoComprobante(null)
    }
  }

  /** Sube los archivos elegidos a la solicitud y avisa al servidor. `corregido` = venía DEVUELTA. */
  async function enviarSoporte(solicitudId: string, corregido: boolean) {
    if (archivosSoporte?.solicitudId !== solicitudId || archivosSoporte.files.length === 0) {
      toast.error(corregido ? 'Adjunta el soporte corregido.' : 'Adjunta el soporte.'); return
    }
    setCorrigiendo(solicitudId)
    try {
      for (const file of archivosSoporte.files) {
        await subirSoporte(file, 'Solicitud', solicitudId, `${corregido ? 'Soporte corregido' : 'Soporte solicitud'} — ${file.name}`)
      }
      const res = await corregirMiSoporte({ solicitudId })
      if (!res.ok) throw new Error(res.error)
      toast.success(corregido
        ? 'Soporte enviado. Talento Humano lo validará sobre esta misma solicitud.'
        : 'Soporte adjuntado. Le avisamos a quien tiene tu solicitud.')
      setArchivosSoporte(null)
      router.refresh()
    } catch (e) {
      toast.error(mensajeErrorSubida(e))
    } finally {
      setCorrigiendo(null)
    }
  }

  const [editando, setEditando] = useState<EdicionPermiso | null>(null)
  // Solicitud que se está por cancelar (con su nombre, para la confirmación).
  const [cancelando, setCancelando] = useState<SolicitudItem | null>(null)
  const [enCancelacion, setEnCancelacion] = useState(false)

  async function cancelar() {
    if (!cancelando) return
    setEnCancelacion(true)
    const res = await cancelarSolicitud({ id: cancelando.id })
    setEnCancelacion(false)
    if (res.ok) { toast.success('Solicitud cancelada.'); setCancelando(null); router.refresh() } else toast.error(res.error)
  }
  // Lo viejo se pliega: la lista muestra la semana y lo abierto; "Ver más" trae el resto.
  const [verTodo, setVerTodo] = useState(false)
  const visibles = verTodo ? solicitudes : solicitudes.filter((s) => s.reciente !== false)
  const ocultas = solicitudes.length - visibles.length

  async function responder(solicitudId: string, aceptar: boolean) {
    setRespondiendo(solicitudId)
    const res = await responderContrapropuesta({
      solicitudId, aceptar,
      comentario: !aceptar && motivoRechazo.trim() ? motivoRechazo.trim() : undefined,
    })
    setRespondiendo(null)
    if (res.ok) {
      toast.success(aceptar
        ? 'Fechas concertadas. Tu solicitud sigue su trámite.'
        : 'Le avisamos a tu jefe; la solicitud vuelve a su bandeja con tus fechas originales.')
      setRechazando(null); setMotivoRechazo('')
      router.refresh()
    } else toast.error(res.error)
  }

  return (
    <Card><CardContent className="divide-y p-0">
      {/* Selector de archivo de los comprobantes. Con el atributo `hidden` (no la
          clase) para que divide-y no le pinte un borde encima al primer ítem. */}
      <input
        ref={inputComprobante}
        type="file"
        accept="image/*,application/pdf"
        multiple
        hidden
        onChange={(e) => {
          const nuevos = Array.from(e.target.files ?? [])
          if (nuevos.length > 0 && comprobantePara) {
            // Se acumulan: elegir otra vez agrega, no reemplaza.
            setArchivosComprobante((prev) =>
              prev?.permisoId === comprobantePara ? { permisoId: comprobantePara, files: [...prev.files, ...nuevos] } : { permisoId: comprobantePara, files: nuevos },
            )
          }
          e.target.value = ''
        }}
      />
      {/* Selector de archivo de los soportes (corrección o adjuntado después). */}
      <input
        ref={inputSoporte}
        type="file"
        accept="image/*,application/pdf"
        multiple
        hidden
        onChange={(e) => {
          const nuevos = Array.from(e.target.files ?? [])
          if (nuevos.length > 0 && soportePara) {
            setArchivosSoporte((prev) =>
              prev?.solicitudId === soportePara ? { solicitudId: soportePara, files: [...prev.files, ...nuevos] } : { solicitudId: soportePara, files: nuevos },
            )
          }
          e.target.value = ''
        }}
      />
      {visibles.length === 0 && (
        <p className="p-4 text-center text-sm text-muted-foreground">Nada nuevo esta semana.</p>
      )}
      {visibles.map((s) => {
        const Icono = ICONO_SOL[s.tipo] ?? ICONO_SOL.OTRA
        const expandida = abierta === s.id
        return (
          <div key={s.id}>
            <button
              type="button"
              onClick={() => setAbierta(expandida ? null : s.id)}
              aria-expanded={expandida}
              className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground text-background">
                <Icono className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{s.etiqueta}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {s.creadoEn}{s.origen ? ` · ${s.origen}` : ''}{s.resultado && !s.certId && !expandida ? ` · ${s.resultado}` : ''}
                </p>
              </div>
              {s.sinSoporte && <Pill tone="warn">Sin soporte</Pill>}
              <Pill tone={TONO_ESTADO[s.estado] ?? 'muted'}>{s.estadoEtiqueta}</Pill>
              <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', expandida && 'rotate-180')} />
            </button>

            {expandida && (
              <div className="space-y-3 border-t border-dashed bg-muted/20 px-4 py-3 animate-in fade-in slide-in-from-top-1 duration-150">
                {/* Mientras nadie decida, el permiso se corrige aquí mismo, y
                    cualquier solicitud sin resolver se puede retirar. */}
                {(s.edicion || s.cancelable) && (
                  <div className="flex flex-wrap justify-end gap-2">
                    {s.cancelable && (
                      <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => setCancelando(s)}>
                        <Ban className="size-4" /> Cancelar solicitud
                      </Button>
                    )}
                    {s.edicion && (
                      <Button size="sm" onClick={() => setEditando(s.edicion!)}>
                        <Pencil className="size-4" /> Editar permiso
                      </Button>
                    )}
                  </div>
                )}
                {s.campos.length > 0 && (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                    {s.campos.map((cpo) => CAMPOS_LARGOS.has(cpo.label) ? (
                      <CampoLargo key={cpo.label} label={cpo.label} valor={cpo.valor} />
                    ) : (
                      <div key={cpo.label} className="min-w-0">
                        <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{cpo.label}</dt>
                        <dd className="text-sm">{cpo.valor}</dd>
                      </div>
                    ))}
                  </dl>
                )}

                {s.advertencias.length > 0 && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <ul className="space-y-1">
                      {s.advertencias.map((a, i) => <li key={i}>{a}</li>)}
                    </ul>
                  </div>
                )}

                {s.liquidacion && (
                  <div>
                    <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Liquidación del pago (RIT art. 42)</p>
                    <div className="overflow-hidden rounded-lg border bg-card">
                      <dl className="divide-y">
                        {s.liquidacion.filas.map((f) => (
                          <div key={f.label} className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm">
                            <dt className="text-muted-foreground">{f.label}</dt>
                            <dd className="tabular-nums">{f.valor}</dd>
                          </div>
                        ))}
                        <div className="flex items-center justify-between gap-3 bg-emerald-500/8 px-3 py-2 text-sm">
                          <dt className="font-bold">Total a pagar</dt>
                          <dd className="font-bold tabular-nums text-emerald-700 dark:text-emerald-400">{s.liquidacion.total}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                )}

                {s.pasos.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Estado del trámite</p>
                    <ul className="space-y-1.5">
                      {s.pasos.map((p, i) => {
                        const e = ESTADO_PASO[p.estado] ?? ESTADO_PASO.PENDIENTE
                        const IconoPaso = e.icono
                        return (
                          <li key={i} className="flex items-start gap-2 text-sm">
                            <IconoPaso className={cn('mt-0.5 size-4 shrink-0', e.clase)} />
                            <div className="min-w-0">
                              <p>
                                {p.rol} — <span className={cn('font-medium', e.clase)}>{e.label}</span>
                                {p.decididoEn && <span className="text-xs text-muted-foreground"> · {p.decididoEn}</span>}
                              </p>
                              {p.comentario && <p className="text-xs text-muted-foreground">&ldquo;{p.comentario}&rdquo;</p>}
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )}

                {/* Los soportes que se enviaron con la solicitud: antes no se veían
                    desde aquí y la persona no sabía si habían quedado adjuntos. */}
                {s.soportes && s.soportes.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Soporte{s.soportes.length > 1 ? 's' : ''} enviado{s.soportes.length > 1 ? 's' : ''}
                    </p>
                    <ul className="divide-y rounded-lg border bg-card px-3">
                      {s.soportes.map((d) => (
                        <li key={d.id} className="flex items-center gap-2.5 py-1.5 text-sm">
                          <Paperclip className="size-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{d.nombre}</span>
                          <VisorPdf documentoId={d.id} titulo={d.nombre} mimeType={d.esImagen ? 'image/*' : 'application/pdf'} className={buttonVariants({ size: 'sm' }) + ' shrink-0'}>
                            Ver
                          </VisorPdf>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {s.comprobante && (s.comprobante.situacion === 'ENTREGADO' || s.comprobante.situacion === 'VERIFICADO') && (
                  <div>
                    <p className="mb-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Comprobante de asistencia</p>
                    <p className="text-sm">
                      {s.comprobante.situacion === 'ENTREGADO' ? 'Entregado, en verificación por Talento Humano' : 'Verificado por Talento Humano'}
                      {s.comprobante.situacion === 'VERIFICADO' && s.comprobante.nota ? ` · "${s.comprobante.nota}"` : ''}
                      {s.comprobante.docId && (
                        <>
                          {' · '}
                          <VisorPdf documentoId={s.comprobante.docId} titulo="Comprobante del permiso" className="text-primary hover:underline">
                            ver archivo
                          </VisorPdf>
                        </>
                      )}
                    </p>
                  </div>
                )}

                {s.resultado && !s.certId && (
                  <div>
                    <p className="mb-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Resultado</p>
                    <p className="text-sm">{s.resultado}</p>
                  </div>
                )}

                {s.certId && (
                  <VisorPdf documentoId={s.certId} titulo="Certificación" mimeType="application/pdf" className={buttonVariants({ size: 'sm' })}>
                    <Eye className="size-4" /> Ver certificación
                  </VisorPdf>
                )}
              </div>
            )}

            {/* Lo que pide acción va DEBAJO del detalle: al desplegar, baja con él. */}
            <div className={cn('empty:hidden', expandida && 'pt-3')}>
              {/* Licencia o incapacidad devuelta por soporte insuficiente: se corrige aquí mismo, sin crear otra solicitud. */}
              {s.estado === 'DEVUELTA' && (
                <div className="mx-3 mb-3 space-y-2.5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
                  <div className="flex items-start gap-2">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                    <div>
                      <p className="text-[13px] font-medium">El soporte no pudo validarse</p>
                      <p className="mt-0.5 text-muted-foreground">
                        {s.resultado?.replace(/^Soporte no validado:\s*/, '') ?? 'Adjunta el soporte que acredite el hecho.'}
                      </p>
                      <p className="mt-0.5 text-muted-foreground">Sigue abierta: sube el soporte corregido y vuelve a validación.</p>
                    </div>
                  </div>
                  <ArchivosSoporte
                    archivos={archivosSoporte?.solicitudId === s.id ? archivosSoporte.files : []}
                    onQuitar={(i) => setArchivosSoporte((prev) => prev ? { ...prev, files: prev.files.filter((_, j) => j !== i) } : prev)}
                  />
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button size="sm" onClick={() => { setSoportePara(s.id); inputSoporte.current?.click() }} disabled={corrigiendo !== null}>
                      <Paperclip className="size-4" /> Adjuntar soporte
                    </Button>
                    <Button size="sm" onClick={() => enviarSoporte(s.id, true)} disabled={corrigiendo !== null || archivosSoporte?.solicitudId !== s.id || archivosSoporte.files.length === 0}>
                      {corrigiendo === s.id ? <Spinner /> : <FileUp className="size-4" />} Enviar corrección
                    </Button>
                  </div>
                </div>
              )}

              {/* Radicada sin soporte (incapacidad o licencia que lo pide) y aún abierta:
                  se adjunta aquí mismo, sin crear otra solicitud. */}
              {s.estado !== 'DEVUELTA' && s.sinSoporte && s.adjuntarSoporte && (
                <div className="mx-3 mb-3 space-y-2.5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
                  <div className="flex items-start gap-2">
                    <Paperclip className="mt-0.5 size-4 shrink-0" />
                    <div>
                      <p className="text-[13px] font-medium">Falta el soporte</p>
                      <p className="mt-0.5 text-muted-foreground">
                        {s.tipo === 'INCAPACIDAD' ? 'Adjunta el soporte de la EPS/ARL' : 'Adjunta el soporte de la licencia'} cuando lo tengas; la solicitud sigue su trámite mientras tanto.
                      </p>
                    </div>
                  </div>
                  <ArchivosSoporte
                    archivos={archivosSoporte?.solicitudId === s.id ? archivosSoporte.files : []}
                    onQuitar={(i) => setArchivosSoporte((prev) => prev ? { ...prev, files: prev.files.filter((_, j) => j !== i) } : prev)}
                  />
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button size="sm" onClick={() => { setSoportePara(s.id); inputSoporte.current?.click() }} disabled={corrigiendo !== null}>
                      <Paperclip className="size-4" /> Adjuntar soporte
                    </Button>
                    <Button size="sm" onClick={() => enviarSoporte(s.id, false)} disabled={corrigiendo !== null || archivosSoporte?.solicitudId !== s.id || archivosSoporte.files.length === 0}>
                      {corrigiendo === s.id ? <Spinner /> : <FileUp className="size-4" />} Enviar
                    </Button>
                  </div>
                </div>
              )}

              {/* Comprobante de asistencia pendiente (o vencido): exige acción, así que se ve sin expandir. */}
              {s.comprobante && (s.comprobante.situacion === 'PENDIENTE' || s.comprobante.situacion === 'VENCIDO') && (
                <div
                  className={cn(
                    'mx-3 mb-3 space-y-2.5 rounded-lg border p-3 text-xs',
                    s.comprobante.situacion === 'VENCIDO' ? 'border-rose-500/40 bg-rose-500/5' : 'border-foreground/20 bg-muted/40',
                  )}
                >
                  <div className="flex items-start gap-2">
                    {s.comprobante.situacion === 'VENCIDO'
                      ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      : <FileCheck className="mt-0.5 size-4 shrink-0" />}
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium">
                        {s.comprobante.situacion === 'VENCIDO' ? 'Venció el plazo del comprobante de asistencia' : 'Sube el comprobante de asistencia'}
                      </p>
                      <p className="mt-0.5 text-muted-foreground">
                        {s.comprobante.situacion === 'VENCIDO'
                          ? `El plazo era hasta el ${s.comprobante.vence ?? '—'} · Súbelo cuanto antes.`
                          : `Cita, diligencia o trámite${s.comprobante.vence ? ` · hasta el ${s.comprobante.vence}` : ''}.`}
                      </p>
                      {s.comprobante.nota && (
                        <p className="mt-0.5 text-muted-foreground">Talento Humano no aceptó el anterior: &ldquo;{s.comprobante.nota}&rdquo;</p>
                      )}
                    </div>
                  </div>
                  {/* Los archivos elegidos, cada uno con su X; y una sola fila: el
                      clip (solo icono, se pueden agregar varios) y Enviar. */}
                  {archivosComprobante?.permisoId === s.comprobante.permisoId && archivosComprobante.files.length > 0 && (
                    <ul className="space-y-1 rounded-lg border bg-card p-2">
                      {archivosComprobante.files.map((a, i) => (
                        <li key={`${a.name}-${i}`} className="flex items-center gap-2">
                          <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{a.name}</span>
                          <button
                            type="button"
                            aria-label={`Quitar ${a.name}`}
                            className="shrink-0 text-destructive"
                            onClick={() => setArchivosComprobante((prev) => prev ? { ...prev, files: prev.files.filter((_, j) => j !== i) } : prev)}
                          >
                            <X className="size-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      size="sm" disabled={enviandoComprobante !== null}
                      aria-label="Adjuntar comprobante" title="Adjuntar comprobante (puedes elegir varios)"
                      onClick={() => { setComprobantePara(s.comprobante!.permisoId); inputComprobante.current?.click() }}
                    >
                      <Paperclip className="size-4" />
                    </Button>
                    <Button
                      size="sm"
                      disabled={enviandoComprobante !== null || archivosComprobante?.permisoId !== s.comprobante.permisoId || archivosComprobante.files.length === 0}
                      onClick={() => enviarComprobante(s.comprobante!.permisoId)}
                    >
                      {enviandoComprobante === s.comprobante.permisoId ? <Spinner /> : <FileUp className="size-4" />} Enviar
                    </Button>
                  </div>
                </div>
              )}

              {/* Contrapropuesta del jefe: exige respuesta, así que se ve sin expandir. */}
              {s.estado === 'EN_NEGOCIACION' && s.contrapropuesta && (
                <div className="mx-3 mb-3 space-y-2.5 rounded-lg border border-foreground/20 bg-muted/40 p-3 text-xs">
                  <div className="flex items-start gap-2">
                    <CalendarClock className="mt-0.5 size-4 shrink-0" />
                    <div>
                      <p className="text-[13px] font-medium">Tu jefe propone otras fechas</p>
                      <p className="mt-0.5 text-sm">
                        Del <strong>{s.contrapropuesta.fechaInicio}</strong> al <strong>{s.contrapropuesta.fechaFin}</strong>
                      </p>
                      {s.contrapropuesta.comentario && (
                        <p className="mt-0.5 text-muted-foreground">&ldquo;{s.contrapropuesta.comentario}&rdquo;</p>
                      )}
                    </div>
                  </div>

                  {rechazando === s.id ? (
                    <div className="space-y-2">
                      <Textarea
                        rows={2}
                        placeholder="Motivo del rechazo (opcional)"
                        value={motivoRechazo}
                        onChange={(e) => setMotivoRechazo(e.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => { setRechazando(null); setMotivoRechazo('') }}>Cancelar</Button>
                        <Button size="sm" onClick={() => responder(s.id, false)} disabled={respondiendo === s.id}>
                          {respondiendo === s.id ? <Spinner /> : <X className="size-4" />} Rechazar contrapropuesta
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex justify-end gap-2">
                      <Button size="sm" onClick={() => setRechazando(s.id)} disabled={respondiendo === s.id}>
                        <X className="size-4" /> Rechazar
                      </Button>
                      <Button size="sm" onClick={() => responder(s.id, true)} disabled={respondiendo === s.id}>
                        {respondiendo === s.id ? <Spinner /> : <Check className="size-4" />} Aceptar fechas
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )
      })}
      {(ocultas > 0 || (verTodo && solicitudes.some((s) => s.reciente === false))) && (
        <button
          type="button"
          onClick={() => setVerTodo((v) => !v)}
          className="flex w-full items-center justify-center gap-1.5 p-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        >
          {verTodo ? 'Ver menos' : `Ver más (${ocultas} anterior${ocultas === 1 ? '' : 'es'})`}
          <ChevronDown className={cn('size-4 transition-transform', verTodo && 'rotate-180')} />
        </button>
      )}
      {editando && <NuevaSolicitud tipoInicial="PERMISO" edicion={editando} onClose={() => setEditando(null)} />}
      <AlertDialog open={!!cancelando} onOpenChange={(o) => { if (!o && !enCancelacion) setCancelando(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cancelar tu solicitud de {cancelando?.etiqueta.toLowerCase()}?</AlertDialogTitle>
            <AlertDialogDescription>
              Sale de la bandeja de quien la iba a aprobar y se le avisa. Si la vuelves a necesitar, tendrás que pedirla de nuevo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enCancelacion}>Volver</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); cancelar() }}
              disabled={enCancelacion}
              variant="destructive"
            >
              {enCancelacion ? <Spinner /> : <Ban className="size-4" />} Cancelar solicitud
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CardContent></Card>
  )
}
