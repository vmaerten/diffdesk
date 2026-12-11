import { defineConfig } from "cf/config";

// Workers Builds runs `pnpm --dir site build`, then deploys from this directory with `pnpm exec cf deploy ./dist`.
export default defineConfig({
  worker: {
    name: "diffdesk",
    compatibilityDate: "2026-10-01",
    domains: ["diffdesk.vmaerten.fr"],
    workersDev: false,
    previewUrls: true,
    assets: {
      notFoundHandling: "404-page",
    },
  },
});
