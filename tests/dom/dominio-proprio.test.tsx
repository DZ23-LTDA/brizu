// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, conferir } = vi.hoisted(() => ({ rpc: vi.fn(), conferir: vi.fn() }));
let papel = "owner";
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", shopId: LOJA, role: papel }] }),
}));
vi.mock("@/lib/loja/dominio-proprio.functions", () => ({ conferirDominioDaLoja: conferir }));

import { DominioProprio } from "@/components/shop/dominio-proprio";

const LOJA = "11111111-1111-4111-8111-111111111111";
const pendente = {
  id: "d1",
  dominio: "salao.com.br",
  codigo: "abc123",
  vencido: false,
  estado: "aguardando",
};

function banco(
  dominios: unknown[] = [],
  noPlano = true,
  escrita: unknown = { error: null },
  podeMudar = true,
) {
  rpc.mockImplementation(async (nome: string) =>
    nome === "brizu_dominios_da_loja"
      ? { data: { no_plano: noPlano, pode_mudar: podeMudar, dominios }, error: null }
      : escrita,
  );
}

const montar = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DominioProprio shopId={LOJA} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  papel = "owner";
});
afterEach(cleanup);

describe("domínio próprio nas configurações", () => {
  it.each(["manager", "reception", "admin", "professional"])(
    "%s não vê o cartão nem consulta o banco",
    (outro) => {
      papel = outro;
      banco([pendente]);
      montar();
      expect(screen.queryByText("Seu próprio domínio")).toBeNull();
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("mostra o registro TXT exato de quem ainda não conferiu", async () => {
    banco([pendente]);
    montar();
    expect(await screen.findByText("_brizu.salao.com.br")).toBeTruthy();
    expect(screen.getByText("brizu-verificacao=abc123")).toBeTruthy();
    expect(screen.getByText("aguardando")).toBeTruthy();
  });

  it.each([
    ["ativo", "ativo"],
    ["problema", "com problema"],
  ])("estado %s aparece como %s", async (estado, texto) => {
    banco([{ ...pendente, estado }]);
    montar();
    expect(await screen.findByText(texto)).toBeTruthy();
  });

  it("código vencido manda adicionar de novo e não oferece conferir", async () => {
    banco([{ ...pendente, vencido: true }]);
    montar();
    expect(await screen.findByText(/O código venceu/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Conferir salao.com.br" })).toBeNull();
  });

  it("sócia vê, mas não cadastra, confere nem remove", async () => {
    banco([pendente], true, { error: null }, false);
    montar();
    expect(await screen.findByText(/Só a dona principal/)).toBeTruthy();
    expect(screen.queryByLabelText("Seu domínio")).toBeNull();
    expect(screen.queryByRole("button", { name: /salao\.com\.br/ })).toBeNull();
  });

  it("cadastra o domínio digitado", async () => {
    banco([]);
    montar();
    await userEvent.type(await screen.findByLabelText("Seu domínio"), " Salao.com.br ");
    await userEvent.click(screen.getByRole("button", { name: "Adicionar domínio" }));
    expect(rpc).toHaveBeenCalledWith("brizu_dominio_cadastrar", {
      _shop_id: LOJA,
      _dominio: "Salao.com.br",
    });
  });

  it("explica a recusa do banco sem apagar o que foi digitado", async () => {
    banco([], true, { error: { code: "23514" } });
    montar();
    const campo = await screen.findByLabelText("Seu domínio");
    await userEvent.type(campo, "localhost");
    await userEvent.click(screen.getByRole("button", { name: "Adicionar domínio" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Esse endereço não serve");
    expect((campo as HTMLInputElement).value).toBe("localhost");
  });

  it("conferir diz o que faltou", async () => {
    banco([pendente]);
    conferir.mockResolvedValue("sem_registro");
    montar();
    await userEvent.click(await screen.findByRole("button", { name: "Conferir salao.com.br" }));
    expect(conferir).toHaveBeenCalledWith({ data: { shopId: LOJA, id: "d1" } });
    expect((await screen.findByRole("status")).textContent).toContain("ainda não apareceu");
  });

  it("remover pede confirmação antes", async () => {
    banco([pendente]);
    montar();
    await userEvent.click(await screen.findByRole("button", { name: "Remover salao.com.br" }));
    expect(rpc).not.toHaveBeenCalledWith("brizu_dominio_remover", expect.anything());
    await userEvent.click(screen.getByRole("button", { name: "Remover domínio" }));
    expect(rpc).toHaveBeenCalledWith("brizu_dominio_remover", { _shop_id: LOJA, _id: "d1" });
  });

  it("fora do plano diz isso e não oferece o campo, mas deixa remover o que há", async () => {
    banco([pendente], false);
    montar();
    expect(await screen.findByText(/não faz parte do seu plano/)).toBeTruthy();
    expect(screen.queryByLabelText("Seu domínio")).toBeNull();
    expect(screen.getByRole("button", { name: "Remover salao.com.br" })).toBeTruthy();
  });

  it("falha de leitura não vira lista vazia", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    montar();
    expect(await screen.findByText("Não foi possível ler os seus domínios.")).toBeTruthy();
    expect(screen.queryByLabelText("Seu domínio")).toBeNull();
  });
});
