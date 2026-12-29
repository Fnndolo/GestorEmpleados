import { describe, it, expect, beforeAll, vi } from 'vitest'
import { randomBytes } from 'node:crypto'

beforeAll(() => {
  vi.stubEnv('CIFRADO_LLAVE', randomBytes(32).toString('base64'))
})

describe('cifrado de campos', async () => {
  const { cifrarCampo, descifrarCampo, estaCifrado } = await import('./cifrado')

  it('cifra y descifra, y lo guardado no contiene el texto', () => {
    const c = cifrarCampo('J45.9')!
    expect(c.startsWith('v1:')).toBe(true)
    expect(c).not.toContain('J45')
    expect(descifrarCampo(c)).toBe('J45.9')
  })

  it('el mismo valor no da dos veces el mismo cifrado', () => {
    expect(cifrarCampo('A09')).not.toBe(cifrarCampo('A09'))
  })

  it('vacío y null quedan en null', () => {
    expect(cifrarCampo('')).toBeNull()
    expect(cifrarCampo(null)).toBeNull()
    expect(descifrarCampo(null)).toBeNull()
  })

  it('un dato antiguo sin cifrar se lee tal cual', () => {
    expect(descifrarCampo('M54.5')).toBe('M54.5')
    expect(estaCifrado('M54.5')).toBe(false)
  })

  it('un valor alterado no se acepta', () => {
    const c = cifrarCampo('J45.9')!
    const b = Buffer.from(c.slice(3), 'base64')
    b[b.length - 1] ^= 1
    expect(() => descifrarCampo('v1:' + b.toString('base64'))).toThrow()
  })
})
