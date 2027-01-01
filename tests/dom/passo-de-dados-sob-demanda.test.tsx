import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  carregarPassoDeDados,
  esquecerPassoDeDados,
} from "@/components/booking-wizard/carregar-passo-de-dados";
import { PassoDeDadosSobDemanda } from "@/components/booking-wizard/PassoDeDadosSobDemanda";

/**
 * A etapa de dados (com a validação) chega sob demanda. Enquanto não chegou NÃO
 * existe botão de envio: nunca se envia sem validar. Falha: tentar de novo.
 */
const Formulario = () => <button type="submit">Finalizar agendamento</button>;
const props = {
  shop: {} as never,
  service: {} as never,
  professional: {} as never,
  slot: {} as never,
  authedUser: null,
  onBooked: () => {},
  onHorarioOcupado: () => {},
};

describe("etapa de dados sob demanda", () => {
  beforeEach(() => esquecerPassoDeDados());
  afterEach(cleanup);

  it("sem o formulário carregado não há botão de envio; ao chegar, ele aparece", async () => {
    let chegou: (m: { StepClientInfo: typeof Formulario }) => void = () => {};
    const carregar = vi.fn(
      () => new Promise<{ StepClientInfo: typeof Formulario }>((ok) => (chegou = ok)),
    );
    render(<PassoDeDadosSobDemanda {...props} carregar={carregar as never} />);
    expect(screen.getByRole("status", { name: /carregando a etapa de dados/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /finalizar/i })).toBeNull();
    await act(async () => chegou({ StepClientInfo: Formulario }));
    expect(screen.getByRole("button", { name: /finalizar agendamento/i })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("falha ao carregar: avisa, sem botão de envio, e tenta de novo", async () => {
    const carregar = vi
      .fn()
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValueOnce({ StepClientInfo: Formulario });
    render(<PassoDeDadosSobDemanda {...props} carregar={carregar as never} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /finalizar/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /tentar novamente/i }));
    expect(await screen.findByRole("button", { name: /finalizar agendamento/i })).toBeTruthy();
    expect(carregar).toHaveBeenCalledTimes(2);
  });

  it("falhou de novo (arquivo antigo depois de um deploy): oferece recarregar a página", async () => {
    const carregar = vi.fn().mockRejectedValue(new Error("404"));
    const recarregar = vi.fn();
    render(
      <PassoDeDadosSobDemanda {...props} carregar={carregar as never} recarregar={recarregar} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /tentar novamente/i }));
    fireEvent.click(await screen.findByRole("button", { name: /recarregar a página/i }));
    expect(recarregar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /finalizar/i })).toBeNull();
  });

  it("o pré-carregamento e a abertura dividem o mesmo pedido", async () => {
    const carregar = vi.fn(async () => ({ StepClientInfo: Formulario }));
    void carregarPassoDeDados(carregar as never);
    render(<PassoDeDadosSobDemanda {...props} carregar={carregar as never} />);
    expect(await screen.findByRole("button", { name: /finalizar agendamento/i })).toBeTruthy();
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("pré-carregamento que falhou não fica preso: o pedido seguinte tenta de novo", async () => {
    const carregar = vi
      .fn()
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValueOnce({ StepClientInfo: Formulario });
    await expect(carregarPassoDeDados(carregar as never)).rejects.toThrow("rede");
    await expect(carregarPassoDeDados(carregar as never)).resolves.toBeTruthy();
  });
});
