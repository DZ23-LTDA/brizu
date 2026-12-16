import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * O aviso desce abaixo do cabeçalho fixo do painel em todas as larguras. No celular o
 * cabeçalho pode quebrar linha (56 px nominais, mais em 390 px), e no desktop ele tem
 * 56 px com busca e "Novo" à direita. Sem isso o aviso CRÍTICO cobre busca, botão e avatar.
 * O sonner usa o padrão de 32 px, que fica dentro do cabeçalho.
 */
export const DESLOCAMENTO_ABAIXO_DO_CABECALHO = {
  top: 72,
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
