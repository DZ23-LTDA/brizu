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
    // O zod NÃO vai em server.deps.inline: no vitest 4 com o zod 4.6 o pacote
    // externalizado carrega certo (o `undefined` do vitest antigo não volta:
    // webhooks-security e a suíte inteira passam). Inline, cada arquivo que o
    // importava pagava de 4 a 6 s só para transformá-lo, e os testes de rota
    // estouravam o tempo sob carga (medido em 18/12/2026).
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
