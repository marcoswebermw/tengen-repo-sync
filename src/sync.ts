// Sync between devices through one encrypted file in a private GitHub repository.
import { cifrar, decifrar, derivarChave, novoSal, ITERACOES, SenhaIncorreta, type Envelope } from './cripto.ts'
import { baixarArquivo, Conflito, enviarArquivo, lerArquivoNoCommit, listarCommits, verificarRepositorio, type Commit } from './github.ts'
import { limparCom, mesclar, nomesDe, normalizarEstado, NOVENTA_DIAS, tocarCom, validarColecoes, type Colecoes, type Dados, type Estado, type Modelo, type Remocao } from './mesclagem.ts'

/** This device's data: the app reads and writes its own storage (IndexedDB, localStorage, SQLite…). */
export interface AdaptadorLocal<M extends Modelo> {
  /** Every record of every collection, as stored here. */
  ler(): Promise<Dados<M>>
  /** Makes this device hold exactly these records: add the new, update the changed, delete the missing. */
  aplicar(dados: Dados<M>): Promise<void>
  /** Calls `aoMudar` after every local change, for automatic sync. Returns a function that stops watching. */
  observar?(aoMudar: () => void): () => void
}

/**
 * Small key-value store for the connection (repository, token, derived key) and the deletion list.
 * Must keep a CryptoKey as is, so IndexedDB, not localStorage.
 */
export interface Armazenamento {
  ler<T>(chave: string): Promise<T | undefined>
  salvar(chave: string, valor: unknown): Promise<void>
}

export interface ConfigNuvem {
  repo: string
  token: string
  sal: string
  iteracoes: number
  chave: CryptoKey
  ultimaSync?: number
  ultimoErro?: string
}

export interface OpcoesSync<M extends Modelo> {
  /** Written into the file and checked on read, so two apps never mix their data. E.g. "minhas-tarefas". */
  appId: string
  /** Path of the file in the data repository, e.g. "tarefas.json". */
  arquivo: string
  colecoes: Colecoes<M>
  local: AdaptadorLocal<M>
  armazenamento: Armazenamento
  /** Keys used in `armazenamento`. Default: "nuvem" and "removidos". */
  chaves?: { config?: string; removidos?: string }
  /** How long deletions are remembered (ms). A device offline for longer may bring deleted records back. Default: 90 days. */
  retencaoRemocoes?: number
  /** PBKDF2 iterations for a new cloud copy. Default: 600 000. */
  iteracoes?: number
  /** Commit message of each sync. */
  mensagemCommit?: () => string
}

export interface ResultadoSync {
  enviado: boolean
  /** How many records arrived from other devices. */
  recebidos: number
}

export interface Versao {
  sha: string
  em: string
}

export class PrecisaSenha extends Error {
  constructor() {
    super('A senha da sincronização foi trocada em outro aparelho. Conecte de novo com a senha nova.')
    this.name = 'PrecisaSenha'
  }
}

export type Sync<M extends Modelo> = ReturnType<typeof criarSync<M>>

export function criarSync<M extends Modelo>(opcoes: OpcoesSync<M>) {
  const { appId, arquivo, colecoes, local, armazenamento } = opcoes
  validarColecoes(colecoes)
  const CHAVE_CONFIG = opcoes.chaves?.config ?? 'nuvem'
  const CHAVE_REMOVIDOS = opcoes.chaves?.removidos ?? 'removidos'
  const retencao = opcoes.retencaoRemocoes ?? NOVENTA_DIAS
  const mensagemCommit = opcoes.mensagemCommit ?? (() => `Sincronização ${new Date().toISOString()}`)
  const nomes = nomesDe(colecoes)

  const lerConfig = async () => (await armazenamento.ler<ConfigNuvem | null>(CHAVE_CONFIG)) ?? null
  const salvarConfig = (cfg: ConfigNuvem | null) => armazenamento.salvar(CHAVE_CONFIG, cfg)
  const lerRemovidos = async () => (await armazenamento.ler<Remocao[]>(CHAVE_REMOVIDOS)) ?? []

  /* ---------- remote file ---------- */

  async function baixar(cfg: Pick<ConfigNuvem, 'repo' | 'token'>) {
    const r = await baixarArquivo(cfg, arquivo)
    if (!r) return null
    return { envelope: lerEnvelope(r.texto), sha: r.sha }
  }

  function lerEnvelope(texto: string): Envelope {
    let envelope: Envelope
    try {
      envelope = JSON.parse(texto) as Envelope
    } catch {
      throw new Error(`O arquivo ${arquivo} do repositório não é um arquivo de sincronização.`)
    }
    if (envelope.app !== appId) throw new Error(`O arquivo ${arquivo} do repositório foi criado por outro app.`)
    return envelope
  }

  /* ---------- local state ---------- */

  let aplicando = false

  async function estadoLocal(): Promise<Estado<M>> {
    return { ...(await local.ler()), removidos: await lerRemovidos() }
  }

  async function aplicarLocal(e: Estado<M>) {
    const { removidos, ...dados } = e
    aplicando = true
    try {
      await local.aplicar(dados as unknown as Dados<M>)
      await armazenamento.salvar(CHAVE_REMOVIDOS, removidos)
    } finally {
      aplicando = false
    }
  }

  const total = (e: Dados<M>) => nomes.reduce((n, nome) => n + (e[nome]?.length ?? 0), 0)

  /** Call it when a record is deleted here, so other devices delete it too. */
  async function registrarRemocao(chave: string) {
    const lista = await lerRemovidos()
    await armazenamento.salvar(CHAVE_REMOVIDOS, [...lista.filter((r) => r.chave !== chave), { chave, em: Date.now() }])
  }

  const registrarRemocaoDe = <K extends keyof M>(colecao: K, registro: M[K]) => registrarRemocao(colecoes[colecao].chave(registro))

  /* ---------- connect ---------- */

  /**
   * First time on a device. If the cloud already has data, the password must open it;
   * otherwise this password becomes the one for every device.
   */
  async function conectar(repo: string, token: string, senha: string): Promise<{ jaTinhaDados: boolean; publico: boolean }> {
    repo = repo.trim()
    token = token.trim()
    if (!senha) throw new Error('Informe a senha de criptografia.')
    const info = await verificarRepositorio(repo, token)
    if (info.permissions && info.permissions.push === false) throw new Error('O token só pode ler o repositório. Dê permissão “Contents: Read and write”.')
    const remoto = await baixar({ repo, token })
    const sal = remoto?.envelope.kdf.sal ?? novoSal()
    const iteracoes = remoto?.envelope.kdf.iteracoes ?? opcoes.iteracoes ?? ITERACOES
    const chave = await derivarChave(senha, sal, iteracoes)
    if (remoto) await decifrar(remoto.envelope, chave) // throws SenhaIncorreta
    await salvarConfig({ repo, token, sal, iteracoes, chave })
    return { jaTinhaDados: !!remoto, publico: !info.private }
  }

  async function desconectar() {
    await salvarConfig(null)
  }

  /* ---------- sync ---------- */

  let emAndamento: Promise<ResultadoSync> | null = null
  let repetir = false

  /** Download, merge, apply here, upload if anything changed. Safe to call often: concurrent calls are joined. */
  function sincronizar(): Promise<ResultadoSync> {
    if (emAndamento) {
      repetir = true
      return emAndamento
    }
    emAndamento = (async () => {
      try {
        // Report every round, not only the last: a joined call may run a second, empty round
        const total: ResultadoSync = { enviado: false, recebidos: 0 }
        do {
          repetir = false
          const r = await rodada()
          total.enviado ||= r.enviado
          total.recebidos += r.recebidos
        } while (repetir)
        return total
      } finally {
        emAndamento = null
      }
    })()
    return emAndamento
  }

  async function rodada(): Promise<ResultadoSync> {
    const cfg = await lerConfig()
    if (!cfg) return { enviado: false, recebidos: 0 }
    try {
      for (let tentativa = 0; tentativa < 4; tentativa++) {
        const remoto = await baixar(cfg)
        if (remoto && remoto.envelope.kdf.sal !== cfg.sal) throw new PrecisaSenha()
        const dadosRemotos = remoto ? await decifrar<Estado<M>>(remoto.envelope, cfg.chave) : null
        const atual = await estadoLocal()
        const final = mesclar(colecoes, atual, dadosRemotos, { retencao })

        const depois = normalizarEstado(colecoes, final)
        if (depois !== normalizarEstado(colecoes, atual)) await aplicarLocal(final)
        const recebidos = Math.max(0, total(final) - total(atual))

        if (dadosRemotos && depois === normalizarEstado(colecoes, dadosRemotos)) {
          await salvarConfig({ ...cfg, ultimaSync: Date.now(), ultimoErro: undefined })
          return { enviado: false, recebidos }
        }
        try {
          const envelope = await cifrar(final, cfg.chave, { app: appId, sal: cfg.sal, iteracoes: cfg.iteracoes })
          await enviarArquivo(cfg, arquivo, JSON.stringify(envelope), mensagemCommit(), remoto?.sha)
        } catch (e) {
          // Another device wrote in between: start over from its version
          if (e instanceof Conflito) continue
          throw e
        }
        await salvarConfig({ ...cfg, ultimaSync: Date.now(), ultimoErro: undefined })
        return { enviado: true, recebidos }
      }
      throw new Error('Muitas alterações ao mesmo tempo em outros aparelhos. Tente de novo em instantes.')
    } catch (e) {
      const erro = e instanceof SenhaIncorreta ? new PrecisaSenha() : (e as Error)
      await salvarConfig({ ...cfg, ultimoErro: erro.message })
      throw erro
    }
  }

  /* ---------- earlier versions ---------- */

  async function exigirConfig() {
    const cfg = await lerConfig()
    if (!cfg) throw new Error('A sincronização não está conectada.')
    return cfg
  }

  /** Every sync is a commit of the file, so its history is the list of versions (newest first). */
  async function listarVersoes(limite = 30): Promise<Versao[]> {
    return (await listarCommits(await exigirConfig(), arquivo, limite)) satisfies Commit[]
  }

  async function lerVersao(cfg: ConfigNuvem, sha: string): Promise<Estado<M>> {
    const envelope = lerEnvelope(await lerArquivoNoCommit(cfg, arquivo, sha))
    // Versions saved before a password change use another key
    if (envelope.kdf.sal !== cfg.sal) throw new Error('Esta versão foi salva com uma senha anterior e não pode ser aberta com a atual.')
    return decifrar<Estado<M>>(envelope, cfg.chave)
  }

  const contar = (d: Dados<M>) => Object.fromEntries(nomes.map((n) => [n, d[n]?.length ?? 0])) as Record<keyof M, number>

  /** Opens a version without changing anything; returns how many records each collection held. */
  async function resumoDaVersao(sha: string): Promise<Record<keyof M, number>> {
    return contar(await lerVersao(await exigirConfig(), sha))
  }

  /**
   * Makes an earlier version the current data on every device: its records come back as
   * the newest change, and what it did not have is deleted everywhere.
   */
  async function restaurarVersao(sha: string): Promise<Record<keyof M, number>> {
    const cfg = await exigirConfig()
    const versao = await lerVersao(cfg, sha)
    const agora = Date.now()
    const ficam = new Set<string>()
    for (const n of nomes) for (const r of versao[n] ?? []) ficam.add(colecoes[n].chave(r))

    const faltando = (d: Dados<M>): Remocao[] =>
      nomes.flatMap((n) => (d[n] ?? []).map((r) => colecoes[n].chave(r)).filter((k) => !ficam.has(k)).map((chave) => ({ chave, em: agora })))

    const atual = await estadoLocal()
    const restaurado = {} as Dados<M>
    for (const n of nomes) restaurado[n] = (versao[n] ?? []).map((r) => tocarCom(colecoes[n], limparCom(colecoes[n], r), agora))
    await aplicarLocal({
      ...restaurado,
      removidos: [...atual.removidos, ...faltando(atual)].filter((r) => !ficam.has(r.chave)),
    })
    // Records that exist only in the cloud copy are covered too: their deletion is newer than them
    const remoto = await baixar(cfg)
    if (remoto && remoto.envelope.kdf.sal === cfg.sal) {
      const extras = faltando(await decifrar<Estado<M>>(remoto.envelope, cfg.chave))
      if (extras.length) await armazenamento.salvar(CHAVE_REMOVIDOS, [...(await lerRemovidos()), ...extras])
    }
    await sincronizar()
    return contar(versao)
  }

  /* ---------- automatic sync ---------- */

  let timer: ReturnType<typeof setTimeout> | undefined
  let pararObservar: (() => void) | undefined
  let removerOuvintes: (() => void) | undefined

  /** Sync a few seconds after the last call (e.g. after the last local change). */
  function agendar(atraso = 8000) {
    clearTimeout(timer)
    timer = setTimeout(() => sincronizar().catch(() => {}), atraso)
  }

  /** Syncs on start, after local changes, when the app comes back to the foreground and when the connection returns. */
  function iniciarAutomatica({ atrasoAposMudanca = 8000 }: { atrasoAposMudanca?: number } = {}) {
    if (pararObservar || removerOuvintes) return
    pararObservar = local.observar?.(() => {
      if (!aplicando) agendar(atrasoAposMudanca)
    })
    agendar(2000)
    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
      const aoVoltar = () => document.visibilityState === 'visible' && agendar(500)
      const aoConectar = () => agendar(500)
      document.addEventListener('visibilitychange', aoVoltar)
      window.addEventListener('online', aoConectar)
      removerOuvintes = () => {
        document.removeEventListener('visibilitychange', aoVoltar)
        window.removeEventListener('online', aoConectar)
      }
    } else removerOuvintes = () => {}
  }

  function pararAutomatica() {
    clearTimeout(timer)
    pararObservar?.()
    removerOuvintes?.()
    pararObservar = removerOuvintes = undefined
  }

  return {
    conectar,
    desconectar,
    lerConfig,
    sincronizar,
    agendar,
    iniciarAutomatica,
    pararAutomatica,
    registrarRemocao,
    registrarRemocaoDe,
    listarVersoes,
    resumoDaVersao,
    restaurarVersao,
  }
}
