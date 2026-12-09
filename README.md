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

O orquestrador cria o D1 (`db-salao`), preenche `database_id` e `CF_ACCESS_AUD` no `wrangler.toml`, faz o deploy do Worker `facin-salao` e cria a aplicação Access.
