import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Botão "Emitir convite" do painel de ativações (pendência da auditoria da
// migração 20261124002050): trava contra duplo clique (a segunda chamada
// rotacionaria o convite e mataria o link da primeira), confirmação antes de
// trocar um link já emitido, link para copiar e os estados de erro.

const mocks = vi.hoisted(() => ({ emitir: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => mocks.emitir }));
vi.mock("@/lib/pre-registration.server", () => ({ issuePreRegistrationInvite: {} }));

import { EmitirConvite } from "@/components/platform/emitir-convite";
import { acaoDeConvite, textoDaEmissaoDeConvite } from "@/lib/emissao-de-convite";

const BASE = { id: "c1", name: "Barbearia do Zé", readiness: "READY" };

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
      data: { id: "c1", status_esperado: "READY_FOR_INVITE" },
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
    const x = screen.queryByRole("button", { name: "Close" });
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

  it("link já aberto pelo dono: sem botão, com o motivo", () => {
    render(
      <EmitirConvite cadastro={{ ...BASE, status: "LINK_OPENED" }} aoAtualizarLista={vi.fn()} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Link já aberto pelo dono")).toBeTruthy();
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
    ["pre_registration_lookup_failed", /consultar este cadastro agora/],
    ["upstream forbidden by proxy", /Tente de novo para gerar um link válido/],
    ["invite_already_opened", /já abriu o link/],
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
    [{ status: "LINK_OPENED", readiness: "READY" }, "link_aberto"],
    [{ status: "CLAIM_STARTED", readiness: "READY" }, "link_aberto"],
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
