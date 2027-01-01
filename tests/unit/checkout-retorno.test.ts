import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

type Opcoes = { beforeLoad?: () => unknown; component?: unknown };
const capturado = vi.hoisted(() => ({ opcoes: null as Opcoes | null }));

// o redirect é o de verdade; só a criação da rota é capturada para chamar o beforeLoad
vi.mock("@tanstack/react-router", async (original) => {
  const real = await original<typeof import("@tanstack/react-router")>();
  return {
    ...real,
    createFileRoute: () => (opcoes: Opcoes) => {
      capturado.opcoes = opcoes;
      return opcoes;
    },
  };
});

await import("@/routes/checkout.return");

/** Executa o beforeLoad e devolve o que ele lançou. */
function lancado(): unknown {
  try {
    capturado.opcoes?.beforeLoad?.();
  } catch (erro) {
    return erro;
  }
  throw new Error("o beforeLoad de /checkout/return não redirecionou");
}

describe("/checkout/return (endereço antigo do retorno do pagamento)", () => {
  it("não tem tela própria: só redireciona", () => {
    expect(capturado.opcoes?.component).toBeUndefined();
    expect(typeof capturado.opcoes?.beforeLoad).toBe("function");
  });

  it("redireciona com 301 para a tela que confere o estado real, sem repassar session_id", () => {
    const destino = lancado() as {
      options?: { to?: string; statusCode?: number; search?: unknown; replace?: boolean };
    };
    expect(destino.options?.to).toBe("/app/pagamento/sucesso");
    expect(destino.options?.statusCode).toBe(301);
    expect(destino.options?.search).toBeUndefined();
    expect(destino.options?.replace).toBe(true);
  });

  it("nenhum fluxo de pagamento manda mais a pessoa para /checkout/return", () => {
    // se algum success_url/return_url voltar a usar o endereço antigo, cairia na
    // tela do plano sem o contexto daquele pagamento
    // (varrer o src inteiro passa de 2 min no volume montado; estes são os
    // arquivos que montam success_url/return_url/cancel_url hoje)
    const produtores = [
      "src/lib/financeiro/billing/checkout-do-plano.server.ts",
      "src/lib/financeiro/billing.server.ts",
      "src/lib/financeiro/cobranca-cliente.server.ts",
      "src/lib/financeiro/payments.server.ts",
    ];
    for (const f of produtores) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toMatch(/success_url|return_url|cancel_url/);
      expect(src, f).not.toContain("/checkout/return");
    }
  });

  it("o destino é protegido e o login devolve a pessoa a ele", () => {
    // /app/pagamento/sucesso fica sob _authenticated, cujo guarda manda ao login
    // levando o caminho atual em ?redirect=, então ninguém perde o retorno
    const guarda = readFileSync("src/hooks/use-require-auth.ts", "utf8");
    expect(guarda).toMatch(/window\.location\.pathname \+ window\.location\.search/);
    expect(guarda).toMatch(/to: "\/login",\s*search: \{ redirect: currentPath \}/);
    expect(readFileSync("src/routes/_authenticated.tsx", "utf8")).toMatch(/useRequireAuth\(\)/);
  });
});
