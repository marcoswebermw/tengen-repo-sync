// Ready-made adapters. None of them imports a library: Dexie tables are used through the methods they already have.
import { jsonEstavel, limparCom, nomesDe, type Colecoes, type Dados, type Modelo } from './mesclagem.ts'
import type { AdaptadorLocal, Armazenamento } from './sync.ts'

/* ---------- Dexie ---------- */

/** The part of a Dexie table this adapter uses. */
export interface TabelaDexie {
  toArray(): Promise<object[]>
  add(registro: object): Promise<unknown>
  put(registro: object): Promise<unknown>
  delete(chave: unknown): Promise<unknown>
  schema: { primKey: { keyPath?: string | string[] | null; auto?: boolean } }
}

/** The part of a Dexie database this adapter uses. */
export interface BancoDexie {
  /** Typed loosely: these are Dexie's own Table objects, and this file does not import Dexie. */
  transaction(modo: 'rw', tabelas: any[], fn: () => Promise<void>): PromiseLike<unknown>
}

type Gancho = { subscribe(fn: () => void): void; unsubscribe(fn: () => void): void }
type ComGanchos = { hook(evento: 'creating' | 'updating' | 'deleting'): Gancho }

/**
 * Syncs Dexie tables, one per collection. Works with auto-increment keys (`++id`): the local id stays on
 * this device and records are matched by the collection's `chave` (remove the id in the collection's `limpar`).
 * Tables listed in `transacaoExtra` join the write transaction (e.g. a table updated by hooks).
 */
export function adaptadorDexie<M extends Modelo>(
  db: BancoDexie,
  tabelas: { [K in keyof M]: TabelaDexie },
  colecoes: Colecoes<M>,
  opcoes: { transacaoExtra?: TabelaDexie[] } = {},
): AdaptadorLocal<M> {
  const nomes = nomesDe(colecoes)
  const chavePrimaria = (t: TabelaDexie) => {
    const { keyPath, auto } = t.schema.primKey
    if (typeof keyPath !== 'string' || !keyPath) throw new Error('adaptadorDexie só aceita tabelas com chave primária simples (ex.: "id" ou "++id").')
    return { campo: keyPath, auto: !!auto }
  }
  const sem = (r: object, campo: string) => {
    const { [campo]: _x, ...resto } = r as Record<string, unknown>
    return resto
  }

  return {
    async ler() {
      const dados = {} as Dados<M>
      for (const n of nomes) dados[n] = (await tabelas[n].toArray()) as M[typeof n][]
      return dados
    },

    async aplicar(dados) {
      const todas = [...nomes.map((n) => tabelas[n]), ...(opcoes.transacaoExtra ?? [])]
      await db.transaction('rw', todas, async () => {
        for (const n of nomes) {
          const t = tabelas[n]
          const c = colecoes[n]
          const { campo, auto } = chavePrimaria(t)
          const id = (r: object) => (r as Record<string, unknown>)[campo]
          const atuais = new Map((await t.toArray()).map((r) => [c.chave(r as M[typeof n]), r]))
          const ficam = new Set<string>()
          for (const r of dados[n] ?? []) {
            const k = c.chave(r)
            ficam.add(k)
            const atual = atuais.get(k)
            // An auto-increment id from another device means nothing here
            const novo = auto ? sem(r, campo) : r
            if (!atual) await t.add(novo)
            else {
              const atualLimpo = auto ? sem(limparCom(c, atual as M[typeof n]), campo) : limparCom(c, atual as M[typeof n])
              if (jsonEstavel(atualLimpo) === jsonEstavel(novo)) continue
              if (auto) await t.put({ ...novo, [campo]: id(atual) })
              else {
                if (id(atual) !== id(r)) await t.delete(id(atual))
                await t.put(r)
              }
            }
          }
          for (const [k, r] of atuais) if (!ficam.has(k)) await t.delete(id(r))
        }
      })
    },

    observar(aoMudar) {
      // Dexie uses the return value of "creating" as the new key, so the subscriber must return nothing
      const fn = () => {
        aoMudar()
      }
      const ganchos = nomes.flatMap((n) => (['creating', 'updating', 'deleting'] as const).map((ev) => (tabelas[n] as unknown as ComGanchos).hook(ev)))
      for (const g of ganchos) g.subscribe(fn)
      return () => {
        for (const g of ganchos) g.unsubscribe(fn)
      }
    },
  }
}

/* ---------- in memory (tests, prototypes) ---------- */

export function adaptadorMemoria<M extends Modelo>(colecoes: Colecoes<M>, inicial: Partial<Dados<M>> = {}): AdaptadorLocal<M> & { dados: Dados<M>; alterar(fn: (d: Dados<M>) => void): void } {
  const ouvintes = new Set<() => void>()
  const dados = {} as Dados<M>
  for (const n of nomesDe(colecoes)) dados[n] = structuredClone(inicial[n] ?? [])
  return {
    dados,
    async ler() {
      return structuredClone(dados)
    },
    async aplicar(novos) {
      for (const n of nomesDe(colecoes)) dados[n] = structuredClone(novos[n] ?? [])
    },
    observar(aoMudar) {
      ouvintes.add(aoMudar)
      return () => ouvintes.delete(aoMudar)
    },
    /** Changes the data as the app would, and notifies the observers. */
    alterar(fn) {
      fn(dados)
      for (const o of ouvintes) o()
    },
  }
}

export function armazenamentoMemoria(): Armazenamento & { mapa: Map<string, unknown> } {
  const mapa = new Map<string, unknown>()
  return {
    mapa,
    async ler<T>(chave: string) {
      return mapa.get(chave) as T | undefined
    },
    async salvar(chave, valor) {
      mapa.set(chave, valor)
    },
  }
}

/* ---------- IndexedDB (no dependencies) ---------- */

/** Key-value store in its own IndexedDB database. Keeps the CryptoKey as a non-extractable key. */
export function armazenamentoIndexedDB(nomeBanco = 'tengen-repo-sync'): Armazenamento {
  const LOJA = 'config'
  let banco: Promise<IDBDatabase> | undefined
  const abrir = () =>
    (banco ??= new Promise((ok, falha) => {
      const req = indexedDB.open(nomeBanco, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(LOJA)
      req.onsuccess = () => ok(req.result)
      req.onerror = () => falha(req.error)
    }))
  const pedir = <T>(modo: IDBTransactionMode, fn: (loja: IDBObjectStore) => IDBRequest) =>
    abrir().then(
      (db) =>
        new Promise<T>((ok, falha) => {
          const tx = db.transaction(LOJA, modo)
          const req = fn(tx.objectStore(LOJA))
          tx.oncomplete = () => ok(req.result as T)
          tx.onerror = () => falha(tx.error)
        }),
    )
  return {
    ler: <T>(chave: string) => pedir<T | undefined>('readonly', (l) => l.get(chave)),
    salvar: (chave, valor) => pedir<void>('readwrite', (l) => l.put(valor, chave)).then(() => {}),
  }
}
