import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  adaptadorMemoria,
  armazenamentoMemoria,
  cifrar,
  criarSync,
  decifrar,
  derivarChave,
  novoSal,
  SenhaIncorreta,
  type ConfigNuvem,
  type Colecoes,
} from '../src/index.ts'
import { githubFalso } from './github-falso.ts'

interface Tarefa {
  id?: number
  uuid: string
  texto: string
  atualizadoEm: number
}
type M = { tarefas: Tarefa }

const colecoes: Colecoes<M> = { tarefas: { chave: (t) => `tarefa:${t.uuid}`, limpar: ({ id: _id, ...t }) => t } }
const REPO = 'usuario/dados'
const ARQUIVO = 'pasta/tarefas.json'

let gh: ReturnType<typeof githubFalso>
beforeEach(() => {
  gh = githubFalso(REPO)
})
afterEach(() => gh.restaurar())

function aparelho(inicial: Tarefa[] = [], appId = 'app-teste') {
  const local = adaptadorMemoria(colecoes, { tarefas: inicial })
  const armazenamento = armazenamentoMemoria()
  const sync = criarSync({ appId, arquivo: ARQUIVO, colecoes, local, armazenamento, iteracoes: 1_000 })
  return { local, armazenamento, sync }
}

const textos = (a: ReturnType<typeof aparelho>) => a.local.dados.tarefas.map((t) => t.texto).sort()

test('cifrar e decifrar: ida e volta, e senha errada falha', async () => {
  const sal = novoSal()
  const chave = await derivarChave('senha boa', sal, 1_000)
  const env = await cifrar({ ola: 'mundo' }, chave, { app: 'x', sal, iteracoes: 1_000 })
  assert.deepEqual(await decifrar(env, chave), { ola: 'mundo' })
  await assert.rejects(decifrar(env, await derivarChave('senha ruim', sal, 1_000)), SenhaIncorreta)
})

test('dois aparelhos: o primeiro envia, o segundo recebe e mescla', async () => {
  const a = aparelho([{ id: 1, uuid: 'a', texto: 'comprar pão', atualizadoEm: 1 }])
  const b = aparelho([{ id: 1, uuid: 'b', texto: 'pagar conta', atualizadoEm: 1 }])

  assert.deepEqual(await a.sync.conectar(REPO, 'token-ok', 'senha'), { jaTinhaDados: false, publico: false })
  assert.deepEqual(await a.sync.sincronizar(), { enviado: true, recebidos: 0 })
  // The file in the repository is unreadable without the password
  const salvo = gh.historico.get(ARQUIVO)!.at(-1)!.texto
  assert.ok(!salvo.includes('comprar'))
  assert.equal(JSON.parse(salvo).app, 'app-teste')

  assert.equal((await b.sync.conectar(REPO, 'token-ok', 'senha')).jaTinhaDados, true)
  assert.deepEqual(await b.sync.sincronizar(), { enviado: true, recebidos: 1 })
  assert.deepEqual(textos(b), ['comprar pão', 'pagar conta'])

  await a.sync.sincronizar()
  assert.deepEqual(textos(a), ['comprar pão', 'pagar conta'])
  // Nothing changed: no new commit
  const commits = gh.historico.get(ARQUIVO)!.length
  assert.deepEqual(await a.sync.sincronizar(), { enviado: false, recebidos: 0 })
  assert.equal(gh.historico.get(ARQUIVO)!.length, commits)
  assert.ok((await a.sync.lerConfig())!.ultimaSync)
})

test('exclusão em um aparelho apaga nos outros', async () => {
  const a = aparelho([{ uuid: 'a', texto: 'x', atualizadoEm: 1 }, { uuid: 'b', texto: 'y', atualizadoEm: 1 }])
  const b = aparelho()
  await a.sync.conectar(REPO, 'token-ok', 'senha')
  await a.sync.sincronizar()
  await b.sync.conectar(REPO, 'token-ok', 'senha')
  await b.sync.sincronizar()

  const alvo = b.local.dados.tarefas.find((t) => t.uuid === 'a')!
  b.local.alterar((d) => (d.tarefas = d.tarefas.filter((t) => t.uuid !== 'a')))
  await b.sync.registrarRemocaoDe('tarefas', alvo)
  await b.sync.sincronizar()

  await a.sync.sincronizar()
  assert.deepEqual(textos(a), ['y'])
})

test('senha diferente não conecta; senha trocada em outro aparelho pede reconexão', async () => {
  const a = aparelho([{ uuid: 'a', texto: 'x', atualizadoEm: 1 }])
  await a.sync.conectar(REPO, 'token-ok', 'senha')
  await a.sync.sincronizar()

  const b = aparelho()
  await assert.rejects(b.sync.conectar(REPO, 'token-ok', 'outra'), SenhaIncorreta)
  assert.equal(await b.sync.lerConfig(), null)

  // Someone recreates the file with a new password
  const sal = novoSal()
  const chave = await derivarChave('nova', sal, 1_000)
  gh.gravar(ARQUIVO, JSON.stringify(await cifrar({ tarefas: [], removidos: [] }, chave, { app: 'app-teste', sal, iteracoes: 1_000 })))
  await assert.rejects(a.sync.sincronizar(), { name: 'PrecisaSenha' })
  assert.match((await a.sync.lerConfig())!.ultimoErro!, /senha/)
})

test('token inválido e arquivo de outro app são recusados', async () => {
  const a = aparelho()
  await assert.rejects(a.sync.conectar(REPO, 'token-ruim', 'senha'), /Token do GitHub inválido/)
  await assert.rejects(a.sync.conectar('formato errado', 'token-ok', 'senha'), /usuario\/repositorio/)

  const outro = aparelho([{ uuid: 'a', texto: 'x', atualizadoEm: 1 }], 'outro-app')
  await outro.sync.conectar(REPO, 'token-ok', 'senha')
  await outro.sync.sincronizar()
  await assert.rejects(a.sync.conectar(REPO, 'token-ok', 'senha'), /outro app/)
})

test('conflito: outro aparelho grava no meio do envio e nada se perde', async () => {
  const a = aparelho([{ uuid: 'a', texto: 'de A', atualizadoEm: 1 }])
  const b = aparelho()
  await a.sync.conectar(REPO, 'token-ok', 'senha')
  await a.sync.sincronizar()
  await b.sync.conectar(REPO, 'token-ok', 'senha')
  await b.sync.sincronizar()

  // B's next upload, prepared ahead, lands right before A's write
  const cfgB = (await b.armazenamento.ler<ConfigNuvem>('nuvem'))!
  const textoB = JSON.stringify(
    await cifrar(
      { tarefas: [{ uuid: 'a', texto: 'de A', atualizadoEm: 1 }, { uuid: 'b', texto: 'de B', atualizadoEm: 2 }], removidos: [] },
      cfgB.chave,
      { app: 'app-teste', sal: cfgB.sal, iteracoes: cfgB.iteracoes },
    ),
  )
  gh.aoGravar(() => gh.gravar(ARQUIVO, textoB))
  a.local.alterar((d) => d.tarefas.push({ uuid: 'c', texto: 'de A de novo', atualizadoEm: 3 }))
  assert.equal((await a.sync.sincronizar()).enviado, true)

  assert.deepEqual(textos(a), ['de A', 'de A de novo', 'de B'])
  await b.sync.sincronizar()
  assert.deepEqual(textos(b), ['de A', 'de A de novo', 'de B'])
})

test('chamadas simultâneas de sincronizar são agrupadas', async () => {
  const a = aparelho([{ uuid: 'a', texto: 'x', atualizadoEm: 1 }])
  await a.sync.conectar(REPO, 'token-ok', 'senha')
  const [r1, r2] = await Promise.all([a.sync.sincronizar(), a.sync.sincronizar()])
  assert.ok(r1.enviado || r2.enviado)
  assert.equal(gh.historico.get(ARQUIVO)!.length, 1)
})

test('versões anteriores: listar, resumir e restaurar em todos os aparelhos', async () => {
  const a = aparelho([{ uuid: 'a', texto: 'x', atualizadoEm: 1 }, { uuid: 'b', texto: 'y', atualizadoEm: 1 }])
  const b = aparelho()
  await a.sync.conectar(REPO, 'token-ok', 'senha')
  await a.sync.sincronizar()
  await b.sync.conectar(REPO, 'token-ok', 'senha')
  await b.sync.sincronizar()

  // A deletes one record and adds another
  const alvo = a.local.dados.tarefas.find((t) => t.uuid === 'a')!
  a.local.alterar((d) => {
    d.tarefas = d.tarefas.filter((t) => t.uuid !== 'a')
    d.tarefas.push({ uuid: 'c', texto: 'z', atualizadoEm: 5 })
  })
  await a.sync.registrarRemocaoDe('tarefas', alvo)
  await a.sync.sincronizar()

  const versoes = await a.sync.listarVersoes()
  assert.equal(versoes.length, 2)
  const primeira = versoes.at(-1)!
  assert.deepEqual(await b.sync.resumoDaVersao(primeira.sha), { tarefas: 2 })

  assert.deepEqual(await b.sync.restaurarVersao(primeira.sha), { tarefas: 2 })
  assert.deepEqual(textos(b), ['x', 'y'])
  await a.sync.sincronizar()
  assert.deepEqual(textos(a), ['x', 'y'])
})

test('sincronização automática depois de uma mudança local', async () => {
  const a = aparelho()
  await a.sync.conectar(REPO, 'token-ok', 'senha')
  a.sync.iniciarAutomatica({ atrasoAposMudanca: 10 })
  try {
    a.local.alterar((d) => d.tarefas.push({ uuid: 'a', texto: 'x', atualizadoEm: 1 }))
    await new Promise((ok) => setTimeout(ok, 200))
    assert.equal(gh.historico.get(ARQUIVO)?.length, 1)
  } finally {
    a.sync.pararAutomatica()
  }
})
