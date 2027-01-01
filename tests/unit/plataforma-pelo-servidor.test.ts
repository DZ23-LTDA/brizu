import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * R64 V7: na plataforma, a sessão da pessoa não enxerga nem grava o estabelecimento dos outros (RLS):
 * a leitura volta vazia e a gravação muda zero linhas, sem erro. Depois de assertSuperAdmin, o caminho
 * é a chave de serviço. A única exceção pergunta ao banco sobre a própria sessão de quem chama (faixa do suporte).
 * O comunicado (003469) não é exceção à regra: as funções dele no banco conferem a super administração e o segundo fator pela
 * sessão, que a chave de serviço não tem.
 */
const PASTA = "src/lib/plataforma";
const CONFERIDA_NO_BANCO = /context\.supabase\.rpc\("brizu_comunicados?_/g;

describe("funções da plataforma usam o servidor depois de conferir o papel", () => {
  const usos = Object.fromEntries(
    readdirSync(PASTA)
      .filter((f) => f.endsWith(".functions.ts"))
      .map((f) => [f, readFileSync(`${PASTA}/${f}`, "utf8")] as const)
      .filter(([, texto]) => texto.includes("assertSuperAdmin"))
      .map(([f, texto]) => [
        f,
        [
          ...texto
            .replace(CONFERIDA_NO_BANCO, "")
            .matchAll(/context\.supabase\b|\{[^}]*\bsupabase\b[^}]*\} = context/g),
        ].length,
      ])
      .filter(([, n]) => n !== 0),
  );

  it("nenhum uso da sessão, fora a pergunta sobre ela mesma", () => {
    expect(usos).toEqual({ "suporte-na-conta.functions.ts": 1 });
    expect(readFileSync(`${PASTA}/suporte-na-conta.functions.ts`, "utf8")).toContain(
      'context.supabase.rpc("brizu_suporte_situacao")',
    );
  });

  it("cada função do comunicado chamada pela sessão confere a super administração no banco", () => {
    const app = readFileSync(`${PASTA}/comunicados.functions.ts`, "utf8");
    const sql = readFileSync(
      "supabase/migrations/20261124003469_brizu_comunicado_da_plataforma.sql",
      "utf8",
    );
    const chamadas = [...app.matchAll(/\.rpc\("(\w+)"/g)].map((m) => m[1]!);
    expect(chamadas).toHaveLength(8);
    for (const nome of chamadas) {
      const corpo = sql.split(`CREATE FUNCTION public.${nome}(`)[1]!.split("\n$$;")[0]!;
      expect(corpo, nome).toContain("PERFORM private.brizu_comunicado_exigir_plataforma()");
    }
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
