import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ServicosDaLoja } from "@/components/shop/secoes-da-loja";
import { SERVICOS_PARA_BUSCA, type ServicoDaLoja } from "@/lib/loja/vitrine-loja";

const servicos: ServicoDaLoja[] = Array.from({ length: SERVICOS_PARA_BUSCA }, (_, i) => ({
  nome: `Serviço ${i + 1}`,
  categoria: null,
  centavos: 5000 + i,
  preco: null,
  minutos: 30,
}));

describe("ordenação dos serviços na página da loja", () => {
  it("o seletor tem 44 px com ponteiro grosso (medido no navegador: 40 antes)", () => {
    render(<ServicosDaLoja servicos={servicos} />);
    const seletor = screen.getByRole("combobox", { name: "Ordenar serviços" });
    expect(seletor.className).toContain("any-pointer-coarse:h-11");
  });

  it("com poucos serviços não aparece busca nem seletor", () => {
    render(<ServicosDaLoja servicos={servicos.slice(0, SERVICOS_PARA_BUSCA - 1)} />);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
