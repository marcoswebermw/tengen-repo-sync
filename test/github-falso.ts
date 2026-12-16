// In-memory stand-in for the parts of the GitHub API the library calls. Replaces globalThis.fetch.

interface Commit {
  sha: string
  texto: string
  em: string
}

export function githubFalso(repo = 'usuario/dados') {
  const historico = new Map<string, Commit[]>() // path -> commits, oldest first
  let contador = 0
  const original = globalThis.fetch
  /** Runs before a PUT is accepted: lets a test simulate another device writing in between. */
  let antesDeGravar: (() => void) | undefined

  const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })

  function gravar(caminho: string, texto: string) {
    const lista = historico.get(caminho) ?? []
    const c = { sha: `sha${++contador}`, texto, em: new Date(Date.now() + contador * 1000).toISOString() }
    historico.set(caminho, [...lista, c])
    return c
  }

  globalThis.fetch = (async (entrada: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(entrada))
    const metodo = init.method ?? 'GET'
    const cab = (init.headers ?? {}) as Record<string, string>
    const bruto = cab.Accept === 'application/vnd.github.raw+json'
    if (cab.Authorization !== 'Bearer token-ok') return json({ message: 'Bad credentials' }, 401)

    const prefixo = `/repos/${repo}`
    if (!url.pathname.startsWith(prefixo)) return json({ message: 'Not Found' }, 404)
    const resto = url.pathname.slice(prefixo.length)

    if (resto === '') return json({ private: true, permissions: { push: true } })

    if (resto === '/commits') {
      const lista = [...(historico.get(url.searchParams.get('path')!) ?? [])].reverse()
      return json(lista.map((c) => ({ sha: c.sha, commit: { committer: { date: c.em } } })))
    }

    if (resto.startsWith('/contents/')) {
      const caminho = decodeURIComponent(resto.slice('/contents/'.length))
      const lista = historico.get(caminho) ?? []
      const ultimo = lista.at(-1)
      if (metodo === 'GET') {
        const ref = url.searchParams.get('ref')
        const c = ref ? lista.find((x) => x.sha === ref) : ultimo
        if (!c) return json({ message: 'Not Found' }, 404)
        if (bruto) return new Response(c.texto)
        return json({ sha: c.sha, encoding: 'base64', content: Buffer.from(c.texto).toString('base64') })
      }
      if (metodo === 'PUT') {
        const corpo = JSON.parse(String(init.body)) as { content: string; sha?: string; message: string }
        antesDeGravar?.()
        antesDeGravar = undefined
        const atual = historico.get(caminho)?.at(-1)
        if (atual ? corpo.sha !== atual.sha : corpo.sha) return json({ message: 'conflict' }, 409)
        const c = gravar(caminho, Buffer.from(corpo.content, 'base64').toString())
        return json({ content: { sha: c.sha } }, atual ? 200 : 201)
      }
    }
    return json({ message: 'Not Found' }, 404)
  }) as typeof fetch

  return {
    historico,
    gravar,
    aoGravar(fn: () => void) {
      antesDeGravar = fn
    },
    restaurar() {
      globalThis.fetch = original
    },
  }
}
