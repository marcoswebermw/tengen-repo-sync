// Client-side encryption for the cloud copy: PBKDF2-SHA256 -> AES-256-GCM, data gzip-compressed first.
// Only ciphertext leaves the device; the password never does.

export const ITERACOES = 600_000

/** What is stored in the repository: everything needed to decrypt, except the password. */
export interface Envelope {
  /** Identifies which app wrote the file, so two apps never mix their data. */
  app: string
  versao: 1
  kdf: { alg: 'PBKDF2-SHA256'; iteracoes: number; sal: string }
  iv: string
  dados: string
}

export function paraBase64(bytes: Uint8Array): string {
  let s = ''
  for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000))
  return btoa(s)
}

export function deBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64.replace(/\s/g, ''))
  const bytes = new Uint8Array(s.length)
  for (let k = 0; k < s.length; k++) bytes[k] = s.charCodeAt(k)
  return bytes
}

export const novoSal = () => paraBase64(crypto.getRandomValues(new Uint8Array(16)))

/** Non-extractable key: it can be stored on this device (IndexedDB) but never read back as bytes. */
export async function derivarChave(senha: string, sal: string, iteracoes = ITERACOES): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: deBase64(sal), iterations: iteracoes },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function transformar(bytes: Uint8Array<ArrayBuffer>, t: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(t)).arrayBuffer())
}

export interface ParametrosCifra {
  app: string
  sal: string
  iteracoes?: number
}

export async function cifrar(dados: unknown, chave: CryptoKey, { app, sal, iteracoes = ITERACOES }: ParametrosCifra): Promise<Envelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const compactado = await transformar(new TextEncoder().encode(JSON.stringify(dados)), new CompressionStream('gzip'))
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, chave, compactado))
  return { app, versao: 1, kdf: { alg: 'PBKDF2-SHA256', iteracoes, sal }, iv: paraBase64(iv), dados: paraBase64(cifrado) }
}

export class SenhaIncorreta extends Error {
  constructor() {
    super('A senha não abre os dados da nuvem. Use a mesma senha dos seus outros aparelhos.')
    this.name = 'SenhaIncorreta'
  }
}

export async function decifrar<T>(env: Envelope, chave: CryptoKey): Promise<T> {
  let claro: ArrayBuffer
  try {
    claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deBase64(env.iv) }, chave, deBase64(env.dados))
  } catch {
    // AES-GCM authenticates: a wrong key (or tampered data) always fails here
    throw new SenhaIncorreta()
  }
  const json = await transformar(new Uint8Array(claro), new DecompressionStream('gzip'))
  return JSON.parse(new TextDecoder().decode(json)) as T
}
