import { useEffect, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import { useOnline } from "@/lib/comum/conexao";

const MS_AVISO_DE_VOLTA = 4000;

/**
 * Faixa no topo da página enquanto o aparelho está sem internet, para quem já
 * está dentro do app (agendando, no painel): explica por que salvar, carregar ou
 * confirmar não funcionam, em vez de deixar só erros soltos. Fica NO FLUXO da
 * página (não por cima), para nunca encobrir menu, campo ou botão com foco.
 *
 * A região `role="status"` existe sempre, vazia: leitor de tela só anuncia o que
 * entra numa região que já estava na página.
 */
export function AvisoSemConexao() {
  const online = useOnline();
  const [voltou, setVoltou] = useState(false);
  const estavaOffline = useRef(false);

  useEffect(() => {
    if (!online) {
      estavaOffline.current = true;
      setVoltou(false);
      return;
    }
    if (!estavaOffline.current) return;
    estavaOffline.current = false;
    setVoltou(true);
    const t = window.setTimeout(() => setVoltou(false), MS_AVISO_DE_VOLTA);
    return () => window.clearTimeout(t);
  }, [online]);

  return (
    <div role="status" data-testid="aviso-sem-conexao">
      {!online ? (
        <p className="flex items-center justify-center gap-2 border-b border-border bg-muted px-4 py-2 text-center text-sm font-medium text-foreground">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
          Você está sem conexão. Agendar, salvar e carregar só funcionam com internet.
        </p>
      ) : voltou ? (
        <p className="border-b border-border bg-muted px-4 py-2 text-center text-sm font-medium text-foreground">
          A conexão voltou.
        </p>
      ) : null}
    </div>
  );
}
