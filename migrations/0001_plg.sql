-- Plano do salão, uso mensal de agendamentos e a marca de cada registro já contado.
-- Idempotente: CREATE IF NOT EXISTS para o D1 que já existe.

CREATE TABLE IF NOT EXISTS tenant_plano (
  tenant_id TEXT PRIMARY KEY,
  plano TEXT NOT NULL DEFAULT 'gratis',
  ativado_em TEXT NOT NULL DEFAULT '',
  origem TEXT NOT NULL DEFAULT 'manual',
  usuarios_extras INTEGER NOT NULL DEFAULT 0,
  unidades_extras INTEGER NOT NULL DEFAULT 0,
  carencia_mes TEXT NOT NULL DEFAULT '',
  carencia_aberta_em TEXT NOT NULL DEFAULT '',
  carencia_ate TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS uso_mensal (
  tenant_id TEXT NOT NULL,
  mes TEXT NOT NULL,
  agendamentos INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, mes)
);

CREATE TABLE IF NOT EXISTS uso_mensal_item (
  tenant_id TEXT NOT NULL,
  agendamento_id INTEGER NOT NULL,
  mes TEXT NOT NULL,
  PRIMARY KEY (tenant_id, agendamento_id)
);

CREATE INDEX IF NOT EXISTS idx_uso_mensal_item_mes ON uso_mensal_item(tenant_id, mes);
