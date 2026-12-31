import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* Indicar outro estabelecimento e dizer quem indicou este (20261124003760). */
const m = vi.hoisted(() => ({
  papel: "owner",
  suporte: false,
  dados: {} as Record<string, unknown>,
  resposta: "registrada",
  falha: null as string | null,
  rpc: vi.fn(),
  copiar: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", shopId: "loja", role: m.papel }] }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@/lib/conta/aba-do-suporte", () => ({ emSuporte: () => m.suporte }));
vi.mock("sonner", () => ({ toast: { success: m.sucesso, error: m.erro } }));

const { IndicarEstabelecimento } = await import("@/components/admin/indicar-estabelecimento");

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <IndicarEstabelecimento shopId="loja" fuso="America/Manaus" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  m.papel = "owner";
  m.suporte = false;
  m.falha = null;
  m.resposta = "registrada";
  m.dados = { codigo: null, total: 0, indicados: [], indicado_por: null, pode_informar: false };
  for (const f of [m.rpc, m.copiar, m.sucesso, m.erro]) f.mockReset();
  m.rpc.mockImplementation(async (nome: string) => {
    if (nome === m.falha)
      return { data: null, error: { code: "XX000", message: "syntax error at or near" } };
    if (nome === "brizu_gerar_codigo_de_indicacao") {
      m.dados = { ...m.dados, codigo: "BCDFGHJK" };
      return { data: "BCDFGHJK", error: null };
    }
    if (nome === "brizu_informar_indicacao") return { data: m.resposta, error: null };
    if (nome === "brizu_tirar_indicacao") {
      m.dados = { ...m.dados, indicado_por: null };
      return { data: true, error: null };
    }
    return { data: m.dados, error: null };
  });
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: m.copiar } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("indicar um estabelecimento", () => {
  it.each(["admin", "manager", "reception", "professional"])(
    "%s não vê o cartão, e nada é consultado",
    (papel) => {
      m.papel = papel;
      montar();
      expect(screen.queryByTestId("indicar-estabelecimento")).toBeNull();
      expect(m.rpc).not.toHaveBeenCalled();
    },
  );

  it("o suporte, mesmo na conta da dona, não vê o cartão", () => {
    m.suporte = true;
    montar();
    expect(screen.queryByTestId("indicar-estabelecimento")).toBeNull();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("cria o link no primeiro uso, e copiar leva ao cadastro com o código", async () => {
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Criar meu link" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copiar link" }));
    await waitFor(() => expect(m.copiar).toHaveBeenCalled());
    const link = new URL(m.copiar.mock.calls[0][0] as string);
    expect(link.pathname).toBe("/login");
    expect(link.searchParams.get("cadastro")).toBe("1");
    expect(link.searchParams.get("redirect")).toBe("/comecar?indicacao=BCDFGHJK");
    expect(screen.getByLabelText("Seu link de indicação")).toHaveValue(link.toString());
    expect(screen.getByText("BCDFGHJK")).toBeTruthy();
  });

  it("mostra nome e data de quem começou, no fuso do estabelecimento, e não promete recompensa", async () => {
    m.dados = {
      ...m.dados,
      codigo: "BCDFGHJK",
      total: 51,
      // 23:30 de 30/12 em Manaus
      indicados: [{ nome: "Studio Novo", criada_em: "2026-12-31T03:30:00Z" }],
    };
    montar();
    const item = await screen.findByRole("listitem");
    expect(within(item).getByText("Studio Novo")).toBeTruthy();
    expect(within(item).getByText("30/12/2026")).toBeTruthy();
    expect(screen.getByText("Começaram pela sua indicação: 51")).toBeTruthy();
    expect(screen.getByText("Só os mais recentes aparecem aqui.")).toBeTruthy();
    expect(screen.getByTestId("indicar-estabelecimento").textContent).not.toMatch(
      /recompensa|desconto|crédito|ganh|R\$|assin/i,
    );
  });

  it("dentro do prazo, informa quem indicou; a recusa não diz o motivo", async () => {
    m.dados = { ...m.dados, pode_informar: true };
    m.resposta = "nao_aceito";
    montar();
    const campo = await screen.findByLabelText("Alguém indicou você? Digite o código");
    expect(screen.getByRole("button", { name: "Registrar" })).toBeDisabled();
    expect(campo).toHaveAccessibleDescription(/vai ver o nome do seu estabelecimento e a data/);
    fireEvent.change(campo, { target: { value: "bcdf-ghjk" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() =>
      expect(m.erro).toHaveBeenCalledWith(
        "Este código não vale para o seu estabelecimento. Confira com quem indicou.",
      ),
    );
    expect(m.rpc).toHaveBeenCalledWith("brizu_informar_indicacao", {
      _shop_id: "loja",
      _codigo: "bcdf-ghjk",
    });
    expect(m.sucesso).not.toHaveBeenCalled();
  });

  it("fora do prazo não há campo; com indicação, mostra quem indicou e tira", async () => {
    m.dados = { ...m.dados, indicado_por: "Barbearia Antiga" };
    montar();
    expect(await screen.findByText("Barbearia Antiga")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tirar a indicação" }));
    const pergunta = await screen.findByRole("alertdialog", {
      name: "Tirar a indicação de Barbearia Antiga?",
    });
    expect(pergunta.textContent).toMatch(/registrar de novo nos primeiros 7 dias/);
    expect(m.rpc).not.toHaveBeenCalledWith("brizu_tirar_indicacao", expect.anything());
    fireEvent.click(within(pergunta).getByRole("button", { name: "Tirar" }));
    await waitFor(() => expect(m.sucesso).toHaveBeenCalledWith("Indicação retirada."));
    await waitFor(() => expect(screen.queryByText("Barbearia Antiga")).toBeNull());
    expect(screen.queryByLabelText(/Digite o código/)).toBeNull();
  });

  it("registrou e tirou: o campo volta vazio", async () => {
    m.dados = { ...m.dados, pode_informar: true };
    montar();
    const campo = await screen.findByLabelText(/Digite o código/);
    fireEvent.change(campo, { target: { value: "BCDFGHJK" } });
    m.dados = { ...m.dados, indicado_por: "Barbearia Antiga" };
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tirar a indicação" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tirar" }));
    expect(await screen.findByLabelText(/Digite o código/)).toHaveValue("");
    expect(screen.getByRole("button", { name: "Registrar" })).toBeDisabled();
  });

  it("cancelar não tira; falha ao tirar fica na pergunta, com a indicação no lugar", async () => {
    m.dados = { ...m.dados, indicado_por: "Barbearia Antiga" };
    m.falha = "brizu_tirar_indicacao";
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Tirar a indicação" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect(m.rpc).not.toHaveBeenCalledWith("brizu_tirar_indicacao", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Tirar a indicação" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tirar" }));
    expect(
      await screen.findByText("Não foi possível tirar a indicação agora. Tente de novo."),
    ).toBeTruthy();
    expect(m.sucesso).not.toHaveBeenCalled();
  });

  it("falha de leitura vira aviso com nova tentativa, e não 'ninguém ainda'", async () => {
    m.falha = "brizu_indicacoes_do_estabelecimento";
    montar();
    expect(await screen.findByText("Não foi possível ler as indicações.")).toBeTruthy();
    expect(screen.queryByText(/Ninguém começou/)).toBeNull();
    m.falha = null;
    fireEvent.click(screen.getByRole("button", { name: /Tentar de novo/ }));
    expect(await screen.findByText("Ninguém começou pelo seu link ainda.")).toBeTruthy();
  });

  it("falha ao criar o link avisa em português e deixa tentar de novo", async () => {
    m.falha = "brizu_gerar_codigo_de_indicacao";
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Criar meu link" }));
    await waitFor(() =>
      expect(m.erro).toHaveBeenCalledWith("Não foi possível criar o link agora. Tente de novo."),
    );
    expect(screen.getByRole("button", { name: "Criar meu link" })).toBeEnabled();
  });
});
