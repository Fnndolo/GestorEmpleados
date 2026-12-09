'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { leerRangoNovedades } from '@/lib/novedades-fechas'
import { CalendarDays, Check, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export function FiltroFechasNovedades({ desde, hasta, errorServidor, bonificaciones }: {
  desde: string; hasta: string; errorServidor: string | null; bonificaciones: boolean
}) {
  const router = useRouter()
  const parametros = useSearchParams()
  const [inicio, setInicio] = useState(desde)
  const [fin, setFin] = useState(hasta)
  const [error, setError] = useState(errorServidor)
  const [pendiente, startTransition] = useTransition()
  const [abierto, setAbierto] = useState(false)
  const activo = !!(desde || hasta)
  const ayuda = bonificaciones ? 'Bonificaciones: fecha de pago; sin fecha de pago, fecha de registro.' : 'Incluye novedades que coincidan con el rango. Puedes dejar un extremo vacío.'

  function navegar(limpiar = false) {
    const validacion = limpiar ? null : leerRangoNovedades(inicio, fin).error
    setError(validacion)
    if (validacion) return
    const p = new URLSearchParams(parametros.toString())
    p.delete('desde')
    p.delete('hasta')
    if (!limpiar && inicio) p.set('desde', inicio)
    if (!limpiar && fin) p.set('hasta', fin)
    if (limpiar) { setInicio(''); setFin('') }
    setAbierto(false)
    startTransition(() => router.push(`/novedades${p.size ? `?${p}` : ''}`, { scroll: false }))
  }

  function formulario(enLinea: boolean) {
    const id = enLinea ? 'novedades-fechas-linea' : 'novedades-fechas-panel'
    return (
      <form onSubmit={(e) => { e.preventDefault(); navegar() }} noValidate className={enLinea ? 'relative flex items-center gap-2' : 'space-y-3'} aria-label="Filtrar novedades por fecha" aria-busy={pendiente}>
        <div className={enLinea ? 'flex items-center gap-2' : 'grid grid-cols-2 gap-3'}>
          <div className={enLinea ? 'flex items-center gap-1.5' : 'grid min-w-0 gap-1.5'}>
            <label htmlFor={`${id}-desde`} className="text-xs text-muted-foreground">Desde</label>
            <Input id={`${id}-desde`} type="date" value={inicio} onChange={(e) => { setInicio(e.target.value); setError(null) }} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : `${id}-ayuda`} className={enLinea ? 'h-8 w-[7.75rem] rounded-md px-2 text-xs' : 'h-10 min-w-0 text-base'} />
          </div>
          <div className={enLinea ? 'flex items-center gap-1.5' : 'grid min-w-0 gap-1.5'}>
            <label htmlFor={`${id}-hasta`} className="text-xs text-muted-foreground">Hasta</label>
            <Input id={`${id}-hasta`} type="date" value={fin} onChange={(e) => { setFin(e.target.value); setError(null) }} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : `${id}-ayuda`} className={enLinea ? 'h-8 w-[7.75rem] rounded-md px-2 text-xs' : 'h-10 min-w-0 text-base'} />
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button type="submit" variant="outline" size={enLinea ? 'icon' : 'default'} disabled={pendiente} aria-label="Aplicar" title="Aplicar fechas" className={enLinea ? 'size-8 rounded-md' : 'min-h-10'}>{pendiente ? <Spinner /> : enLinea ? <Check className="size-4" /> : 'Aplicar'}</Button>
          {(desde || hasta || inicio || fin) && <Button type="button" variant="ghost" size={enLinea ? 'icon' : 'default'} disabled={pendiente} onClick={() => navegar(true)} aria-label="Limpiar fechas" title="Limpiar fechas" className={enLinea ? 'size-8 rounded-md' : 'min-h-10'}>{enLinea ? <X className="size-3.5" /> : 'Limpiar fechas'}</Button>}
        </div>
        {error && <p id={`${id}-error`} role="alert" className={cn('text-xs text-destructive', enLinea && 'absolute top-full right-0 z-20 mt-2 w-64 rounded-md border bg-popover p-2 shadow-sm')}>{error}</p>}
        <p id={`${id}-ayuda`} className={enLinea ? 'sr-only' : 'text-xs text-muted-foreground'}>{ayuda}</p>
      </form>
    )
  }

  return (
    <div className="shrink-0" data-testid="filtro-fechas-cabecera">
      <div className="hidden xl:block">{formulario(true)}</div>
      <div className="xl:hidden">
        <Popover open={abierto} onOpenChange={setAbierto}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="icon" aria-label={activo ? 'Filtrar por fechas: filtro activo' : 'Filtrar por fechas'} title="Filtrar por fechas" className={cn('relative size-8 rounded-md', activo && 'border-foreground/40 bg-muted', error && 'border-destructive text-destructive')}>
              <CalendarDays className="size-4" />
              {activo && <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-foreground ring-2 ring-background" aria-hidden="true" />}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[min(20rem,calc(100vw-2rem))] p-3" aria-label="Rango de fechas">
            <p className="text-sm font-medium">Filtrar por fecha</p>
            {formulario(false)}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}
