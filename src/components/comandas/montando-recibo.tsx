import { Loader2, WifiOff } from "lucide-react";

/** A espera pelo recibo. Sem conexão a leitura fica parada: diz isso em vez de girar para sempre. */
export function MontandoRecibo({ semConexao }: { semConexao: boolean }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      {semConexao ? (
        <>
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
          Você está sem conexão. O recibo abre quando a conexão voltar.
        </>
      ) : (
        <>
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Montando o recibo…
        </>
      )}
    </p>
  );
}
