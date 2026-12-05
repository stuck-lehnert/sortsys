import { expect, test } from "bun:test";
import { areaKey } from "./identity";
import { bytes, frame, randomSecret, utf8 } from "./encoding";
import { layeredCiphertextMaxBytes, openLayer, sealLayer } from "./layers";

test("opaque XML parts require all independent area keys without repeated base64 expansion", async () => {
  const keys = await Promise.all(Array.from({ length: 9 }, () => areaKey(randomSecret())));
  const context = (index: number) => frame("sortsys/commercial-opaque-layer/v1", ["tenant", "commercial:4", String(index), "document:5:chunk:0", "1"]);
  let sealed = bytes("Unbekannter Kalkulationspreis 592.00");
  const originalLength = sealed.length;
  for (let i = 0; i < keys.length; i++) sealed = await sealLayer(sealed, keys[i]!, context(i));
  expect(sealed.length).toBe(layeredCiphertextMaxBytes(originalLength, keys.length));
  let opened = sealed;
  for (let i = keys.length - 1; i >= 0; i--) opened = await openLayer(opened, keys[i]!, context(i));
  expect(utf8(opened)).toBe("Unbekannter Kalkulationspreis 592.00");
  for (let missing = 0; missing < keys.length; missing++) {
    const wrong = keys.slice(); wrong[missing] = await areaKey(randomSecret());
    await expect((async () => { let value = sealed; for (let i = wrong.length - 1; i >= 0; i--) value = await openLayer(value, wrong[i]!, context(i)); })()).rejects.toThrow();
  }
});

test("opaque layers reject object, generation, tenant, version, wrapped-key, nonce and ciphertext substitutions", async () => {
  const key = await areaKey(randomSecret()), aad = frame("opaque-test", ["tenant", "object:1", "generation:1"]), sealed = await sealLayer(bytes("879.25"), key, aad);
  for (const other of [["other", "object:1", "generation:1"], ["tenant", "object:2", "generation:1"], ["tenant", "object:1", "generation:2"]])
    await expect(openLayer(sealed, key, frame("opaque-test", other))).rejects.toThrow();
  for (const offset of [0, 1, 41, 53, sealed.length - 1]) {
    const changed = sealed.slice(); changed[offset] = changed[offset]! ^ 1; await expect(openLayer(changed, key, aad)).rejects.toThrow();
  }
  await expect(openLayer(sealed.subarray(0, layeredCiphertextMaxBytes(0, 1) - 1), key, aad)).rejects.toThrow();
  await expect(sealLayer(new Uint8Array(2 * 1024 * 1024 + 1), key, aad)).rejects.toThrow();
});

test("the layer size bound includes the header and authentication tag", async () => {
  const key = await areaKey(randomSecret());
  const aad = bytes("layer context");
  const limit = 2 * 1024 * 1024;
  const packet = await sealLayer(new Uint8Array(limit), key, aad);

  expect(packet.length).toBe(layeredCiphertextMaxBytes(limit, 1));
  expect(await openLayer(packet, key, aad)).toHaveLength(limit);

  const oversized = new Uint8Array(packet.length + 1);
  oversized.set(packet);
  await expect(openLayer(oversized, key, aad)).rejects.toThrow();
});

test("opaque layers require the version in the authenticated data", async () => {
  const key = await areaKey(randomSecret());
  const dataKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const aad = bytes("layer context");
  const plaintext = bytes("opaque document data");
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const [wrapped, encrypted] = await Promise.all([
    crypto.subtle.wrapKey("raw", dataKey, key, "AES-KW"),
    crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, dataKey, plaintext),
  ]);

  const packet = new Uint8Array(layeredCiphertextMaxBytes(plaintext.length, 1));
  packet[0] = 1;
  packet.set(new Uint8Array(wrapped), 1);
  packet.set(nonce, 41);
  packet.set(new Uint8Array(encrypted), 53);

  await expect(openLayer(packet, key, aad)).rejects.toThrow();
  await expect(openLayer(packet.subarray(1), key, aad)).rejects.toThrow();
  expect(await openLayer(await sealLayer(new Uint8Array(0), key, aad), key, aad)).toHaveLength(0);
});
