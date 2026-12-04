import { publicSigningKey } from "../src/sortsys";
import { creationFixture } from "./support/creationFixture";

for (const namespace of ["project", "commercial"] as const) {
  const fixture = await creationFixture(namespace);
  const name = namespace === "project" ? "creation" : "commercial-creation";
  const output = new URL(
    `../../sortsys-api-v2/rust-api/tests/fixtures/zerotrust-${name}.json`,
    import.meta.url,
  );

  await Bun.write(output, JSON.stringify({
    notice: "Public synthetic browser protocol vector; no private keys or recovery phrase.",
    authority: await publicSigningKey(fixture.authorityKey.publicKey),
    definition: fixture.definition,
  }, null, 2) + "\n");
}
