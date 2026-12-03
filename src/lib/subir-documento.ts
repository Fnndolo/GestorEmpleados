import { subirArchivoTemporal, tipoDeArchivo, TIPOS_EVIDENCIA } from '@/lib/archivos'
import { mensajeErrorSubida } from '@/lib/errores-subida'

/**
 * Vercel no deja pasar por una función un cuerpo de más de 4,5 MB: lo corta
 * antes de llegar al código y devuelve un 413 que no es JSON. Por debajo de
 * este límite el archivo va en el formulario, como siempre.
 */
const LIMITE_FORMULARIO = 4 * 1024 * 1024
const referencias = new WeakMap<File, Map<string, string>>()

function nuevoIdSubida(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // getRandomValues también está disponible al probar desde una IP de la red local.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Conserva la misma referencia al reintentar el mismo archivo para la misma entidad. */
export function idSubidaDocumento(archivo: File, entidadTipo: string, entidadId: string): string {
  let destinos = referencias.get(archivo)
  if (!destinos) { destinos = new Map(); referencias.set(archivo, destinos) }
  const destino = `${entidadTipo}:${entidadId}`
  let id = destinos.get(destino)
  if (!id) { id = nuevoIdSubida(); destinos.set(destino, id) }
  return id
}

async function respuestaSubida(res: Response): Promise<Response> {
  // Una sesión caducada puede haber sido redirigida por el middleware al HTML del login.
  if (res.redirected && (new URL(res.url).pathname === '/login' || res.headers.get('content-type')?.includes('text/html'))) {
    return Response.json({ error: 'Tu sesión venció. Inicia sesión de nuevo para enviar el archivo.' }, { status: 401 })
  }
  if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
    return Response.json({ error: 'El servidor no confirmó la subida del archivo. Actualiza la página y vuelve a intentarlo.' }, { status: 502 })
  }
  if (res.ok) return res
  const datos = await res.clone().json().catch(() => null) as { error?: unknown } | null
  if (typeof datos?.error === 'string') return res
  const error = res.status === 413
    ? 'El servidor rechazó el tamaño del archivo. Prueba con un PDF o una imagen más liviana.'
    : res.status === 401
      ? 'Tu sesión venció. Inicia sesión de nuevo para enviar el archivo.'
      : res.status === 403
        ? 'No tienes permiso para adjuntar este archivo.'
        : 'El servidor no pudo completar la subida. Vuelve a intentarlo en un momento.'
  return Response.json({ error }, { status: res.status })
}

/**
 * Envía el formulario a /api/documentos/subir (o a `url`, que debe aceptar
 * `archivoRef` igual). Si el archivo pesa más de lo que
 * aguanta el servidor, el PDF (o comprimido) va antes directo al depósito
 * temporal y el formulario lleva solo su referencia (`archivoRef`). Devuelve
 * siempre una respuesta con `{ error }` en JSON cuando algo falla.
 */
export async function subirDocumentoForm(fd: FormData, url = '/api/documentos/subir'): Promise<Response> {
  const archivo = fd.get('archivo')
  if (!fd.get('subidaId') && archivo instanceof File) {
    fd.set('subidaId', idSubidaDocumento(archivo, String(fd.get('entidadTipo') ?? url), String(fd.get('entidadId') ?? '')))
  }
  if (archivo instanceof File && archivo.size > LIMITE_FORMULARIO) {
    const mb = (archivo.size / 1024 / 1024).toFixed(1).replace('.', ',')
    if (!(TIPOS_EVIDENCIA as readonly string[]).includes(tipoDeArchivo(archivo))) {
      return Response.json({ error: `El archivo pesa ${mb} MB. Súbelo en PDF o como una foto más liviana (máximo 4 MB).` }, { status: 413 })
    }
    try {
      const ref = await subirArchivoTemporal(archivo, 'evidencia')
      fd.delete('archivo')
      fd.set('archivoRef', ref)
      fd.set('archivoNombre', archivo.name)
    } catch (e) {
      return Response.json({ error: mensajeErrorSubida(e) }, { status: 400 })
    }
  } else if (archivo instanceof File) {
    // Copia pequeña en memoria: la petición no depende de que Android mantenga
    // abierto el archivo del selector (Drive, Descargas, etc.) durante el envío.
    try {
      fd.set('archivo', new File([await archivo.arrayBuffer()], archivo.name, { type: archivo.type, lastModified: archivo.lastModified }))
    } catch {
      return Response.json({ error: 'No pudimos leer el archivo seleccionado. Descárgalo en el celular y vuelve a adjuntarlo.' }, { status: 400 })
    }
  }
  for (let intento = 0; intento < 2; intento++) {
    try {
      return await respuestaSubida(await fetch(url, { method: 'POST', body: fd }))
    } catch (e) {
      // Solo esta ruta reconoce subidaId y evita duplicar el documento si ya se
      // guardó pero se perdió su respuesta. Otras rutas no se reintentan a ciegas.
      if (url === '/api/documentos/subir' && intento === 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        continue
      }
      return Response.json({ error: mensajeErrorSubida(e), codigo: 'CONEXION_INTERRUMPIDA' }, { status: 503 })
    }
  }
  return Response.json({ error: 'No se pudo completar el envío.' }, { status: 503 })
}
