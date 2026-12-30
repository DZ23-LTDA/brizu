import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinhaDoMes, NotasDoMes } from "@/lib/fiscal/notas-do-mes";

// R66, item 1.298: a tela Notas do mês.
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: { comanda: string };
    children: ReactNode;
  }) => <a href={search ? `${to}?comanda=${search.comanda}` : to}>{children}</a>,
}));
const f = vi.hoisted(() => ({
  verNotasDoMes: vi.fn(),
  resolverForaDoBrizu: vi.fn(),
  desfazerResolvidaFora: vi.fn(),
  gravarDiaDoContador: vi.fn(),
}));
vi.mock("@/lib/fiscal/notas-do-mes.functions", () => f);
vi.mock("@/lib/fiscal/baixar-nota", () => ({ baixarNota: vi.fn() }));
const avisos = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const { NotasDoMesDaLoja } = await import("@/components/fiscal/notas-do-mes");

const LINHA: LinhaDoMes = {
  comandaId: "aaaa1111-1111-4111-8111-111111111111",
  fechadaEm: "2026-11-10T15:00:00Z",
  valorCentavos: 8000,
  recusa: null,
  notaId: null,
  estado: null,
  motivo: null,
  numero: null,
  temXml: false,
  temPdf: false,
  cancelamento: null,
  dinheiroVoltou: false,
  dinheiro: null,
  canceladas: [],
  soTeste: false,
  fora: null,
};
const VAZIO = {
  atencao: 0,
  sem_nota: 0,
  a_caminho: 0,
  emitida: 0,
  fora: 0,
  cancelada: 0,
  sem_valor: 0,
};
const MES: NotasDoMes = {
  ok: true,
  mes: "2026-11-01",
  hoje: "2026-12-03",
  diaDoContador: null,
  situacao: "quero_emitir",
  usaEmissor: true,
  aberto: true,
  grupo: "sem_nota",
  contagens: { ...VAZIO, sem_nota: 1 },
  temMais: false,
  linhas: [LINHA],
};
const responde = (r: Partial<NotasDoMes>) => f.verNotasDoMes.mockResolvedValue({ ...MES, ...r });
const montar = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NotasDoMesDaLoja shopId="l1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  for (const x of [...Object.values(f), ...Object.values(avisos)]) x.mockReset();
});

describe("notas do mês", () => {
  it("abre no que o banco escolheu, com o próximo passo e o caminho para a comanda", async () => {
    responde({});
    montar();
    expect(await screen.findByRole("heading", { name: "novembro de 2026" })).toBeTruthy();
    expect(f.verNotasDoMes.mock.calls[0]![0].data).toMatchObject({ mes: null, grupo: null });
    expect(screen.getByRole("button", { name: "Sem nota (1)" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByText("Abra a comanda e peça a nota.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Abrir a comanda/ }).getAttribute("href")).toBe(
      `/admin/comandas?comanda=${LINHA.comandaId}`,
    );
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("motor desligado: explica sem alarme, não manda pedir nota, e a lista continua", async () => {
    responde({ aberto: false, linhas: [{ ...LINHA, recusa: "falta_configurar" }] });
    montar();
    expect((await screen.findByRole("note")).textContent).toMatch(/ainda não está aberto/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toMatch(/peça a nota|configuração do emissor|erro/i);
    expect(screen.getByText("Comanda aaaa1111")).toBeTruthy();
  });

  it("sem dia informado não há prazo, só o convite; com o dia, o prazo e as pendentes", async () => {
    responde({});
    const { unmount } = montar();
    expect(await screen.findByRole("button", { name: /Informar o dia combinado/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /Dia combinado/ })).toBeNull();
    unmount();
    responde({ diaDoContador: 5, contagens: { ...VAZIO, sem_nota: 1, atencao: 2 } });
    montar();
    const secao = await screen.findByRole("region", { name: /Dia combinado/ });
    expect(secao.textContent).toMatch(/Faltam 2 dias.*3 comandas pendentes/);
  });

  it("salva o dia de 1 a 28 e continua no mês aberto", async () => {
    responde({});
    f.gravarDiaDoContador.mockResolvedValue({ ok: true });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: /Informar o dia combinado/ }));
    const campo = screen.getByLabelText(/Até que dia do mês seguinte/);
    fireEvent.change(campo, { target: { value: "29" } });
    expect(screen.getByRole("button", { name: "Salvar dia" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(campo, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar dia" }));
    await waitFor(() =>
      expect(f.gravarDiaDoContador).toHaveBeenCalledWith({ data: { shopId: "l1", dia: 5 } }),
    );
    await waitFor(() => expect(f.verNotasDoMes.mock.lastCall![0].data.mes).toBe("2026-11-01"));
  });

  it("marca com o jeito e o número; sem escolher, explica; a recusa fica no diálogo", async () => {
    responde({});
    f.resolverForaDoBrizu.mockResolvedValueOnce({ ok: false, porque: "nota_no_emissor" });
    f.resolverForaDoBrizu.mockResolvedValueOnce({ ok: true });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: /Já resolvi fora do Brizu/ }));
    const d = within(await screen.findByRole("alertdialog"));
    const confirmar = () =>
      fireEvent.click(d.getByRole("button", { name: "Marcar como resolvida" }));
    confirmar();
    expect((await d.findByRole("alert")).textContent).toMatch(/Escolha como/);
    expect(f.resolverForaDoBrizu).not.toHaveBeenCalled();
    fireEvent.click(d.getByLabelText("A nota saiu direto no emissor"));
    fireEvent.change(d.getByLabelText(/Número da nota/), { target: { value: "77" } });
    confirmar();
    await waitFor(() => expect(d.getByRole("alert").textContent).toMatch(/já recebeu uma nota/));
    confirmar();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(f.resolverForaDoBrizu).toHaveBeenLastCalledWith({
      data: { shopId: "l1", comandaId: LINHA.comandaId, como: "direto_no_emissor", numero: "77" },
    });
    // o grupo em que a pessoa trabalha não muda sozinho
    await waitFor(() => expect(f.verNotasDoMes.mock.lastCall![0].data.grupo).toBe("sem_nota"));
  });

  it("a marcada mostra quem e quando, e desfaz a marca que está na tela", async () => {
    const fora = {
      id: "marca-1",
      como: "contador_dispensou" as const,
      numero: null,
      em: "2026-12-01T15:00:00Z",
      por: "Ana",
    };
    responde({ grupo: "fora", contagens: { ...VAZIO, fora: 1 }, linhas: [{ ...LINHA, fora }] });
    f.desfazerResolvidaFora.mockResolvedValue({ ok: true });
    montar();
    expect(await screen.findByText(/Marcado por Ana em 01\/12\/2026/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Já resolvi/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Desfazer/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer a marca" }));
    await waitFor(() =>
      expect(f.desfazerResolvidaFora).toHaveBeenCalledWith({
        data: { shopId: "l1", id: "marca-1" },
      }),
    );
  });

  it("emitida: número e arquivos, sem o botão de marcar", async () => {
    const l = { ...LINHA, estado: "emitida" as const, notaId: "n1", numero: "104", temPdf: true };
    responde({ grupo: "emitida", contagens: { ...VAZIO, emitida: 1 }, linhas: [l] });
    montar();
    expect(await screen.findByText(/nota nº 104/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Baixar nota \(PDF\)/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Já resolvi/ })).toBeNull();
  });

  it("trocar de grupo mantém os botões e não mostra a lista antiga no lugar da nova", async () => {
    responde({ contagens: { ...VAZIO, sem_nota: 1, emitida: 1 } });
    montar();
    const botao = await screen.findByRole("button", { name: "Emitidas (1)" });
    f.verNotasDoMes.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(botao);
    await waitFor(() => expect(screen.queryByText("Comanda aaaa1111")).toBeNull());
    expect(screen.getByRole("button", { name: "Emitidas (1)" })).toBe(botao);
    expect(botao.getAttribute("aria-pressed")).toBe("true");
  });

  it("ver mais pede a partir da última linha", async () => {
    responde({ temMais: true });
    montar();
    const mais = await screen.findByRole("button", { name: "Ver mais comandas" });
    responde({ linhas: [{ ...LINHA, comandaId: "bbbb2222-2222-4222-8222-222222222222" }] });
    fireEvent.click(mais);
    expect(await screen.findByText("Comanda bbbb2222")).toBeTruthy();
    expect(screen.getByText("Comanda aaaa1111")).toBeTruthy();
    expect(f.verNotasDoMes.mock.lastCall![0].data.antes).toEqual({
      fechadaEm: LINHA.fechadaEm,
      comandaId: LINHA.comandaId,
    });
    expect(screen.queryByRole("button", { name: "Ver mais comandas" })).toBeNull();
  });

  it("vai ao mês anterior; o mês que ainda não chegou não abre", async () => {
    responde({ mes: "2026-12-01" });
    montar();
    expect(
      (await screen.findByRole("button", { name: "Ver janeiro de 2027" })).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Ver novembro de 2026" }));
    await waitFor(() => expect(f.verNotasDoMes.mock.lastCall![0].data.mes).toBe("2026-11-01"));
  });

  it("mês sem comanda, só com produto, sem permissão e falha: cada um diz o que é", async () => {
    responde({ contagens: VAZIO, linhas: [] });
    let tela = montar();
    expect(await screen.findByText("Nenhuma comanda fechada neste mês.")).toBeTruthy();
    tela.unmount();
    responde({ contagens: { ...VAZIO, sem_valor: 2 }, linhas: [] });
    tela = montar();
    expect(await screen.findByText(/2 comandas ficaram fora da lista/)).toBeTruthy();
    tela.unmount();
    f.verNotasDoMes.mockResolvedValue({ ok: false, porque: "suporte" });
    tela = montar();
    expect((await screen.findByRole("alert")).textContent).toMatch(/suporte do Brizu não vê/);
    tela.unmount();
    f.verNotasDoMes.mockRejectedValue(new Error("x"));
    montar();
    expect(await screen.findByText(/Não foi possível carregar as notas do mês/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nenhuma comanda/);
  });
});
