/**
 * Aviso de que o prazo de retenção não pôde ser lido (LGPD F4.2): a tela segue
 * com os pedidos e o texto sem número; este aviso diz isso e deixa tentar ler
 * o prazo de novo.
 */
import { Button } from "@/components/ui/button";

export function AvisoPrazoIndisponivel({
  onTentar,
  tentando,
}: {
  onTentar: () => void;
  tentando: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <p>Não conseguimos mostrar por quanto tempo os registros ficam guardados.</p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        disabled={tentando}
        aria-busy={tentando}
        onClick={onTentar}
      >
        Tentar mostrar o prazo de novo
      </Button>
    </div>
  );
}
