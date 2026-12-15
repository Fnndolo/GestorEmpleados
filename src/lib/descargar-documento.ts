/**
 * Descarga un documento desde el navegador con la sesión actual.
 *
 * Un enlace directo a /api/documentos lo puede bajar el gestor de descargas del
 * celular SIN las cookies de la sesión: la app lo manda al login y lo que queda
 * guardado como "PDF" es el HTML de esa página (pasó con un preaviso). Aquí se pide
 * con fetch (siempre lleva la sesión), se comprueba que llegó un archivo de verdad
 * y solo entonces se entrega al usuario.
 */
export async function descargarDocumento(documentoId: string, nombre?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  let res: Response
  try {
    res = await fetch(`/api/documentos/${documentoId}?descargar=1`, { credentials: 'same-origin' })
  } catch {
    return { ok: false, error: 'No hay conexión. Intenta de nuevo.' }
  }
  const tipo = res.headers.get('content-type') ?? ''
  if (res.status === 401 || res.redirected || tipo.includes('text/html')) {
    return { ok: false, error: 'Tu sesión se cerró. Vuelve a entrar y descárgalo otra vez.' }
  }
  if (!res.ok) {
    const cuerpo = await res.json().catch(() => null) as { error?: string } | null
    return { ok: false, error: cuerpo?.error ?? 'No se pudo descargar el documento.' }
  }
  const blob = await res.blob()
  const archivo = nombre ?? nombreDeCabecera(res.headers.get('content-disposition')) ?? 'documento.pdf'
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = archivo
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return { ok: true }
}

function nombreDeCabecera(cd: string | null): string | null {
  const m = cd?.match(/filename="([^"]+)"/)
  if (!m) return null
  try { return decodeURIComponent(m[1]) } catch { return m[1] }
}
