// Minimal GitHub REST client: one file in one repository, read and written through the Contents API.
// The browser talks to GitHub directly; there is no server in the middle.

const API = 'https://api.github.com'

export interface Credenciais {
  /** "usuario/repositorio" */
  repo: string
  /** Fine-grained token with "Contents: Read and write" on that repository only. */
  token: string
}

export interface InfoRepo {
  private: boolean
  permissions?: { push?: boolean }
}

export interface ArquivoRemoto {
  texto: string
  sha: string
}

export interface Commit {
  sha: string
  em: string
}

/** Another device wrote the file between our read and our write. */
export class Conflito extends Error {
  constructor() {
    super('O arquivo mudou no GitHub durante o envio.')
    this.name = 'Conflito'
  }
}

const caminhoArquivo = (arquivo: string) => arquivo.split('/').map(encodeURIComponent).join('/')

async function gh(token: string, caminho: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(API + caminho, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token.trim()}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        // e.g. Accept: raw, to download a file's bytes instead of its JSON description
        ...(init.headers as Record<string, string> | undefined),
      },
      cache: 'no-store',
    })
  } catch {
    throw new Error('Sem conexão com o GitHub.')
  }
}

function erroDe(r: Response, contexto: string): Error {
  if (r.status === 401) return new Error('Token do GitHub inválido ou expirado. Gere outro e conecte de novo.')
  if (r.status === 403) return new Error('O token não tem permissão de escrita no repositório (Contents: Read and write).')
  if (r.status === 404) return new Error('Repositório não encontrado, ou o token não tem acesso a ele.')
  return new Error(`${contexto}: o GitHub respondeu ${r.status}.`)
}

export async function verificarRepositorio(repo: string, token: string): Promise<InfoRepo> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo.trim())) throw new Error('Informe o repositório no formato usuario/repositorio.')
  const r = await gh(token, `/repos/${repo.trim()}`)
  if (!r.ok) throw erroDe(r, 'Ao acessar o repositório')
  return (await r.json()) as InfoRepo
}

/** The file's current text and sha, or null when it does not exist yet (first sync). */
export async function baixarArquivo(cred: Credenciais, arquivo: string): Promise<ArquivoRemoto | null> {
  const url = `/repos/${cred.repo}/contents/${caminhoArquivo(arquivo)}`
  const r = await gh(cred.token, url)
  // 404 = no file yet. An empty repository also answers 404 here, so tell it apart from a missing repository.
  if (r.status === 404) {
    await verificarRepositorio(cred.repo, cred.token)
    return null
  }
  if (!r.ok) throw erroDe(r, 'Ao baixar os dados')
  const j = (await r.json()) as { sha: string; content?: string; encoding?: string }
  if (j.encoding === 'base64' && j.content) {
    const s = atob(j.content.replace(/\s/g, ''))
    const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0))
    return { texto: new TextDecoder().decode(bytes), sha: j.sha }
  }
  // Files over 1 MB come without content: fetch the raw bytes instead
  const bruto = await gh(cred.token, url, { headers: { Accept: 'application/vnd.github.raw+json' } })
  if (!bruto.ok) throw erroDe(bruto, 'Ao baixar os dados')
  return { texto: await bruto.text(), sha: j.sha }
}

/** Writes the file. Pass the sha that was read, so a concurrent write is detected instead of overwritten. */
export async function enviarArquivo(cred: Credenciais, arquivo: string, texto: string, mensagem: string, sha?: string): Promise<void> {
  const bytes = new TextEncoder().encode(texto)
  let bin = ''
  for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000))
  const r = await gh(cred.token, `/repos/${cred.repo}/contents/${caminhoArquivo(arquivo)}`, {
    method: 'PUT',
    body: JSON.stringify({ message: mensagem, content: btoa(bin), ...(sha ? { sha } : {}) }),
  })
  if (r.status === 409 || r.status === 422) throw new Conflito()
  if (!r.ok) throw erroDe(r, 'Ao enviar os dados')
}

/** Every write is a commit, so the file's commit history is its list of versions (newest first). */
export async function listarCommits(cred: Credenciais, arquivo: string, limite = 30): Promise<Commit[]> {
  const r = await gh(cred.token, `/repos/${cred.repo}/commits?path=${encodeURIComponent(arquivo)}&per_page=${limite}`)
  if (!r.ok) throw erroDe(r, 'Ao listar as versões')
  const lista = (await r.json()) as { sha: string; commit: { committer?: { date?: string }; author?: { date?: string } } }[]
  return lista.map((c) => ({ sha: c.sha, em: c.commit.committer?.date ?? c.commit.author?.date ?? '' }))
}

/** The file's text as it was in a given commit. */
export async function lerArquivoNoCommit(cred: Credenciais, arquivo: string, sha: string): Promise<string> {
  const r = await gh(cred.token, `/repos/${cred.repo}/contents/${caminhoArquivo(arquivo)}?ref=${encodeURIComponent(sha)}`, {
    headers: { Accept: 'application/vnd.github.raw+json' },
  })
  if (!r.ok) throw erroDe(r, 'Ao baixar a versão')
  return r.text()
}
