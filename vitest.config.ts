/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  test: {
    reporters: ["default"],
    // zod v4 e ESM-only: sem inline, o vite externaliza o pacote e o `z`
    // chega undefined no runtime de teste -> 5 arquivos falhavam so de
    // importar, entre eles tests/integration/webhooks-security.test.ts.
    server: { deps: { inline: ["zod"] } },
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      include: ["src/lib/**", "src/routes/**", "src/integrations/**"],
      exclude: ["**/*.d.ts", "**/__tests__/**", "src/integrations/supabase/types.ts"],
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["tests/dom/**/*.test.{ts,tsx}"],
          setupFiles: ["tests/setup/vitest.dom.setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          setupFiles: ["tests/setup/vitest.integration.setup.ts"],
        },
      },
    ],
  },
});
