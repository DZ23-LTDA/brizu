/**
 * Item 1.306: a sessão de suporte lê appointments.cancellation_reason porque ali só há códigos do sistema. Código novo entra
 * na lista; texto escrito por pessoa, não: ele teria de sair da leitura do suporte antes (20261124003578).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CODIGOS = ["cliente_link", "cliente_whatsapp", "pagamento_online_nao_concluido"];

/** O que o trecho grava em cancellation_reason: um código, "null" (apagar) ou a expressão, se for outra coisa. */
function gravados(sql: string): string[] {
  const limpo = sql.replace(/--[^\n]*/g, "");
  const achados: string[] = [];
  for (const m of limpo.matchAll(/\bUPDATE\s[^;]*?\bSET\b([^;]*?)(?=\bWHERE\b|\bFROM\b|;|$)/gi))
    for (const v of m[1]!.matchAll(/\bcancellation_reason\s*=\s*('[^']*'|[^,;\n]+)/gi))
      achados.push(v[1]!.trim());
  for (const m of limpo.matchAll(/\bINSERT\s+INTO\s+(?:public\.)?appointments\s*\(([^)]*)\)/gi))
    if (/\bcancellation_reason\b/i.test(m[1]!)) achados.push("INSERT com cancellation_reason");
  for (const m of limpo.matchAll(/\bNEW\.cancellation_reason\s*:?=\s*([^;]+);/gi))
    achados.push(m[1]!.trim());
  return achados.map((v) => (/^null$/i.test(v) ? "null" : v.replace(/^'([^']*)'$/, "$1")));
}

const arquivos = (pasta: string, fim: RegExp) =>
  readdirSync(pasta, { recursive: true, encoding: "utf8" })
    .filter((f) => fim.test(f))
    .map((f) => join(pasta, f).replaceAll("\\", "/"));

describe("motivo do cancelamento", () => {
  it("as funções do banco só gravam os códigos da lista", () => {
    const vistos = arquivos("supabase/migrations", /\.sql$/).flatMap((f) =>
      gravados(readFileSync(f, "utf8")).map((v) => ({ f, v })),
    );
    expect(vistos.filter(({ v }) => v !== "null" && !CODIGOS.includes(v))).toEqual([]);
    // a leitura enxerga: os três códigos estão lá
    const codigos = new Set(vistos.map(({ v }) => v).filter((v) => v !== "null"));
    expect([...codigos].sort()).toEqual(CODIGOS);
  });

  it("o servidor não grava a coluna", () => {
    const gravam = arquivos("src", /\.tsx?$/)
      .filter((f) => !f.endsWith("integrations/supabase/types.ts"))
      .filter((f) => /\bcancellation_reason\s*:/.test(readFileSync(f, "utf8")));
    expect(gravam).toEqual([]);
  });

  it.each([
    [
      "UPDATE public.appointments SET status = 'x', cancellation_reason = _motivo WHERE id = _id;",
      "_motivo",
    ],
    [
      "UPDATE public.appointments SET cancellation_reason = 'passou mal' WHERE id = 1;",
      "passou mal",
    ],
    [
      "INSERT INTO public.appointments (id, cancellation_reason) VALUES (1, 'x');",
      "INSERT com cancellation_reason",
    ],
    ["NEW.cancellation_reason := btrim(_texto);", "btrim(_texto)"],
  ])("ATAQUE: texto de pessoa é acusado em %s", (sql, achado) => {
    expect(gravados(sql)).toEqual([achado]);
  });
});
