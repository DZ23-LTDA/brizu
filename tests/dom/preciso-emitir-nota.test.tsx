import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// R66, fatia 5: "Preciso emitir nota?" e o profissional parceiro.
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
    search: { comanda: string };
    children: ReactNode;
  }) => <a href={`${to}?comanda=${search.comanda}`}>{children}</a>,
}));
const f = vi.hoisted(() => ({ verRespostaSobreNota: vi.fn(), responderSobreNota: vi.fn() }));
vi.mock("@/lib/fiscal/emissor.functions", () => f);
const avisos = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const { PrecisoEmitirNota } = await import("@/components/admin/preciso-emitir-nota");

const VAZIA = {
  ok: true,
  situacao: null,
  parceiro: null,
  faltaParceiro: false,
  temEmitida: false,
  comOEmissor: 0,
  sairamDepois: [],
};
function montar(r: Record<string, unknown>) {
  f.verRespostaSobreNota.mockResolvedValue({ ...VAZIA, ...r });
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PrecisoEmitirNota shopId="l1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  for (const x of [...Object.values(f), ...Object.values(avisos)]) x.mockReset();
  f.responderSobreNota.mockResolvedValue({ ok: true });
});

describe("preciso emitir nota?", () => {
  it("nenhuma resposta vem marcada, e a tela não afirma obrigação nem dispensa", async () => {
    const { container } = montar({});
    expect(await screen.findByText(/Confirme com o contador ou com o Sebrae/)).toBeTruthy();
    expect(screen.getAllByRole<HTMLInputElement>("radio").some((r) => r.checked)).toBe(false);
    expect(container.textContent).not.toMatch(/obrigad|dispensad|isent|resolução/i);
  });

  it("cada resposta grava só o que foi marcado", async () => {
    montar({});
    fireEvent.click(await screen.findByLabelText("Ainda não sei"));
    await waitFor(() => expect(avisos.success).toHaveBeenCalled());
    expect(f.responderSobreNota).toHaveBeenCalledWith({
      data: { shopId: "l1", situacao: "nao_sei", parceiro: null },
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Não").disabled).toBe(false),
    );
    fireEvent.click(screen.getByLabelText("Não"));
    await waitFor(() =>
      expect(f.responderSobreNota).toHaveBeenLastCalledWith({
        data: { shopId: "l1", situacao: null, parceiro: false },
      }),
    );
  });

  it("ainda não sei: perguntas prontas, e o recibo segue", async () => {
    montar({ situacao: "nao_sei" });
    expect(await screen.findByText(/Pergunte ao contador ou ao Sebrae/)).toBeTruthy();
    expect(screen.getByText(/recibo da comanda continua funcionando/)).toBeTruthy();
  });

  it("com parceiro: diz que está travada, por quê, o que falta e o que fazer", async () => {
    montar({ parceiro: true, temEmitida: true });
    const aviso = await screen.findByRole("status");
    expect(aviso.textContent).toMatch(/está travada/);
    expect(aviso.textContent).toMatch(/sem separar a parte do profissional parceiro/);
    expect(aviso.textContent).toMatch(/O que falta: o Brizu ainda não faz essa separação/);
    expect(aviso.textContent).toMatch(/emita direto no emissor/);
    expect(aviso.textContent).toMatch(/já tinham saído não mudam/);
  });

  it("nota com o emissor na hora da resposta: avisa que pode sair e, quando sai, leva à comanda", async () => {
    const { unmount } = montar({ parceiro: true, comOEmissor: 1 });
    expect(
      await screen.findByText(/Uma nota já estava a caminho do emissor e ainda pode sair/),
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    unmount();
    montar({
      parceiro: true,
      sairamDepois: [{ comandaId: "c9", emitidaEm: "2026-12-27T21:00:00Z" }],
    });
    const link = await screen.findByRole("link", {
      name: /Abrir a comanda da nota de 27\/12\/2026/,
    });
    expect(link.getAttribute("href")).toBe("/admin/comandas?comanda=c9");
    expect(screen.getByText(/a dona ou a sócia cancela na comanda/)).toBeTruthy();
    expect(screen.queryByText(/ainda pode sair/)).toBeNull();
  });

  it("respondeu que não tem parceiro: nada travado", async () => {
    montar({ parceiro: false, temEmitida: true });
    await screen.findByLabelText("Não");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("equipe com mais de um e sem resposta: a trava sai com a resposta", async () => {
    montar({ faltaParceiro: true });
    const aviso = await screen.findByRole("status");
    expect(aviso.textContent).toMatch(/O que falta: responder à pergunta acima/);
    expect(aviso.textContent).not.toMatch(/separação/);
  });

  it("a recusa do servidor vira frase", async () => {
    montar({});
    f.responderSobreNota.mockResolvedValue({ ok: false, porque: "suporte" });
    fireEvent.click(await screen.findByLabelText("Já emito"));
    await waitFor(() => expect(avisos.error).toHaveBeenCalled());
    expect(avisos.success).not.toHaveBeenCalled();
  });
});
