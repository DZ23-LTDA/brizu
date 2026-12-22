import { cva } from "class-variance-authority";

/**
 * Variantes de estilo do button.
 *
 * Fica em módulo próprio porque `react-refresh/only-export-components`
 * exige que um arquivo de componente exporte apenas componentes: exportar a
 * função de variantes junto quebrava o Fast Refresh do arquivo inteiro.
 */
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium cursor-pointer transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-md hover:bg-primary/90 hover:shadow-lg hover:-translate-y-0.5",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90 hover:shadow-md",
        // secundário neutro: no claro o --accent é laranja, e "Cancelar" sob o mouse
        // ganhava o mesmo peso do botão principal
        outline:
          "border border-input bg-background shadow-sm hover:bg-muted hover:text-foreground hover:shadow-md dark:border-white/20 dark:hover:bg-white/10 dark:hover:text-white",
        secondary:
          "bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80 hover:shadow-md dark:bg-surface dark:text-foreground dark:hover:bg-surface/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // em tela de toque, 44 px (alvo mínimo); com mouse, 40 px
        default: "h-10 px-4 py-2 any-pointer-coarse:h-11",
        sm: "h-8 rounded-md px-3 text-xs any-pointer-coarse:h-11",
        lg: "h-12 rounded-md px-8 text-base",
        icon: "h-10 w-10 any-pointer-coarse:h-11 any-pointer-coarse:w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);
