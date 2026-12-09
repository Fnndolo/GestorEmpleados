'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { BellRing, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

/**
 * Banner que invita a activar las notificaciones push del dispositivo. Aparece
 * cuando el navegador las soporta pero aún no hay suscripción y el permiso no está
 * bloqueado. Ideal tras instalar la PWA en el móvil. El permiso solo se pide al
 * pulsar el botón (los navegadores exigen un gesto del usuario).
 */

function base64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(b64)
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)))
}

const OCULTO_KEY = 'sg-banner-push-oculto'

export function BannerPush({ compacto = false }: { compacto?: boolean }) {
  const [mostrar, setMostrar] = useState(false)
  const [trabajando, setTrabajando] = useState(false)

  useEffect(() => {
    async function revisar() {
      if (sessionStorage.getItem(OCULTO_KEY)) return
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
      if (Notification.permission === 'denied') return
      try {
        const reg = await navigator.serviceWorker.ready
        const sub = await reg.pushManager.getSubscription()
        if (!sub) setMostrar(true) // soportado, sin suscripción → invitar
      } catch {
        /* sin service worker aún */
      }
    }
    revisar()
  }, [])

  async function activar() {
    const clave = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
    if (!clave) {
      toast.error('Notificaciones push no configuradas en el servidor.')
      return
    }
    setTrabajando(true)
    try {
      const permiso = await Notification.requestPermission()
      if (permiso !== 'granted') {
        toast.error('No se otorgó el permiso de notificaciones.')
        return
      }
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64ToUint8Array(clave) as BufferSource,
      })
      const resp = await fetch('/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      })
      if (!resp.ok) throw new Error(`El servidor rechazó la suscripción (HTTP ${resp.status})`)
      toast.success('Notificaciones activadas en este dispositivo.')
      setMostrar(false)
    } catch (e) {
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
      console.error('[push] activar (banner) falló:', e)
      toast.error(`No se activaron: ${msg}`)
    } finally {
      setTrabajando(false)
    }
  }

  function ocultar() {
    sessionStorage.setItem(OCULTO_KEY, '1')
    setMostrar(false)
  }

  if (!mostrar) return null

  return (
    // Una sola línea: es un ofrecimiento, no una tarea pendiente. Solo aparece
    // en Inicio, así que no compite con el contenido de las demás pantallas.
    <div className={cn('mt-3 flex flex-wrap items-center gap-2 text-[13px]', compacto ? 'border-t pt-4 text-muted-foreground' : 'rounded-md border border-primary/25 bg-primary/5 px-2.5 py-1.5')}>
      <BellRing className="size-3.5 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-36">
        {compacto ? 'Recibe los avisos también en este dispositivo.' : 'Activa las notificaciones para recibir los avisos en este dispositivo.'}
      </p>
      <Button size="sm" variant={compacto ? 'ghost' : 'default'} className="min-h-10 shrink-0 px-2.5 text-xs sm:min-h-7" onClick={activar} disabled={trabajando}>
        {trabajando ? <Spinner /> : null} Activar
      </Button>
      <Button
        variant="ghost" size="icon" aria-label="Ahora no" onClick={ocultar}
        className="size-10 shrink-0 text-muted-foreground sm:size-7"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  )
}
