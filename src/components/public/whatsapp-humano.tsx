import { LogoMarca } from "@/components/logo-marca";
import { cn } from "@/lib/utils";
import { linkWhatsappHumano } from "@/lib/atendimento/whatsapp-humano";

/**
 * Botão de falar com uma pessoa no WhatsApp (G6, item 5), dentro do conteúdo de
 * /planos e do cadastro da empresa, onde a dúvida trava a decisão. O botão
 * flutuante só aparece depois de alguns segundos e fica no canto; este fica onde
 * a pessoa está lendo.
 */
export function WhatsappHumano({
  pagina,
  className,
}: {
  /** onde a pessoa está: "planos", "cadastro da empresa" */
  pagina: string;
  className?: string;
}) {
  return (
    <a
      href={linkWhatsappHumano(pagina)}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="whatsapp-humano"
      className={cn(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-card-foreground transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <LogoMarca marca="whatsapp" className="h-5 w-5" />
      <span>
        Tirar dúvida com uma pessoa no WhatsApp
        <span className="sr-only"> (abre em outra janela)</span>
      </span>
    </a>
  );
}
