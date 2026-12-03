import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { UsuarioSesion } from '@/server/sesion'
import { documentoDeSubidaPrevia, guardarDocumento } from './documentos'

const m = vi.hoisted(() => ({ find: vi.fn(), create: vi.fn(), subir: vi.fn(), eliminar: vi.fn(), solicitud: vi.fn() }))
vi.mock('@/lib/db', () => ({ prisma: { documento: { findUnique: m.find }, solicitud: { findUnique: m.solicitud } } }))
vi.mock('@/lib/auditoria', () => ({ dbAuditado: { documento: { create: m.create } } }))
vi.mock('@/server/storage', () => ({ subirArchivo: m.subir, eliminarArchivo: m.eliminar }))
vi.mock('@/server/sesion', () => ({ tienePermiso: vi.fn() }))
vi.mock('@/server/accion', () => ({ ErrorNegocio: class extends Error {} }))
vi.mock('@/server/vencimientos/servicio', () => ({ publicarVencimiento: vi.fn(), cancelarVencimiento: vi.fn() }))

const usuario = { id: 'persona' } as UsuarioSesion
const datos = { subidaId: 'subida', entidadTipo: 'Solicitud', entidadId: 'solicitud', nombre: 'Soporte' }
const archivo = { nombre: 'incapacidad.pdf', mimeType: 'application/pdf', contenido: Buffer.from('%PDF-1.7 prueba') }
const doc = { id: 'subida', subidoPorId: 'persona', entidadTipo: 'Solicitud', entidadId: 'solicitud', fechaVencimiento: null, storagePath: 'ruta-previa.pdf' }
beforeEach(() => {
  vi.resetAllMocks()
  m.find.mockResolvedValue(null)
  m.subir.mockResolvedValue({ bucket: 'documentos', storagePath: 'ruta-nueva.pdf', mimeType: 'application/pdf', tamanoBytes: archivo.contenido.length })
  m.create.mockResolvedValue(doc)
  m.eliminar.mockResolvedValue(undefined)
  m.solicitud.mockResolvedValue({ tipo: 'INCAPACIDAD' })
})

describe('un documento por envío, incluso al perder la respuesta', () => {
  it('guarda la referencia, la huella y el nivel de salud del soporte', async () => {
    await guardarDocumento(usuario, datos, archivo)
    expect(m.create.mock.calls[0][0].data).toMatchObject({ id: datos.subidaId, nivelAcceso: 'SST_MEDICO', sha256: createHash('sha256').update(archivo.contenido).digest('hex') })
  })
  it('recupera la subida ya terminada sin guardar otra copia', async () => {
    m.find.mockResolvedValue(doc)
    expect(await guardarDocumento(usuario, datos, archivo)).toMatchObject({ id: doc.id, reutilizado: true })
    expect(m.subir).not.toHaveBeenCalled(); expect(m.create).not.toHaveBeenCalled()
  })
  it.each([
    { ...doc, subidoPorId: 'otra-persona' },
    { ...doc, entidadId: 'otra-solicitud' },
    { ...doc, entidadTipo: 'Permiso' },
  ])('no permite reutilizar la referencia de otra persona o entidad', async (previo) => {
    m.find.mockResolvedValue(previo)
    await expect(guardarDocumento(usuario, datos, archivo)).rejects.toThrow('no corresponde')
    expect(m.subir).not.toHaveBeenCalled()
  })
  it('dos envíos concurrentes recuperan el mismo documento y retiran el archivo sobrante', async () => {
    m.find.mockResolvedValueOnce(null).mockResolvedValueOnce(doc)
    m.create.mockRejectedValue({ code: 'P2002' })
    expect(await guardarDocumento(usuario, datos, archivo)).toMatchObject({ id: doc.id, reutilizado: true })
    expect(m.eliminar).toHaveBeenCalledWith('ruta-nueva.pdf')
  })
  it('no confunde un fallo de base de datos con una subida terminada', async () => {
    m.create.mockRejectedValue(new Error('Base no disponible'))
    await expect(guardarDocumento(usuario, datos, archivo)).rejects.toThrow('Base no disponible')
    expect(m.eliminar).not.toHaveBeenCalled()
  })
  it('mantiene las subidas anteriores que no traían referencia', async () => {
    const sinReferencia = { entidadTipo: datos.entidadTipo, entidadId: datos.entidadId, nombre: datos.nombre }
    await guardarDocumento(usuario, sinReferencia, archivo)
    expect(m.find).not.toHaveBeenCalled()
    expect(m.create.mock.calls[0][0].data).not.toHaveProperty('id')
  })
  it('permite consultar el resultado previo únicamente para su dueño y destino', async () => {
    m.find.mockResolvedValue(doc)
    expect(await documentoDeSubidaPrevia('subida', 'persona', datos)).toEqual(doc)
  })
})
