/**
 * Seed do piloto salão — dados de exemplo em PT-BR, sem dado real.
 *
 * Profissionais, serviços com capacidade 1 (cadeira), produtos e pacotes.
 * O seed só insere quando a tabela está vazia no D1 inteiro (piloto) ou
 * quando o tenant novo não tem profissionais (seedTenant, cadastro).
 * Sample data must never fail a request; retry on the next one.
 */
import { get, query, run } from "./db.ts";

/** [id, name, email, title, color, comissao_percent] */
const PROFISSIONAIS: ReadonlyArray<readonly [number, string, string, string, string, number]> = [
  [1, "Mariana Alves", "", "Cabelo", "#12663D", 30],
  [2, "Juliana Costa", "", "Coloração", "#0D4F2F", 30],
  [3, "Patricia Nunes", "", "Unhas", "#78440A", 25],
  [4, "Renata Oliveira", "", "Estética", "#57534C", 25],
];

/** [id, name, description, duration, price, capacidade, color, category] */
const SERVICOS: ReadonlyArray<readonly [number, string, string, string, number, number, number, string, string]> = [
  [1, "Corte feminino", "Corte, lavagem e finalização.", 60, 80, 1, "#12663D", "cabelo"],
  [2, "Corte masculino", "Corte clássico ou degradê.", 30, 45, 1, "#0D4F2F", "cabelo"],
  [3, "Coloração", "Coloração completa com tonalizante.", 120, 180, 1, "#0D4F2F", "cabelo"],
  [4, "Manicure", "Cutilagem e esmaltação.", 40, 40, 1, "#78440A", "unhas"],
  [5, "Pedicure", "Cutilagem e esmaltação dos pés.", 50, 45, 1, "#78440A", "unhas"],
  [6, "Limpeza de pele", "Limpeza profunda com máscara.", 60, 120, 1, "#57534C", "estetica"],
  [7, "Sobrancelha", "Design e acabamento.", 20, 35, 1, "#12663D", "estetica"],
];

/** [id, name, email, phone] */
const CLIENTES: ReadonlyArray<readonly [number, string, string, string]> = [
  [1, "Ana Souza", "", "(81) 99911-2233"],
  [2, "Bruno Almeida", "", "(81) 98822-3344"],
  [3, "Carla Mendes", "", "(81) 97733-4455"],
  [4, "Diego Ferreira", "", "(81) 96644-5566"],
];

/** [id, name, brand, category, price, cost, stock] */
const PRODUTOS: ReadonlyArray<readonly [number, string, string, string, number, number, number]> = [
  [1, "Shampoo hidratante 300ml", "Casa", "cabelo", 49.9, 22, 12],
  [2, "Condicionador 300ml", "Casa", "cabelo", 52.9, 24, 10],
  [3, "Esmalte vermelho", "Casa", "unhas", 18.9, 8, 24],
  [4, "Óleo de argan 30ml", "Casa", "cabelo", 39.9, 16, 15],
  [5, "Máscara facial", "Casa", "estetica", 29.9, 12, 18],
];

/** [id, nome, servicos_inclusos, preco, validade_dias, ativo] */
const PACOTES: ReadonlyArray<readonly [number, string, number, number, number, number]> = [
  [1, "Pacote 4 serviços", 4, 280, 30, 1],
  [2, "Pacote 8 serviços", 8, 520, 45, 1],
  [3, "Pacote manicure 4x", 4, 140, 30, 1],
  [4, "Pacote estética 3x", 3, 300, 45, 1],
];

async function seedIfEmpty(
  table: string,
  cols: string[],
  rows: ReadonlyArray<readonly unknown[]>,
): Promise<void> {
  const row = await get<{ count: number }>(`SELECT COUNT(*) as count FROM ${table}`);
  if ((row?.count ?? 0) > 0) return;
  const placeholders = cols.map(() => "?").join(", ");
  for (const values of rows) {
    await run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`, [...values]);
  }
}

export async function ensureSeeded(): Promise<void> {
  try {
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_prefix', 'AGD')");
    await run("INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES ('default', 'Salão Piloto', '')");
    const tid = "default";
    await seedIfEmpty(
      "profissionais",
      ["id", "tenant_id", "name", "email", "title", "color", "comissao_percent"],
      PROFISSIONAIS.map(([id, name, email, title, color, comissao]) => [id, tid, name, email, title, color, comissao]),
    );
    await seedIfEmpty(
      "servicos",
      ["id", "tenant_id", "name", "description", "duration", "price", "capacidade", "color", "category"],
      SERVICOS.map(([id, name, description, duration, price, capacidade, color, category]) =>
        [id, tid, name, description, duration, price, capacidade, color, category]),
    );
    await seedIfEmpty(
      "clientes",
      ["id", "tenant_id", "name", "email", "phone"],
      CLIENTES.map(([id, name, email, phone]) => [id, tid, name, email, phone]),
    );
    await seedIfEmpty(
      "produtos",
      ["id", "tenant_id", "name", "brand", "category", "price", "cost", "stock"],
      PRODUTOS.map(([id, name, brand, category, price, cost, stock]) =>
        [id, tid, name, brand, category, price, cost, stock]),
    );
    await seedIfEmpty(
      "pacotes",
      ["id", "tenant_id", "nome", "servicos_inclusos", "preco", "validade_dias", "ativo"],
      PACOTES.map(([id, nome, servicosInclusos, preco, validadeDias, ativo]) =>
        [id, tid, nome, servicosInclusos, preco, validadeDias, ativo]),
    );
  } catch {
    // Sample data must never fail a request; retry on the next one.
  }
}

/**
 * Seed de um tenant novo (cadastro): os mesmos profissionais, serviços,
 * produtos e pacotes de exemplo do piloto, com o tenant_id do novo tenant
 * e ids próprios (autoincremento). Idempotente: se o tenant já tem
 * profissionais, não faz nada.
 */
export async function seedTenant(tenant: string): Promise<void> {
  const existing = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM profissionais WHERE tenant_id = ?", [tenant],
  );
  if ((existing?.count ?? 0) > 0) return;
  for (const [, name, email, title, color, comissao] of PROFISSIONAIS) {
    await run(
      "INSERT INTO profissionais (tenant_id, name, email, title, color, comissao_percent) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, name, email, title, color, comissao],
    );
  }
  for (const [, name, description, duration, price, capacidade, color, category] of SERVICOS) {
    await run(
      "INSERT INTO servicos (tenant_id, name, description, duration, price, capacidade, color, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [tenant, name, description, duration, price, capacidade, color, category],
    );
  }
  for (const [, name, brand, category, price, cost, stock] of PRODUTOS) {
    await run(
      "INSERT INTO produtos (tenant_id, name, brand, category, price, cost, stock) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [tenant, name, brand, category, price, cost, stock],
    );
  }
  for (const [, nome, servicosInclusos, preco, validadeDias, ativo] of PACOTES) {
    await run(
      "INSERT INTO pacotes (tenant_id, nome, servicos_inclusos, preco, validade_dias, ativo) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, nome, servicosInclusos, preco, validadeDias, ativo],
    );
  }
  await run(
    "INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES (?, '', '')",
    [tenant],
  );
}

export async function listProfissionais(tenant: string): Promise<unknown[]> {
  return query("SELECT * FROM profissionais WHERE tenant_id = ? ORDER BY name", [tenant]);
}
