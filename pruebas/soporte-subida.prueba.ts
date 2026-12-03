import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { instalarSesionFalsa, actuarComo } from './sesion-falsa'
import type { UsuarioSesion } from '@/lib/permisos/tipos'

instalarSesionFalsa()
const { prisma } = await import('@/lib/db')
const { POST } = await import('@/app/api/documentos/subir/route')
const { guardarPdfTemporal, leerPdfTemporal } = await import('@/server/archivos-temporales')
const { eliminarArchivo, leerArchivo } = await import('@/server/storage')

const solicitudId = randomUUID()
const PDF = Buffer.from('%PDF-1.7 soporte sintético para prueba, sin datos médicos')
let usuario: UsuarioSesion

function peticion(fd: FormData) {
  return new NextRequest('http://localhost:3000/api/documentos/subir', { method: 'POST', body: fd })
}
function formulario(id: string) {
  const fd = new FormData()
  fd.set('archivo', new File([PDF], 'soporte-prueba.pdf', { type: 'application/pdf' }))
  fd.set('entidadTipo', 'Solicitud'); fd.set('entidadId', solicitudId)
  fd.set('nombre', 'Soporte sintético de prueba'); fd.set('subidaId', id)
  return fd
}

beforeAll(async () => {
  if ((process.env.STORAGE_DRIVER ?? 'local') !== 'local') throw new Error('Esta prueba solo utiliza almacenamiento local.')
  const c = await prisma.colaborador.findFirstOrThrow({ where: { usuarioId: { not: null } }, include: { usuario: true } })
  const u = c.usuario!
  usuario = {
    id: u.id, email: u.email, nombre: u.name, estado: 'ACTIVO', debeCambiarPassword: false,
    rolId: u.rolId, rolNombre: 'Colaborador de prueba', rolNombres: ['Colaborador de prueba'],
    colaboradorId: c.id, sedeIds: [], permisos: [{ modulo: 'autoservicio', accion: 'CREAR', alcance: 'PROPIO' }],
  }
  await prisma.solicitud.create({ data: { id: solicitudId, colaboradorId: c.id, tipo: 'INCAPACIDAD', datos: { prueba: 'subida de soporte con reintento' } } })
})

describe('soporte de autoservicio con base y archivos locales', () => {
  it('recupera el documento si se perdió la respuesta y ya se retiró su temporal', async () => {
    actuarComo(usuario)
    const subidaId = randomUUID()
    const { ref } = await guardarPdfTemporal(PDF, usuario.id)
    const fd = new FormData()
    fd.set('archivoRef', ref); fd.set('archivoNombre', 'soporte.pdf')
    fd.set('entidadTipo', 'Solicitud'); fd.set('entidadId', solicitudId); fd.set('subidaId', subidaId)
    const primero = await POST(peticion(fd))
    expect(primero.status).toBe(200)
    await expect(leerPdfTemporal(ref, usuario.id)).rejects.toThrow()
    // El cliente perdió la primera respuesta: repite exactamente el mismo envío.
    const repetido = await POST(peticion(fd))
    expect(repetido.status).toBe(200)
    expect((await repetido.json()).id).toBe(subidaId)
    expect(await prisma.documento.count({ where: { id: subidaId } })).toBe(1)
    const doc = await prisma.documento.findUniqueOrThrow({ where: { id: subidaId } })
    expect(doc.nivelAcceso).toBe('SST_MEDICO')
    expect((await leerArchivo(doc.storagePath)).equals(PDF)).toBe(true)
  })
  it('dos envíos simultáneos del mismo soporte publican un solo documento', async () => {
    actuarComo(usuario)
    const subidaId = randomUUID()
    const res = await Promise.all([POST(peticion(formulario(subidaId))), POST(peticion(formulario(subidaId)))])
    expect(res.map((r) => r.status)).toEqual([200, 200])
    expect(await prisma.documento.count({ where: { id: subidaId } })).toBe(1)
  })
  it('mantiene el control de dueño aunque ya exista una subida con esa referencia', async () => {
    actuarComo(usuario)
    const subidaId = randomUUID()
    expect((await POST(peticion(formulario(subidaId)))).status).toBe(200)
    actuarComo({ ...usuario, colaboradorId: randomUUID() })
    expect((await POST(peticion(formulario(subidaId)))).status).toBe(403)
  })
  it('rechaza una referencia mal formada sin almacenar el archivo', async () => {
    actuarComo(usuario)
    expect((await POST(peticion(formulario('referencia-inválida')))).status).toBe(400)
  })
  it('requiere sesión para recuperar o enviar un archivo', async () => {
    actuarComo(null)
    expect((await POST(peticion(formulario(randomUUID())))).status).toBe(401)
  })
})

afterAll(async () => {
  const docs = await prisma.documento.findMany({ where: { entidadTipo: 'Solicitud', entidadId: solicitudId } })
  for (const doc of docs) await eliminarArchivo(doc.storagePath)
  await prisma.documento.deleteMany({ where: { entidadTipo: 'Solicitud', entidadId: solicitudId } })
  await prisma.solicitud.deleteMany({ where: { id: solicitudId } })
  await prisma.auditLog.deleteMany({ where: { modelo: 'Documento', registroId: { in: docs.map((d) => d.id) } } })
  actuarComo(null)
})
