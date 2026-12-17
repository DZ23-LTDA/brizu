import { useEffect, useState, type ComponentType } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { logger } from "@/lib/infra/logger";
import {
  carregarPassoDeDados,
  type ModuloDoPasso,
  type PropsDoPasso,
} from "./carregar-passo-de-dados";

/**
 * Mostra o formulário SÓ depois de carregado: sem ele (e a validação que vem
 * junto) não existe botão de envio, então nunca se envia sem validar. Enquanto
 * carrega, aparece o carregando; se falhar, "Tentar novamente".
 */
export function PassoDeDadosSobDemanda({
  carregar,
  recarregar = () => window.location.reload(),
  ...props
}: PropsDoPasso & { carregar?: () => Promise<ModuloDoPasso>; recarregar?: () => void }) {
  const [Passo, setPasso] = useState<ComponentType<PropsDoPasso> | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    let vivo = true;
    setFalhou(false);
    carregarPassoDeDados(carregar)
      .then((m) => {
        if (vivo) setPasso(() => m.StepClientInfo);
      })
      .catch((e: unknown) => {
        logger.error("[agendar] etapa de dados não carregou", e);
        if (vivo) setFalhou(true);
      });
    return () => {
      vivo = false;
    };
  }, [carregar, tentativa]);

  if (Passo) return <Passo {...props} />;
  if (falhou) {
    return (
      <div role="alert" className="space-y-3">
        <p className="text-sm font-medium">Não foi possível abrir a etapa de dados.</p>
        <p className="text-xs text-muted-foreground">
          Verifique sua conexão e tente novamente. Nada foi enviado.
        </p>
        {/* depois de um deploy o arquivo antigo pode não existir mais: na segunda falha,
            recarregar (o rascunho do agendamento é mantido) */}
        {tentativa === 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setTentativa(1)}>
            Tentar novamente
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={recarregar}>
            Recarregar a página
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="flex justify-center p-8" role="status" aria-label="Carregando a etapa de dados">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}
