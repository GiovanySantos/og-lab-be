# Como contribuir

Obrigado pelo interesse no og-lab-be, o backend do OG Lab. Ele funciona junto
com o frontend, o [og-lab-fe](https://github.com/GiovanySantos/og-lab-fe); os
dois repositórios são públicos.

## Antes de começar

- Leia o [README](README.md) para rodar o projeto na sua máquina.
- Leia o [AGENTS.md](AGENTS.md): são as regras do projeto, para pessoas e para
  agentes de IA.
- Siga o fluxo de mudança em [docs/workflow.md](docs/workflow.md): branch a
  partir da `dev`, pull request contra a `dev`, nunca contra o `main`.
- Veja as decisões já tomadas em [docs/decisions/](docs/decisions/README.md)
  (uma por arquivo, desde 2026-12-22), em [docs/decisions.md](docs/decisions.md) e no
  [registro de decisões de dependência](docs/dependency-decisions.md) antes de
  propor mudar uma delas.

## Como propor uma mudança

1. Para uma mudança grande (uma rota nova, uma mudança de arquitetura, de
   banco ou de dependência), abra uma issue primeiro e espere a conversa antes
   de escrever o código.
2. Para uma correção pequena, pode abrir o pull request direto.
3. Crie a branch a partir da `origin/dev`, com um assunto só por branch.
4. Mantenha os testes com 100% de cobertura e rode, antes de abrir ou
   atualizar o pull request:

   ```sh
   npm run check
   ```

   (`npm run pipeline` faz o mesmo partindo de uma instalação limpa e com o
   `npm audit`.)
5. Abra o pull request contra a `dev` preenchendo o
   [modelo de pull request](.github/PULL_REQUEST_TEMPLATE.md), em inglês, com
   a resposta sobre dados pessoais e a declaração de uso de IA.

Código, testes, commits, documentação técnica e pull requests ficam em inglês;
só o README, este arquivo e o [código de conduta](CODE_OF_CONDUCT.md)
ficam em português.

## Mudanças de contrato: os dois repositórios

Os contratos da API pertencem ao
[og-lab-fe](https://github.com/GiovanySantos/og-lab-fe). Uma mudança de
contrato começa lá e chega aqui num pull request próprio, que copia os
arquivos; os dois pull requests entram juntos. O passo a passo está na seção
[«Changes that span og-lab-fe and og-lab-be»](docs/workflow.md#9-changes-that-span-og-lab-fe-and-og-lab-be)
do `docs/workflow.md`.

## Segurança

Nunca abra uma issue, pull request ou discussão pública sobre uma
vulnerabilidade. Siga o [SECURITY.md](SECURITY.md) e reporte em particular pela
aba **Security** do repositório.

## Conduta

Quem participa do projeto segue o [código de conduta](CODE_OF_CONDUCT.md).
