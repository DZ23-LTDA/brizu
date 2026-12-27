/** Atalhos para quem usa teclado: pular o menu e ir aos agendamentos do dia. */
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";
import { ID_DO_CONTEUDO, PularParaConteudo } from "@/components/pular-para-conteudo";
import { limparAbaDoSuporte, marcarAbaDoSuporte } from "@/lib/conta/aba-do-suporte";
import { Route } from "@/routes/_authenticated";

const m = vi.hoisted(() => ({ tela: null as React.ReactNode, carregando: false }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
  Outlet: () => m.tela,
  useNavigate: () => () => {},
}));
vi.mock("@/hooks/use-require-auth", () => ({
  useRequireAuth: () => ({ user: { id: "u1" }, loading: m.carregando }),
}));
vi.mock("@/hooks/use-aparelho-apresentado", () => ({ useAparelhoApresentado: () => true }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], active: null, loading: false, erro: false }),
}));
vi.mock("@/components/aviso-senha-redefinida", () => ({ AvisoSenhaRedefinida: () => null }));
vi.mock("@/components/conta/faixa-de-resgate", () => ({ FaixaDeResgate: () => null }));
vi.mock("@/components/conta/faixa-do-numero", () => ({ FaixaDoNumero: () => null }));
vi.mock("@/components/conta/faixa-do-aparelho", () => ({ FaixaDoAparelho: () => null }));
vi.mock("@/components/conta/faixa-da-saida", () => ({ FaixaDaSaida: () => null }));
vi.mock("@/components/conta/faixa-do-suporte", () => ({
  default: () => <button type="button">Sair do suporte</button>,
}));
vi.mock("@/components/conta/confirme-que-e-voce", () => ({ ConfirmeQueEVoce: () => null }));
vi.mock("@/components/conta/aceite-dos-termos", () => ({
  AceiteDosTermos: () => <a href="/termos">Ler os Termos de Uso</a>,
}));

afterEach(() => {
  cleanup();
  limparAbaDoSuporte();
  m.carregando = false;
});

describe("pular para o conteúdo", () => {
  it("leva o foco ao conteúdo sem mexer no endereço", () => {
    render(
      <>
        <PularParaConteudo />
        <button type="button">item do menu</button>
        <main id={ID_DO_CONTEUDO} tabIndex={-1}>
          conteúdo
        </main>
      </>,
    );
    const antes = window.location.href;
    fireEvent.click(screen.getByRole("link", { name: "Pular para o conteúdo" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(window.location.href).toBe(antes);
  });
});

describe("área logada, com um aviso da conta no alto", () => {
  const Area = Route.options.component as React.ComponentType;
  const pularDeCara = () => {
    const { container } = render(<Area />);
    const pular = screen.getByRole("link", { name: "Pular para o conteúdo" });
    expect(container.querySelector("a, button, input, [tabindex]")).toBe(pular);
    fireEvent.click(pular);
  };

  it("o primeiro item focável pula o aviso e o menu e leva ao conteúdo", () => {
    m.tela = (
      <>
        <a href="/x">Item do menu</a>
        <main id={ID_DO_CONTEUDO} tabIndex={-1} />
      </>
    );
    pularDeCara();
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("na tela sem menu, pula o aviso e leva ao começo da tela", () => {
    m.tela = <h1>Excluir minha conta</h1>;
    pularDeCara();
    expect(document.activeElement?.firstChild).toBe(screen.getByRole("heading"));
  });

  it.each([false, true])(
    "na aba do suporte, o link vem antes da faixa (carregando: %s)",
    async (c) => {
      marcarAbaDoSuporte();
      m.carregando = c;
      const { container } = render(<Area />);
      await screen.findByRole("button", { name: "Sair do suporte" });
      expect(container.querySelector("a, button, input, [tabindex]")).toBe(
        screen.getByRole("link", { name: "Pular para o conteúdo" }),
      );
    },
  );

  it("a raiz não repete a faixa na área logada e a mantém nas outras telas", () => {
    const raiz = readFileSync("src/routes/__root.tsx", "utf8");
    expect(raiz.match(/<FaixaDoSuporteSobDemanda \/>/g)).toHaveLength(1);
    expect(raiz).toContain("{!naAreaLogada && <FaixaDoSuporteSobDemanda />}");
  });
});

const ATALHO = "Ir para os agendamentos do dia";
const dia = (appointments: React.ComponentProps<typeof TimelineDay>["appointments"]) => (
  <TimelineDay
    fuso="America/Sao_Paulo"
    date="2026-12-16"
    professionals={[{ id: "p1", name: "Ana" }]}
    appointments={appointments}
    blocks={[]}
    onSlotClick={() => {}}
  />
);

describe("grade do dia", () => {
  it("o atalho vem antes dos horários e leva ao agendamento", () => {
    render(
      dia([
        {
          id: "a1",
          professional_id: "p1",
          starts_at: "2026-12-16T13:00:00Z",
          ends_at: "2026-12-16T13:30:00Z",
          status: "confirmed",
          price: 50,
          client: { name: "Cliente Um" },
          service: { name: "Corte" },
        } as never,
      ]),
    );
    const botoes = screen.getAllByRole("button");
    const atalho = screen.getByRole("button", { name: ATALHO });
    expect(botoes[0]).toBe(atalho);
    fireEvent.click(atalho);
    expect(document.activeElement?.textContent).toContain("Cliente Um");
  });

  const cartao = (id: string, hora: string, status: string, nome: string) =>
    ({
      id,
      professional_id: "p1",
      starts_at: `2026-12-16T${hora}:00Z`,
      ends_at: `2026-12-16T${hora.slice(0, 2)}:30:00Z`,
      status,
      price: 50,
      client: { name: nome },
    }) as never;

  it("pula o cancelado e, só com cancelados, não há atalho", () => {
    const cancelado = cartao("c1", "12:00", "canceled", "Cliente Cancelado");
    const { rerender } = render(
      dia([cancelado, cartao("c2", "14:00", "confirmed", "Cliente Firme")]),
    );
    fireEvent.click(screen.getByRole("button", { name: ATALHO }));
    expect(document.activeElement?.textContent).toContain("Cliente Firme");
    rerender(dia([cancelado]));
    expect(screen.queryByRole("button", { name: ATALHO })).toBeNull();
  });

  it("sem agendamento não há atalho", () => {
    render(dia([]));
    expect(screen.queryByRole("button", { name: ATALHO })).toBeNull();
  });

  it("agendamento que não aparece na grade não deixa um atalho sem destino", () => {
    render(
      dia([
        {
          id: "a2",
          professional_id: "outro",
          starts_at: "2026-12-16T13:00:00Z",
          ends_at: "2026-12-16T13:30:00Z",
          status: "confirmed",
          price: 50,
        } as never,
      ]),
    );
    expect(screen.queryByRole("button", { name: ATALHO })).toBeNull();
  });
});
