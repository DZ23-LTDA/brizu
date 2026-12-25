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
    expect(await screen.findByText(/Proteja o painel com o segundo fator/i)).toBeInTheDocument();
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
});
