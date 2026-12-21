import * as React from "react";

export type Theme = "dark" | "light" | "system";

export type ThemeContextValue = {
  theme: Theme;
  /** O tema que está valendo na tela: "system" já resolvido para claro ou escuro. */
  resolvedTheme: "light" | "dark";
  setTheme: (theme: Theme) => void;
};

/**
 * Contexto e hook de tema em módulo próprio.
 *
 * `react-refresh/only-export-components` exige que um arquivo de componente
 * exporte apenas componentes. Com o `useTheme` morando junto do `ThemeProvider`,
 * qualquer edição no provider derrubava o Fast Refresh de toda a árvore de tema.
 */
export const ThemeProviderContext = React.createContext<ThemeContextValue | undefined>(undefined);

export const useTheme = (): ThemeContextValue => {
  const context = React.useContext(ThemeProviderContext);
  if (context === undefined) throw new Error("useTheme must be used within a ThemeProvider");
  return context;
};
