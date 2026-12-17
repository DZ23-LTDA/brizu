import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PWA com experiência de app: versão nova não recarrega a página no meio do
 * que a pessoa faz. Aparece um aviso; "Atualizar" recarrega; a próxima
 * navegação vira carregamento completo.
 */
const mocks = vi.hoisted(() => ({
  ouvinte: null as
    | null
    | ((e: { toLocation: { href: string; pathname: string }; pathChanged: boolean }) => void),
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    subscribe: (
      _evento: string,
      fn: (e: { toLocation: { href: string; pathname: string }; pathChanged: boolean }) => void,
    ) => {
      mocks.ouvinte = fn;
      return () => {
        mocks.ouvinte = null;
      };
    },
  }),
}));

const { AvisoNovaVersao } = await import("@/components/pwa/AvisoNovaVersao");
const { EVENTO_NOVA_VERSAO } = await import("@/lib/infra/pwa-register");

describe("aviso de nova versão do app", () => {
  const reload = vi.fn();
  const assign = vi.fn();
  beforeEach(() => {
    mocks.ouvinte = null;
    vi.stubGlobal("location", { ...window.location, reload, assign });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    reload.mockReset();
    assign.mockReset();
  });

  it("não aparece sem versão nova", () => {
    render(<AvisoNovaVersao />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(mocks.ouvinte).toBeNull();
  });

  it("versão nova: mostra o aviso, não recarrega sozinho, e 'Atualizar' recarrega", () => {
    render(<AvisoNovaVersao />);
    act(() => {
      window.dispatchEvent(new Event(EVENTO_NOVA_VERSAO));
    });
    expect(screen.getByRole("status").textContent).toMatch(/Nova versão do Brizu/);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("depois da versão nova, a próxima navegação vira carregamento completo", () => {
    render(<AvisoNovaVersao />);
    act(() => {
      window.dispatchEvent(new Event(EVENTO_NOVA_VERSAO));
    });
    expect(mocks.ouvinte).not.toBeNull();
    // filtro/busca na MESMA página: segue normal, sem recarregar
    mocks.ouvinte!({
      pathChanged: false,
      toLocation: {
        href: `${window.location.pathname}?page=2`,
        pathname: window.location.pathname,
      },
    });
    expect(assign).not.toHaveBeenCalled();
    // troca de página: carregamento completo, uma vez só
    mocks.ouvinte!({
      pathChanged: true,
      toLocation: { href: "/admin/agenda", pathname: "/admin/agenda" },
    });
    mocks.ouvinte!({
      pathChanged: true,
      toLocation: { href: "/admin/hoje", pathname: "/admin/hoje" },
    });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/admin/agenda");
  });
});
