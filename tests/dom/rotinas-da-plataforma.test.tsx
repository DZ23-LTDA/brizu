/**
 * Aba Rotinas da plataforma (item 1.193): a situação vem escrita, quem nunca terminou não aparece "Em dia", e a
 * conferência automática velha é dita no alto (senão a tela fica toda verde com a vigia morta).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListaDeRotinas, type Rotina } from "@/components/platform/rotinas-da-plataforma";

const AGORA = new Date("2026-12-31T17:00:00Z");
const rotina = (extra: Partial<Rotina>): Rotina => ({
  nome: "brizu-blog",
  titulo: "Publicações do blog",
  perde: "Publicações programadas do blog não saem.",
  prazo_minutos: 1560,
  terminou_em: "2026-12-31T16:55:00Z",
  atrasada: false,
  falhas: 0,
  ...extra,
});
const vigia = (terminou_em: string | null) =>
  rotina({ nome: "brizu-vigia-das-rotinas", titulo: "Vigia das rotinas", terminou_em });

const mostrar = (rotinas: Rotina[] | undefined, extra: { erro?: boolean; lendo?: boolean } = {}) =>
  render(
    <ListaDeRotinas
      rotinas={rotinas}
      lendo={extra.lendo ?? false}
      erro={extra.erro ?? false}
      onTentar={vi.fn()}
      agora={AGORA}
    />,
  );

afterEach(cleanup);

describe("aba Rotinas", () => {
  it("cada linha traz o nome em português, o que para, a última vez, a situação escrita e o nome técnico", () => {
    mostrar([
      rotina({
        nome: "brizu-lembretes",
        titulo: "Lembretes e confirmações",
        perde: "Clientes deixam de receber lembretes.",
        atrasada: true,
        terminou_em: "2026-12-31T12:10:00Z",
      }),
      rotina({}),
      rotina({ nome: "brizu-sofia-conteudo", titulo: "Conteúdos da Sofia", terminou_em: null }),
      vigia("2026-12-31T16:58:00Z"),
    ]);
    const [atrasada, emDia, aguardando] = screen.getAllByRole("listitem");
    expect(atrasada).toHaveTextContent("Lembretes e confirmações");
    expect(atrasada).toHaveTextContent("Clientes deixam de receber lembretes.");
    expect(atrasada).toHaveTextContent("Atrasada");
    expect(atrasada).toHaveTextContent("Terminou bem pela última vez: 31/12/2026, 09:10");
    expect(atrasada).toHaveTextContent("brizu-lembretes");
    expect(emDia).toHaveTextContent("Em dia");
    expect(aguardando).toHaveTextContent("Aguardando a primeira vez");
    expect(aguardando).not.toHaveTextContent("Em dia");
    expect(screen.getByText("1 rotina atrasada de 4.")).toBeInTheDocument();
    expect(
      screen.getByText("Última conferência automática: 31/12/2026, 13:58"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [1, "Terminou com 1 falha"],
    [3, "Terminou com 3 falhas"],
  ])("%s falha(s) na última rodada aparecem escritas, sem o Em dia", (falhas, texto) => {
    mostrar([rotina({ falhas }), vigia("2026-12-31T16:58:00Z")]);
    const [linha] = screen.getAllByRole("listitem");
    expect(linha).toHaveTextContent(texto);
    expect(linha).not.toHaveTextContent("Em dia");
  });

  it("atrasada vale mais que a contagem de falhas da última rodada que terminou", () => {
    mostrar([rotina({ falhas: 2, atrasada: true }), vigia("2026-12-31T16:58:00Z")]);
    const [linha] = screen.getAllByRole("listitem");
    expect(linha).toHaveTextContent("Atrasada");
    expect(linha).not.toHaveTextContent("Terminou com");
  });

  it("nunca terminou e passou do prazo é Atrasada", () => {
    mostrar([rotina({ terminou_em: null, atrasada: true }), vigia("2026-12-31T16:58:00Z")]);
    const [linha] = screen.getAllByRole("listitem");
    expect(linha).toHaveTextContent("Atrasada");
    expect(linha).toHaveTextContent("Ainda não terminou nenhuma vez");
  });

  it.each([
    ["velha", "2026-12-31T16:30:00Z", "A conferência automática está parada"],
    ["que nunca rodou", null, "A conferência automática ainda não rodou"],
  ])("avisa no alto a conferência %s", (_caso, quando, texto) => {
    mostrar([rotina({}), vigia(quando)]);
    expect(screen.getByRole("alert")).toHaveTextContent(texto);
  });

  it("carregando, vazio e erro", () => {
    mostrar(undefined, { lendo: true });
    expect(screen.getByRole("status")).toHaveTextContent("Carregando as rotinas…");
    cleanup();
    mostrar([]);
    expect(screen.getByText("Nenhuma rotina cadastrada.")).toBeInTheDocument();
    cleanup();
    mostrar(undefined, { erro: true });
    expect(screen.getByText("Não foi possível ler as rotinas.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /tentar/i })).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });
});
