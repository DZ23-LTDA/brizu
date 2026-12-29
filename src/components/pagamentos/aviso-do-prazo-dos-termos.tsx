import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";

import { CHAVE_DO_PRAZO, diaDoPrazo, lerPrazoDaLoja } from "@/lib/conta/prazo-dos-termos";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** Em Recebimentos: a venda online parou, ou vai parar, porque a dona não aceitou os termos. Sem prazo, ou sem leitura, não aparece. */
export function AvisoDoPrazoDosTermos({ shopId }: { shopId: string }) {
  const doRamo = useTextoDoRamo();
  const { data } = useQuery({
    queryKey: [CHAVE_DO_PRAZO, shopId],
    queryFn: () => lerPrazoDaLoja(shopId),
  });
  if (!data?.prazo) return null;
  const dia = diaDoPrazo(data.prazo, data.fuso);

  return (
    <section
      aria-labelledby="prazo-dos-termos"
      className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4 text-sm"
    >
      <FileText className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="grid min-w-0 gap-1">
        <h2 id="prazo-dos-termos" className="font-semibold">
          {data.parada ? `A venda online parou em ${dia}` : `A venda online para em ${dia}`}
        </h2>
        <p>
          {data.sou_a_dona
            ? "Falta o seu aceite dos Termos de Uso, no aviso do alto da tela."
            : "Falta a dona do estabelecimento aceitar os Termos de Uso. Só ela pode aceitar, entrando na conta dela."}
          {data.parada && " A venda volta na hora do aceite."}
        </p>
        <p className="text-muted-foreground">
          {doRamo(
            data.parada
              ? "Enquanto isso, seus clientes continuam marcando horário e pagam no local. Devoluções e contestações seguem normais."
              : "Se parar, seus clientes continuam marcando horário e pagam no local. Devoluções e contestações seguem normais.",
          )}
        </p>
      </div>
    </section>
  );
}
