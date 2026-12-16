# tengen-repo-sync

Sincronização criptografada entre aparelhos usando um repositório privado do GitHub como nuvem, sem servidor próprio.

## Por que "Tengen"?

Em **Jujutsu Kaisen**, Tengen é quem sustenta as barreiras que protegem e conectam o Japão inteiro: nada entra sem
permissão, e tudo o que está dentro fica ligado a uma mesma rede. Esta biblioteca faz o mesmo com os seus dados:

- **Protege**: tudo é comprimido e criptografado no aparelho (AES-256-GCM, chave derivada da sua senha) antes de
  sair dele. No GitHub fica só um arquivo ilegível sem a senha.
- **Conecta**: cada aparelho baixa a cópia da nuvem, mescla registro por registro com o que tem localmente e envia o
  resultado, de modo que todos os aparelhos ficam com os mesmos dados.

## Como funciona (resumo)

- O navegador conversa direto com a API do GitHub; não há servidor intermediário.
- Cada sincronização é um commit no repositório de dados, então o histórico do Git guarda as versões anteriores e
  permite restaurá-las.
- Alterações feitas em aparelhos diferentes são mescladas por registro; se o mesmo registro mudar em dois lugares,
  vale a alteração mais recente. Exclusões são registradas para não "ressuscitarem" em outro aparelho.

## Instalação

```bash
npm install github:marcoswebermw/tengen-repo-sync
```

O pacote é compilado na instalação (script `prepare`). Roda no navegador (precisa de WebCrypto, CompressionStream e
IndexedDB, presentes em todos os navegadores atuais) e funciona bem em PWAs.

## Uso

### 1. Descreva o que sincronizar

Cada coleção é uma lista de registros. Cada registro precisa de uma **chave estável** (a mesma em todos os aparelhos)
e de um campo **`atualizadoEm`** (milissegundos) atualizado a cada mudança.

```ts
import { criarSync, adaptadorDexie, armazenamentoIndexedDB, type Colecoes } from 'tengen-repo-sync'

type Modelo = { tarefas: Tarefa; etiquetas: Etiqueta }

const colecoes: Colecoes<Modelo> = {
  tarefas: {
    chave: (t) => `tarefa:${t.uuid}`,
    limpar: ({ id, ...t }) => t, // o id auto-incremento do IndexedDB só vale neste aparelho
  },
  etiquetas: { chave: (e) => `etiqueta:${e.id}` },
}
```

As chaves precisam ser únicas entre **todas** as coleções (as exclusões são registradas por chave); prefixe-as quando
houver dúvida.

Opções de cada coleção:

| Opção | Para quê | Padrão |
|---|---|---|
| `chave(r)` | Identifica o registro em qualquer aparelho | obrigatória |
| `versao(r)` | Quando o registro mudou pela última vez | `r.atualizadoEm` |
| `escolher(a, b)` | Quem vence quando os dois lados mudaram (`a` = nuvem, `b` = aparelho) | o mais recente; empate fica com o aparelho |
| `limpar(r)` | Tira o que só vale neste aparelho antes de enviar | nada é retirado |
| `tocar(r, agora)` | Marca o registro como alterado agora (usado ao restaurar uma versão) | `{ ...r, atualizadoEm: agora }` |

### 2. Crie a sincronização

```ts
export const sync = criarSync({
  appId: 'minhas-tarefas',   // gravado no arquivo; impede que dois apps misturem dados
  arquivo: 'tarefas.json',   // caminho do arquivo no repositório de dados
  colecoes,
  local: adaptadorDexie(db, { tarefas: db.tarefas, etiquetas: db.etiquetas }, colecoes),
  armazenamento: armazenamentoIndexedDB('minhas-tarefas-sync'),
})

sync.iniciarAutomatica() // ao abrir, ao voltar para o app, ao reconectar e alguns segundos após cada mudança
```

Sem Dexie, implemente o `AdaptadorLocal` (`ler`, `aplicar` e, opcionalmente, `observar`); veja `adaptadorMemoria`
como exemplo. O `armazenamento` guarda o repositório, o token e a chave derivada da senha (não exportável); dá para usar
o seu próprio, desde que guarde um `CryptoKey` como está (IndexedDB, não localStorage).

### 3. Ligue à interface do app

```ts
await sync.conectar('usuario/repositorio-de-dados', token, senha) // 1º aparelho cria a senha; os outros usam a mesma
await sync.sincronizar()                                          // { enviado, recebidos }
await sync.desconectar()
const cfg = await sync.lerConfig()                                // { repo, ultimaSync, ultimoErro, ... } ou null

// Ao apagar um registro, avise, para que os outros aparelhos também apaguem:
await sync.registrarRemocaoDe('tarefas', tarefa)

// Versões anteriores (cada sincronização é um commit):
const versoes = await sync.listarVersoes()          // [{ sha, em }], mais recente primeiro
await sync.resumoDaVersao(versoes[3].sha)           // { tarefas: 12, etiquetas: 3 }
await sync.restaurarVersao(versoes[3].sha)          // vale para todos os aparelhos
```

Erros vêm com mensagens prontas para mostrar ao usuário. `PrecisaSenha` indica que a senha foi trocada em outro
aparelho: desconecte e conecte de novo com a senha nova.

## Preparando o repositório de dados

1. Crie um repositório **privado** só para os dados (pode ficar vazio; o arquivo é criado na primeira sincronização).
2. Crie um token em **https://github.com/settings/personal-access-tokens/new**:
   - **Repository access**: *Only select repositories* → só o repositório de dados;
   - **Permissions → Contents**: *Read and write* (o GitHub adiciona *Metadata: Read-only* sozinho).
3. Em cada aparelho, conecte com o repositório, o token e a mesma senha de criptografia.

Se o token vazar, apague-o no GitHub e gere outro: sem a senha, os dados continuam ilegíveis.

## Limites

- O arquivo vai inteiro a cada sincronização: ótimo para dados pessoais (milhares de registros), não para bases grandes.
- Feito para **uma pessoa com vários aparelhos**. Se o mesmo registro mudar em dois aparelhos antes de sincronizar,
  vale a mudança mais recente.
- Exclusões são lembradas por 90 dias (`retencaoRemocoes`). Um aparelho que ficar mais tempo sem sincronizar pode
  trazer de volta registros apagados.
- A API do GitHub permite 5 000 requisições por hora por token; cada sincronização usa de 1 a 3.

## Desenvolvimento

```bash
npm install
npm test        # testes com um GitHub simulado (Node 22.18+)
npm run build   # gera dist/
```

## Licença

[MIT](LICENSE)
