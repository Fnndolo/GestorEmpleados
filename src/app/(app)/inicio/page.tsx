import Link from 'next/link'
import {
  AlarmClock, ArrowRight, CalendarDays, CircleCheck, ClipboardCheck, FileSignature, GraduationCap,
  FolderOpen, Palmtree, PenLine, Send, UserMinus, UserRound, Users, Wallet, type LucideIcon,
} from 'lucide-react'
import { requerirSesion, tienePermiso, alcanceDe } from '@/server/sesion'
import { cn } from '@/lib/utils'
import { formatFechaCorta } from '@/lib/fechas'
import { fmtCOP } from '@/lib/moneda'
import { TIPO_SOLICITUD, ESTADO_SOLICITUD } from '@/lib/solicitudes-texto'
import { TIPO_VINCULO } from '@/lib/etiquetas'
import { ETIQUETA_ORIGEN } from '@/lib/origenes-vencimiento'
import { BannerPush } from '@/components/pwa/banner-push'
import { BannerAvisos } from '@/components/avisos/banner-avisos'
import { avisosParaUsuario } from '@/server/avisos'
import { sedeActualId } from '@/server/sede-actual'
import { consultarInicio } from '@/server/consultas/inicio'
import { resumenPersonal } from '@/server/consultas/inicio-personal'
import { Button } from '@/components/ui/button'

export const metadata = { title: 'Inicio · Smart Gadgets RH' }

const DIA = 86_400_000

export default async function InicioPage() {
  const usuario = await requerirSesion()
  const sedeId = await sedeActualId()
  const puedeAutoservicio = tienePermiso(usuario, 'autoservicio', 'VER')
  const [inicio, avisos, personal] = await Promise.all([
    consultarInicio(usuario, sedeId),
    avisosParaUsuario(usuario),
    puedeAutoservicio && usuario.colaboradorId ? resumenPersonal(usuario.colaboradorId) : Promise.resolve(null),
  ])
  const avisosNuevos = avisos.filter((a) => a.vigente && !a.leido).slice(0, 5)
    .map((a) => ({ id: a.id, titulo: a.titulo, resumen: a.resumen, tipo: a.tipo, enlace: a.enlace }))
  const fecha = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(inicio.hoy)
  const operativo = inicio.verVencimientos || inicio.puedeAprobar || inicio.verNomina || inicio.verContratos || inicio.verRetiros
  const tienePendientes = inicio.vencidos > 0 || inicio.porAprobar > 0
  const tieneAgenda = inicio.agendaVencimientos.length > 0 || inicio.formacion.length > 0
  // "Ver colaboradores" solo a quien ve a otras personas, no solo su propia ficha.
  const veColaboradores = tienePermiso(usuario, 'colaboradores', 'VER') && alcanceDe(usuario, 'colaboradores', 'VER') !== 'PROPIO'
  const nombre = personal?.nombre?.split(' ')[0] ?? usuario.nombre?.split(' ')[0] ?? ''
  const procesos = [
    ...(inicio.verNomina ? [{ titulo: 'Nómina', cantidad: inicio.procesos.nomina, unidad: 'período abierto', plural: 'períodos abiertos', href: '/nomina', icono: Wallet }] : []),
    ...(inicio.verContratos ? [{ titulo: 'Vinculaciones', cantidad: inicio.procesos.contratos, unidad: 'contrato en borrador', plural: 'contratos en borrador', href: '/contratos', icono: FileSignature }] : []),
    ...(inicio.verRetiros ? [{ titulo: 'Retiros', cantidad: inicio.procesos.retiros, unidad: 'retiro en curso', plural: 'retiros en curso', href: '/terminaciones', icono: UserMinus }] : []),
  ]

  return (
    <div className="mx-auto max-w-7xl space-y-8" data-testid="inicio-operativo">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="mb-1.5 text-xs text-muted-foreground first-letter:uppercase">{fecha} <span aria-hidden="true">·</span> {inicio.sede}</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{nombre ? <>Hola, <span className="capitalize">{nombre.toLowerCase()}</span></> : 'Inicio'}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {operativo
              ? tienePendientes ? 'Este es el resumen de hoy. Empieza por lo que está en rojo.' : 'Este es el resumen de hoy. Todo está al día.'
              : personal?.cargo ? <><span className="capitalize">{personal.cargo.toLowerCase()}</span> · aquí tienes lo más importante de tu vínculo.</> : 'Aquí tienes lo más importante de tu vínculo con la empresa.'}
          </p>
        </div>
        {veColaboradores ? (
          <Button asChild variant="outline" className="min-h-10"><Link href="/colaboradores"><Users className="size-4" /> Ver colaboradores</Link></Button>
        ) : puedeAutoservicio ? (
          <Button asChild className="min-h-10"><Link href="/autoservicio"><Send className="size-4" /> Hacer una solicitud</Link></Button>
        ) : null}
      </header>

      {avisosNuevos.length > 0 && <section aria-label="Comunicados y novedades"><BannerAvisos avisos={avisosNuevos} /></section>}

      {operativo && (
        <section aria-label="Resumen de pendientes" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {inicio.verVencimientos && <Cifra valor={inicio.vencidos} label="Vencidos" pista={inicio.vencidos ? 'Requieren acción' : 'Ninguno vencido'} href="/vencimientos?filtro=vencidos" tono={inicio.vencidos ? 'mal' : 'bien'} icono={AlarmClock} />}
          {inicio.puedeAprobar && <Cifra valor={inicio.porAprobar} label="Por aprobar" pista={inicio.porAprobar ? 'Esperan tu decisión' : 'Nada por aprobar'} href="/autoservicio/aprobaciones" tono={inicio.porAprobar ? 'atencion' : 'bien'} icono={ClipboardCheck} />}
          {inicio.verVencimientos && <Cifra valor={inicio.proximos} label="Por vencer · 30 días" pista="Planéalos con tiempo" href="/vencimientos?filtro=por_vencer" icono={CalendarDays} />}
          {procesos.length > 0 && <Cifra valor={procesos.reduce((a, p) => a + p.cantidad, 0)} label="Procesos en curso" pista={procesos.filter((p) => p.cantidad > 0).map((p) => `${p.titulo} ${p.cantidad}`).join(' · ') || 'Nada abierto'} href={procesos.find((p) => p.cantidad > 0)?.href ?? procesos[0].href} icono={Wallet} />}
        </section>
      )}

      {operativo && (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
          <section aria-labelledby="atencion-inicio" className="min-w-0 rounded-md border bg-card">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3 sm:px-5">
              <h2 id="atencion-inicio" className="text-sm font-semibold">Requiere tu atención</h2>
              <span className="text-xs text-muted-foreground">Lo más antiguo primero</span>
            </div>
            {tienePendientes ? (
              <ul className="divide-y">
                {inicio.aprobaciones.map((s) => (
                  <FilaAtencion key={s.id} icono={ClipboardCheck} tono="atencion"
                    titulo={`${TIPO_SOLICITUD[s.tipo] ?? 'Solicitud'} de ${s.colaborador.nombres} ${s.colaborador.apellidos}`}
                    detalle={`${s.colaborador.sede.nombre} · recibida el ${formatFechaCorta(s.creadoEn)}`}
                    estado="Por aprobar" href="/autoservicio/aprobaciones" />
                ))}
                {inicio.vencimientos.map((v) => {
                  const principal = v.responsables.find((r) => r.esPrincipal)
                  const responsable = principal?.userId === usuario.id ? 'a tu cargo' : principal?.rol ? `responsable: ${principal.rol}` : 'sin responsable'
                  const dias = Math.max(1, Math.round((inicio.hoy.getTime() - v.fechaVencimiento.getTime()) / DIA))
                  return (
                    <FilaAtencion key={v.id} icono={AlarmClock} tono="mal" titulo={v.titulo}
                      detalle={`Venció el ${formatFechaCorta(v.fechaVencimiento)} · ${responsable}`}
                      estado={`Hace ${dias} ${dias === 1 ? 'día' : 'días'}`} href="/vencimientos?filtro=vencidos" />
                  )
                })}
              </ul>
            ) : (
              <div className="flex items-start gap-3 p-5">
                <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <div><p className="text-sm font-medium">Todo al día</p><p className="mt-1 text-xs text-muted-foreground">Los vencimientos y las solicitudes que puedas resolver aparecerán aquí.</p></div>
              </div>
            )}
            {(inicio.vencidos > inicio.vencimientos.length || inicio.porAprobar > inicio.aprobaciones.length) && (
              <div className="flex flex-wrap gap-x-5 gap-y-1 border-t px-4 py-2 text-xs sm:px-5">
                {inicio.porAprobar > inicio.aprobaciones.length && <Link href="/autoservicio/aprobaciones" className="inline-flex min-h-9 items-center gap-1 font-medium hover:underline">Ver las {inicio.porAprobar} solicitudes <ArrowRight className="size-3.5" /></Link>}
                {inicio.vencidos > inicio.vencimientos.length && <Link href="/vencimientos?filtro=vencidos" className="inline-flex min-h-9 items-center gap-1 font-medium hover:underline">Ver los {inicio.vencidos} vencidos <ArrowRight className="size-3.5" /></Link>}
              </div>
            )}
          </section>

          <div className="min-w-0 space-y-6">
            {procesos.length > 0 && (
              <section aria-labelledby="procesos-inicio" className="rounded-md border bg-card">
                <h2 id="procesos-inicio" className="border-b px-4 py-3 text-sm font-semibold sm:px-5">Procesos en curso</h2>
                <ul className="divide-y">
                  {procesos.map(({ titulo, cantidad, unidad, plural, href, icono: Icono }) => (
                    <li key={href}>
                      <Link href={href} className="group flex items-center gap-3 px-4 py-3 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring sm:px-5">
                        <Icono className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="min-w-0 flex-1"><p className="text-sm font-medium">{titulo}</p><p className="text-xs text-muted-foreground">{cantidad > 0 ? `${cantidad} ${cantidad === 1 ? unidad : plural}` : 'Nada abierto'}</p></div>
                        <span className={cn('text-lg font-semibold tabular-nums', cantidad === 0 && 'text-muted-foreground/60')}>{cantidad}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {(inicio.verVencimientos || inicio.verFormacion) && (
              <section aria-labelledby="agenda-inicio" className="rounded-md border bg-card">
                <div className="flex items-baseline justify-between gap-2 border-b px-4 py-3 sm:px-5"><h2 id="agenda-inicio" className="text-sm font-semibold">Próximos 30 días</h2>{inicio.proximos > 4 && <Link href="/vencimientos?filtro=por_vencer" className="text-xs font-medium hover:underline">Ver todo</Link>}</div>
                {tieneAgenda ? (
                  <ul className="divide-y">
                    {[
                      ...inicio.agendaVencimientos.map((v) => ({ id: v.id, titulo: v.titulo, fecha: v.fechaVencimiento, detalle: ETIQUETA_ORIGEN[v.origen], href: '/vencimientos?filtro=por_vencer', icono: CalendarDays })),
                      ...inicio.formacion.map((c) => ({ id: c.id, titulo: c.titulo, fecha: c.fecha, detalle: 'Capacitación', href: `/capacitaciones/${c.id}`, icono: GraduationCap })),
                    ].sort((a, b) => a.fecha.getTime() - b.fecha.getTime() || a.id.localeCompare(b.id)).slice(0, 5).map((item) => <EventoAgenda key={item.id} {...item} />)}
                  </ul>
                ) : <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">Nada programado.</p>}
              </section>
            )}
          </div>
        </div>
      )}

      {personal && <ResumenPersonal p={personal} titulo={operativo ? 'Lo tuyo' : null} />}

      <BannerPush compacto />
    </div>
  )
}

type Tono = 'mal' | 'atencion' | 'bien'
const TONO_TEXTO: Record<Tono, string> = {
  mal: 'text-rose-600 dark:text-rose-400',
  atencion: 'text-amber-600 dark:text-amber-400',
  bien: 'text-emerald-600 dark:text-emerald-400',
}

function Cifra({ valor, label, pista, href, tono, icono: Icono }: { valor: number | string; label: string; pista: string; href: string; tono?: Tono; icono: LucideIcon }) {
  return (
    <Link href={href} className="group flex min-w-0 flex-col rounded-md border bg-card p-4 outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring">
      <span className="flex items-start justify-between gap-2 text-xs text-muted-foreground"><span className="line-clamp-2">{label}</span><Icono className="size-4 shrink-0" aria-hidden="true" /></span>
      <span className={cn('mt-2 font-semibold tabular-nums tracking-tight', typeof valor === 'string' ? 'truncate text-lg leading-9 sm:text-xl' : 'text-2xl sm:text-3xl', tono === 'mal' && TONO_TEXTO.mal)}>{valor}</span>
      <span className={cn('mt-1 line-clamp-2 text-xs', tono ? TONO_TEXTO[tono] : 'text-muted-foreground')}>{pista}</span>
    </Link>
  )
}

function FilaAtencion({ icono: Icono, tono, titulo, detalle, estado, href }: { icono: LucideIcon; tono: Tono; titulo: string; detalle: string; estado: string; href: string }) {
  return (
    <li>
      <Link href={href} className="group flex items-center gap-3 px-4 py-3 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring sm:px-5">
        <Icono className={cn('size-4 shrink-0', TONO_TEXTO[tono])} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-sm font-medium sm:truncate">{titulo}</p>
          <p className="mt-0.5 text-xs text-muted-foreground sm:truncate">{detalle}<span className={cn('font-medium sm:hidden', TONO_TEXTO[tono])}> · {estado}</span></p>
        </div>
        <span className={cn('hidden shrink-0 text-xs font-medium sm:inline', TONO_TEXTO[tono])}>{estado}</span>
        <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
      </Link>
    </li>
  )
}

function EventoAgenda({ titulo, fecha, detalle, href, icono: Icono }: { titulo: string; fecha: Date; detalle: string; href: string; icono: LucideIcon }) {
  const mes = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', month: 'short' }).format(fecha).replace('.', '')
  return (
    <li>
      <Link href={href} className="group flex min-w-0 items-center gap-3 px-4 py-3 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring sm:px-5">
        <time dateTime={fecha.toISOString().slice(0, 10)} className="flex w-10 shrink-0 flex-col items-center rounded-md border bg-background py-1"><span className="text-[10px] uppercase leading-none text-muted-foreground">{mes}</span><span className="text-base font-semibold leading-tight tabular-nums">{fecha.getUTCDate()}</span></time>
        <div className="min-w-0 flex-1"><p className="line-clamp-2 text-sm font-medium">{titulo}</p><p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"><Icono className="size-3.5 shrink-0" aria-hidden="true" />{detalle}</p></div>
      </Link>
    </li>
  )
}

type Personal = Awaited<ReturnType<typeof resumenPersonal>>

function ResumenPersonal({ p, titulo }: { p: Personal; titulo: string | null }) {
  const c = p.contrato
  const contrato = c
    ? { valor: TIPO_VINCULO[c.tipo] ?? c.tipo, pista: c.fechaFin ? `Hasta el ${formatFechaCorta(c.fechaFin)}` : `Desde el ${formatFechaCorta(c.fechaInicio)}` }
    : { valor: 'Sin contrato activo', pista: 'Consulta con Talento Humano' }
  return (
    <section aria-labelledby="personal-inicio" className="space-y-3">
      {titulo && <h2 id="personal-inicio" className="text-base font-semibold">{titulo}</h2>}
      {!titulo && <h2 id="personal-inicio" className="sr-only">Mi resumen</h2>}

      {p.totalPorFirmar > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <p className="flex items-center gap-2 text-sm font-semibold"><PenLine className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" /> Tienes {p.totalPorFirmar} {p.totalPorFirmar === 1 ? 'documento' : 'documentos'} por firmar</p>
          <ul className="mt-2 space-y-1">
            {p.porFirmar.map((d) => (
              <li key={d.href}><Link href={d.href} className="inline-flex min-h-9 items-center gap-1.5 text-sm hover:underline">{d.cantidad} {d.cantidad === 1 ? d.texto : d.plural} <ArrowRight className="size-3.5" /></Link></li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Cifra valor={contrato.valor} label="Mi contrato" pista={contrato.pista} href="/autoservicio/contratos" icono={FileSignature} />
        <Cifra valor={p.enCurso} label="Solicitudes en curso"
          pista={p.ultimaSolicitud ? `Última: ${TIPO_SOLICITUD[p.ultimaSolicitud.tipo] ?? 'Solicitud'} · ${(ESTADO_SOLICITUD[p.ultimaSolicitud.estado] ?? p.ultimaSolicitud.estado).toLowerCase()}` : 'Aún no has hecho solicitudes'}
          href="/autoservicio" icono={Send} tono={p.enCurso ? 'atencion' : undefined} />
        {p.vacaciones != null
          ? <Cifra valor={p.vacaciones} label="Días de vacaciones" pista={p.vacaciones > 0 ? 'Disponibles para pedir' : 'Sin días disponibles'} href="/autoservicio" icono={Palmtree} />
          : <Cifra valor={p.totalPorFirmar} label="Por firmar" pista={p.totalPorFirmar ? 'Revisa y firma en la app' : 'Nada pendiente'} href="/autoservicio/contratos" icono={PenLine} tono={p.totalPorFirmar ? 'atencion' : 'bien'} />}
        <Cifra valor={p.pago ? fmtCOP(p.pago.neto) : '—'} label="Último pago" pista={p.pago ? `Período al ${formatFechaCorta(p.pago.fechaFin)}` : 'Aún no hay pagos'} href="/autoservicio/desprendibles" icono={Wallet} />
      </div>
      {!titulo && (
        <nav aria-label="Accesos de mi espacio" className="grid grid-cols-2 gap-2 pt-2 sm:grid-cols-4">
          {ACCESOS_PERSONALES.map(({ href, texto, icono: Icono }) => (
            <Link key={href} href={href} className="flex min-h-12 items-center gap-2.5 rounded-md border bg-card px-3 py-2.5 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Icono className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="min-w-0">{texto}</span>
            </Link>
          ))}
        </nav>
      )}
    </section>
  )
}

const ACCESOS_PERSONALES: { href: string; texto: string; icono: LucideIcon }[] = [
  { href: '/autoservicio/mi-informacion', texto: 'Mi información', icono: UserRound },
  { href: '/autoservicio/contratos', texto: 'Mis contratos', icono: FileSignature },
  { href: '/autoservicio/desprendibles', texto: 'Mis pagos', icono: Wallet },
  { href: '/autoservicio/documentos', texto: 'Mis documentos', icono: FolderOpen },
]
