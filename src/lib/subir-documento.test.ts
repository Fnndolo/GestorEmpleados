import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { idSubidaDocumento, subirDocumentoForm } from './subir-documento'

const temporal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/archivos', async (original) => ({ ...await original<typeof import('./archivos')>(), subirArchivoTemporal: temporal }))

const archivo = () => new File(['%PDF-1.7 prueba'], 'incapacidad.pdf', { type: 'application/pdf' })
function formulario(file = archivo()) {
  const fd = new FormData()
  fd.set('archivo', file); fd.set('entidadTipo', 'Solicitud'); fd.set('entidadId', 'solicitud')
  return fd
}
beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('subida de soportes', () => {
  it('copia el archivo pequeño antes del envío y conserva sus bytes y nombre', async () => {
    const file = archivo(), fd = formulario(file)
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true, id: 'doc' }))
    vi.stubGlobal('fetch', fetch)
    expect((await subirDocumentoForm(fd)).ok).toBe(true)
    const enviado = fetch.mock.calls[0][1].body.get('archivo') as File
    expect(enviado).not.toBe(file)
    expect(enviado.name).toBe(file.name)
    expect(await enviado.text()).toBe(await file.text())
    expect(fd.get('subidaId')).toMatch(/^[0-9a-f-]{36}$/)
  })
  it('reintenta una conexión cortada con la misma referencia, sin crear otro envío', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json({ ok: true, id: 'doc' }))
    vi.stubGlobal('fetch', fetch)
    const pendiente = subirDocumentoForm(formulario())
    await vi.runAllTimersAsync()
    expect((await pendiente).ok).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[0][1].body.get('subidaId')).toBe(fetch.mock.calls[1][1].body.get('subidaId'))
  })
  it('devuelve un error comprensible si ambos envíos pierden la conexión', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetch)
    const pendiente = subirDocumentoForm(formulario())
    await vi.runAllTimersAsync()
    const res = await pendiente
    expect(res.status).toBe(503)
    const error = (await res.json()).error
    expect(error).toContain('conexión')
    expect(error).not.toContain('Failed to fetch')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('explica la falta de Internet y no reintenta mientras el navegador está desconectado', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetch)
    expect((await (await subirDocumentoForm(formulario())).json()).error).toContain('No tienes conexión')
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('mantiene el mensaje de validación o permisos del servidor', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ error: 'El soporte no corresponde a tu solicitud.' }, { status: 403 }))
    vi.stubGlobal('fetch', fetch)
    expect((await (await subirDocumentoForm(formulario())).json()).error).toBe('El soporte no corresponde a tu solicitud.')
    expect(fetch).toHaveBeenCalledOnce()
  })
  it.each([413, 502, 504])('normaliza un error HTML %s de la plataforma', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Error</html>', { status })))
    const res = await subirDocumentoForm(formulario())
    expect(res.status).toBe(status)
    expect((await res.json()).error).toContain(status === 413 ? 'tamaño' : 'servidor')
  })
  it('detecta que la sesión fue redirigida al login en lugar de dar la subida por terminada', async () => {
    const login = new Response('<html>Login</html>', { status: 200 })
    Object.defineProperties(login, { redirected: { value: true }, url: { value: 'https://ejemplo.local/login' } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(login))
    const res = await subirDocumentoForm(formulario())
    expect(res.status).toBe(401)
    expect((await res.json()).error).toContain('sesión venció')
  })
  it('no da por guardado un archivo cuando recibe una página HTML con estado 200', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Inicio</html>', { headers: { 'Content-Type': 'text/html' } })))
    const res = await subirDocumentoForm(formulario())
    expect(res.status).toBe(502)
    expect((await res.json()).error).toContain('no confirmó la subida')
  })
  it('pide volver a elegir un archivo que Android ya no permite leer', async () => {
    const file = archivo()
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new DOMException('No accesible', 'NotReadableError'))
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    const res = await subirDocumentoForm(formulario(file))
    expect((await res.json()).error).toContain('vuelve a adjuntarlo')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('sube un PDF grande aparte y envía solo su referencia al guardar', async () => {
    const file = new File([new Uint8Array(5 * 1024 * 1024)], 'soporte.pdf', { type: 'application/pdf' })
    temporal.mockResolvedValue('ref-firmada')
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true, id: 'doc' })); vi.stubGlobal('fetch', fetch)
    const fd = formulario(file)
    expect((await subirDocumentoForm(fd)).ok).toBe(true)
    expect(temporal).toHaveBeenCalledWith(file, 'evidencia')
    expect(fd.has('archivo')).toBe(false)
    expect(fd.get('archivoRef')).toBe('ref-firmada')
    expect(fd.get('subidaId')).toBeTruthy()
  })
  it('normaliza también el error al preparar la subida de un PDF grande', async () => {
    temporal.mockRejectedValue(new TypeError('Failed to fetch'))
    const fd = formulario(new File([new Uint8Array(5 * 1024 * 1024)], 'soporte.pdf', { type: 'application/pdf' }))
    expect((await (await subirDocumentoForm(fd)).json()).error).toContain('conexión')
  })
  it('no reintenta automáticamente rutas que no reconocen referencias de subida', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')); vi.stubGlobal('fetch', fetch)
    expect((await subirDocumentoForm(formulario(), '/api/linea-etica/soporte')).status).toBe(503)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('conserva la referencia del archivo original aunque se prepare otro formulario', () => {
    const file = archivo()
    expect(idSubidaDocumento(file, 'Solicitud', 'a')).toBe(idSubidaDocumento(file, 'Solicitud', 'a'))
    expect(idSubidaDocumento(file, 'Solicitud', 'a')).not.toBe(idSubidaDocumento(file, 'Solicitud', 'b'))
  })
  it('genera referencias seguras también al abrir la app por una IP local sin randomUUID', () => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => webcrypto.getRandomValues(bytes) })
    expect(idSubidaDocumento(archivo(), 'Solicitud', 'a')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})
