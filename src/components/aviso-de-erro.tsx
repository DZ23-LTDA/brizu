import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Aviso de leitura que falhou, com "Tentar de novo" (PLANO-BRIZU 2.3a/2.3b).
 * Regra do painel: leitura que falha nunca aparece como lista vazia ou R$ 0,00;
 * a tela diz que não carregou e oferece repetir.
 */
export function AvisoDeErro({
  mensagem,
  onTentar,
  tentando = false,
  principal = false,
  className,
}: {
  mensagem: string;
  onTentar: () => void;
  tentando?: boolean;
  /** Quando dá para seguir sem a leitura, mas o certo é tentar antes. */
  principal?: boolean;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm",
        className,
      )}
    >
      <span>{mensagem}</span>
      <Button
        size="sm"
        variant={principal ? "default" : "outline"}
        onClick={onTentar}
        disabled={tentando}
      >
        Tentar de novo
      </Button>
    </div>
  );
}
