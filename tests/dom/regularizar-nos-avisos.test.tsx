import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast, Toaster } from "sonner";

import RegularizarNosAvisos from "@/components/admin/regularizar-nos-avisos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

// Plano vencido (20261124003389): a recusa diz o motivo e, para quem escolhe o plano, traz o botão que resolve.
const navegar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navegar }));

// O sonner tira o aviso da tela por temporizadores que o desmonte não cancela; um deles rodando depois de o arquivo
// terminar acusa "window is not defined". Relógio falso: eles rodam aqui, com a tela ainda montada, e nenhum sobra.
beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));

afterEach(() => {
  act(() => void toast.dismiss());
  // duas passadas: o React só processa a remoção no fim da primeira, e o sonner agenda aí mais um quadro
  act(() => vi.runAllTimers());
  act(() => vi.runAllTimers());
  cleanup();
  const sobraram = vi.getTimerCount();
  vi.useRealTimers();
  vi.clearAllMocks();
  expect(sobraram, "temporizador vivo depois do teste").toBe(0);
});

const recusa = mensagemDeErroParaTela({ code: "42501", message: "shop_is_read_only" });

describe("recusa por plano vencido", () => {
  it("diz o motivo e quem resolve, sem código técnico", () => {
    expect(recusa).toMatch(/plano precisa ser regularizado pela dona/);
    expect(recusa).not.toMatch(/read_only|42501/);
  });

  it("quem escolhe o plano ganha o botão, que leva aos planos", async () => {
    render(
      <>
        <Toaster />
        <RegularizarNosAvisos />
      </>,
    );
    act(() => void toast.error(recusa));
    (await screen.findByRole("button", { name: "Regularizar plano" })).click();
    expect(navegar).toHaveBeenCalledWith({ to: "/planos" });
    expect(screen.getAllByText(recusa)).toHaveLength(1);
  });

  it("no aplicativo não oferece planos: abre a tela da assinatura", async () => {
    document.documentElement.setAttribute("data-app-nativo", "ios");
    render(
      <>
        <Toaster />
        <RegularizarNosAvisos />
      </>,
    );
    act(() => void toast.error(recusa));
    (await screen.findByRole("button", { name: "Ver assinatura" })).click();
    document.documentElement.removeAttribute("data-app-nativo");
    expect(navegar).toHaveBeenCalledWith({ to: "/admin/assinaturas" });
  });

  it("outro erro não ganha botão", async () => {
    render(
      <>
        <Toaster />
        <RegularizarNosAvisos />
      </>,
    );
    act(() => void toast.error("Horário em conflito com outro agendamento."));
    await screen.findByText("Horário em conflito com outro agendamento.");
    expect(screen.queryByRole("button", { name: "Regularizar plano" })).toBeNull();
  });

  it("a equipe, sem o componente, lê só a frase", async () => {
    render(<Toaster />);
    act(() => void toast.error(recusa));
    await screen.findByText(recusa);
    expect(screen.queryByRole("button", { name: "Regularizar plano" })).toBeNull();
  });
});
