/**
 * Identificadores de agendamento — `AGD-N` (AGD-1, AGD-2, ...).
 *
 * O contador vive em `_meta` (booking_counter) e é incrementado por
 * agendamento criado; o prefixo vive em `_meta` (booking_prefix).
 */
import { get, run } from "../db.ts";

/** Próximo identificador de agendamento para o tenant. */
export async function nextBookingIdentifier(): Promise<string> {
  const row = await get<{ value: string }>(
    "SELECT value FROM _meta WHERE key = 'booking_prefix'",
  );
  const prefix = row?.value || "AGD";
  const counter = await get<{ value: string }>(
    "SELECT value FROM _meta WHERE key = 'booking_counter'",
  );
  const next = (Number(counter?.value ?? 0) || 0) + 1;
  await run(
    "INSERT INTO _meta (key, value) VALUES ('booking_counter', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [String(next)],
  );
  return `${prefix}-${next}`;
}
