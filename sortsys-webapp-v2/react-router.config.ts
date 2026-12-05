import type { Config } from "@react-router/dev/config";
import { resolve } from "node:path";
import { buildServiceWorker } from "./scripts/buildServiceWorker.ts";

export default {
  // Keep isolated comparison builds off of the shared workspace filesystem.
  buildDirectory: process.env.SORTSYS_WEBAPP_BUILD_DIR || "build",
  ssr: false,
  async buildEnd({ viteConfig }) {
    // The SPA shell does not exist at the end of Vite's individual builds.
    const clientDirectory = resolve(viteConfig.root, viteConfig.environments.client.build.outDir);
    await buildServiceWorker(clientDirectory);
  },
} satisfies Config;
