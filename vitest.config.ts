/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  test: {
    reporters: ["default"],
    // Só relatório (não muda limite): todo teste acima de 5 s aparece como lento,
    // inclusive os DOM, que têm folga maior de tempo limite (ver projeto dom).
    slowTestThreshold: 5_000,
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
          // Com a suíte inteira em paralelo, renders em jsdom levam 2–9 s contra
          // ~1,5 s isolados (medido em 2026-11-26: a cada execução um teste DOM
          // diferente estourava os 5 s padrão, todas as asserções corretas).
          // A folga vale só para DOM; unit e integration seguem com 5 s.
          testTimeout: 15_000,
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
