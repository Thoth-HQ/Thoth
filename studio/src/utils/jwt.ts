export interface JwtPayload {
  sub?: string | number
  is_demo?: boolean
  exp?: number
}

export function decodeJwtPayload(token: string | null): JwtPayload | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length < 2) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const json = atob(padded)
    const parsed = JSON.parse(json)
    return typeof parsed === 'object' && parsed !== null ? parsed as JwtPayload : null
  } catch {
    return null
  }
}

export function isDemoToken(token: string | null): boolean {
  return Boolean(decodeJwtPayload(token)?.is_demo)
}

export function getUserIdFromToken(token: string | null): string {
  const sub = decodeJwtPayload(token)?.sub
  if (sub === undefined || sub === null || String(sub).trim() === '') {
    return 'anonymous'
  }
  return String(sub)
}
