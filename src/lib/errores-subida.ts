/** Mensajes del navegador que no sirven como explicación para quien adjunta un soporte. */
export function mensajeErrorSubida(error: unknown): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'No tienes conexión a Internet. Recupera la conexión y vuelve a enviar el archivo.'
  }
  const mensaje = error instanceof Error ? error.message.trim() : ''
  if (!mensaje || /failed to fetch|fetch failed|networkerror|network request failed|load failed|failed to load|aborted|aborterror/i.test(mensaje)) {
    return 'Se interrumpió la conexión y no pudimos confirmar el envío. Revisa tu conexión y vuelve a intentarlo.'
  }
  return mensaje
}
