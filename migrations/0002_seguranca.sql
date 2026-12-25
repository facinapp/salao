-- Segurança antes da venda no thelinkpays (24/12/2026).
--
-- Para bancos NOVOS, src/server/schema.sql já cria tudo. Para o D1 que já
-- existe: wrangler d1 migrations apply db-salao --remote
--
-- O que muda:
--  - Pix por salão (antes vinha de FACIN_PIX_* do Worker, igual para todos
--    os salões). O tenant piloto `default` continua com o Pix do Worker até
--    cadastrar o próprio; os outros salões cadastram o deles em Ajustes.
--  - Troca de endereço registrada (só uma vez, antes do plano pago).
--  - Tabela de tentativas para o limite de login, recuperação e cadastro.
--  - Endereço antigo reservado depois da troca (slugs_antigos).
ALTER TABLE configuracoes ADD COLUMN pix_chave TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_cidade TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN slug_trocado_em TEXT NOT NULL DEFAULT '';
-- Endereço antigo depois da troca fica reservado para sempre.
CREATE TABLE IF NOT EXISTS slugs_antigos (slug TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, trocado_em TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, tentativas INTEGER NOT NULL DEFAULT 0, janela_inicio INTEGER NOT NULL DEFAULT 0, bloqueado_ate INTEGER NOT NULL DEFAULT 0);
-- Salão antigo, criado pelo setup de PIN antes do cadastro, tem owner_auth
-- e dados mas não tem linha em `tenants`. Sem a linha, ele não troca de
-- endereço, o suporte não ativa o plano e a agenda pública responde 404.
-- (O código também trata o endereço dele como em uso, com ou sem a linha.)
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) SELECT tenant_id, '', '' FROM owner_auth WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) SELECT DISTINCT tenant_id, '', '' FROM clientes WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) SELECT DISTINCT tenant_id, '', '' FROM agendamentos WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
-- Vínculo com o Google gravado antes da verificação do token não vale: o
-- `sub` pode ser de quem forjou. Conta só Google religa no próximo login
-- pelo e-mail confirmado pelo Google; conta com senha entra com a senha.
UPDATE tenant_contas SET google_sub = '' WHERE google_sub IS NOT NULL AND google_sub <> '';
