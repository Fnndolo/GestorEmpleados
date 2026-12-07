'use client'

import { reducirImagen } from '@/lib/reducir-imagen'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Check, X, CalendarClock, Paperclip, FilePenLine, Scale, TriangleAlert, ChevronDown, Eye, Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Pill } from '@/components/ui-kit'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { colorAvatar } from '@/lib/etiquetas'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Card, CardContent } from '@/components/ui/card'
import { VisorPdf } from '@/components/documentos/visor-pdf'
import { Spinner } from '@/components/ui/spinner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { FirmaCaptura } from '@/components/firma/firma-captura'
import { resolverPaso, emitirCertificacion, previsualizarCertificacion, proponerFechas } from '../acciones'
import { subirDocumentoForm } from '@/lib/subir-documento'

type Solicitud = {
  id: string; pasoId: string; tipo: string; esPasoJefe: boolean
  /** Solo seguimiento (Administrador): se ve en qué va, sin decidir. */
  soloVer: boolean
  /** Quién tiene la solicitud ahora. */
  pendienteDe: string
  colaborador: string; colaboradorId: string; sede: string
  iniciales: string; fotoUrl: string | null
  /** Fecha corta de radicación ("16 sep"). */
  creadoEn: string
  /** Lo que se pide, en una línea corta ("29 sep · 08:00–12:00"). */
  cuando: string
  /** Texto libre del colaborador; puede ser largo. */
  motivo: string | null
  fechaInicio: string; fechaFin: string
  documentos: { id: string; nombre: string; esImagen: boolean }[]; esCertFinal: boolean
  licenciaDerecho: boolean
  calculoVacaciones: { dias: number; saldo: number; anticipadas: boolean; diasAnticipados: number; advertencias: string[] } | null
  /** El colaborador autorizó por escrito el descuento de las anticipadas; con cuándo y si su saldo estaba confirmado. */
  autorizacionAnticipadas: { fecha: string | null; historialConfirmado: boolean } | null
  /** Horas extra: si se piden después de hacerlas y la alerta de límite legal (vacía si no excede). */
  horasExtra: { posterior: boolean; alerta: string } | null
  /** Contrapropuesta de fechas que el colaborador rechazó (solo vacaciones). */
  contrapropuestaRechazada: { fechaInicio: string; fechaFin: string; respuesta: string | null } | null
  /** La solicitud fue devuelta y el colaborador ya corrigió el soporte. */
  soporteCorregido: boolean
  /** La radicó sin soporte y lo adjuntó después (sin pasar por devolución). */
  soporteAdjuntado: boolean
  /** Se esperaba soporte (incapacidad o licencia que lo pide) y no hay ninguno: se advierte, no bloquea. */
  sinSoporte: boolean
}
const TIPO: Record<string, string> = { VACACIONES: 'Vacaciones', PERMISO: 'Permiso', HORAS_EXTRA: 'Horas extra', INCAPACIDAD: 'Incapacidad', CERTIFICACION_LABORAL: 'Certificación', LICENCIA: 'Licencia' }

export function BandejaAprobaciones({ solicitudes, plazoComprobanteDias }: { solicitudes: Solicitud[]; plazoComprobanteDias: number }) {
  const router = useRouter()
  const [procesando, setProcesando] = useState<string | null>(null)
  // Permiso: pedir el comprobante de asistencia. Se guarda solo lo desmarcado
  // (por pasoId): si nadie toca la casilla, se pide.
  const [sinComprobante, setSinComprobante] = useState<Record<string, boolean>>({})
  const exigeComprobante = (pasoId: string) => !sinComprobante[pasoId]
  const plazoTexto = plazoComprobanteDias === 1 ? '1 día hábil de plazo' : `${plazoComprobanteDias} días hábiles de plazo`
  const toggleComprobante = (pasoId: string) => (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
      <Checkbox checked={exigeComprobante(pasoId)} onCheckedChange={(v) => setSinComprobante((p) => ({ ...p, [pasoId]: v !== true }))} />
      <span>Pedir comprobante de asistencia <span className="opacity-80">({plazoTexto})</span></span>
    </label>
  )
  const [cambioFechas, setCambioFechas] = useState<string | null>(null) // pasoId con el formulario abierto
  const [soporteInvalido, setSoporteInvalido] = useState<string | null>(null) // pasoId de licencia de ley devuelta
  const [comentario, setComentario] = useState('')
  const [nuevaIni, setNuevaIni] = useState('')
  const [nuevaFin, setNuevaFin] = useState('')
  const [certDe, setCertDe] = useState<Solicitud | null>(null)
  // Plegadas por defecto: quién, qué y los botones bastan para decidir lo
  // rutinario; sede, saldo, avisos, soportes y opciones finas salen al tocar.
  const [abierta, setAbierta] = useState<string | null>(null)
  // Aprobar o registrar una solicitud marcada "Sin soporte": se advierte y se
  // confirma, no se bloquea (el soporte puede llegar después).
  const [confirmarSinSoporte, setConfirmarSinSoporte] = useState<Solicitud | null>(null)

  /** Aprobar/registrar: con "Sin soporte" pasa primero por la advertencia. */
  function aprobarConAviso(s: Solicitud) {
    if (s.sinSoporte) { setConfirmarSinSoporte(s); return }
    if (s.licenciaDerecho) registrarLicencia(s.pasoId); else resolver(s.pasoId, true)
  }

  async function resolver(pasoId: string, aprobar: boolean, conFechas = false) {
    setProcesando(pasoId)
    const esPermiso = solicitudes.find((x) => x.pasoId === pasoId)?.tipo === 'PERMISO'
    const res = await resolverPaso({
      pasoId, aprobar, comentario: comentario || undefined,
      nuevaFechaInicio: conFechas ? nuevaIni : undefined,
      nuevaFechaFin: conFechas ? nuevaFin : undefined,
      exigirComprobante: esPermiso && aprobar ? exigeComprobante(pasoId) : undefined,
    })
    setProcesando(null)
    if (res.ok) {
      toast.success(aprobar ? (conFechas ? 'Aprobada con nuevas fechas.' : 'Aprobada.') : 'Rechazada.')
      setCambioFechas(null); setSoporteInvalido(null); setComentario(''); setNuevaIni(''); setNuevaFin('')
      router.refresh()
    } else toast.error(res.error)
  }

  /** Vacaciones: el jefe no cambia las fechas de una vez, propone y el colaborador responde. */
  async function contraproponer(pasoId: string) {
    setProcesando(pasoId)
    const res = await proponerFechas({
      pasoId, fechaInicio: nuevaIni, fechaFin: nuevaFin,
      comentario: comentario || undefined,
    })
    setProcesando(null)
    if (res.ok) {
      toast.success('Contrapropuesta enviada. El colaborador debe aceptarla o rechazarla.')
      setCambioFechas(null); setComentario(''); setNuevaIni(''); setNuevaFin('')
      router.refresh()
    } else toast.error(res.error)
  }

  /** Licencia de ley: se registra validando el soporte (no se "aprueba"). */
  async function registrarLicencia(pasoId: string) {
    setProcesando(pasoId)
    const res = await resolverPaso({ pasoId, aprobar: true })
    setProcesando(null)
    if (res.ok) { toast.success('Registrada.'); router.refresh() } else toast.error(res.error)
  }

  /** Licencia de ley cuyo soporte no acredita el hecho: se devuelve con motivo escrito. */
  async function devolverPorSoporte(pasoId: string) {
    if (!comentario.trim()) { toast.error('Explica qué falta en el soporte.'); return }
    setProcesando(pasoId)
    const res = await resolverPaso({ pasoId, aprobar: false, comentario })
    setProcesando(null)
    if (res.ok) {
      toast.success('Devuelta al colaborador para que corrija el soporte.')
      setSoporteInvalido(null); setComentario(''); router.refresh()
    } else toast.error(res.error)
  }

  return (
    <div className="space-y-3">
      {solicitudes.map((s) => {
        const expandida = abierta === s.id
        const avisos = (s.calculoVacaciones?.advertencias.length ?? 0) + (s.contrapropuestaRechazada ? 1 : 0)
        return (
        <Card key={s.id}>
          <CardContent className="py-3">
            <button
              type="button"
              onClick={() => setAbierta(expandida ? null : s.id)}
              aria-expanded={expandida}
              className="flex w-full items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className="size-9 shrink-0">
                {s.fotoUrl && <AvatarImage src={s.fotoUrl} alt="" />}
                <AvatarFallback className="text-xs font-semibold text-white" style={{ backgroundColor: colorAvatar(s.colaborador) }}>{s.iniciales}</AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold">{s.colaborador}</span>
                  <Pill tone="muted">{TIPO[s.tipo]}</Pill>
                  {s.calculoVacaciones?.anticipadas && <Pill tone="warn">Anticipadas</Pill>}
                  {s.soporteCorregido && <Pill tone="ok">Soporte corregido</Pill>}
                  {s.soporteAdjuntado && !s.soporteCorregido && <Pill tone="ok">Soporte adjuntado</Pill>}
                  {s.sinSoporte && <Pill tone="warn">Sin soporte</Pill>}
                  {s.contrapropuestaRechazada && <Pill tone="bad">Rechazó las fechas</Pill>}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {s.cuando}{s.motivo ? ` · ${s.motivo}` : ''}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground/80">
                  {s.esPasoJefe ? 'Jefe inmediato' : 'Talento Humano'} · {s.creadoEn}
                  {s.documentos.length > 0 && ` · ${s.documentos.length} adjunto${s.documentos.length === 1 ? '' : 's'}`}
                  {avisos > 0 && ` · ${avisos} aviso${avisos === 1 ? '' : 's'}`}
                </span>
              </span>
              <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', expandida && 'rotate-180')} />
            </button>

            {expandida && (
            <div className="mt-3 space-y-2.5 border-t pt-3">
              <div className="min-w-0">
                {s.motivo && (
                  <p className="text-sm">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Motivo · </span>{s.motivo}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">{s.sede} · radicada el {s.creadoEn}</p>
                {s.horasExtra && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{s.horasExtra.posterior ? 'Pedidas después de hacerlas' : 'Pedidas antes de hacerlas'}</p>
                )}
                {s.horasExtra?.alerta && (
                  <p className="mt-1 flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-300">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {s.horasExtra.alerta}
                  </p>
                )}
                {s.calculoVacaciones && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Pide {s.calculoVacaciones.dias} día{s.calculoVacaciones.dias === 1 ? '' : 's'} hábiles · saldo disponible: {s.calculoVacaciones.saldo}
                    {s.calculoVacaciones.anticipadas && ` · ${s.calculoVacaciones.diasAnticipados} anticipado${s.calculoVacaciones.diasAnticipados === 1 ? '' : 's'}`}
                  </p>
                )}
                {s.autorizacionAnticipadas && (
                  <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                    Autorizó por escrito el descuento de las anticipadas si se retira{s.autorizacionAnticipadas.fecha ? ` (${s.autorizacionAnticipadas.fecha})` : ''}.
                    {!s.autorizacionAnticipadas.historialConfirmado && ' Su historial de vacaciones aún no está confirmado: revisa el saldo en su ficha antes de aprobar.'}
                  </p>
                )}
                {s.contrapropuestaRechazada && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/5 p-2.5 text-xs">
                    <X className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" />
                    <div>
                      <p className="font-medium">
                        El colaborador rechazó la contrapropuesta (fechas {s.contrapropuestaRechazada.fechaInicio} a {s.contrapropuestaRechazada.fechaFin})
                      </p>
                      {s.contrapropuestaRechazada.respuesta && (
                        <p className="text-muted-foreground">&ldquo;{s.contrapropuestaRechazada.respuesta}&rdquo;</p>
                      )}
                      <p className="text-muted-foreground">La solicitud vuelve con las fechas originales: aprueba, rechaza o propón otras fechas.</p>
                    </div>
                  </div>
                )}
                {s.calculoVacaciones && s.calculoVacaciones.advertencias.length > 0 && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <ul className="space-y-1">
                      {s.calculoVacaciones.advertencias.map((a, i) => <li key={i}>{a}</li>)}
                    </ul>
                  </div>
                )}
                {s.licenciaDerecho && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-emerald-600/30 bg-emerald-600/5 p-2.5 text-xs">
                    <Scale className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                    <div>
                      <p className="font-medium">Licencia de ley: no se aprueba ni se niega.</p>
                      <p className="text-muted-foreground">Valida el soporte y regístrala. Si el soporte no acredita el hecho, devuélvela explicando qué falta.</p>
                    </div>
                  </div>
                )}
                {s.sinSoporte && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div>
                      <p className="font-medium">Sin soporte adjunto</p>
                      <p className="text-muted-foreground">
                        {s.tipo === 'INCAPACIDAD' ? 'No adjuntó el soporte de la EPS/ARL.' : 'No adjuntó el soporte de la licencia.'} El colaborador puede
                        subirlo desde su autoservicio mientras la solicitud siga abierta. Puedes {s.licenciaDerecho ? 'registrarla' : 'aprobarla'} igual o devolverla pidiendo el soporte.
                      </p>
                    </div>
                  </div>
                )}
                {s.documentos.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-start gap-2">
                    {s.documentos.map((d) =>
                      d.esImagen ? (
                        // Mismo visor que los PDF: acercar, descargar y abrir aparte.
                        <VisorPdf
                          key={d.id}
                          documentoId={d.id}
                          titulo={d.nombre}
                          mimeType="image/*"
                          className="group/img overflow-hidden rounded-lg border bg-muted/30 transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {/* La caja es pequeña pero la imagen se ve completa (object-contain). */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={`/api/documentos/${d.id}`}
                            alt={d.nombre}
                            className="h-28 w-36 object-contain transition-transform group-hover/img:scale-105"
                            loading="lazy"
                          />
                        </VisorPdf>
                      ) : (
                        // El soporte se abre aquí mismo: quien está aprobando no
                        // debería perder la bandeja para mirar un adjunto. Las
                        // imágenes ya se ampliaban en la página; faltaban los PDF.
                        <VisorPdf
                          key={d.id}
                          documentoId={d.id}
                          titulo={d.nombre}
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                        >
                          <Paperclip className="size-3.5" /> {d.nombre}
                        </VisorPdf>
                      ),
                    )}
                  </div>
                )}
                {s.tipo === 'PERMISO' && !s.soloVer && !s.licenciaDerecho && cambioFechas !== s.pasoId && (
                  <div className="mt-2">{toggleComprobante(s.pasoId)}</div>
                )}
              </div>
            </div>
            )}

            {/* Formulario de cambio de fechas (solo el jefe inmediato).
                Permiso: aprueba con otro día de una vez. Vacaciones: envía una
                contrapropuesta que el colaborador acepta o rechaza (RIT art. 29 lit. c). */}
            {s.soloVer ? (
              <p className="mt-3 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
                Pendiente de <b className="text-foreground">{s.pendienteDe}</b>. Solo puedes ver cómo va; la aprueba quien corresponde.
              </p>
            ) : cambioFechas === s.pasoId ? (
              <div className="mt-3 rounded-lg border p-3 space-y-3">
                <p className="text-sm font-medium">{s.tipo === 'PERMISO' ? 'Aprobar proponiendo otro día' : 'Proponer otras fechas'}</p>
                {s.tipo === 'VACACIONES' && (
                  <p className="text-xs text-muted-foreground">
                    El colaborador recibirá la propuesta y deberá aceptarla o rechazarla antes de que la solicitud continúe.
                  </p>
                )}
                {s.tipo === 'PERMISO' ? (
                  <div className="space-y-1.5"><Label>Nuevo día</Label><Input type="date" value={nuevaIni} onChange={(e) => setNuevaIni(e.target.value)} /></div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5"><Label>Nueva fecha inicio</Label><Input type="date" value={nuevaIni} onChange={(e) => setNuevaIni(e.target.value)} /></div>
                    <div className="space-y-1.5"><Label>Nueva fecha fin</Label><Input type="date" value={nuevaFin} onChange={(e) => setNuevaFin(e.target.value)} /></div>
                  </div>
                )}
                <Textarea rows={2} placeholder="Comentario para el colaborador (opcional)" value={comentario} onChange={(e) => setComentario(e.target.value)} />
                {s.tipo === 'PERMISO' && toggleComprobante(s.pasoId)}
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => { setCambioFechas(null); setNuevaIni(''); setNuevaFin('') }}>Cancelar</Button>
                  {s.tipo === 'VACACIONES' ? (
                    <Button size="sm" onClick={() => contraproponer(s.pasoId)} disabled={procesando === s.pasoId || !nuevaIni || !nuevaFin}>
                      {procesando === s.pasoId ? <Spinner /> : <CalendarClock className="size-4" />} Enviar contrapropuesta
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => resolver(s.pasoId, true, true)} disabled={procesando === s.pasoId || (!nuevaIni && !nuevaFin)}>
                      {procesando === s.pasoId ? <Spinner /> : <Check className="size-4" />} Aprobar con estas fechas
                    </Button>
                  )}
                </div>
              </div>
            ) : soporteInvalido === s.pasoId ? (
              <div className="mt-3 space-y-3 rounded-lg border p-3">
                <p className="text-sm font-medium">Devolver por soporte insuficiente</p>
                <p className="text-xs text-muted-foreground">
                  Vuelve al colaborador para que corrija el soporte; la misma solicitud regresa aquí.
                </p>
                <Textarea rows={2} placeholder="¿Qué falta o qué no acredita el soporte?" value={comentario} onChange={(e) => setComentario(e.target.value)} />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => { setSoporteInvalido(null); setComentario('') }}>Cancelar</Button>
                  <Button size="sm" onClick={() => devolverPorSoporte(s.pasoId)} disabled={procesando === s.pasoId || !comentario.trim()}>
                    {procesando === s.pasoId ? <Spinner /> : <X className="size-4" />} Devolver
                  </Button>
                </div>
              </div>
            ) : s.licenciaDerecho ? (
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button size="sm" onClick={() => { setSoporteInvalido(s.pasoId); setComentario('') }} disabled={procesando === s.pasoId}>
                  <X className="size-4" /> Soporte no válido
                </Button>
                <Button size="sm" onClick={() => aprobarConAviso(s)} disabled={procesando === s.pasoId}>
                  {procesando === s.pasoId ? <Spinner /> : <Check className="size-4" />} {s.sinSoporte ? 'Registrar' : 'Validar y registrar'}
                </Button>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <Button size="sm" onClick={() => resolver(s.pasoId, false)} disabled={procesando === s.pasoId}>
                  <X className="size-4" /> Rechazar
                </Button>
                {/* Permiso: solo el jefe cambia el día. Vacaciones: cualquier aprobador
                    del paso puede contraproponer fechas (el backend valida quién puede). */}
                {(s.tipo === 'VACACIONES' || (s.esPasoJefe && s.tipo === 'PERMISO')) && (
                  <Button
                    size="sm" disabled={procesando === s.pasoId}
                    onClick={() => { setCambioFechas(s.pasoId); setNuevaIni(s.fechaInicio); setNuevaFin(s.fechaFin) }}
                    aria-label={s.tipo === 'VACACIONES' ? 'Proponer otras fechas' : 'Aprobar con otro día'}
                    title={s.tipo === 'VACACIONES' ? 'Proponer otras fechas' : 'Aprobar con otro día'}
                  >
                    {/* En el celular solo el icono: con texto, los tres botones no cabían en una fila. */}
                    <CalendarClock className="size-4" /> <span className="hidden sm:inline">{s.tipo === 'VACACIONES' ? 'Otras fechas' : 'Otro día'}</span>
                  </Button>
                )}
                {s.esCertFinal ? (
                  <Button size="sm" onClick={() => setCertDe(s)} disabled={procesando === s.pasoId}>
                    <FilePenLine className="size-4" /> Emitir certificación
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => aprobarConAviso(s)} disabled={procesando === s.pasoId}>
                    {procesando === s.pasoId ? <Spinner /> : <Check className="size-4" />} Aprobar
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        )
      })}

      {certDe && <DialogCertificacion solicitud={certDe} onClose={() => setCertDe(null)} onDone={() => { setCertDe(null); router.refresh() }} />}

      {/* Advertencia (no bloqueo) al aprobar o registrar sin soporte. */}
      <AlertDialog open={!!confirmarSinSoporte} onOpenChange={(o) => !o && setConfirmarSinSoporte(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Esta solicitud no tiene soporte</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmarSinSoporte?.colaborador} no adjuntó {confirmarSinSoporte?.tipo === 'INCAPACIDAD' ? 'el soporte de la EPS/ARL de su incapacidad' : 'el soporte de su licencia'}.
              Puedes {confirmarSinSoporte?.licenciaDerecho ? 'registrarla' : 'aprobarla'} igual y pedirle que lo suba después, o volver y devolverla para que lo adjunte antes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Volver</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                const s = confirmarSinSoporte
                setConfirmarSinSoporte(null)
                if (!s) return
                if (s.licenciaDerecho) registrarLicencia(s.pasoId); else resolver(s.pasoId, true)
              }}
            >
              <TriangleAlert className="size-4" /> {confirmarSinSoporte?.licenciaDerecho ? 'Registrar sin soporte' : 'Aprobar sin soporte'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function DialogCertificacion({ solicitud, onClose, onDone }: { solicitud: Solicitud; onClose: () => void; onDone: () => void }) {
  const [modo, setModo] = useState<'GENERAR' | 'SUBIR'>('GENERAR')
  const [firma, setFirma] = useState<string | null>(null)
  const [archivo, setArchivo] = useState<File | null>(null)
  const [g, setG] = useState(false)
  // Vista previa de la generada: se revisa antes de enviarla al colaborador.
  const [previa, setPrevia] = useState<Blob | null>(null)

  async function verPrevia() {
    setG(true)
    const res = await previsualizarCertificacion({ pasoId: solicitud.pasoId, firmaDataUri: firma ?? undefined })
    setG(false)
    if (!res.ok) { toast.error(res.error); return }
    const bytes = Uint8Array.from(atob(res.datos.pdf), (ch) => ch.charCodeAt(0))
    setPrevia(new Blob([bytes], { type: 'application/pdf' }))
  }

  async function emitir() {
    setG(true)
    try {
      if (modo === 'GENERAR') {
        const res = await emitirCertificacion({ pasoId: solicitud.pasoId, modo: 'GENERAR', firmaDataUri: firma ?? undefined })
        if (!res.ok) { toast.error(res.error); setG(false); return }
        toast.success('Certificación generada y enviada al colaborador.')
        setPrevia(null)
      } else {
        if (!archivo) { toast.error('Selecciona el archivo del certificado.'); setG(false); return }
        const fd = new FormData()
        fd.append('archivo', await reducirImagen(archivo))
        fd.append('entidadTipo', 'Colaborador')
        fd.append('entidadId', solicitud.colaboradorId)
        fd.append('nombre', 'Certificación laboral')
        const up = await subirDocumentoForm(fd)
        if (!up.ok) { toast.error('No se pudo subir el certificado.'); setG(false); return }
        const { id: documentoId } = await up.json()
        const res = await emitirCertificacion({ pasoId: solicitud.pasoId, modo: 'SUBIR', documentoId })
        if (!res.ok) { toast.error(res.error); setG(false); return }
        toast.success('Certificación enviada al colaborador.')
      }
      setG(false)
      onDone()
    } catch { setG(false); toast.error('No se pudo emitir la certificación.') }
  }

  return (
    <>
    {previa && (
      <VisorPdf
        archivo={previa}
        titulo={`Vista previa · Certificación de ${solicitud.colaborador}`}
        abierto
        onAbiertoChange={(v) => { if (!v && !g) setPrevia(null) }}
        pie={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setPrevia(null)} disabled={g}>Volver</Button>
            <Button onClick={emitir} disabled={g}>{g ? <Spinner /> : <Send className="size-4" />} Enviar al colaborador</Button>
          </div>
        }
      />
    )}
    <Dialog open={!previa} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Emitir certificación</DialogTitle>
          <DialogDescription>Para {solicitud.colaborador}. Elige cómo emitirla.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {/* Dos opciones para elegir (no son acciones): lo que emite es el botón de abajo. */}
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
            {([
              ['GENERAR', 'Generarla automáticamente', 'Con la plantilla de la empresa y los datos de la ficha.'],
              ['SUBIR', 'Subir la hecha en físico', 'El PDF o la foto de la certificación ya firmada.'],
            ] as const).map(([valor, titulo, desc]) => (
              <button
                key={valor} type="button" role="radio" aria-checked={modo === valor} onClick={() => setModo(valor)}
                className={cn('rounded-lg border p-3 text-left transition-colors', modo === valor ? 'border-foreground bg-foreground/5 ring-1 ring-foreground' : 'hover:bg-accent/50')}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <span className={cn('grid size-4 place-items-center rounded-full border', modo === valor && 'border-foreground')}>
                    {modo === valor && <span className="size-2 rounded-full bg-foreground" />}
                  </span>
                  {titulo}
                </span>
                <span className="mt-1 block pl-6 text-xs text-muted-foreground">{desc}</span>
              </button>
            ))}
          </div>
          {modo === 'GENERAR' ? (
            <div className="space-y-1.5">
              <Label>Firma digital</Label>
              <FirmaCaptura onChange={setFirma} />
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>Archivo del certificado (PDF o imagen) <span className="text-destructive">*</span></Label>
              <Input type="file" accept="application/pdf,image/*" onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Dejar para luego</Button>
          {/* La vista previa es opcional: el ojo la abre, pero se puede enviar sin verla. */}
          {modo === 'GENERAR' && (
            <Button variant="outline" size="icon" onClick={verPrevia} disabled={g} title="Vista previa" aria-label="Vista previa">
              <Eye className="size-4" />
            </Button>
          )}
          <Button onClick={emitir} disabled={g || (modo === 'SUBIR' && !archivo)}>{g && <Spinner />} {modo === 'GENERAR' ? 'Generar y enviar' : 'Subir y enviar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  )
}
