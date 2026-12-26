import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * R64 V7: na plataforma, a sessão da pessoa não enxerga nem grava o estabelecimento dos outros (RLS):
 * a leitura volta vazia e a gravação muda zero linhas, sem erro. Depois de assertSuperAdmin, o caminho
 * é a chave de serviço. Não há exceção: as duas que existiam foram corrigidas na 003333.
 */
const PASTA = "src/lib/plataforma";

describe("funções da plataforma usam o servidor depois de conferir o papel", () => {
  const usos = Object.fromEntries(
    readdirSync(PASTA)
      .filter((f) => f.endsWith(".functions.ts"))
      .map((f) => [f, readFileSync(`${PASTA}/${f}`, "utf8")] as const)
      .filter(([, texto]) => texto.includes("assertSuperAdmin"))
      .map(([f, texto]) => [
        f,
        [...texto.matchAll(/context\.supabase\b|\{[^}]*\bsupabase\b[^}]*\} = context/g)].length,
      ])
      .filter(([, n]) => n !== 0),
  );

  it("nenhum uso da sessão", () => {
    expect(usos).toEqual({});
  });

  it("a Sofia da plataforma conta estabelecimentos e contas pelo servidor", () => {
    const chat = readFileSync("src/routes/api/sofia/chat.ts", "utf8");
    const inicio = chat.indexOf("platform_overview: tool({");
    const ferramenta = chat.slice(inicio, chat.indexOf("CONTEXT_TOOLS", inicio));
    expect(ferramenta).toContain('if (currentContext !== "platform_admin") return');
    expect(ferramenta).toContain("totaisDaPlataforma(supabaseAdmin)");
    expect(ferramenta).not.toMatch(/\bsupabase\s*\.from\(/);
  });
});
