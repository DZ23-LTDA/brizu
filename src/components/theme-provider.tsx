import * as React from "react";

import { ThemeProviderContext, type Theme } from "@/components/theme-context";
import { aplicarCorDaBarra } from "@/lib/comum/tema-cor";

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "vite-ui-theme",
}: {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
}) {
  const [theme, setTheme] = React.useState<Theme>(defaultTheme);
  // o tema que a tela já tem: o script anterior à primeira pintura pôs a classe no <html>. Começar em
  // "light" fazia o primeiro aviso sair claro numa tela escura, até o efeito ler a preferência.
  const [resolvedTheme, setResolvedTheme] = React.useState<"light" | "dark">(() => {
    if (typeof document !== "undefined") {
      return document.documentElement.classList.contains("dark") ? "dark" : "light";
    }
    return defaultTheme === "dark" ? "dark" : "light";
  });
  /*
   * Só aplica o tema depois de ler a preferência salva. Antes disso vale o que o
   * script anterior à primeira pintura (src/routes/__root.tsx) já pôs no <html>;
   * aplicar o `defaultTheme` nesse intervalo fazia a tela piscar no tema errado.
   */
  const [carregado, setCarregado] = React.useState(false);

  React.useEffect(() => {
    let salvo: string | null = null;
    try {
      salvo = localStorage.getItem(storageKey);
    } catch {
      salvo = null;
    }
    // Valor desconhecido (antigo ou corrompido) cai no padrão, como no script de pré-pintura.
    if (salvo === "dark" || salvo === "light" || salvo === "system") setTheme(salvo);
    setCarregado(true);
  }, [storageKey]);

  React.useEffect(() => {
    if (!carregado) return;
    const root = window.document.documentElement;
    /*
     * A classe (`light`/`dark`) alimenta o `dark:` do Tailwind; o atributo
     * `data-theme` alimenta as variáveis do tema em styles.css. Os dois levam
     * sempre o tema RESOLVIDO, nunca "system".
     */
    const aplicar = (resolvido: "light" | "dark") => {
      root.classList.remove("light", "dark");
      root.classList.add(resolvido);
      root.setAttribute("data-theme", resolvido);
      aplicarCorDaBarra(resolvido);
      setResolvedTheme(resolvido);
    };

    if (theme !== "system") {
      aplicar(theme);
      return;
    }

    const consulta = window.matchMedia("(prefers-color-scheme: dark)");
    const seguirSistema = () => aplicar(consulta.matches ? "dark" : "light");
    seguirSistema();
    if (typeof consulta.addEventListener === "function") {
      consulta.addEventListener("change", seguirSistema);
      return () => consulta.removeEventListener("change", seguirSistema);
    }
    consulta.addListener(seguirSistema);
    return () => consulta.removeListener(seguirSistema);
  }, [theme, carregado]);

  const value = {
    theme,
    resolvedTheme,
    setTheme: (theme: Theme) => {
      // Guardar a preferência é melhor esforço: sem armazenamento, o tema ainda muda.
      try {
        localStorage.setItem(storageKey, theme);
      } catch {
        // armazenamento indisponível (modo privado, cota cheia)
      }
      setTheme(theme);
    },
  };

  return <ThemeProviderContext.Provider value={value}>{children}</ThemeProviderContext.Provider>;
}
