import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Botão "Emitir convite" do painel de ativações (migrações 20261124002050 e
// 20261124002080): trava contra duplo clique (a segunda chamada rotacionaria o
// convite e mataria o link da primeira), confirmação antes de trocar um link já
// emitido, reemissão forçada com motivo para link já aberto, link para copiar e
// os estados de erro.

const mocks = vi.hoisted(() => ({ emitir: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => mocks.emitir }));
vi.mock("@/lib/plataforma/pre-registration.server", () => ({ issuePreRegistrationInvite: {} }));

import { EmitirConvite } from "@/components/platform/emitir-convite";
import { acaoDeConvite, textoDaEmissaoDeConvite } from "@/lib/conta/emissao-de-convite";

const BASE = { id: "c1", name: "Barbearia do Zé", readiness: "READY", invite_version: 2 };

function adiada<T>() {
  let resolver!: (v: T) => void;
  let rejeitar!: (e: unknown) => void;
  const promessa = new Promise<T>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

beforeEach(() => {
  mocks.emitir.mockReset();
});
afterEach(() => cleanup());

describe("EmitirConvite", () => {
  it("duplo clique emite UMA vez e mostra o link para copiar", async () => {
    const d = adiada<{ claim_url: string; expires_at: string }>();
    mocks.emitir.mockReturnValue(d.promessa);
    const aoEmitir = vi.fn();
    render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
        aoAtualizarLista={aoEmitir}
      />,
    );
    const botao = screen.getByRole("button", { name: /Emitir convite/ });
    fireEvent.click(botao);
    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(mocks.emitir).toHaveBeenCalledTimes(1);
    // manda o status que a tela viu (outra aba que emitiu no meio é recusada)
    expect(mocks.emitir).toHaveBeenCalledWith({
      data: { id: "c1", status_esperado: "READY_FOR_INVITE", versao_esperada: 2, forcar: false },
    });
    d.resolver({ claim_url: "/ativar/tok123", expires_at: "2027-01-06T12:00:00.000Z" });
    const campo = await screen.findByLabelText("Link do convite");
    expect((campo as HTMLInputElement).value).toBe(`${window.location.origin}/ativar/tok123`);
    // a lista não é recarregada com o link na tela (um refetch não o tira dali)
    expect(aoEmitir).not.toHaveBeenCalled();
    expect(screen.getByText(/aparece só desta vez/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Já copiei o link" }));
    expect(aoEmitir).toHaveBeenCalledTimes(1);
  });

  it("com o link na tela, Esc não fecha (o link some para sempre); só 'Já copiei o link'", async () => {
    mocks.emitir.mockResolvedValue({ claim_url: "/ativar/t", expires_at: "2027-01-06T12:00:00Z" });
    render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
        aoAtualizarLista={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Emitir convite/ }));
    const campo = await screen.findByLabelText("Link do convite");
    fireEvent.keyDown(campo, { key: "Escape", code: "Escape" });
    expect(screen.getByLabelText("Link do convite")).toBeTruthy();
    // o X fica escondido por CSS; mesmo clicado, não fecha
    const x = screen.queryByRole("button", { name: "Fechar janela" });
    if (x) fireEvent.click(x);
    expect(screen.getByLabelText("Link do convite")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Já copiei o link" }));
    await waitFor(() => expect(screen.queryByLabelText("Link do convite")).toBeNull());
  });

  it("a lista recarrega com o link na tela (dono já abriu): o diálogo e o link continuam", async () => {
    mocks.emitir.mockResolvedValue({
      claim_url: "/ativar/tok",
      expires_at: "2027-01-06T12:00:00Z",
    });
    const { rerender } = render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
        aoAtualizarLista={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Emitir convite/ }));
    await screen.findByLabelText("Link do convite");
    rerender(
      <EmitirConvite cadastro={{ ...BASE, status: "LINK_OPENED" }} aoAtualizarLista={vi.fn()} />,
    );
    expect((screen.getByLabelText("Link do convite") as HTMLInputElement).value).toContain(
      "/ativar/tok",
    );
    rerender(
      <EmitirConvite cadastro={{ ...BASE, status: "CLAIMED" }} aoAtualizarLista={vi.fn()} />,
    );
    expect(screen.getByLabelText("Link do convite")).toBeTruthy();
  });

  it("erro fechado por Esc também recarrega a lista (o status velho não fica na tela)", async () => {
    mocks.emitir.mockRejectedValue(new Error("invite_state_changed"));
    const atualizar = vi.fn();
    render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
        aoAtualizarLista={atualizar}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Emitir convite/ }));
    const alerta = await screen.findByRole("alert");
    fireEvent.keyDown(alerta, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
  });

  it("copiar sem permissão da área de transferência: orienta a copiar à mão", async () => {
    mocks.emitir.mockResolvedValue({ claim_url: "/ativar/t", expires_at: "2027-01-06T12:00:00Z" });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("negado")) },
      configurable: true,
    });
    render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
        aoAtualizarLista={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Emitir convite/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Copiar/ }));
    expect(await screen.findByText(/copie com Ctrl\+C/)).toBeTruthy();
  });

  it("já convidado: pede confirmação antes de trocar o link (cancelar não emite)", async () => {
    mocks.emitir.mockResolvedValue({
      claim_url: "/ativar/novo",
      expires_at: "2027-01-06T12:00:00Z",
    });
    render(<EmitirConvite cadastro={{ ...BASE, status: "INVITED" }} aoAtualizarLista={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Gerar novo link/ }));
    expect(screen.getByText(/o anterior deixar de valer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mocks.emitir).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Gerar novo link/ }));
    const confirmar = screen.getAllByRole("button", { name: /Gerar novo link/ }).at(-1)!;
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    await screen.findByLabelText("Link do convite");
    expect(mocks.emitir).toHaveBeenCalledTimes(1);
  });

  it("link já aberto: reemissão forçada só com motivo, avisando que o link aberto deixa de valer", async () => {
    mocks.emitir.mockResolvedValue({
      claim_url: "/ativar/reemitido",
      expires_at: "2027-01-06T12:00:00Z",
      forcada: true,
    });
    render(
      <EmitirConvite cadastro={{ ...BASE, status: "LINK_OPENED" }} aoAtualizarLista={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Reemitir link/ }));
    expect(screen.getByText(/link aberto deixar de valer/)).toBeTruthy();
    const confirmar = screen.getByRole("button", { name: "Reemitir mesmo assim" });
    // sem motivo (ou curto), o botão fica desligado e nada é emitido
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    const motivo = screen.getByLabelText("Motivo da reemissão");
    fireEvent.change(motivo, { target: { value: "  oi " } });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirmar);
    expect(mocks.emitir).not.toHaveBeenCalled();
    // cancelar não emite
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mocks.emitir).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Reemitir link/ }));
    fireEvent.change(screen.getByLabelText("Motivo da reemissão"), {
      target: { value: "  O dono apagou a mensagem com o link  " },
    });
    const ok = screen.getByRole("button", { name: "Reemitir mesmo assim" });
    fireEvent.click(ok);
    fireEvent.click(ok);
    await screen.findByLabelText("Link do convite");
    expect(mocks.emitir).toHaveBeenCalledTimes(1);
    expect(mocks.emitir).toHaveBeenCalledWith({
      data: {
        id: "c1",
        status_esperado: "LINK_OPENED",
        versao_esperada: 2,
        forcar: true,
        motivo: "O dono apagou a mensagem com o link",
      },
    });
    expect(screen.getByText("Convite reemitido")).toBeTruthy();
  });

  it("link aberto num cadastro ainda INVITED (estado legado): o erro oferece a reemissão com motivo", async () => {
    // embrulhado pelo transporte: o texto e o botão usam o mesmo código
    mocks.emitir.mockRejectedValueOnce(new Error("Error: invite_already_opened"));
    render(<EmitirConvite cadastro={{ ...BASE, status: "INVITED" }} aoAtualizarLista={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Gerar novo link/ }));
    fireEvent.click(screen.getAllByRole("button", { name: /Gerar novo link/ }).at(-1)!);
    expect((await screen.findByRole("alert")).textContent).toMatch(/já abriu o link/);
    fireEvent.click(screen.getByRole("button", { name: "Reemitir com motivo" }));
    expect(screen.getByLabelText("Motivo da reemissão")).toBeTruthy();
  });

  it("emissão sem resposta em 20 s: erro, botão liberado; a resposta atrasada é descartada (pode ser de link já revogado)", async () => {
    vi.useFakeTimers();
    try {
      const d = adiada<{ claim_url: string; expires_at: string }>();
      mocks.emitir.mockReturnValue(d.promessa);
      render(
        <EmitirConvite
          cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
          aoAtualizarLista={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /Emitir convite/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(screen.getByRole("alert").textContent).toMatch(/não respondeu a tempo/);
      // o diálogo de erro fecha e o botão volta (a tela não fica presa)
      expect(screen.getByRole("button", { name: "Fechar" })).toBeTruthy();
      // outro operador pode ter reemitido no meio-tempo: o link atrasado não
      // aparece (auditoria 002080, rodada 2); o erro segue e o operador confere
      // a lista
      await act(async () => {
        d.resolver({ claim_url: "/ativar/atrasado", expires_at: "2027-01-06T12:00:00Z" });
        await Promise.resolve();
      });
      expect(screen.queryByLabelText("Link do convite")).toBeNull();
      expect(screen.getByRole("alert").textContent).toMatch(/confira a lista/);
      // fechar recarrega a lista e o botão volta liberado
      fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
      expect(
        (screen.getByRole("button", { name: /Emitir convite/ }) as HTMLButtonElement).disabled,
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reivindicação em andamento: sem botão, com o aviso", () => {
    render(
      <EmitirConvite cadastro={{ ...BASE, status: "CLAIM_STARTED" }} aoAtualizarLista={vi.fn()} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Reivindicação em andamento")).toBeTruthy();
  });

  it("cadastro que não está pronto: nada a oferecer", () => {
    const { container } = render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE", readiness: "INCOMPLETE" }}
        aoAtualizarLista={vi.fn()}
      />,
    );
    expect(container.textContent).toBe("");
  });

  it.each([
    ["Forbidden: super_admin only", /Só a equipe da plataforma/],
    ["mfa_required", /segundo fator/],
    ["invite_state_changed", /mudou desde que a lista foi carregada/],
    ["Error: mfa_required", /segundo fator/],
    ["invite_claim_in_progress", /começou a reivindicação/],
    ['[{"message":"motivo_obrigatorio"}]', /motivo da reemissão/],
    ["upstream forbidden by proxy", /Tente de novo para gerar um link válido/],
    ["invite_already_opened", /já abriu o link/],
    ["Error: invite_already_opened", /já abriu o link/],
    ["pre_registration_not_ready", /não está pronto para convite/],
    ['relation "x" does not exist', /Tente de novo para gerar um link válido/],
  ])("erro %s: texto claro, sem detalhe interno, e o botão volta", async (erro, texto) => {
    mocks.emitir.mockRejectedValue(new Error(erro));
    const aoEmitir = vi.fn();
    render(
      <EmitirConvite
        cadastro={{ ...BASE, status: "READY_FOR_INVITE" }}
        aoAtualizarLista={aoEmitir}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Emitir convite/ }));
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(texto);
    expect(alerta.textContent).not.toContain('relation "x"');
    expect(aoEmitir).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: /Emitir convite/ }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });
});

describe("acaoDeConvite", () => {
  it.each([
    [{ status: "READY_FOR_INVITE", readiness: "READY" }, "emitir"],
    [{ status: "INVITED", readiness: "READY" }, "reemitir"],
    [{ status: "LINK_OPENED", readiness: "READY" }, "forcar"],
    [{ status: "LINK_OPENED", readiness: "NEEDS_REVIEW" }, "aviso"],
    [{ status: "CLAIM_STARTED", readiness: "READY" }, "aviso"],
    [{ status: "CLAIMED", readiness: "READY" }, "indisponivel"],
    [{ status: "IMPORTED", readiness: "READY" }, "indisponivel"],
    [{ status: "READY_FOR_INVITE", readiness: "NEEDS_REVIEW" }, "indisponivel"],
  ])("%o -> %s", (cadastro, tipo) => {
    expect(acaoDeConvite(cadastro).tipo).toBe(tipo);
  });

  it("texto genérico para erro desconhecido ou vazio", () => {
    expect(textoDaEmissaoDeConvite(undefined)).toMatch(/Tente de novo/);
    expect(textoDaEmissaoDeConvite("")).toMatch(/Tente de novo/);
  });
});
