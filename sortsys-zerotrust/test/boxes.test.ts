import { expect, test } from "bun:test";
import { sealedBox, type SealedBox } from "../src/boxes";
import { HPKE_ENCAPSULATION_BYTES } from "../src/hpke";
import { base64, InvalidProtectedData, SIGNATURE_BYTES } from "../src/encoding";

test("sealed box validation preserves canonical size and encoding checks", () => {
  const field = (length: number) => base64(new Uint8Array(length));
  const box: SealedBox = {
    format: "sortsys-hpke-ml-kem-1024-v1",
    tenant: "tenant",
    purpose: "area-key",
    object: "area",
    generation: "1",
    recipient: "reader",
    author: "writer",
    enc: field(HPKE_ENCAPSULATION_BYTES),
    ciphertext: field(16),
    signature: field(SIGNATURE_BYTES),
  };

  expect(sealedBox(box)).toEqual(box);

  expect(() => sealedBox({ ...box, format: "sortsys-hpke-v1" })).toThrow(
    InvalidProtectedData,
  );

  const sizes = {
    enc: HPKE_ENCAPSULATION_BYTES - 1,
    ciphertext: 15,
    signature: SIGNATURE_BYTES - 1,
  } as const;
  for (const name of ["enc", "ciphertext", "signature"] as const) {
    const canonical = box[name];
    for (const malformed of [
      field(sizes[name]),
      canonical + "=",
      ...(name === "enc" ? [] : [canonical.slice(0, -1) + "B"]),
      null,
    ]) {
      expect(() => sealedBox({ ...box, [name]: malformed })).toThrow(
        InvalidProtectedData,
      );
    }
  }
});
