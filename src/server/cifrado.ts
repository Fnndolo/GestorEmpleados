import 'server-only'
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

/**
 * Cifrado de datos sensibles a nivel de aplicación (Ley 1581): lo que se guarda
 * en la base queda ilegible para quien entre al panel de Supabase; solo el
 * servidor de la app, que tiene la llave, lo puede leer.
 *
 * - Una sola llave maestra: `CIFRADO_LLAVE` (32 bytes en base64), solo en Vercel.
 *   De ella se deriva una sub-llave por uso (HKDF), p. ej. "campos" o "archivos".
 * - AES-256-GCM: cifra y además detecta si el valor fue alterado.
 * - Formato guardado: `v1:<base64(iv | tag | cifrado)>`. La versión permite
 *   cambiar la llave más adelante sin perder lo ya cifrado.
 * - `descifrarCampo` deja pasar sin tocar los valores que no empiezan por `v1:`
 *   (datos anteriores al cifrado), para poder migrar de a poco.
 *
 * ¡Si la llave se pierde, lo cifrado no se puede recuperar! Guardarla aparte.
 */

const PREFIJO = 'v1:'
const IV_BYTES = 12
const TAG_BYTES = 16

const subllaves = new Map<string, Buffer>()

function llaveMaestra(): Buffer {
  const b64 = process.env.CIFRADO_LLAVE
  if (!b64) throw new Error('Falta la variable CIFRADO_LLAVE: no se pueden cifrar ni leer datos sensibles.')
  const llave = Buffer.from(b64, 'base64')
  if (llave.length !== 32) throw new Error('CIFRADO_LLAVE debe ser de 32 bytes en base64.')
  return llave
}

function subllave(uso: string): Buffer {
  let k = subllaves.get(uso)
  if (!k) {
    k = Buffer.from(hkdfSync('sha256', llaveMaestra(), Buffer.alloc(0), `gestor-empleados:${uso}:v1`, 32))
    subllaves.set(uso, k)
  }
  return k
}

/** Cifra un campo de texto. `null`/vacío se guardan como `null`. */
export function cifrarCampo(valor: string | null | undefined): string | null {
  if (valor == null || valor === '') return null
  const iv = randomBytes(IV_BYTES)
  const c = createCipheriv('aes-256-gcm', subllave('campos'), iv)
  const cifrado = Buffer.concat([c.update(valor, 'utf8'), c.final()])
  return PREFIJO + Buffer.concat([iv, c.getAuthTag(), cifrado]).toString('base64')
}

/** Descifra un campo. Un valor sin el prefijo `v1:` (dato antiguo) se devuelve tal cual. */
export function descifrarCampo(valor: string | null | undefined): string | null {
  if (valor == null) return null
  if (!valor.startsWith(PREFIJO)) return valor
  const datos = Buffer.from(valor.slice(PREFIJO.length), 'base64')
  const iv = datos.subarray(0, IV_BYTES)
  const tag = datos.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const d = createDecipheriv('aes-256-gcm', subllave('campos'), iv)
  d.setAuthTag(tag)
  return Buffer.concat([d.update(datos.subarray(IV_BYTES + TAG_BYTES)), d.final()]).toString('utf8')
}

/** ¿El valor ya está cifrado? (para migraciones de datos existentes). */
export const estaCifrado = (valor: string | null | undefined) => !!valor?.startsWith(PREFIJO)

/**
 * Cifra en la base los registros que aún tienen el valor en claro (datos
 * anteriores al cifrado). Solo el servidor tiene la llave, así que la migración
 * la hace la propia app al leer. Va con `prisma` y no con `dbAuditado` a
 * propósito: el diff de auditoría guardaría el valor en claro como "antes".
 * Devuelve los registros con el valor ya descifrado para mostrarlo.
 */
export async function cifrarPendientes<T extends { id: string }, K extends keyof T & string>(
  filas: T[],
  campo: K,
  guardar: (id: string, cifrado: string | null) => Promise<unknown>,
): Promise<T[]> {
  for (const f of filas) {
    const v = f[campo] as unknown as string | null
    if (v && !estaCifrado(v)) await guardar(f.id, cifrarCampo(v))
  }
  return filas.map((f) => ({ ...f, [campo]: descifrarCampo(f[campo] as unknown as string | null) }))
}
