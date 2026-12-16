import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mesclar, normalizarEstado, type Colecoes } from '../src/index.ts'

interface Tarefa {
  id?: number
  uuid: string
  texto: string
  atualizadoEm: number
}
interface Etiqueta {
  id: string
  nome: string
  atualizadoEm?: number
}
type M = { tarefas: Tarefa; etiquetas: Etiqueta }

const colecoes: Colecoes<M> = {
  tarefas: { chave: (t) => t.uuid, limpar: ({ id: _id, ...t }) => t },
  etiquetas: { chave: (e) => `etiqueta:${e.id}` },
}
const vazio = { tarefas: [], etiquetas: [], removidos: [] }

test('sem cópia na nuvem: devolve o local, sem ids locais', () => {
  const r = mesclar(colecoes, { ...vazio, tarefas: [{ id: 7, uuid: 'a', texto: 'x', atualizadoEm: 1 }] }, null)
  assert.deepEqual(r.tarefas, [{ uuid: 'a', texto: 'x', atualizadoEm: 1 }])
})

test('o registro mais recente vence; empate fica com o local', () => {
  const local = { ...vazio, tarefas: [{ uuid: 'a', texto: 'local', atualizadoEm: 5 }, { uuid: 'b', texto: 'local', atualizadoEm: 3 }] }
  const remoto = { ...vazio, tarefas: [{ uuid: 'a', texto: 'nuvem', atualizadoEm: 9 }, { uuid: 'b', texto: 'nuvem', atualizadoEm: 3 }] }
  const r = mesclar(colecoes, local, remoto)
  assert.equal(r.tarefas.find((t) => t.uuid === 'a')!.texto, 'nuvem')
  assert.equal(r.tarefas.find((t) => t.uuid === 'b')!.texto, 'local')
})

test('registros que só existem de um lado entram', () => {
  const r = mesclar(colecoes, { ...vazio, etiquetas: [{ id: '1', nome: 'casa' }] }, { ...vazio, etiquetas: [{ id: '2', nome: 'trabalho' }] })
  assert.deepEqual(r.etiquetas.map((e) => e.id).sort(), ['1', '2'])
})

test('a exclusão vence o que é mais antigo que ela, mas não o que foi recriado depois', () => {
  const agora = 1_000
  const local = { ...vazio, tarefas: [{ uuid: 'a', texto: 'x', atualizadoEm: 10 }, { uuid: 'b', texto: 'y', atualizadoEm: 50 }] }
  const remoto = { ...vazio, removidos: [{ chave: 'a', em: 20 }, { chave: 'b', em: 20 }] }
  const r = mesclar(colecoes, local, remoto, { agora })
  assert.deepEqual(r.tarefas.map((t) => t.uuid), ['b'])
})

test('exclusões antigas são esquecidas depois da retenção', () => {
  const r = mesclar(colecoes, { ...vazio, removidos: [{ chave: 'a', em: 0 }, { chave: 'b', em: 900 }] }, null, { agora: 1_000, retencao: 500 })
  assert.deepEqual(r.removidos, [{ chave: 'b', em: 900 }])
})

test('escolher personalizado decide o vencedor', () => {
  const c: Colecoes<M> = { ...colecoes, tarefas: { ...colecoes.tarefas, escolher: (a, b) => (a.texto.length >= b.texto.length ? a : b) } }
  const r = mesclar(c, { ...vazio, tarefas: [{ uuid: 'a', texto: 'curto', atualizadoEm: 9 }] }, { ...vazio, tarefas: [{ uuid: 'a', texto: 'bem mais longo', atualizadoEm: 1 }] })
  assert.equal(r.tarefas[0].texto, 'bem mais longo')
})

test('normalizarEstado ignora ordem, ids locais e ordem das propriedades', () => {
  const a = { ...vazio, tarefas: [{ id: 1, uuid: 'a', texto: 'x', atualizadoEm: 1 }, { id: 2, uuid: 'b', texto: 'y', atualizadoEm: 1 }] }
  const b = { ...vazio, tarefas: [{ atualizadoEm: 1, texto: 'y', uuid: 'b' }, { texto: 'x', uuid: 'a', atualizadoEm: 1 }] }
  assert.equal(normalizarEstado(colecoes, a), normalizarEstado(colecoes, b))
})
