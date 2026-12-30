import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotaNaTela } from "@/lib/fiscal/nota";

// R66, fatia 3: a nota fiscal dentro da comanda fechada.
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
const f = vi.hoisted(() => ({
  verNotaDaComanda: vi.fn(),
  pedirNotaDaComanda: vi.fn(),
  cancelarNota: vi.fn(),
}));
vi.mock("@/lib/fiscal/nota.functions", () => f);
const baixarNota = vi.hoisted(() => vi.fn());
vi.mock("@/lib/fiscal/baixar-nota", () => ({ baixarNota }));
const avisos = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const { NotaDaComanda } = await import("@/components/comandas/nota-da-comanda");

const BASE: NotaNaTela = {
  usaEmissor: true,
  recusa: null,
  valorCentavos: 7200,
  nota: null,
  dinheiroVoltou: false,
  podeCancelar: false,
  cancelamentoAberto: false,
  canceladas: [],
};
const NOTA: NonNullable<NotaNaTela["nota"]> = {
  estado: "conferindo",
  motivo: "sem_resposta",
  detalhe: null,
  deTeste: true,
  valorCentavos: 7200,
  mudouEm: "2026-12-26T15:00:00Z",
  id: "n1",
  numero: null,
  temXml: false,
  temPdf: false,
  cancelamento: null,
};

function montar(n: Partial<NotaNaTela> | null) {
  f.verNotaDaComanda.mockResolvedValue(n && { ...BASE, ...n });
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NotaDaComanda shopId="l1" comandaId="c1" fuso="America/Sao_Paulo" acesso="u1:reception" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  for (const x of [...Object.values(f), ...Object.values(avisos)]) x.mockReset();
});

describe("nota fiscal na comanda", () => {
  it("quem não usa emissor não vê nada", async () => {
    const { container } = montar({ usaEmissor: false });
    await waitFor(() => expect(f.verNotaDaComanda).toHaveBeenCalled());
    // antes de a resposta chegar a tela está vazia de qualquer jeito
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 50))));
    expect(f.verNotaDaComanda).toHaveBeenCalledOnce();
    expect(container.textContent).toBe("");
  });

  it("emitida, e o estabelecimento tem parceiro: avisa junto do cancelamento", async () => {
    montar({
      nota: { ...NOTA, estado: "emitida", motivo: null },
      recusa: "parceiro",
      podeCancelar: true,
      cancelamentoAberto: true,
    });
    expect(
      await screen.findByText(/saiu sem separar a parte do profissional parceiro/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /cancelar/i })).toBeTruthy();
  });

  it("na fila à espera da resposta sobre parceiro: diz o que falta; com outra recusa, não", async () => {
    const naFila = { ...NOTA, estado: "na_fila" as const, motivo: null };
    const { unmount } = montar({ nota: naFila, recusa: "responda_parceiro" });
    expect(await screen.findByText(/Falta responder, em Nota fiscal/)).toBeTruthy();
    unmount();
    montar({ nota: naFila, recusa: "suspensa" });
    expect(await screen.findByText(/^Nota na fila/)).toBeTruthy();
    expect(screen.queryByText(/está suspenso/)).toBeNull();
  });

  it("esperando a vez: diz que está na fila e não tem botão", async () => {
    montar({ nota: { ...NOTA, estado: "na_fila", motivo: null } });
    expect(await screen.findByText(/^Nota na fila/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("pede sem dado do cliente; nome e documento só com a caixa marcada", async () => {
    montar({});
    f.pedirNotaDaComanda.mockResolvedValue({ ok: true });
    const botao = await screen.findByRole("button", { name: /Pedir nota/ });
    expect(screen.queryByLabelText("CPF ou CNPJ")).toBeNull();
    fireEvent.click(botao);
    await waitFor(() => expect(avisos.success).toHaveBeenCalled());
    expect(f.pedirNotaDaComanda).toHaveBeenCalledWith({
      data: { shopId: "l1", comandaId: "c1", cliente: null },
    });
  });

  it("CPF inválido: explica e não deixa pedir", async () => {
    montar({});
    fireEvent.click(await screen.findByLabelText("O cliente quer CPF ou CNPJ na nota"));
    fireEvent.change(screen.getByLabelText("Nome completo ou da empresa"), {
      target: { value: "Bia Lima" },
    });
    const documento = screen.getByLabelText("CPF ou CNPJ");
    fireEvent.change(documento, { target: { value: "529.982.247-26" } });
    expect(screen.getByText(/este documento não existe/)).toBeTruthy();
    const botao = screen.getByRole<HTMLButtonElement>("button", { name: /Pedir nota/ });
    expect(botao.disabled).toBe(true);
    fireEvent.change(documento, { target: { value: "529.982.247-25" } });
    expect(botao.disabled).toBe(false);
  });

  it("em conferência: diz que é de teste, manda não pedir outra e não tem botão", async () => {
    montar({ nota: NOTA });
    expect(await screen.findByText(/teste, sem valor fiscal/)).toBeTruthy();
    expect(screen.getByText(/Não peça outra nota/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("emitida: mostra o número e baixa cada arquivo; a falha vira frase", async () => {
    montar({
      nota: { ...NOTA, estado: "emitida", motivo: null, numero: "123", temXml: true, temPdf: true },
    });
    expect(await screen.findByText(/Nota emitida.*nº 123.*teste, sem valor fiscal/)).toBeTruthy();
    baixarNota.mockResolvedValueOnce(null).mockResolvedValueOnce("Muitos downloads.");
    fireEvent.click(screen.getByRole("button", { name: "Baixar nota (PDF)" }));
    await waitFor(() => expect(avisos.success).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Baixar nota (XML)" }));
    await waitFor(() => expect(avisos.error).toHaveBeenCalledWith("Muitos downloads."));
    expect(baixarNota.mock.calls).toEqual([
      ["n1", "pdf"],
      ["n1", "xml"],
    ]);
  });

  it("emitida e sem arquivo ainda: diz que está chegando, sem botão que falha", async () => {
    montar({ nota: { ...NOTA, estado: "emitida", motivo: null } });
    expect(await screen.findByText(/ainda está chegando/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("recusada: mostra o motivo, o detalhe do contador e deixa pedir outra", async () => {
    montar({
      nota: { ...NOTA, estado: "recusada", motivo: "orgao_recusou", detalhe: "Código E123" },
    });
    expect(await screen.findByText(/não aceitou esta nota/)).toBeTruthy();
    expect(screen.getByText("Código E123")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pedir outra nota" })).toBeTruthy();
  });

  it("sem como pedir: a frase no lugar do botão", async () => {
    montar({ recusa: "houve_devolucao" });
    expect(await screen.findByText(/teve devolução/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("resolvida fora do Brizu: diz onde se desfaz, com ou sem nota recusada antes, e não deixa pedir", async () => {
    const recusada = { ...NOTA, estado: "recusada" as const, motivo: "comanda_mudou" as const };
    for (const nota of [null, recusada]) {
      const { unmount } = montar({ nota, recusa: "resolvida_fora" });
      expect(await screen.findByText(/resolvida fora do Brizu.*Notas do mês/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Pedir/ })).toBeNull();
      unmount();
    }
  });
});

describe("cancelar a nota", () => {
  const EMITIDA = {
    ...NOTA,
    estado: "emitida" as const,
    motivo: null,
    numero: "123",
    temXml: true,
  };
  const DONA = { podeCancelar: true, cancelamentoAberto: true };
  const com = (estado: "conferindo" | "fora_do_prazo" | "sem_definicao") => ({
    ...EMITIDA,
    cancelamento: { estado, motivo: null, detalhe: null },
  });

  it("dona: vê número e valor, e só envia com motivo e explicação", async () => {
    montar({ nota: EMITIDA, ...DONA });
    f.cancelarNota.mockResolvedValue({ ok: true });
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar nota" }));
    const dialogo = within(await screen.findByRole("alertdialog"));
    expect(dialogo.getByText(/nº 123, de R\$\s72,00/)).toBeTruthy();
    const confirmar = dialogo.getByRole("button", { name: "Cancelar nota" });
    fireEvent.click(confirmar);
    expect(await dialogo.findByText(/Escolha o motivo/)).toBeTruthy();
    fireEvent.click(dialogo.getByLabelText("A nota saiu com erro"));
    fireEvent.change(dialogo.getByLabelText("Explique em uma frase"), {
      target: { value: " curto demais " },
    });
    fireEvent.click(confirmar);
    // o clique limpa o aviso; ele de volta quer dizer que a recusa terminou e o botão está livre
    expect(await dialogo.findByText(/Escolha o motivo/)).toBeTruthy();
    expect(f.cancelarNota).not.toHaveBeenCalled();
    fireEvent.change(dialogo.getByLabelText("Explique em uma frase"), {
      target: { value: "O valor saiu errado na nota" },
    });
    fireEvent.click(confirmar);
    await waitFor(() => expect(avisos.success).toHaveBeenCalled());
    expect(f.cancelarNota).toHaveBeenCalledExactlyOnceWith({
      data: {
        shopId: "l1",
        notaId: "n1",
        pedido: { razao: "erro", explicacao: "O valor saiu errado na nota" },
      },
    });
  });

  it("a recusa do servidor aparece no diálogo, que continua aberto", async () => {
    montar({ nota: EMITIDA, ...DONA });
    f.cancelarNota.mockResolvedValue({ ok: false, porque: "entrar_de_novo" });
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar nota" }));
    const dialogo = within(await screen.findByRole("alertdialog"));
    fireEvent.click(dialogo.getByLabelText("Outro motivo"));
    fireEvent.change(dialogo.getByLabelText("Explique em uma frase"), {
      target: { value: "O valor saiu errado na nota" },
    });
    fireEvent.click(dialogo.getByRole("button", { name: "Cancelar nota" }));
    expect(await dialogo.findByText(/entre de novo/)).toBeTruthy();
    expect(avisos.success).not.toHaveBeenCalled();
  });

  it("quem não é dona nem sócia não tem botão, mas sabe que a nota continua valendo", async () => {
    montar({ nota: EMITIDA, dinheiroVoltou: true });
    expect(await screen.findByText(/a nota fiscal continua valendo/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cancelar/ })).toBeNull();
    expect(screen.queryByText(/site do emissor/)).toBeNull();
  });

  it("app ainda sem cancelamento: manda ao emissor, sem botão que falha", async () => {
    montar({ nota: EMITIDA, podeCancelar: true });
    expect(await screen.findByText(/site do emissor ou da prefeitura/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cancelar/ })).toBeNull();
  });

  it("conferindo: diz que a nota vale e não deixa pedir outra vez", async () => {
    montar({ nota: com("conferindo"), ...DONA });
    expect(await screen.findByText(/Até ele confirmar, a nota vale/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
  });

  it("fora do prazo: diz que continua valendo e deixa pedir de novo", async () => {
    montar({ nota: com("fora_do_prazo"), ...DONA });
    expect(await screen.findByText(/prazo da prefeitura.*continua valendo/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pedir o cancelamento de novo" })).toBeTruthy();
  });

  it("sem definição: manda conferir no emissor, e o botão confere o mesmo pedido", async () => {
    montar({ nota: com("sem_definicao"), ...DONA });
    f.cancelarNota.mockResolvedValue({ ok: true });
    expect(await screen.findByText(/Confira direto no emissor/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Conferir de novo" }));
    await waitFor(() => expect(avisos.success).toHaveBeenCalled());
    expect(f.cancelarNota).toHaveBeenCalledWith({
      data: { shopId: "l1", notaId: "n1", pedido: null },
    });
  });

  it("cancelada: o arquivo continua, e a comanda aceita outra", async () => {
    montar({ nota: { ...EMITIDA, estado: "cancelada" }, ...DONA });
    expect(await screen.findByRole("button", { name: "Baixar nota (XML)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pedir outra nota" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar nota" })).toBeNull();
  });

  it("a cancelada antes da atual continua para baixar", async () => {
    montar({ canceladas: [{ id: "n0", numero: "9", temXml: true, temPdf: false }] });
    expect(await screen.findByText("Nota cancelada antes desta, nº 9")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Baixar nota (XML)" }));
    await waitFor(() => expect(baixarNota).toHaveBeenCalledWith("n0", "xml"));
  });
});
