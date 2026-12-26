import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** O que o cliente escreveu ao agendar, no horário (003405). Nada escrito: nada aparece. */
export function ObservacaoDoCliente({ texto, falhou }: { texto?: string; falhou?: boolean }) {
  const doRamo = useTextoDoRamo();
  if (falhou)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {doRamo("Não foi possível carregar a observação do cliente.")}
      </p>
    );
  if (!texto) return null;
  return (
    <p className="min-w-0 whitespace-pre-wrap break-words text-sm">
      <span className="font-medium">{doRamo("Observação do cliente:")}</span> {texto}
    </p>
  );
}
