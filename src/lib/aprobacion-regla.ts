/**
 * Quién ve y quién resuelve el paso pendiente de una solicitud.
 * Mientras el paso es del jefe inmediato, SOLO el jefe la ve (nadie más se entera
 * hasta que él la apruebe). Excepción: si el jefe no tiene cuenta activa en la app,
 * Talento Humano la toma para que no quede atascada.
 * Pasos de Talento Humano: RRHH/Subgerencia resuelven; el Administrador solo ve.
 */
export type ReglaUsuario = { rolNombre: string; colaboradorId: string | null }
export type ReglaPaso = { usaJefeInmediato: boolean; rolAprobador: string | null }
export type ReglaColaborador = { jefeInmediatoId: string | null; jefeConCuenta: boolean }

const TALENTO_HUMANO = ['Recursos Humanos', 'Subgerencia']

export function puedeResolverPaso(u: ReglaUsuario, paso: ReglaPaso, c: ReglaColaborador): boolean {
  const esTH = TALENTO_HUMANO.includes(u.rolNombre)
  if (paso.usaJefeInmediato) {
    if (u.colaboradorId != null && u.colaboradorId === c.jefeInmediatoId) return true
    return esTH && !c.jefeConCuenta
  }
  return esTH || (paso.rolAprobador != null && paso.rolAprobador === u.rolNombre)
}

/** El Administrador sigue el proceso (solo lectura) una vez pasa del jefe. */
export function puedeVerPaso(u: ReglaUsuario, paso: ReglaPaso, c: ReglaColaborador): boolean {
  if (puedeResolverPaso(u, paso, c)) return true
  if (u.rolNombre !== 'Administrador') return false
  return !paso.usaJefeInmediato || !c.jefeConCuenta
}

/** Select de Prisma para saber si el jefe tiene cuenta activa. */
export const selectJefeCuenta = { jefeInmediato: { select: { usuario: { select: { estado: true } } } } } as const
export function jefeConCuenta(col: { jefeInmediato?: { usuario: { estado: string } | null } | null }): boolean {
  return col.jefeInmediato?.usuario?.estado === 'ACTIVO'
}
