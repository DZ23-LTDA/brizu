import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * No celular (até 600 px) o aviso desce abaixo do cabeçalho fixo do painel
 * (56 px, pode quebrar linha). Sem isso o aviso CRÍTICO cobre o avatar e o menu.
 */
export const DESLOCAMENTO_CELULAR = { top: 72, right: 16, bottom: 16, left: 16 } as const;

const Toaster = ({ mobileOffset = DESLOCAMENTO_CELULAR, ...props }: ToasterProps) => {
  return (
    <Sonner
      className="toaster group"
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
