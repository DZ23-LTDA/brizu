import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regra (R64, V10): UPDATE ou DELETE feito com a SESSÃO da pessoa pede de volta as linhas mudadas
 * (`.select(...)`) para a tela conferir. A RLS que barra no USING não dá erro: a gravação muda zero linhas, e
 * sem a conferência a tela diz que deu certo. A chave do servidor (supabaseAdmin) não passa pela RLS e fica fora.
 *
 * TETO POR ARQUIVO: as que já existiam. O número só pode cair; arquivo novo não entra na lista.
 */
const TETO: Record<string, number> = {
  "src/components/admin-nav-state.ts": 1,
  "src/components/human-alert-center.tsx": 1,
  "src/components/shop/ramos-editor.tsx": 1,
  "src/components/shop/shop-reviews.tsx": 3,
  "src/lib/loja/marketplace-import.functions.ts": 4,
  "src/lib/loja/professionals-core.functions.ts": 1,
  "src/lib/plataforma/billing-override.functions.ts": 1,
  "src/lib/plataforma/platform-centers.functions.ts": 2,
  "src/lib/plataforma/platform-shops.functions.ts": 3,
  "src/lib/sofia/sofia-barber.functions.ts": 1,
  "src/lib/sofia/sofia-threads.functions.ts": 1,
  "src/routes/api/sofia/chat.ts": 1,
  "src/routes/_authenticated/admin/blog.tsx": 4,
  "src/routes/_authenticated/admin/configuracoes.tsx": 3,
  "src/routes/_authenticated/admin/preferencias.tsx": 1,
  "src/routes/_authenticated/admin/servicos.tsx": 2,
  "src/routes/_authenticated/app/perfil.tsx": 1,
  "src/routes/_authenticated/professional.perfil.tsx": 1,
};

const SESSAO = /(?:^|[^\w.])((?:context\.|ctx\.)?supabase)\s*\.from\(/g;

function arquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) return arquivos(caminho);
    return /\.tsx?$/.test(e.name) ? [caminho.replaceAll("\\", "/")] : [];
  });
}

/** a cadeia de chamadas a partir de `inicio`, até o fim da expressão (parênteses fechados) */
function cadeia(texto: string, inicio: number): string {
  let i = inicio;
  for (;;) {
    const elo = /^\s*(?:\/\/[^\n]*\s*)*\.\w+\s*/.exec(texto.slice(i, i + 600));
    if (!elo) return texto.slice(inicio, i);
    i += elo[0].length;
    if (texto[i] !== "(") return texto.slice(inicio, i);
    let abertos = 0;
    do {
      if (texto[i] === "(") abertos++;
      if (texto[i] === ")") abertos--;
      i++;
    } while (abertos > 0 && i < texto.length);
  }
}

function semConferencia(texto: string): number {
  let total = 0;
  for (const m of texto.matchAll(SESSAO)) {
    const c = cadeia(texto, m.index + m[0].length - ".from(".length);
    if (/^\s*\.from\([^)]*\)\s*\.(update|delete)\(/.test(c) && !/\.select\(/.test(c)) total++;
  }
  return total;
}

describe("gravação com a sessão da pessoa confere as linhas mudadas", () => {
  it("o leitor acha a gravação sem conferência e aceita a conferida", () => {
    const cru = 'await supabase\n  .from("shops")\n  .update({ a: f(1) })\n  .eq("id", x);';
    expect(semConferencia(cru)).toBe(1);
    expect(semConferencia(cru.replace(";", '\n  .select("id");'))).toBe(0);
    expect(semConferencia('context.supabase.from("a").delete().eq("id", x)')).toBe(1);
    expect(semConferencia('supabaseAdmin.from("a").delete().eq("id", x)')).toBe(0);
    expect(semConferencia('supabase.from("a").select("id").eq("id", x)')).toBe(0);
  });

  it("nenhum arquivo passa do teto (nenhuma gravação nova sem conferência)", () => {
    const achados = Object.fromEntries(
      arquivos("src")
        .map((a) => [a, semConferencia(readFileSync(a, "utf8"))] as const)
        .filter(([a, n]) => n > (TETO[a] ?? 0)),
    );
    expect(achados).toEqual({});
  });
});
