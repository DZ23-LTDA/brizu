import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** O aceite prova o texto que a pessoa leu: a versão 1 do banco (20261124003449) é a página no ar, palavra por palavra. */
it("a versão 1 dos termos no banco é o texto de /termos", () => {
  const pagina = readFileSync("src/routes/termos.tsx", "utf8");
  const migracao = readFileSync(
    "supabase/migrations/20261124003449_brizu_aceite_dos_termos.sql",
    "utf8",
  );
  const texto = [...pagina.matchAll(/<(h2|p)>([\s\S]*?)<\/\1>/g)]
    .map(([, tag, corpo]) => (tag === "h2" ? "## " : "") + corpo!.trim().replace(/\s+/g, " "))
    .join("\n\n");
  expect(texto).toContain("## 8. Foro");
  expect(migracao.split("$termos$")[1]).toBe(texto);
  expect(pagina).toContain("Última atualização: 21 de junho de 2026");
  expect(migracao).toContain("(1, '2026-06-21 00:00:00-03', '2026-06-21 00:00:00-03'");
});
