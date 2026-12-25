# facin.app — salão

Piloto de produção do salão do facin.app: agendamento e gestão para salões de beleza e estética.

## Stack

Hono + D1 (Cloudflare) + Preact + Tailwind 4 + Vite + TypeScript.

## Comandos

```sh
npm install
npm test
npm run build
```

## Deploy

O orquestrador cria o D1 (`db-salao`), preenche `database_id` no `wrangler.toml` e faz o deploy do Worker `facin-salao`. Não há mais aplicação do Cloudflare Access: o painel exige o token do dono do próprio salão.

## Plano pago pelo thelinkpays

O plano pago deste app é vendido como assinatura no [thelinkpays](https://thelinkpays.com).
O app conta o uso no plano grátis e, quando o dono quer mais, o botão
"Assinar o plano pago" abre o checkout no thelinkpays. Ao voltar, o app
confere o plano e libera o pago.

- `THELINKPAYS_URL` fica em `wrangler.toml` (`[vars]`).
- `THELINKPAYS_SECRET` (chave `tlp_sk_…`) é segredo do Worker: no painel da
  Cloudflare, em Settings › Variables and secrets, tipo Secret. A chave sai do
  Studio do thelinkpays, em Apps, e aparece uma vez só.
- Sem a chave, o plano pago só é ativado pelo suporte (`POST /api/suporte/plano`
  com o segredo `FACIN_SUPORTE_TOKEN` no header `x-facin-suporte`).
- Publicação: cada merge no branch principal publica pelo Workers Builds.

## Segurança

O que o app garante, para que um salão que se cadastra nunca alcance os dados de outro:

- **Painel só com token do próprio salão.** Toda rota do dono exige o token assinado com o segredo do salão (`owner_auth.jwt_secret`) e com o salão do pedido no token. Não existe modo piloto aberto, Cloudflare Access nem PIN/segredo global (`FACIN_OWNER_PIN`, `FACIN_JWT_SECRET`, `CF_ACCESS_*` foram removidos).
- **PIN.** `/api/owner/setup` sem login só cria o primeiro PIN do piloto (`default`) numa instalação nova. Um salão cadastrado cria o PIN já logado na conta. Nenhum PIN existente é sobrescrito.
- **Login com Google** confere o ID token no Google (`aud`, `iss`, `exp`, e-mail verificado). Sem `GOOGLE_CLIENT_ID`, a rota responde 503. A conta é achada pelo `google_sub`; um e-mail que já tem conta com senha não é ligado ao Google (409: entre com a senha).
- **Limite de tentativas** (`core/limite.ts`, contado antes de conferir, então pedidos em paralelo não passam): PIN, senha e recuperação bloqueiam depois de 5 erros por salão/e-mail ou 20 por IP em 15 minutos, e cada bloqueio seguido dobra; o PIN conta na mesma chave no login e na recuperação. Cadastro, no máximo 5 por IP por hora. PIN e senha usam PBKDF2 (o hash antigo é refeito no próximo login certo).
- **Sessões**: trocar a senha (recuperação) ou o PIN (Ajustes, com o PIN atual ou a senha da conta) gira o segredo do salão, e todo token antigo para de valer.
- **Plano pago** só vem do thelinkpays ou do suporte; o dono não marca o pago pelo painel.
- **Isolamento**: todo id que chega no pedido é conferido no salão do pedido, e todo JOIN entre tabelas de salão compara o `tenant_id`.
- **Rotas públicas**: consultar, cancelar e remarcar pedem o código do agendamento E o telefone (10 tentativas por IP em 15 min) e devolvem só data, hora, serviço, profissional e status. Agendar: 10 por hora por IP e salão. Salão que não existe responde 404. Quem agenda com o telefone de uma cliente que já existe não muda o nome dela nem gasta o pacote dela (a dona aplica o crédito no painel, botão "Usar crédito do pacote").
- **Plano grátis**: tirar alguém da lista de espera confere a vaga e o teto do mês, e conta no uso.
- **Pix por salão**: cada salão cadastra a própria chave em Ajustes. `FACIN_PIX_*` e `FACIN_SHOP_NAME` do Worker só valem para o piloto `default`.
- **Código do agendamento** (`AGD-N`) vem de um contador único e atômico, sem repetir.
- **Troca de endereço** uma vez só, antes do plano pago (conferido também no thelinkpays), levando todas as tabelas do salão. Endereço com qualquer dado, mesmo de salão antigo sem linha em `tenants`, está em uso (409) e nunca é apagado. O cadastro também nunca cai num endereço em uso.

Bancos que já existem precisam da migração `migrations/0002_seguranca.sql` antes do deploy (ela também cria a linha em `tenants` dos salões antigos e limpa o vínculo com o Google gravado antes da verificação):

```sh
npx wrangler d1 migrations apply db-salao --remote
```

O núcleo comum (`src/server/core/`) é igual nos apps facin; não edite aqui (veja `src/server/core/README.md`).
