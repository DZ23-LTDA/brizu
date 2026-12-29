// @vitest-environment jsdom
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/* A equipe ouve o áudio na conversa e, sem transcrição, lê o porquê. */
const buscar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/atendimento/midia-recebida.functions", () => ({ buscarMidiaRecebida: buscar }));

import { AudioRecebido } from "@/components/admin/atendimento/audio-recebido";

const montar = (transcrito = false) =>
  render(<AudioRecebido shopId="l" conversationId="c" messageId="m" transcrito={transcrito} />);
const criar = vi.fn((_b: Blob) => "blob:audio-1");
const soltar = vi.fn();
beforeEach(() => {
  buscar.mockReset().mockResolvedValue({
    situacao: "aberta",
    tipo: "audio",
    base64: "T2dnUw==",
    mimeType: "audio/ogg",
  });
  criar.mockClear();
  soltar.mockClear();
  Object.assign(URL, { createObjectURL: criar, revokeObjectURL: soltar });
});
afterEach(cleanup);

it("ouvir busca só quando a pessoa pede, toca na página e solta o arquivo ao sair", async () => {
  const { unmount, rerender } = montar();
  expect(buscar).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
  const tocador = await screen.findByLabelText("Áudio do cliente");
  expect(tocador.getAttribute("src")).toBe("blob:audio-1");
  // teclado e leitor de tela: o foco segue para o tocador, que tem nome e controles
  await waitFor(() => expect(document.activeElement).toBe(tocador));
  expect(tocador.hasAttribute("controls")).toBe(true);
  // a conversa se atualiza sozinha: o foco não volta para cá depois
  tocador.blur();
  rerender(<AudioRecebido shopId="l" conversationId="c" messageId="m" transcrito />);
  expect(document.activeElement).not.toBe(tocador);
  expect(buscar).toHaveBeenCalledWith({
    data: { shopId: "l", conversationId: "c", messageId: "m" },
  });
  expect(criar.mock.calls[0]![0]).toMatchObject({ type: "audio/ogg", size: 4 });
  unmount();
  expect(soltar).toHaveBeenCalledWith("blob:audio-1");
});

it("conversa trocada durante a busca: o áudio que chega depois não fica na memória", async () => {
  let entregar = (_a: unknown) => {};
  buscar.mockReturnValue(new Promise((r) => (entregar = r)));
  const { unmount } = montar();
  fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
  unmount();
  await act(async () =>
    entregar({
      situacao: "aberta",
      tipo: "audio",
      base64: "T2dnUw==",
      mimeType: "audio/ogg",
    }),
  );
  expect(criar).not.toHaveBeenCalled();
});

it("falhou: a mensagem aparece e dá para tentar de novo", async () => {
  buscar.mockRejectedValueOnce(new Error("Não foi possível buscar este áudio."));
  montar();
  fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/buscar este áudio/);
  fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
  await screen.findByLabelText("Áudio do cliente");
});

it("o WhatsApp não entregou: diz que pode ter expirado e deixa tentar de novo", async () => {
  buscar.mockResolvedValueOnce({ situacao: "nao_entregue" });
  montar();
  fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/pode ter expirado/);
  expect(screen.getByRole("button", { name: "Ouvir áudio" })).toBeEnabled();
});

it("diz por que não há transcrição só quando não há", () => {
  montar();
  expect(
    screen.getByText(/Sem transcrição. Acontece com a Sofia desligada ou pausada/),
  ).toBeTruthy();
  cleanup();
  montar(true);
  expect(screen.queryByText(/Sem transcrição/)).toBeNull();
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;
it.each(PESSOAS)(
  "o tocador e o áudio não entregue usam a palavra do ramo (%s)",
  async (ramo, pessoa) => {
    const comRamo = () =>
      render(
        <RamosDaTelaProvider value={[ramo]}>
          <AudioRecebido shopId="l" conversationId="c" messageId="m" transcrito={false} />
        </RamosDaTelaProvider>,
      );
    comRamo();
    fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
    expect(await screen.findByLabelText(`Áudio do ${pessoa}`)).toBeTruthy();
    cleanup();
    buscar.mockResolvedValue({ situacao: "nao_entregue" });
    comRamo();
    fireEvent.click(screen.getByRole("button", { name: "Ouvir áudio" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      `peça ao ${pessoa} para mandar de novo`,
    );
  },
);
