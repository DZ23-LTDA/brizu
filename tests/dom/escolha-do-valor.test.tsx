import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EscolhaDoValor } from "@/components/agenda/escolha-do-valor";
import type { TrocaDeValor } from "@/lib/agenda/troca-de-valor";

const TROCA: TrocaDeValor = {
  valor_atual: 80,
  atual_a_confirmar: false,
  valor_novo: 120,
  tipo_novo: "fixo",
  muda_valor: true,
  minutos_atual: 60,
  minutos_novo: 90,
  muda_minutos: true,
  pago: 0,
};
const onCancelar = vi.fn();
const onConfirmar = vi.fn();

function montar(troca: Partial<TrocaDeValor> = {}) {
  render(
    <EscolhaDoValor
      troca={{ ...TROCA, ...troca }}
      motivo="Cris atende este serviço com outro valor ou outra duração."
      onCancelar={onCancelar}
      onConfirmar={onConfirmar}
    />,
  );
}
const usar = () => fireEvent.click(screen.getByRole("radio", { name: /^Usar/ }));
const confirmar = () => fireEvent.click(screen.getByRole("button", { name: "Confirmar troca" }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("escolha do valor ao trocar o profissional", () => {
  it("mostra os dois valores e a duração; manter é o padrão e vai com o que a pessoa viu", () => {
    montar();
    expect(screen.getByRole("radio", { name: /Manter R\$\s80,00/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Usar R\$\s120,00/ })).not.toBeChecked();
    expect(screen.getByText("O atendimento passa de 60 para 90 minutos.")).toBeInTheDocument();
    expect(screen.queryByText(/Combine o valor/)).toBeNull();
    confirmar();
    expect(onConfirmar).toHaveBeenCalledWith({ valor: "manter", visto: TROCA });
    expect(onCancelar).not.toHaveBeenCalled();
  });

  it("valor que sobe lembra de combinar; valor que desce, não", () => {
    montar();
    usar();
    expect(screen.getByText(/Combine o valor com o cliente/)).toBeInTheDocument();
    confirmar();
    expect(onConfirmar).toHaveBeenCalledWith({ valor: "usar", visto: TROCA });
    cleanup();
    montar({ valor_novo: 50 });
    usar();
    expect(screen.queryByText(/Combine o valor/)).toBeNull();
  });

  it("o que já foi pago é abatido; acima do novo valor, diz quanto há a devolver e que não é automático", () => {
    montar({ pago: 30 });
    usar();
    expect(screen.getByText(/já pagou R\$\s30,00, que será abatido/)).toBeInTheDocument();
    cleanup();
    montar({ valor_novo: 50, pago: 80 });
    expect(screen.queryByText(/a devolver/)).toBeNull();
    usar();
    expect(screen.getByText(/Há R\$\s30,00 a devolver.*não é automática/)).toBeInTheDocument();
  });

  it("a partir de e a combinar avisam que o valor final fica por confirmar", () => {
    montar({ valor_novo: 0, tipo_novo: "a_combinar", pago: 80 });
    usar();
    expect(screen.getByRole("radio", { name: /Usar a combinar/ })).toBeChecked();
    expect(screen.getByText("O valor final fica por confirmar")).toBeInTheDocument();
    expect(screen.queryByText(/a devolver/)).toBeNull();
  });

  it("só a duração muda: não oferece valor, e voltar não troca nada", () => {
    montar({ muda_valor: false });
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(onCancelar).toHaveBeenCalledOnce();
    expect(onConfirmar).not.toHaveBeenCalled();
  });
});
