import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * G4 parte 2: o convite "Ainda estamos chegando na sua cidade" aparece nas
 * cidades com menos de 3 lojas; contato só com consentimento marcado; a base
 * legal e a retenção ficam na tela.
 */
// o Checkbox do Radix mede o próprio tamanho; o jsdom não tem ResizeObserver
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const enviar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => enviar,
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: () => () => null };
    return b;
  },
}));
vi.mock("@/components/marketplace/marketplace-local-page", () => ({
  MarketplaceLocalPage: ({ depoisDaLista }: { depoisDaLista?: ReactNode }) => (
    <div data-testid="pagina">{depoisDaLista}</div>
  ),
}));

const { IndicarSalao } = await import("@/components/marketplace/indicar-salao");
const { PaginaDeLugar } = await import("@/components/marketplace/pagina-de-lugar");

function montar() {
  return render(
    <IndicarSalao cidadeNome="Registro" cidadeSlug="registro" uf="SP" semLojas={true} />,
  );
}

beforeEach(() => enviar.mockReset());

describe("formulário de indicação", () => {
  it("mostra a base legal, a retenção e não pede consentimento sem contato", () => {
    montar();
    expect(
      screen.getByRole("heading", { name: "Ainda estamos chegando em Registro" }),
    ).toBeTruthy();
    expect(screen.getByText(/LGPD, art\. 7º, I/)).toBeTruthy();
    expect(screen.getByText(/por até 12 meses/)).toBeTruthy();
    expect(screen.getByText(/por até\s+6 meses/)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("indicação anônima envia só o nome do salão e a cidade", async () => {
    enviar.mockResolvedValue({ ok: true });
    montar();
    fireEvent.change(screen.getByLabelText("Nome do estabelecimento"), {
      target: { value: "Salão da Rosa" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Indicar estabelecimento" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(enviar).toHaveBeenCalledWith({
      data: {
        nomeDoSalao: "Salão da Rosa",
        cidadeSlug: "registro",
        cidadeNome: "Registro",
        uf: "SP",
        contato: null,
        consentimento: false,
      },
    });
  });

  it("com contato, exige o consentimento antes de enviar", async () => {
    enviar.mockResolvedValue({ ok: true });
    montar();
    fireEvent.change(screen.getByLabelText("Nome do estabelecimento"), {
      target: { value: "Salão da Rosa" },
    });
    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), {
      target: { value: "ana@exemplo.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Indicar estabelecimento" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(enviar).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Indicar estabelecimento" }));
    await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
    expect(enviar.mock.calls[0]?.[0]).toMatchObject({
      data: { contato: "ana@exemplo.com", consentimento: true },
    });
  });

  it("mudar o contato desmarca o aceite: o aceite vale só para o contato digitado", () => {
    montar();
    const contato = screen.getByLabelText(/Seu e-mail ou WhatsApp/);
    fireEvent.change(contato, { target: { value: "ana@exemplo.com" } });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox").getAttribute("data-state")).toBe("checked");
    // trocar por outro contato (sem apagar antes)
    fireEvent.change(contato, { target: { value: "bia@exemplo.com" } });
    expect(screen.getByRole("checkbox").getAttribute("data-state")).toBe("unchecked");
    // apagar e digitar de novo
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(contato, { target: { value: "" } });
    fireEvent.change(contato, { target: { value: "ana@exemplo.com" } });
    expect(screen.getByRole("checkbox").getAttribute("data-state")).toBe("unchecked");
  });

  it("contato inválido e limite do servidor viram mensagem clara", async () => {
    enviar.mockResolvedValue({ ok: false, motivo: "limite" });
    montar();
    fireEvent.change(screen.getByLabelText("Nome do estabelecimento"), {
      target: { value: "Salão da Rosa" },
    });
    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), { target: { value: "xx" } });
    fireEvent.click(screen.getByRole("button", { name: "Indicar estabelecimento" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/e-mail ou um WhatsApp/);
    expect(enviar).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Indicar estabelecimento" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/muitas indicações/);
  });
});

describe("onde o convite aparece", () => {
  const loja = { id: "1", slug: "a", name: "A", city: "Registro", state: "SP" };
  const dados = (n: number) =>
    ({
      ok: true,
      shops: Array.from({ length: n }, (_, i) => ({ ...loja, id: String(i) })),
      cityName: "Registro",
      state: "SP",
    }) as never;
  const cidade = { tipo: "uf-cidade" as const, uf: "sp", cidade: "registro" };

  it("cidade com 0, 1 ou 2 lojas: aparece; com 3: não", () => {
    for (const n of [0, 1, 2]) {
      const { unmount } = render(<PaginaDeLugar lugar={cidade} dados={dados(n)} />);
      expect(screen.queryByText(/Ainda estamos chegando em Registro/)).toBeTruthy();
      unmount();
    }
    render(<PaginaDeLugar lugar={cidade} dados={dados(3)} />);
    expect(screen.queryByText(/Ainda estamos chegando/)).toBeNull();
  });

  it("página de UF e falha de leitura: sem convite", () => {
    const { unmount } = render(<PaginaDeLugar lugar={{ tipo: "uf", uf: "sp" }} dados={dados(0)} />);
    expect(screen.queryByText(/Ainda estamos chegando/)).toBeNull();
    unmount();
    render(
      <PaginaDeLugar
        lugar={cidade}
        dados={{ ok: false, error: "load_failed", shops: [] } as never}
      />,
    );
    expect(screen.queryByText(/Ainda estamos chegando/)).toBeNull();
  });
});
