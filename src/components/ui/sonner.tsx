import { useContext } from "react";
import { Toaster as Sonner } from "sonner";

import { ThemeProviderContext } from "@/components/theme-context";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * No painel, o aviso desce abaixo do cabeçalho fixo: o lugar vem da variável
 * --fim-do-cabecalho (useAlturaDoCabecalho). Com muitos avisos da conta numa tela baixa, para
 * no meio dela, para não sair da vista. Nas páginas públicas vale --altura-cabecalho; onde
 * nenhuma existe, o padrão do sonner (16 px + 16 px de respiro = 32 px do topo).
 */
const DESLOCAMENTO_ABAIXO_DO_CABECALHO = {
  top: "calc(min(var(--fim-do-cabecalho, var(--altura-cabecalho, 16px)), 50vh) + 16px)",
  right: 16,
  bottom: 16,
  left: 16,
} as const;

const Toaster = ({
  offset = DESLOCAMENTO_ABAIXO_DO_CABECALHO,
  mobileOffset = DESLOCAMENTO_ABAIXO_DO_CABECALHO,
  ...props
}: ToasterProps) => {
  // o tema que vale na tela vai ao sonner: sem ele, os avisos com tipo (sucesso, erro, aviso) e o
  // sem tipo usavam sempre as cores do claro, também no escuro. Vai o tema JÁ RESOLVIDO, nunca
  // "system": o sonner acompanharia o sistema por conta própria (matchMedia e um ouvinte que
  // sobrevive à troca para um tema fixo). Fora do ThemeProvider (testes, páginas isoladas) não
  // passa tema: vale o padrão do sonner (claro).
  const tema = useContext(ThemeProviderContext)?.resolvedTheme;
  return (
    <Sonner
      theme={tema}
      className="toaster group"
      offset={offset}
      mobileOffset={mobileOffset}
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
