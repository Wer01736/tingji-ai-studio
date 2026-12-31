// Optional device-only vault. No passphrase or cleartext key is persisted.
const name = 'tingji.byok.v1'
const enc = new TextEncoder()
export const remembered = () => {
  try {
    return !!localStorage.getItem(name)
  } catch {
    return false
  }
}
export const forget = () => {
  if (remembered()) localStorage.removeItem(name)
}
async function derive(pass: string, salt: Uint8Array<ArrayBuffer>) {
  const k = await crypto.subtle.importKey(
    'raw',
    enc.encode(pass),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    k,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function lock(key: string, pass: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12))
  const value = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await derive(pass, salt),
    enc.encode(key),
  )
  localStorage.setItem(
    name,
    JSON.stringify({
      salt: [...salt],
      iv: [...iv],
      data: [...new Uint8Array(value)],
    }),
  )
}
export async function unlock(pass: string) {
  const { salt, iv, data } = JSON.parse(localStorage.getItem(name) || '{}')
  const key = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv) },
    await derive(pass, new Uint8Array(salt)),
    new Uint8Array(data),
  )
  return new TextDecoder().decode(key)
}
