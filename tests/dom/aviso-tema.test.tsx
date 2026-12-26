import { act, cleanup, render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ThemeProviderContext, useTheme, type Theme } from "@/components/theme-context";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";

// O sonner só pinta os avisos (sem tipo e com tipo) no escuro quando recebe o tema: sem isso
// usava sempre as cores do claro. O Toaster lê o tema do app e o passa adiante.

const temaDoSonner = () =>
  document.querySelector("[data-sonner-toaster]")?.getAttribute("data-sonner-theme");

function montar(theme: Exclude<Theme, "system"> | null) {
  const aviso = <Toaster richColors />;
  return render(
    theme === null ? (
      aviso
    ) : (
      <ThemeProviderContext.Provider
        value={{ theme, resolvedTheme: theme === "dark" ? "dark" : "light", setTheme: () => {} }}
      >
        {aviso}
      </ThemeProviderContext.Provider>
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  act(() => {
    for (const a of toast.getToasts()) toast.dismiss(a.id);
  });
  cleanup();
});

describe("Toaster e o tema do app", () => {
  it.each(["dark", "light"] as const)("tema %s do app chega ao sonner", async (tema) => {
    montar(tema);
    act(() => {
      toast.success("Salvo");
    });
    await waitFor(() => expect(temaDoSonner()).toBe(tema));
  });

  it("trocar o tema do app troca o do sonner sem remontar o aviso", async () => {
    const { rerender } = montar("light");
    act(() => {
      toast("Olá");
    });
    await waitFor(() => expect(temaDoSonner()).toBe("light"));
    rerender(
      <ThemeProviderContext.Provider
        value={{ theme: "dark", resolvedTheme: "dark", setTheme: () => {} }}
      >
        <Toaster richColors />
      </ThemeProviderContext.Provider>,
    );
    await waitFor(() => expect(temaDoSonner()).toBe("dark"));
  });

  it("fora do ThemeProvider não quebra e usa o padrão do sonner (claro)", async () => {
    montar(null);
    act(() => {
      toast("Olá");
    });
    await waitFor(() => expect(temaDoSonner()).toBe("light"));
  });
  it("com o ThemeProvider real e o tema do sistema, o sonner recebe o tema já resolvido e o acompanha", async () => {
    let escuro = true;
    const ouvintes: Array<() => void> = [];
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return escuro;
      },
      addEventListener: (_: string, f: () => void) => ouvintes.push(f),
      removeEventListener: () => {},
    }));
    render(
      <ThemeProvider defaultTheme="system">
        <Toaster richColors />
      </ThemeProvider>,
    );
    act(() => {
      toast("Olá");
    });
    await waitFor(() => expect(temaDoSonner()).toBe("dark"));
    // o sistema passou para o claro
    escuro = false;
    act(() => ouvintes.forEach((f) => f()));
    await waitFor(() => expect(temaDoSonner()).toBe("light"));
  });

  it("com tema fixo salvo, o sonner não depende de matchMedia", async () => {
    localStorage.setItem("vite-ui-theme", "dark");
    vi.stubGlobal("matchMedia", undefined);
    render(
      <ThemeProvider defaultTheme="system">
        <Toaster richColors />
      </ThemeProvider>,
    );
    act(() => {
      toast("Olá");
    });
    await waitFor(() => expect(temaDoSonner()).toBe("dark"));
  });
  it("sair do tema do sistema para um fixo não deixa o sonner seguir o sistema", async () => {
    let escuro = true;
    const ouvintes: Array<() => void> = [];
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return escuro;
      },
      addEventListener: (_: string, f: () => void) => ouvintes.push(f),
      removeEventListener: (_: string, f: () => void) => {
        const i = ouvintes.indexOf(f);
        if (i >= 0) ouvintes.splice(i, 1);
      },
    }));
    function Troca() {
      const { setTheme } = useTheme();
      return (
        <button type="button" onClick={() => setTheme("light")}>
          claro
        </button>
      );
    }
    const { getByRole } = render(
      <ThemeProvider defaultTheme="system">
        <Troca />
        <Toaster richColors />
      </ThemeProvider>,
    );
    act(() => {
      toast("Olá");
    });
    await waitFor(() => expect(temaDoSonner()).toBe("dark"));
    act(() => getByRole("button", { name: "claro" }).click());
    await waitFor(() => expect(temaDoSonner()).toBe("light"));
    // o sistema volta ao escuro: o tema fixo escolhido vale
    escuro = true;
    act(() => ouvintes.forEach((f) => f()));
    expect(temaDoSonner()).toBe("light");
  });
  it("o primeiro render do provider já usa o tema que está no <html> (sem começar claro)", () => {
    document.documentElement.classList.add("dark");
    try {
      const vistos: string[] = [];
      function Sonda() {
        vistos.push(useTheme().resolvedTheme);
        return null;
      }
      render(
        <ThemeProvider defaultTheme="light">
          <Sonda />
        </ThemeProvider>,
      );
      expect(vistos[0]).toBe("dark");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });
});
