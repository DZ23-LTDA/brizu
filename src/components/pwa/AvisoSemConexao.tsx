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
 *
 * `data-pronto="sim"` só aparece no navegador, depois que a página hidratou e o
 * aviso já escuta os eventos online/offline (o HTML do servidor não o traz). É o
 * sinal para quem precisa saber que o app terminou de carregar o código da página
 * (os testes que cortam a rede esperam por ele): o aviso fica no layout raiz, e o
 * hydrate do TanStack Router carrega o pedaço de cada rota da página
 * (loadRouteChunk) antes de o React hidratar, então quando este efeito roda as
 * rotas da página já estão no aparelho.
 */
export function AvisoSemConexao() {
  const online = useOnline();
  const [voltou, setVoltou] = useState(false);
  const estavaOffline = useRef(false);
  const [pronto, setPronto] = useState(false);

  // roda depois da assinatura do useOnline (efeito anterior, na ordem dos hooks)
  useEffect(() => setPronto(true), []);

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
    <div role="status" data-testid="aviso-sem-conexao" data-pronto={pronto ? "sim" : undefined}>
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
