// @vitest-environment jsdom
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* A equipe vê na conversa a foto, o vídeo e o PDF, sem que nada seja buscado antes da hora. */
const buscar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/atendimento/midia-recebida.functions", () => ({ buscarMidiaRecebida: buscar }));

import { MidiaDaConversa } from "@/components/admin/atendimento/midia-da-conversa";
import { conteudoDaMensagem } from "@/components/admin/atendimento/texto-da-mensagem";

type Msg = Parameters<typeof MidiaDaConversa>[0]["mensagem"];
const foto: Msg = { id: "m1", media_type: "image", body: null, direction: "inbound" };
const video: Msg = { ...foto, id: "m2", media_type: "video" };
const pdf: Msg = { ...foto, id: "m3", media_type: "document", body: "comprovante.pdf" };
const montar = (...msgs: Msg[]) =>
  render(
    <>
      {msgs.map((m) => (
        <MidiaDaConversa key={m.id} shopId="l" conversationId="c" mensagem={m} />
      ))}
    </>,
  );
const aberta = (tipo: string, mimeType: string) => ({
  situacao: "aberta",
  tipo,
  base64: "AAAA",
  mimeType,
});

const avistar: Array<(visivel: boolean) => void> = [];
const soltar = vi.fn();
const baixados: string[] = [];
beforeEach(() => {
  avistar.length = 0;
  baixados.length = 0;
  soltar.mockClear();
  buscar.mockReset().mockResolvedValue(aberta("foto", "image/jpeg"));
  let n = 0;
  Object.assign(URL, { createObjectURL: () => `blob:${++n}`, revokeObjectURL: soltar });
  // um observador por vez em cada foto: o último ligado é o que vale
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(aviso: (e: Array<{ isIntersecting: boolean }>) => void) {
        avistar.push((isIntersecting) => aviso([{ isIntersecting }]));
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    baixados.push(this.download);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("foto e figurinha", () => {
  it("só busca quando aparece na tela; amplia pelo teclado, fecha com Esc e devolve o foco", async () => {
    const { unmount } = montar(foto);
    expect(buscar).not.toHaveBeenCalled();
    act(() => avistar.at(-1)!(true));
    const botao = await screen.findByRole("button", { name: "Ampliar: foto do cliente" });
    expect(buscar).toHaveBeenCalledExactlyOnceWith({
      data: { shopId: "l", conversationId: "c", messageId: "m1" },
    });
    const pessoa = userEvent.setup();
    botao.focus();
    await pessoa.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Foto do cliente" })).toBeTruthy();
    await pessoa.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(botao));
    unmount();
    expect(soltar).toHaveBeenCalledWith("blob:1");
  });

  it("vêm uma por vez, e a que saiu da tela antes da vez não é buscada", async () => {
    let entregar = (_: unknown) => {};
    buscar.mockReturnValueOnce(new Promise((r) => (entregar = r)));
    montar(foto, { ...foto, id: "outra" });
    const [primeira, segunda] = avistar.slice();
    act(() => primeira!(true));
    act(() => segunda!(true));
    await waitFor(() => expect(buscar).toHaveBeenCalledTimes(1));
    act(() => avistar.at(-1)!(false));
    await act(async () => entregar(aberta("foto", "image/jpeg")));
    await screen.findByRole("button", { name: /Ampliar/ });
    expect(buscar).toHaveBeenCalledTimes(1);
    act(() => avistar.at(-1)!(true));
    await waitFor(() => expect(buscar).toHaveBeenCalledTimes(2));
  });

  it("falhou: diz e deixa tentar de novo; imagem que o navegador não abre vira aviso", async () => {
    buscar.mockRejectedValueOnce(new Error("Muitos arquivos em sequência. Aguarde um instante."));
    const { container } = montar(foto);
    act(() => avistar.at(-1)!(true));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Aguarde um instante/);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByRole("button", { name: /Ampliar/ });
    fireEvent.error(container.querySelector("img")!);
    expect(screen.getByRole("alert").textContent).toBe(
      "Não conseguimos mostrar este arquivo. Peça para o cliente enviar de outro jeito.",
    );
  });
});

describe("vídeo e documento", () => {
  it("o vídeo só é buscado quando a pessoa pede, e toca na conversa", async () => {
    buscar.mockResolvedValue(aberta("video", "video/mp4"));
    montar(video);
    expect(avistar).toHaveLength(0);
    expect(buscar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ver vídeo" }));
    const filme = await screen.findByLabelText("Vídeo do cliente");
    expect(filme.hasAttribute("controls")).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(filme));
  });

  it("o PDF é baixado com o nome dele e nunca aparece dentro da página", async () => {
    buscar.mockResolvedValue(aberta("pdf", "application/pdf"));
    const { container } = montar(pdf);
    await userEvent.setup().click(screen.getByRole("button", { name: "Baixar PDF" }));
    await waitFor(() => expect(baixados).toEqual(["comprovante.pdf"]));
    const botao = screen.getByRole("button", { name: "Baixar PDF" });
    await waitFor(() => expect(document.activeElement).toBe(botao));
    expect(container.querySelector("iframe, embed, object, a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Baixar PDF" }));
    expect(baixados).toHaveLength(2);
    expect(buscar).toHaveBeenCalledTimes(1);
  });

  it("nome com pasta ou caractere que inverte o texto não engana quem baixa", async () => {
    buscar.mockResolvedValue(aberta("pdf", "application/pdf"));
    montar({ ...pdf, body: "../nota\u202Efdp.exe\nsegue" });
    fireEvent.click(screen.getByRole("button", { name: "Abrir arquivo" }));
    await waitFor(() => expect(baixados).toEqual(["..notafdp.exe.pdf"]));
  });

  it("PDF que veio dizendo ser foto não baixa sozinho", async () => {
    buscar.mockResolvedValue(aberta("pdf", "application/pdf"));
    montar(foto);
    act(() => avistar.at(-1)!(true));
    await screen.findByRole("button", { name: "Baixar PDF" });
    expect(baixados).toEqual([]);
  });

  it.each([
    ["nao_mostramos", /Peça para o cliente enviar de outro jeito/, 0],
    ["nao_entregue", /não está mais disponível/, 1],
  ])("%s: explica", async (situacao, texto, botoes) => {
    buscar.mockResolvedValue({ situacao });
    montar({ ...pdf, body: "contrato.docx" });
    fireEvent.click(screen.getByRole("button", { name: "Abrir arquivo" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(texto);
    expect(screen.queryAllByRole("button", { name: "Tentar de novo" })).toHaveLength(botoes);
  });

  it("no que o estabelecimento enviou, não manda pedir nada ao cliente", async () => {
    buscar.mockResolvedValue({ situacao: "nao_mostramos" });
    montar({ ...pdf, direction: "outbound" });
    fireEvent.click(screen.getByRole("button", { name: "Baixar PDF" }));
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/cliente/);
  });
});

describe("o texto do balão", () => {
  const VAZIA = "Mensagem que não conseguimos mostrar. Veja no WhatsApp.";
  it.each([
    [null, null, false, VAZIA],
    ["  ", null, false, VAZIA],
    [null, "location", false, VAZIA],
    [null, "audio", false, "[áudio]"],
    ["oi", null, false, "oi"],
    // digitado pelo cliente: é texto dele
    ["[visualização única]", null, false, "[visualização única]"],
    ["[imagem]", "image", true, null],
    ["[sticker]", "sticker", true, null],
    ["quero esse", "image", true, "quero esse"],
    ["nota.pdf", "document", true, "nota.pdf"],
    ["[visualização única]", "image", false, "Mensagem de visualização única. Veja no WhatsApp."],
  ])("%s (%s)", (body, media_type, arquivo, texto) => {
    expect(conteudoDaMensagem({ body, media_type })).toEqual({ arquivo, texto });
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;
it.each(PESSOAS)("foto, vídeo e aviso usam a palavra do ramo (%s)", async (ramo, pessoa) => {
  const comRamo = (mensagem: Msg) =>
    render(
      <RamosDaTelaProvider value={[ramo]}>
        <MidiaDaConversa shopId="l" conversationId="c" mensagem={mensagem} />
      </RamosDaTelaProvider>,
    );
  comRamo(foto);
  act(() => avistar.at(-1)!(true));
  expect(await screen.findByRole("button", { name: `Ampliar: foto do ${pessoa}` })).toBeTruthy();
  cleanup();
  buscar.mockResolvedValue(aberta("video", "video/mp4"));
  comRamo(video);
  fireEvent.click(screen.getByRole("button", { name: "Ver vídeo" }));
  expect(await screen.findByLabelText(`Vídeo do ${pessoa}`)).toBeTruthy();
  cleanup();
  buscar.mockResolvedValue({ situacao: "nao_mostramos" });
  comRamo(pdf);
  fireEvent.click(screen.getByRole("button", { name: "Baixar PDF" }));
  expect(
    await screen.findByText(new RegExp(`Peça para o ${pessoa} enviar de outro jeito`)),
  ).toBeTruthy();
});
