// Pure merge of two snapshots (this device vs. the cloud copy). No I/O here, so it is easy to test.

/** Record of something deleted, so other devices delete it too instead of bringing it back. */
export interface Remocao {
  chave: string
  em: number
}

/** How the records of one collection are identified, compared and cleaned. */
export interface Colecao<T> {
  /**
   * Same record on every device, regardless of local database ids. Deletions are recorded under this key,
   * so keys must be unique across all collections (prefix them, e.g. `tag:${id}`, when in doubt).
   */
  chave(registro: T): string
  /** When the record last changed (ms). Default: its `atualizadoEm` field, or 0. */
  versao?(registro: T): number
  /**
   * Picks the winner when both sides have the record. `a` is the cloud copy, `b` is this device's.
   * Default: the higher `versao`; on a tie, this device's.
   */
  escolher?(a: T, b: T): T
  /** Removes what only makes sense on this device (e.g. an auto-increment id) before it leaves it. */
  limpar?(registro: T): T
  /** The record marked as changed at `agora`, used when restoring a version. Default: sets `atualizadoEm`. */
  tocar?(registro: T, agora: number): T
}

/** Map of collection name -> record type, e.g. `{ tarefas: Tarefa; etiquetas: Etiqueta }`. */
export type Modelo = Record<string, object>

export type Colecoes<M extends Modelo> = { [K in keyof M]: Colecao<M[K]> }
export type Dados<M extends Modelo> = { [K in keyof M]: M[K][] }
export type Estado<M extends Modelo> = Dados<M> & { removidos: Remocao[] }

export const NOVENTA_DIAS = 90 * 86_400_000

export const versaoDe = <T>(c: Colecao<T>, r: T): number =>
  c.versao ? c.versao(r) : Number((r as { atualizadoEm?: unknown }).atualizadoEm ?? 0) || 0

export const limparCom = <T>(c: Colecao<T>, r: T): T => (c.limpar ? c.limpar(r) : r)

export const tocarCom = <T>(c: Colecao<T>, r: T, agora: number): T => (c.tocar ? c.tocar(r, agora) : ({ ...r, atualizadoEm: agora } as T))

export const nomesDe = <M extends Modelo>(colecoes: Colecoes<M>) => Object.keys(colecoes) as (keyof M & string)[]

export function validarColecoes<M extends Modelo>(colecoes: Colecoes<M>) {
  const nomes = nomesDe(colecoes)
  if (!nomes.length) throw new Error('Informe ao menos uma coleção para sincronizar.')
  if ((nomes as string[]).includes('removidos')) throw new Error('"removidos" é reservado e não pode ser o nome de uma coleção.')
}

export function mesclar<M extends Modelo>(colecoes: Colecoes<M>, local: Estado<M>, remoto: Estado<M> | null, opcoes: { agora?: number; retencao?: number } = {}): Estado<M> {
  const { agora = Date.now(), retencao = NOVENTA_DIAS } = opcoes

  const removidos = new Map<string, number>()
  for (const r of [...(remoto?.removidos ?? []), ...local.removidos]) removidos.set(r.chave, Math.max(r.em, removidos.get(r.chave) ?? 0))

  const resultado = {} as Dados<M>
  for (const nome of nomesDe(colecoes)) {
    const c = colecoes[nome]
    const porChave = new Map<string, M[typeof nome]>()
    // Cloud first, then this device: with the default rule, this device wins ties
    for (const r of [...(remoto?.[nome] ?? []), ...(local[nome] ?? [])]) {
      const k = c.chave(r)
      const atual = porChave.get(k)
      if (!atual) porChave.set(k, r)
      else if (c.escolher) porChave.set(k, c.escolher(atual, r))
      else porChave.set(k, versaoDe(c, r) >= versaoDe(c, atual) ? r : atual)
    }
    // A deletion wins over anything older than it; a record re-added after the deletion stays
    for (const [k, r] of porChave) {
      const em = removidos.get(k)
      if (em !== undefined && em >= versaoDe(c, r)) porChave.delete(k)
    }
    resultado[nome] = [...porChave.values()].map((r) => limparCom(c, r))
  }

  return {
    ...resultado,
    removidos: [...removidos.entries()].filter(([, em]) => agora - em < retencao).map(([chave, em]) => ({ chave, em })),
  }
}

/** JSON with object keys sorted, so equal data always gives equal text. */
export function jsonEstavel(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  )
}

/** Canonical text of a state: cleaned records sorted by key, to tell whether two states hold the same data. */
export function normalizarEstado<M extends Modelo>(colecoes: Colecoes<M>, e: Estado<M>): string {
  const out: Record<string, unknown> = {}
  for (const nome of nomesDe(colecoes)) {
    const c = colecoes[nome]
    out[nome] = (e[nome] ?? [])
      .map((r) => [c.chave(r), limparCom(c, r)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, r]) => r)
  }
  out.removidos = [...e.removidos].sort((a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0))
  return jsonEstavel(out)
}
