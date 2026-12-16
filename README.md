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

> Em construção: a API da biblioteca ainda está sendo definida.
