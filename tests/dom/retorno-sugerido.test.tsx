/** Retorno sugerido (3484): a data no atendimento e o convite em Automações. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
const avisos = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const { RetornoSugerido } = await import("@/components/agenda/retorno-sugerido");
const { ConviteDeRetorno } = await import("@/components/admin/convite-de-retorno");

const mostrar = (tela: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {tela}
    </QueryClientProvider>,
  );
const responder = (data: unknown) => Promise.resolve({ data, error: null });
const recusar = (message: string) => Promise.resolve({ data: null, error: { message } });

beforeEach(() => {
  rpc.mockReset();
  avisos.success.mockReset();
  avisos.error.mockReset();
});
afterEach(cleanup);

describe("data de volta no atendimento", () => {
  const RETORNO = {
    data: "2027-01-16",
    dias_do_servico: 20,
    ajustado: false,
    situacao: "pending",
    hoje: "2026-12-27",
    ate: "2027-12-27",
    pode_mudar: true,
  };
  const abrir = async () => {
    mostrar(<RetornoSugerido appointmentId="a1" status="completed" descricao="Ana às 10:00" />);
    fireEvent.click(screen.getByRole("button", { name: "Retorno sugerido de Ana às 10:00" }));
    return screen.findByText(/Volta sugerida|Sem data/);
  };

  it("não aparece antes de concluir, e fechada não lê nada", () => {
    mostrar(<RetornoSugerido appointmentId="a1" status="confirmed" descricao="Ana" />);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    mostrar(<RetornoSugerido appointmentId="a1" status="completed" descricao="Ana" />);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("mostra de onde veio a data e grava a nova", async () => {
    rpc.mockImplementation(() => responder(RETORNO));
    expect((await abrir()).textContent).toContain("16/01/2027 (20 dias depois do atendimento)");
    const salvar = screen.getByRole<HTMLButtonElement>("button", { name: "Salvar data" });
    expect(salvar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Voltar em"), { target: { value: "2026-12-27" } });
    expect(salvar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Voltar em"), { target: { value: "2027-01-10" } });
    rpc.mockImplementation(() => responder({ ...RETORNO, data: "2027-01-10", ajustado: true }));
    fireEvent.click(salvar);
    expect(await screen.findByText(/10\/01\/2027 \(ajustada\)/)).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith("brizu_ajustar_retorno", {
      _appointment_id: "a1",
      _data: "2027-01-10",
    });
  });

  it("marcar retorno abre o agendamento no dia gravado, não no que está sendo digitado", async () => {
    rpc.mockImplementation(() => responder(RETORNO));
    const onMarcar = vi.fn();
    mostrar(
      <RetornoSugerido appointmentId="a1" status="completed" descricao="Ana" onMarcar={onMarcar} />,
    );
    fireEvent.click(screen.getByRole("button"));
    const marcar = await screen.findByRole("button", {
      name: "Marcar retorno em 16/01/2027",
    });
    fireEvent.change(screen.getByLabelText("Voltar em"), { target: { value: "2027-01-10" } });
    fireEvent.click(marcar);
    expect(onMarcar).toHaveBeenCalledExactlyOnceWith("2027-01-16");
  });

  it("não oferece marcar sem data, com a data já passada, nem onde a tela não marca", async () => {
    for (const [volta, onMarcar] of [
      [null, vi.fn()],
      ["2026-12-27", vi.fn()],
      ["2027-01-16", undefined],
    ] as const) {
      rpc.mockImplementation(() => responder({ ...RETORNO, data: volta }));
      mostrar(
        <RetornoSugerido
          appointmentId="a1"
          status="completed"
          descricao="Ana"
          onMarcar={onMarcar}
        />,
      );
      fireEvent.click(screen.getByRole("button"));
      await screen.findByText(/Volta sugerida|Sem data/);
      expect(screen.queryByRole("button", { name: /Marcar retorno/ })).toBeNull();
      cleanup();
    }
  });

  it("tirar manda a data vazia", async () => {
    rpc.mockImplementation(() => responder(RETORNO));
    await abrir();
    rpc.mockImplementation(() => responder({ ...RETORNO, data: null, ajustado: true }));
    fireEvent.click(screen.getByRole("button", { name: "Tirar retorno" }));
    expect(await screen.findByText("Sem data de retorno.")).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith("brizu_ajustar_retorno", {
      _appointment_id: "a1",
      _data: null,
    });
  });

  it("convite que já saiu não muda, e a recusa do banco vira frase", async () => {
    rpc.mockImplementation(() => responder({ ...RETORNO, situacao: "sent", pode_mudar: false }));
    expect((await abrir()).textContent).toContain("O convite já saiu.");
    expect(screen.queryByLabelText("Voltar em")).toBeNull();
    cleanup();
    rpc.mockImplementation((nome: string) =>
      nome === "brizu_ajustar_retorno" ? recusar("convite_ja_saiu") : responder(RETORNO),
    );
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Tirar retorno" }));
    await waitFor(() =>
      expect(avisos.error).toHaveBeenCalledWith("O convite deste retorno já saiu."),
    );
  });

  it("falha ao ler oferece tentar de novo", async () => {
    rpc.mockImplementation(() => recusar("rede"));
    mostrar(<RetornoSugerido appointmentId="a1" status="completed" descricao="Ana" />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("Não foi possível carregar o retorno.")).toBeTruthy();
  });
});

describe("convite em Automações", () => {
  const CONVITE = {
    ligado_em: null as string | null,
    pode_mudar: true,
    servicos_com_prazo: 2,
    pagina_no_ar: true,
    pela_meta: false,
    recebem: 3,
    de_fora: { aceite: 12, marcou: 2 } as Record<string, number>,
    enviados_em_30_dias: 0,
  };
  const LOJA = { id: "loja-1", name: "Estúdio Bela" };
  const abrir = (convite: object) => {
    rpc.mockImplementation(() => responder({ ...CONVITE, ...convite }));
    mostrar(<ConviteDeRetorno shop={LOJA} />);
  };

  it("diz quantas recebem antes de ligar, e só liga depois de confirmar", async () => {
    abrir({});
    fireEvent.click(await screen.findByRole("button", { name: "Ligar convites" }));
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "3 pessoas devem receber o convite nos próximos 30 dias.",
    );
    expect(rpc).toHaveBeenCalledTimes(1);
    rpc.mockImplementation(() => responder({ ...CONVITE, ligado_em: "2026-12-27T12:00:00Z" }));
    fireEvent.click(screen.getByRole("button", { name: "Ligar convites" }));
    expect(await screen.findByText("Ligado")).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith("brizu_ligar_retorno_automatico", {
      _shop_id: "loja-1",
      _ligar: true,
    });
  });

  it("explica como pedir o aceite, sem marcar pela pessoa, e quem mais fica de fora", async () => {
    abrir({});
    expect(await screen.findByText(/12 pessoas não aceitaram receber divulgação/)).toBeTruthy();
    expect(screen.getByText(/Você não pode marcar por ela/)).toBeTruthy();
    expect(screen.getByText("2 que já têm horário marcado")).toBeTruthy();
  });

  it("a gerência vê e não liga; quem o banco recusa não vê nada", async () => {
    abrir({ pode_mudar: false });
    expect(
      await screen.findByText("Só a dona, a sócia ou a administração liga e desliga."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ligar convites" })).toBeNull();
    cleanup();
    rpc.mockImplementation(() => recusar("forbidden"));
    const { container } = mostrar(<ConviteDeRetorno shop={LOJA} />);
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("sem prazo em nenhum serviço, manda para Serviços e não deixa ligar", async () => {
    abrir({ servicos_com_prazo: 0, recebem: 0, de_fora: {} });
    expect((await screen.findByRole("link", { name: "Serviços" })).getAttribute("href")).toBe(
      "/admin/servicos",
    );
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Ligar convites" }).disabled).toBe(
      true,
    );
  });

  it("desligar é direto; plano vencido ao ligar vira frase e o diálogo fica", async () => {
    abrir({ ligado_em: "2026-12-27T12:00:00Z" });
    const desligar = await screen.findByRole("button", { name: "Desligar convites" });
    rpc.mockImplementation(() => responder(CONVITE));
    fireEvent.click(desligar);
    fireEvent.click(await screen.findByRole("button", { name: "Ligar convites" }));
    rpc.mockImplementation(() => recusar("plano_sem_acesso"));
    fireEvent.click(screen.getByRole("button", { name: "Ligar convites" }));
    expect(
      await screen.findByText("O plano do estabelecimento não permite ligar agora."),
    ).toBeTruthy();
  });

  it("avisa quem usa a conexão da Meta", async () => {
    abrir({ pela_meta: true });
    expect(await screen.findByText(/Quase nenhum convite sai por ela/)).toBeTruthy();
  });
});
