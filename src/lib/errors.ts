// Wspólne bledy API (uzywane przez api.ts, adapter cloud i reguly cloud).

const NETWORK_ERROR_RE =
  /^(Failed to fetch|NetworkError|Load failed|Load failed due to access|The Internet connection appears to be offline)/i

export class ApiError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/** Czytelny komunikat błędu do UI (z pominięciem surowych błędów sieci przeglądarki). */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const message = err.message.trim()
    if (message && !NETWORK_ERROR_RE.test(message)) return message
  }
  return fallback
}
