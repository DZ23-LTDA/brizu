import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BarraConversaNoCelular } from "@/components/admin/atendimento/barra-conversa-celular";
import { colunasNoCelular } from "@/components/admin/atendimento/colunas-no-celular";

afterEach(cleanup);

describe("F11: colunas do atendimento no celular", () => {
  it("sem conversa aberta, o celular mostra só a lista", () => {
    const c = colunasNoCelular(false, "conversa", true);
    expect(c.lista).toBe("");
    expect(c.conversa).toBe("hidden md:flex");
    expect(c.ficha).toBe("hidden md:block");
  });

  it("com conversa aberta, a lista some e a conversa aparece", () => {
    const c = colunasNoCelular(true, "conversa", true);
    expect(c.lista).toBe("hidden md:flex");
    expect(c.conversa).toBe("");
    expect(c.ficha).toBe("hidden md:block");
  });

  it("na ficha do cliente, só a ficha aparece no celular", () => {
    const c = colunasNoCelular(true, "ficha", true);
    expect(c.lista).toBe("hidden md:flex");
    expect(c.conversa).toBe("hidden md:flex");
    expect(c.ficha).toBe("");
  });

  it("painel na ficha mas sem loja resolvida: volta à conversa, nunca tela vazia", () => {
    const c = colunasNoCelular(true, "ficha", false);
    expect(c.conversa).toBe("");
    expect(c.ficha).toBe("hidden md:block");
  });

  it("em qualquer combinação, ao menos uma coluna aparece no celular", () => {
    for (const tem of [true, false]) {
      for (const painel of ["conversa", "ficha"] as const) {
        for (const pode of [true, false]) {
          const c = colunasNoCelular(tem, painel, pode);
          // a ficha só existe com conversa e loja: sem elas não conta como visível
          const visiveis = [c.lista === "", c.conversa === "", tem && pode && c.ficha === ""];
          expect(visiveis.filter(Boolean).length).toBeGreaterThanOrEqual(1);
        }
      }
    }
  });

  it("no computador as três colunas continuam visíveis (toda classe que esconde volta em md)", () => {
    for (const tem of [true, false]) {
      for (const painel of ["conversa", "ficha"] as const) {
        for (const pode of [true, false]) {
          for (const classe of Object.values(colunasNoCelular(tem, painel, pode))) {
            if (classe.includes("hidden")) expect(classe).toMatch(/\bmd:(flex|block)\b/);
          }
        }
      }
    }
  });
});

describe("F11: barra de navegação da conversa no celular", () => {
  it("'Voltar às conversas' chama a volta para a lista", () => {
    const onVoltar = vi.fn();
    render(
      <BarraConversaNoCelular
        nome="Ana"
        painel="conversa"
        podeVerFicha
        onVoltar={onVoltar}
        onTrocarPainel={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /voltar às conversas/i }));
    expect(onVoltar).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Ana")).toBeTruthy();
  });

  it("alterna entre a conversa e a ficha, com o rótulo da ação", () => {
    const onTrocar = vi.fn();
    const r = render(
      <BarraConversaNoCelular
        nome="Ana"
        painel="conversa"
        podeVerFicha
        onVoltar={() => {}}
        onTrocarPainel={onTrocar}
      />,
    );
    const ficha = screen.getByRole("button", { name: /ficha do cliente/i });
    fireEvent.click(ficha);
    expect(onTrocar).toHaveBeenLastCalledWith("ficha");

    r.rerender(
      <BarraConversaNoCelular
        nome="Ana"
        painel="ficha"
        podeVerFicha
        onVoltar={() => {}}
        onTrocarPainel={onTrocar}
      />,
    );
    expect(screen.queryByRole("button", { name: /ficha do cliente/i })).toBeNull();
    const conversa = screen.getByRole("button", { name: /ver conversa/i });
    fireEvent.click(conversa);
    expect(onTrocar).toHaveBeenLastCalledWith("conversa");
  });

  it("sem loja resolvida não oferece a ficha", () => {
    render(
      <BarraConversaNoCelular
        nome="Ana"
        painel="conversa"
        podeVerFicha={false}
        onVoltar={() => {}}
        onTrocarPainel={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: /ficha do cliente/i })).toBeNull();
  });
});
