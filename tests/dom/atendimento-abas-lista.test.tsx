// @vitest-environment jsdom
// WCAG 4.1.2: a aba de filtro escolhida aponta para um painel que existe (a
// lista de conversas). Sem o painel, o leitor de tela segue um aria-controls
// quebrado (axe aria-valid-attr-value, crítico).
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ConversationList } from "@/components/admin/atendimento/ConversationList";
import type { Conv } from "@/components/admin/atendimento/types";

afterEach(cleanup);

describe("abas de filtro do Atendimento", () => {
  it.each(["all", "mine", "unassigned"] as const)("filtro %s: o painel da aba existe", (kind) => {
    render(
      <ConversationList
        conversations={[]}
        selectedId={null}
        onSelect={() => {}}
        search=""
        onSearchChange={() => {}}
        filter={{ kind }}
        onFilterChange={() => {}}
        counts={{ all: 0, mine: 0, unassigned: 0 }}
        temMais={false}
        carregando={false}
        erro={false}
        tentando={false}
        onTentar={() => {}}
        carregandoMais={false}
        onCarregarMais={() => {}}
        fuso="America/Sao_Paulo"
      />,
    );
    const aba = screen.getByRole("tab", { selected: true });
    const painel = screen.getByRole("tabpanel");
    expect(aba.getAttribute("aria-controls")).toBe(painel.id);
    expect(painel.textContent).toContain("Nenhuma conversa encontrada");
    // o texto de exemplo some ao digitar: o campo tem nome próprio
    expect(screen.getByRole("textbox", { name: "Buscar contato" })).toBeTruthy();
  });

  it("a hora da última mensagem é a do relógio da loja", () => {
    const conversa = {
      id: "c-1",
      contact_name: "Ana",
      phone: "11900000000",
      last_message_at: "2026-12-01T13:05:00Z",
    } as Conv;
    render(
      <ConversationList
        conversations={[conversa]}
        selectedId={null}
        onSelect={() => {}}
        search=""
        onSearchChange={() => {}}
        filter={{ kind: "all" }}
        onFilterChange={() => {}}
        counts={{ all: 1, mine: 0, unassigned: 1 }}
        temMais={false}
        carregando={false}
        erro={false}
        tentando={false}
        onTentar={() => {}}
        carregandoMais={false}
        onCarregarMais={() => {}}
        fuso="America/Manaus"
      />,
    );
    expect(screen.getByText("09:05")).toBeTruthy();
  });
});
