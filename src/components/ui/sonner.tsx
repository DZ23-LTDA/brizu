import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * No painel, o aviso desce abaixo do cabeçalho fixo: a altura vem da variável
 * --altura-cabecalho (medida pelo useAlturaDoCabecalho, que acompanha a quebra em duas
 * linhas no celular). Fora do painel a variável não existe, e o aviso fica no padrão do
 * sonner (16 px + 16 px de respiro = 32 px do topo).
 */
export const DESLOCAMENTO_ABAIXO_DO_CABECALHO = {
  top: "calc(var(--altura-cabecalho, 16px) + 16px)",
  right: 16,
  bottom: 16,
  left: 16,
} as const;

const Toaster = ({
  offset = DESLOCAMENTO_ABAIXO_DO_CABECALHO,
  mobileOffset = DESLOCAMENTO_ABAIXO_DO_CABECALHO,
  ...props
}: ToasterProps) => {
  return (
    <Sonner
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
