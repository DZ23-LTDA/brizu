import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Regressão do MfaGate para o control plane.
 *
 * Dois cenários que o ADENDO-CLAUDE-101-109 pede explicitamente:
 *
 *   4. "Adicionar teste de regressão do MFA para super_admin com fator pendente
 *       e para retry 'already exists'."
 *
 * O bug que este teste tranca é o da linha 72 do `mfa-gate.tsx`:
 *
 *   const totp = (fatores?.totp ?? []).find((f) => f.status === "verified")
 *               ?? fatores?.totp?.[0];
 *
 * O fallback `?? fatores?.totp?.[0]` escolhe o primeiro fator mesmo quando ele
 * está `unverified`. Um fator pendente NÃO tem o `secret` relível por
 * `listFactors` — o próprio componente documenta isso:
 *
 *   "O retry de 'already exists' continua igual: o fator pendente não tem o
 *    `secret` relível por `listFactors`, então o caminho é remover o pendente
 *    e enrolar de novo."
 *
 * Então mandar esse fator para a fase `verificar` deixa o super admin preso:
 * a tela pede um código de um fator que nunca foi confirmado e cujo segredo
 * não pode ser recuperado.
 *
 * O comportamento correto é: sem fator VERIFIED, a fase é `convite` — e o
 * caminho de recuperação (`iniciarCadastro` -> "already exists" -> unenroll do
 * pendente -> enroll novo) assume a partir dali.
 */

const mocks = vi.hoisted(() => ({
  getAuthenticatorAssuranceLevel: vi.fn(),
  listFactors: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  challenge: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: mocks.getAuthenticatorAssuranceLevel,
        listFactors: mocks.listFactors,
        enroll: mocks.enroll,
        unenroll: mocks.unenroll,
        challenge: mocks.challenge,
        verify: mocks.verify,
      },
    },
  },
}));

const liberar = vi.hoisted(() =>
  vi.fn<(tipo: string, valor?: string) => Promise<{ situacao: string; segredo?: string }>>(
    async () => ({ situacao: "pode" }),
  ),
);
vi.mock("@/lib/conta/liberar-credencial", () => ({
  avisoDaLiberacao: (s: string) => (s === "aguarde" ? "aguarde" : "não conferiu"),
  liberarCredencial: liberar,
}));
vi.mock("@/components/auth/confirmar-segundo-fator", () => ({
  ConfirmarSegundoFator: ({ aberto, onPronto }: { aberto: boolean; onPronto: () => void }) =>
    aberto ? (
      <button type="button" onClick={onPronto}>
        Verificar código
      </button>
    ) : null,
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import { MfaGate } from "@/components/auth/mfa-gate";

describe("MfaGate — fator pendente de super_admin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.challenge.mockResolvedValue({ data: { id: "challenge-1" }, error: null });
    mocks.verify.mockResolvedValue({ data: {}, error: null });
  });

  it("não manda para 'verificar' quando o único fator está unverified", async () => {
    // aal1, o próximo nível é aal2 porque existe um fator — mas o fator é pendente.
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    mocks.listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-pendente", status: "unverified" }], all: [] },
    });

    render(
      <MfaGate>
        <div data-testid="conteudo-protegido">control plane</div>
      </MfaGate>,
    );

    /*
     * Espera o estado ASSENTAR e afirma o estado CORRETO.
     *
     * Não sirvo de `waitFor(() => expect(ausente).not.toBeInTheDocument())`:
     * em t=0 a tela ainda está em "carregando" e a asserção negativa passa
     * imediatamente — o teste passaria mesmo com o bug.
     *
     * Com um fator apenas `unverified`, o estado correto é "convite":
     * nada é gravado e a pessoa pode começar o cadastro de novo (o caminho
     * "already exists" remove o pendente).
     */
    expect(await screen.findByText(/Ligue o segundo fator/i)).toBeInTheDocument();
    expect(screen.queryByText("Código de verificação")).not.toBeInTheDocument();
    expect(screen.queryByTestId("conteudo-protegido")).not.toBeInTheDocument();
  });

  it("a dona sem fator nenhum não fica trancada: a tela diz como ativar, e o toque abre o cadastro", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    mocks.enroll.mockResolvedValue({
      data: { id: "fator-novo", totp: { qr_code: "data:image/svg+xml,<svg/>", secret: "SEGREDO" } },
      error: null,
    });
    render(
      <MfaGate>
        <div data-testid="conteudo-protegido">control plane</div>
      </MfaGate>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ativar o segundo fator" }));
    expect(await screen.findByRole("heading", { name: "Ative o segundo fator" })).toBeVisible();
    expect(screen.queryByTestId("conteudo-protegido")).not.toBeInTheDocument();
  });

  it("vai para 'verificar' quando existe um fator verified", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    mocks.listFactors.mockResolvedValue({
      data: {
        totp: [
          { id: "factor-pendente", status: "unverified" },
          { id: "factor-ok", status: "verified" },
        ],
        all: [],
      },
    });

    render(
      <MfaGate>
        <div data-testid="conteudo-protegido">control plane</div>
      </MfaGate>,
    );

    // Com um fator verified disponível, pedir o código é o comportamento certo.
    await waitFor(() => {
      expect(screen.getByText("Código de verificação")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("conteudo-protegido")).not.toBeInTheDocument();
  });

  it("libera quando a sessão já está em aal2", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
      error: null,
    });

    render(
      <MfaGate>
        <div data-testid="conteudo-protegido">control plane</div>
      </MfaGate>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("conteudo-protegido")).toBeInTheDocument();
    });
  });

  it("mostra erro quando getAuthenticatorAssuranceLevel falha", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: null,
      error: { message: "falha de rede" },
    });

    render(
      <MfaGate>
        <div data-testid="conteudo-protegido">control plane</div>
      </MfaGate>,
    );

    await waitFor(() => {
      expect(screen.getByText(/falha de rede/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId("conteudo-protegido")).not.toBeInTheDocument();
  });

  it("quem usa o código por e-mail confirma antes de cadastrar o aplicativo", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    mocks.enroll.mockResolvedValue({
      data: { id: "f9", totp: { qr_code: "data:,", secret: "S" } },
      error: null,
    });
    liberar.mockResolvedValueOnce({ situacao: "confirmar" });
    render(<MfaGate>dentro</MfaGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Ativar o segundo fator" }));
    const verificar = await screen.findByRole("button", { name: "Verificar código" });
    expect(mocks.enroll).not.toHaveBeenCalled();
    fireEvent.click(verificar);
    await waitFor(() => expect(mocks.enroll).toHaveBeenCalledTimes(1));
    // conta sem segundo fator não recebe segredo: o cadastro é o de sempre
    expect(mocks.enroll).toHaveBeenCalledWith({ factorType: "totp" });
  });

  it("logo depois de concluir o e-mail, diz para esperar e não chama o Auth", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    liberar.mockResolvedValueOnce({ situacao: "aguarde" });
    render(<MfaGate>dentro</MfaGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Ativar o segundo fator" }));
    expect(await screen.findByText("aguarde")).toBeVisible();
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it("o aplicativo pendente sai, e a segunda tentativa leva uma liberação nova", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    mocks.listFactors.mockResolvedValue({
      data: { totp: [], all: [{ id: "velho", status: "unverified" }] },
    });
    mocks.unenroll.mockResolvedValue({ data: {}, error: null });
    mocks.enroll.mockReset();
    mocks.enroll
      .mockResolvedValueOnce({ data: null, error: { message: "A factor already exists" } })
      .mockResolvedValueOnce({
        data: { id: "f9", totp: { qr_code: "data:,", secret: "S" } },
        error: null,
      });
    liberar
      .mockResolvedValueOnce({ situacao: "pode", segredo: "a".repeat(64) })
      .mockResolvedValueOnce({ situacao: "pode", segredo: "b".repeat(64) });
    render(<MfaGate>dentro</MfaGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Ativar o segundo fator" }));
    await screen.findByRole("heading", { name: "Ative o segundo fator" });
    expect(mocks.unenroll).toHaveBeenCalledWith({ factorId: "velho" });
    expect(mocks.enroll).toHaveBeenLastCalledWith({
      factorType: "totp",
      friendlyName: `Aplicativo #${"b".repeat(64)}`,
    });
  });

  it("o segredo da liberação vai no nome do aplicativo, e não aparece na tela", async () => {
    mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    mocks.enroll.mockResolvedValue({
      data: { id: "f9", totp: { qr_code: "data:,", secret: "S" } },
      error: null,
    });
    const segredo = "a".repeat(64);
    liberar.mockResolvedValueOnce({ situacao: "pode", segredo });
    const { container } = render(<MfaGate>dentro</MfaGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Ativar o segundo fator" }));
    await screen.findByRole("heading", { name: "Ative o segundo fator" });
    expect(liberar).toHaveBeenLastCalledWith("aplicativo");
    expect(mocks.enroll).toHaveBeenCalledWith({
      factorType: "totp",
      friendlyName: `Aplicativo #${segredo}`,
    });
    expect(container.innerHTML).not.toContain(segredo);
  });
});
