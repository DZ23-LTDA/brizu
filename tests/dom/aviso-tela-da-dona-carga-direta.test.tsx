import { cleanup, render, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O aviso de "tela só da dona" chega à pessoa nos dois caminhos: navegando dentro do painel
 * (tests/dom/admin-before-load-contexto.test.tsx) e no F5 ou link direto, aqui. A rota é
 * ssr: false: o servidor não decide e o beforeLoad roda no navegador, antes de o <Toaster>
 * montar. O aviso sai pelo @/lib/aviso, que o guarda até lá; o sonner fica fora do pacote de
 * entrada (scripts/conferir-pacote-de-entrada.mjs).
 */

const mocks = vi.hoisted(() => ({ papeisDaConta: ["admin"] as string[] }));

vi.mock("@/lib/plataforma/rbac.functions", () => ({
  getMyRoles: () => Promise.resolve({ roles: mocks.papeisDaConta }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: "u1" } } } }) },
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        limit: () =>
          Promise.resolve(
            tabela === "shop_members"
              ? { data: [{ role: "admin" }], error: null }
              : { data: [{ id: "loja-b" }], error: null },
          ),
      };
      return q;
    },
  },
}));

const AVISO =
  "Esta tela é só da dona do estabelecimento. Se você precisa do que está nela, peça a ela.";
type BeforeLoad = (ctx: { location: { pathname: string } }) => Promise<unknown>;

const textos = () =>
  [...document.querySelectorAll("[data-sonner-toast] [data-title]")].map((t) => t.textContent);

/** O estado do sonner sobrevive ao resetModules: cada teste começa e termina sem aviso. */
async function dispensarTodos() {
  const { toast } = await import("sonner");
  for (const aviso of toast.getToasts()) toast.dismiss(aviso.id);
}

beforeEach(async () => {
  await dispensarTodos();
  vi.resetModules();
  window.localStorage.clear();
  window.localStorage.setItem("dz23.active_context_key", "admin:admin:loja-b");
});

/** Muda a cada fim de teste: um corpo que siga rodando depois do prazo dele sabe que acabou. */
let rodada = 0;

afterEach(async () => {
  rodada += 1;
  cleanup();
  vi.unstubAllGlobals();
  vi.resetModules();
  window.localStorage.clear();
  await dispensarTodos();
});

describe("aviso de tela só da dona no F5 ou link direto", () => {
  it("a rota não roda no servidor e não importa o sonner direto", () => {
    const fonte = readFileSync("src/routes/_authenticated/admin/route.tsx", "utf8");
    expect(fonte).not.toMatch(/from "sonner"/);
    expect(fonte).toContain('import { toast } from "@/lib/aviso";');
    expect(fonte).toMatch(/ssr: false,/);
  });

  // O import a frio da rota (módulos novos a cada teste) passou dos 15 s com a máquina
  // carregada: o caso inteiro ganha 60 s. Se o import passar até disso, o corpo atrasado não
  // tira o window de mais ninguém: ele só some depois do import e se o teste ainda for este, e
  // volta logo depois da chamada.
  it("no servidor (sem window) o beforeLoad não decide nem redireciona", async () => {
    const meu = rodada;
    const { Route } = await import("@/routes/_authenticated/admin/route");
    if (meu !== rodada) return;
    expect(Route.options.ssr).toBe(false);
    const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad;
    // o descritor inteiro volta no finally (writable, enumerable, get e set como eram)
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { value: undefined, configurable: true });
    try {
      await expect(beforeLoad({ location: { pathname: "/admin/comissoes" } })).resolves.toBe(
        undefined,
      );
    } finally {
      if (original) Object.defineProperty(globalThis, "window", original);
      else Reflect.deleteProperty(globalThis, "window");
    }
  }, 60_000);

  it("duas recusas antes de o Toaster montar: o aviso aparece quando ele monta, uma vez só", async () => {
    // o momento ocioso nunca chega: só o aviso pode montar o Toaster, como numa carga lenta
    vi.stubGlobal("requestIdleCallback", () => 0);
    vi.stubGlobal("cancelIdleCallback", () => undefined);
    const [{ Route }, { AvisosSobDemanda }, aviso] = await Promise.all([
      import("@/routes/_authenticated/admin/route"),
      import("@/components/avisos-sob-demanda"),
      import("@/lib/aviso"),
    ]);
    const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad;
    const recusa = await beforeLoad({ location: { pathname: "/admin/comissoes" } }).then(
      () => null,
      (e: { options?: { to?: string } }) => e.options?.to ?? null,
    );
    expect(recusa).toBe("/admin");
    // a mesma recusa de novo antes de o sonner chegar (dois cliques, ou beforeLoad e gate do
    // layout): o id fixo faz dos dois um aviso só
    await expect(beforeLoad({ location: { pathname: "/admin/comissoes" } })).rejects.toBeTruthy();
    // a página do destino monta o <AvisosSobDemanda> da raiz só agora
    render(<AvisosSobDemanda />);
    await aviso.carregarSonner();
    await waitFor(() => expect(textos()).toEqual([AVISO]), { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(textos()).toEqual([AVISO]);
  });

  it("recusa com o Toaster já montado e o sonner ainda por baixar: o aviso aparece, uma vez só", async () => {
    vi.stubGlobal("requestIdleCallback", () => 0);
    vi.stubGlobal("cancelIdleCallback", () => undefined);
    const [{ Route }, { AvisosSobDemanda }, aviso] = await Promise.all([
      import("@/routes/_authenticated/admin/route"),
      import("@/components/avisos-sob-demanda"),
      import("@/lib/aviso"),
    ]);
    // o painel já está na tela (primeiro clique logo depois de carregar, antes do ocioso)
    render(<AvisosSobDemanda />);
    const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad;
    await expect(beforeLoad({ location: { pathname: "/admin/relatorios" } })).rejects.toBeTruthy();
    await aviso.carregarSonner();
    await waitFor(() => expect(textos()).toEqual([AVISO]), { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(textos()).toEqual([AVISO]);
  });
});
