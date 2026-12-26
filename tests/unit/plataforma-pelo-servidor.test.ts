import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * R64 V7: na plataforma, a sessão da pessoa não enxerga nem grava o estabelecimento dos outros (RLS):
 * a leitura volta vazia e a gravação muda zero linhas, sem erro. Depois de assertSuperAdmin, o caminho
 * é a chave de serviço. As exceções abaixo são de outra fatia da R64 e só podem diminuir: quem corrigir
 * tira daqui (exceção que sobra também reprova).
 */
const PASTA = "src/lib/plataforma";
const EXCECOES: Record<string, number> = {
  // cobrança por fora: leituras de shops e stripe_subscriptions, plano por override
  "billing-override.functions.ts": 6,
  // platformResolveNotification
  "platform-centers.functions.ts": 1,
  // leituras: plano anterior na troca de plano, dono em "entrar como dono"
  "platform-shops.functions.ts": 2,
};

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

  it("nenhum uso novo da sessão, e nenhuma exceção sobrando", () => {
    expect(usos).toEqual(EXCECOES);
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
