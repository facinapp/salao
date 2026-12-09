import test from "node:test";
import assert from "node:assert/strict";
import { decodeJwtHeader, verifyAccessJwt } from "./lib/access.ts";

function base64url(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signRs256(header: Record<string, unknown>, payload: Record<string, unknown>, key: CryptoKey): Promise<string> {
  const h = base64url(JSON.stringify(header));
  const p = base64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${base64url(new Uint8Array(sig))}`;
}

test("access: decodeJwtHeader lê kid e alg", () => {
  const token = `${base64url(JSON.stringify({ alg: "RS256", kid: "abc123" }))}.payload.sig`;
  const header = decodeJwtHeader(token);
  assert.equal(header?.kid, "abc123");
  assert.equal(header?.alg, "RS256");
  assert.equal(decodeJwtHeader("nao-e-jwt"), null);
});

test("access: verifyAccessJwt aceita JWT RS256 válido e rejeita o resto", async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  jwk.kid = "test-key-1";
  const jwks = { keys: [jwk as JsonWebKey] };
  const team = "facin.cloudflareaccess.com";
  const aud = "aud-do-salao";
  const now = Math.floor(Date.now() / 1000);
  const good = await signRs256(
    { alg: "RS256", kid: "test-key-1" },
    { email: "dona@salao.com", aud, iss: `https://${team}/`, exp: now + 3600 },
    pair.privateKey,
  );
  const claims = await verifyAccessJwt(good, jwks, team, aud);
  assert.ok(claims);
  assert.equal(claims?.email, "dona@salao.com");
  // Audiência errada.
  const wrongAud = await signRs256(
    { alg: "RS256", kid: "test-key-1" },
    { email: "dona@salao.com", aud: "outra-aud", iss: `https://${team}/`, exp: now + 3600 },
    pair.privateKey,
  );
  assert.equal(await verifyAccessJwt(wrongAud, jwks, team, aud), null);
  // Expirado.
  const expired = await signRs256(
    { alg: "RS256", kid: "test-key-1" },
    { email: "dona@salao.com", aud, iss: `https://${team}/`, exp: now - 10 },
    pair.privateKey,
  );
  assert.equal(await verifyAccessJwt(expired, jwks, team, aud), null);
  // kid desconhecido.
  const unknownKid = await signRs256(
    { alg: "RS256", kid: "outra-chave" },
    { email: "dona@salao.com", aud, iss: `https://${team}/`, exp: now + 3600 },
    pair.privateKey,
  );
  assert.equal(await verifyAccessJwt(unknownKid, jwks, team, aud), null);
  // Token malformado.
  assert.equal(await verifyAccessJwt("a.b", jwks, team, aud), null);
});
