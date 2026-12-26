import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ler: vi.fn(),
  gravar: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/clientes/ficha-saude-rpc", () => ({
  lerFichaDeSaude: mocks.ler,
  gravarFichaDeSaude: mocks.gravar,
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@tanstack/react-router", () => ({ useBlocker: () => ({ status: "idle" }) }));

const { AVISO_DA_SAUDE, FichaDeSaude } = await import("@/components/admin/ficha-de-saude");

const lida = (id: string | null, extra: Record<string, unknown> = {}) => ({
  tipo: "conteudo" as const,
  podeGravar: true,
  ficha: id
    ? {
        id,
        respostas: { versao_formulario: 1, blocos: { saude: { diabetes: true } } },
        respostasLegadas: null,
        legado: false,
        alertas: ["diabetes"],
        origem: "equipe" as const,
        preenchidaEm: "2026-12-20T12:00:00Z",
      }
    : null,
  versoes: [],
  versoesTemMais: false,
  versoesProximo: null,
  ...extra,
});

const pendente = vi.fn();
function montar(ramos: string[] = ["barbearia"]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FichaDeSaude clientId="c1" ramos={ramos} fuso="America/Sao_Paulo" onPendente={pendente} />
    </QueryClientProvider>,
  );
}
const salvar = () => screen.getByRole("button", { name: "Salvar nova versão" });
const observacao = () => screen.getByLabelText("Algo mais que o profissional precisa saber");

beforeEach(() => {
  mocks.ler.mockReset().mockResolvedValue(lida("v1"));
  mocks.gravar.mockReset().mockResolvedValue({ ok: true, id: "v2", alertas: [] });
  pendente.mockReset();
});
afterEach(cleanup);

describe("ficha de saúde na tela", () => {
  it("mostra o alerta por escrito, o aviso interno e só os blocos do ramo", async () => {
    montar(["barbearia"]);
    expect(await screen.findByText("Atenção: Diabetes")).toBeTruthy();
    expect(screen.getByText(AVISO_DA_SAUDE)).toBeTruthy();
    expect(screen.getByText("Cabelo e química")).toBeTruthy();
    expect(screen.queryByText("Unhas")).toBeNull();
  });

  it("salva o que foi preenchido e não deixa nada no navegador", async () => {
    const guardar = vi.spyOn(Storage.prototype, "setItem");
    montar();
    await screen.findByText("Atenção: Diabetes");
    await userEvent.type(observacao(), "usa colírio");
    fireEvent.click(salvar());
    await waitFor(() => expect(mocks.gravar).toHaveBeenCalledTimes(1));
    expect(mocks.gravar.mock.calls[0]![1].blocos.saude).toEqual({
      diabetes: true,
      observacao: "usa colírio",
    });
    expect(guardar).not.toHaveBeenCalled();
    guardar.mockRestore();
  });

  it("falha no envio: o texto continua e a tela explica a recusa", async () => {
    mocks.gravar.mockResolvedValue({ ok: false, codigo: "LOJA_SOMENTE_LEITURA" });
    montar();
    await screen.findByText("Atenção: Diabetes");
    await userEvent.type(observacao(), "texto longo");
    fireEvent.click(salvar());
    expect(await screen.findByText(/modo leitura/)).toBeTruthy();
    expect((observacao() as HTMLTextAreaElement).value).toBe("texto longo");
    expect(pendente).toHaveBeenLastCalledWith(true);
  });

  it("outra pessoa salvou antes: avisa e não grava por cima sem a escolha", async () => {
    montar();
    await screen.findByText("Atenção: Diabetes");
    await userEvent.type(observacao(), "meu texto");
    mocks.ler.mockResolvedValue(lida("v9"));
    fireEvent.click(salvar());
    expect(await screen.findByText(/Outra pessoa salvou uma versão mais nova/)).toBeTruthy();
    expect(mocks.gravar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Salvar a minha mesmo assim" }));
    await waitFor(() => expect(mocks.gravar).toHaveBeenCalledTimes(1));
  });

  it("sem nada digitado não grava; trocar pela versão nova pergunta antes", async () => {
    montar();
    await screen.findByText("Atenção: Diabetes");
    expect((salvar() as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(observacao(), "meu texto");
    mocks.ler.mockResolvedValue(lida("v9"));
    fireEvent.click(salvar());
    fireEvent.click(await screen.findByRole("button", { name: "Ver a versão nova" }));
    expect(await screen.findByText("Trocar pela versão nova?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continuar editando" }));
    expect((observacao() as HTMLTextAreaElement).value).toBe("meu texto");
  });

  it("recepção vê só que há alerta", async () => {
    mocks.ler.mockResolvedValue({ tipo: "so_sinal", temAlerta: true });
    montar();
    expect(await screen.findByText(/há alerta de saúde/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Salvar nova versão" })).toBeNull();
  });

  it("quem só lê não tem botão de salvar e os campos ficam travados", async () => {
    mocks.ler.mockResolvedValue(lida("v1", { podeGravar: false }));
    montar();
    await screen.findByText("Seu acesso permite só ler esta ficha.");
    expect(screen.queryByRole("button", { name: "Salvar nova versão" })).toBeNull();
    expect(observacao().closest("fieldset[disabled]")).toBeTruthy();
  });

  it("erro de leitura oferece tentar de novo", async () => {
    mocks.ler.mockRejectedValueOnce(new Error("rede"));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Atenção: Diabetes")).toBeTruthy();
  });
});

describe("ficha de saúde: bordas", () => {
  it("alerta que a tela não sabe nomear ainda é avisado", async () => {
    const base = lida("v1");
    mocks.ler.mockResolvedValue({
      ...base,
      ficha: { ...base.ficha!, alertas: ["alerta_novo"] },
    });
    montar();
    expect(await screen.findByText("Atenção: há alerta de saúde nesta ficha.")).toBeTruthy();
  });

  it("resposta de um serviço que o estabelecimento não oferece mais é avisada", async () => {
    const base = lida("v1");
    mocks.ler.mockResolvedValue({
      ...base,
      ficha: {
        ...base.ficha!,
        respostas: { versao_formulario: 1, blocos: { saude: {}, bloco_antigo: { a: true } } },
      },
    });
    montar();
    expect(await screen.findByText(/não entram em uma versão nova/)).toBeTruthy();
  });
});
