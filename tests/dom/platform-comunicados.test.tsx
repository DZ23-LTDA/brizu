/** /platform/comunicados (3469): prévia igual à do painel, confirmação com números, e o que a tela não deixa passar. */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  listar: vi.fn(),
  alcance: vi.fn(),
  guardar: vi.fn(),
  publicar: vi.fn(),
  mudarFim: vi.fn(),
  encerrar: vi.fn(),
  apagar: vi.fn(),
  quemLeu: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    m.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/plataforma/comunicados.functions", () => ({
  platformListarComunicados: m.listar,
  platformAlcanceDoComunicado: m.alcance,
  platformGuardarComunicado: m.guardar,
  platformPublicarComunicado: m.publicar,
  platformMudarFimDoComunicado: m.mudarFim,
  platformEncerrarComunicado: m.encerrar,
  platformApagarRascunhoDeComunicado: m.apagar,
  platformQuemLeuComunicado: m.quemLeu,
}));
await import("@/routes/_authenticated/platform.comunicados");

const linha = (extra: Record<string, unknown> = {}) => ({
  id: "c1",
  tipo: "parada",
  titulo: "Troca de servidor",
  texto: "Volta logo",
  aparece_em: "2026-12-28T12:00:00Z",
  comeca_em: "2026-12-29T01:00:00Z",
  termina_em: "2026-12-29T02:30:00Z",
  publico: "todos",
  alvo: null,
  mostrar_ao_cliente: false,
  por_email: true,
  situacao: "no_ar",
  encerrado_em: null,
  leram: 0,
  emails: { pendentes: 3, enviados: 7, desistidos: 0 },
  ...extra,
});
const abrir = async () => {
  const Tela = m.componente!;
  render(<Tela />);
  await waitFor(() => expect(m.listar).toHaveBeenCalled());
};
const escrever = (rotulo: string | RegExp, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
function preencher(tipo = "manutencao") {
  escrever("Tipo", tipo);
  escrever("Título", "Aviso novo");
  escrever("Texto", "O que muda");
  escrever(tipo === "novidade" ? "Aparece a partir de" : /começa$/, "2026-12-28T22:00");
  escrever(tipo === "novidade" ? "Sai do painel em" : /termina$/, "2026-12-28T23:30");
}
const clicar = (nome: string) => fireEvent.click(screen.getByRole("button", { name: nome }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-27T17:00:00Z") });
  for (const f of Object.values(m)) if (typeof f === "function" && "mockReset" in f) f.mockReset();
  m.listar.mockResolvedValue([]);
  m.guardar.mockResolvedValue({ id: "novo" });
  m.publicar.mockResolvedValue({ ok: true });
  m.alcance.mockResolvedValue({ estabelecimentos: 120, pessoas: 130, emails: 61 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("escrever e publicar", () => {
  it("mostra como fica, no computador e no celular, com a hora", async () => {
    await abrir();
    preencher();
    expect(screen.getAllByText("28/12/2026, das 22:00 às 23:30.")).toHaveLength(2);
    expect(screen.getAllByText("Manutenção: Aviso novo")).toHaveLength(2);
  });

  it("publicar pergunta antes, com quantos recebem e quanto demora", async () => {
    await abrir();
    preencher();
    clicar("Publicar");
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("120 estabelecimentos");
    expect(dialogo.textContent).toContain(
      "São 61 e-mails. Todos saem até 27/12/2026 às 14:04, no horário de Brasília",
    );
    expect(dialogo.textContent).not.toContain("Atenção");
    expect(m.publicar).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Publicar" }));
    await waitFor(() =>
      expect(m.publicar).toHaveBeenCalledWith({ data: { id: "novo", semOferta: false } }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect((screen.getByLabelText("Título") as HTMLInputElement).value).toBe("");
  });

  it("parada em cima da hora: avisa que parte dos e-mails chega depois, e deixa publicar", async () => {
    // 15 minutos antes do começo
    vi.setSystemTime(new Date("2026-12-29T00:45:00Z"));
    m.alcance.mockResolvedValue({ estabelecimentos: 10_000, pessoas: 10_000, emails: 10_000 });
    await abrir();
    preencher("parada");
    clicar("Publicar");
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain(
      "São 10.000 e-mails. Todos saem até 28/12/2026 às 22:36, no horário de Brasília",
    );
    expect(dialogo.textContent).toContain("Atenção: começa em 28/12/2026 às 22:00");
    expect(dialogo.textContent).toContain(
      "Parte das pessoas pode receber o e-mail depois do começo.",
    );
    fireEvent.click(within(dialogo).getByRole("button", { name: "Publicar" }));
    await waitFor(() => expect(m.publicar).toHaveBeenCalled());
  });

  it("parada agendada para antes entra na conta, com o alcance dela", async () => {
    m.listar.mockResolvedValue([
      linha({
        situacao: "agendado",
        aparece_em: "2026-12-27T17:01:00Z",
        publico: "ramo",
        alvo: "barbearia",
        emails: { pendentes: 0, enviados: 0, desistidos: 0 },
      }),
    ]);
    m.alcance.mockImplementation(async ({ data }: { data: { tipo: string } }) => ({
      estabelecimentos: 1,
      pessoas: 1,
      emails: data.tipo === "ramo" ? 2_000 : 61,
    }));
    await abrir();
    preencher();
    clicar("Publicar");
    const dialogo = await screen.findByRole("alertdialog");
    expect(m.alcance).toHaveBeenCalledWith({ data: { tipo: "ramo", alvo: "barbearia" } });
    expect(dialogo.textContent).toContain("Todos saem até 27/12/2026 às 14:14");
  });

  it("enquanto grava para publicar, o formulário não aceita mudança", async () => {
    let soltar = (_: { id: string }) => {};
    m.guardar.mockReturnValue(new Promise((r) => (soltar = r)));
    await abrir();
    preencher();
    clicar("Publicar");
    expect(screen.getByLabelText("Título").matches(":disabled")).toBe(true);
    soltar({ id: "novo" });
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByText("Cancelar"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByLabelText("Título").matches(":disabled")).toBe(false);
  });

  it("campo errado: diz qual, e nada é gravado", async () => {
    await abrir();
    clicar("Salvar rascunho");
    expect(screen.getByRole("alert").textContent).toContain("Confira os campos");
    expect(screen.getByLabelText("Título").getAttribute("aria-invalid")).toBe("true");
    expect(m.guardar).not.toHaveBeenCalled();
  });

  it("novidade só publica com a marca de que não é oferta", async () => {
    await abrir();
    preencher("novidade");
    expect(screen.queryByLabelText(/e-mail/)).toBeNull();
    clicar("Publicar");
    expect(screen.getByRole("alert").textContent).toContain("não oferece plano");
    expect(m.guardar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/não oferece plano/));
    clicar("Publicar");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Publicar" }),
    );
    await waitFor(() =>
      expect(m.publicar).toHaveBeenCalledWith({ data: { id: "novo", semOferta: true } }),
    );
  });
});

describe("lista", () => {
  it("no ar: muda o fim no horário de Brasília e encerra com pergunta; não oferece editar", async () => {
    m.listar.mockResolvedValue([linha()]);
    m.mudarFim.mockResolvedValue({ ok: true });
    await abrir();
    expect(await screen.findByText(/7 enviados, 3 na fila/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
    clicar("Mudar o fim");
    escrever(/Novo fim/, "2026-12-29T01:00");
    clicar("Salvar");
    await waitFor(() =>
      expect(m.mudarFim).toHaveBeenCalledWith({
        data: { id: "c1", terminaEm: "2026-12-29T04:00:00.000Z" },
      }),
    );
    clicar("Encerrar");
    const dialogo = await screen.findByRole("alertdialog");
    expect(m.encerrar).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Encerrar" }));
    await waitFor(() => expect(m.encerrar).toHaveBeenCalledWith({ data: { id: "c1" } }));
  });

  it("parada que passou da hora aceita novo fim; a encerrada à mão, não", async () => {
    m.listar.mockResolvedValue([
      linha({ situacao: "encerrado" }),
      linha({ id: "c2", situacao: "encerrado", encerrado_em: "2026-12-28T12:00:00Z" }),
    ]);
    await abrir();
    expect(await screen.findAllByRole("button", { name: "Mudar o fim" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Encerrar" })).toBeNull();
  });

  it("mudança no contrato mostra quem leu", async () => {
    m.listar.mockResolvedValue([linha({ tipo: "contrato", termina_em: null, leram: 1 })]);
    m.quemLeu.mockResolvedValue([
      { email: "socia@exemplo.com", estabelecimentos: ["Lua"], lido_em: "2026-12-28T15:00:00Z" },
    ]);
    await abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Ver quem leu" }));
    expect((await screen.findByText(/socia@exemplo.com/)).textContent).toContain(
      "(Lua), em 28/12/2026 às 12:00",
    );
  });

  it("rascunho volta ao formulário", async () => {
    m.listar.mockResolvedValue([linha({ situacao: "rascunho" })]);
    await abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    expect((screen.getByLabelText("Título") as HTMLInputElement).value).toBe("Troca de servidor");
    expect((screen.getByLabelText("A parada começa") as HTMLInputElement).value).toBe(
      "2026-12-28T22:00",
    );
  });

  it("abrir um rascunho não apaga sem perguntar o que estava sendo escrito", async () => {
    m.listar.mockResolvedValue([linha({ situacao: "rascunho" })]);
    await abrir();
    escrever("Título", "Ainda não salvei");
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    const titulo = () => (screen.getByLabelText("Título") as HTMLInputElement).value;
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Cancelar"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(titulo()).toBe("Ainda não salvei");
    clicar("Editar");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Descartar"));
    await waitFor(() => expect(titulo()).toBe("Troca de servidor"));
  });

  it("erro de leitura não parece lista vazia", async () => {
    m.listar.mockRejectedValue(new Error("fora"));
    await abrir();
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(screen.queryByText("Nenhum comunicado ainda.")).toBeNull();
  });
});
