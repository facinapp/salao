import test from "node:test";
import assert from "node:assert/strict";
import { buildPixPayload, validatePixPayload, crc16ccitt } from "./core/pix.ts";

test("pix: CRC16-CCITT conhecido e payload válido", () => {
  assert.equal(crc16ccitt("123456789"), "29B1");
  const payload = buildPixPayload({
    chave: "dona@salao.com", nome: "Salão Beleza Luz", cidade: "Recife", valor: 80,
  });
  assert.ok(payload.startsWith("000202"));
  assert.ok(payload.includes("br.gov.bcb.pix"));
  assert.ok(payload.includes("dona@salao.com"));
  assert.ok(validatePixPayload(payload));
  assert.equal(validatePixPayload(payload.slice(0, -4) + "0000"), false);
  assert.equal(validatePixPayload("invalido"), false);
});

test("pix: valor zero não fixa valor no código", () => {
  const payload = buildPixPayload({ chave: "12345678900", nome: "Salão", valor: 0 });
  assert.ok(!payload.includes("5406"));
  assert.ok(validatePixPayload(payload));
});
