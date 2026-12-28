import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { ApagarDesteAparelho } from "@/components/conta/apagar-deste-aparelho";
import { ComecarContaNova } from "@/components/conta/comecar-conta-nova";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { lerMeuAparelho, type MeuAparelho } from "@/lib/conta/meu-aparelho";
import { quandoLibera, SEM_APARELHO } from "@/lib/conta/pedido-do-numero";
import { logger } from "@/lib/infra/logger";

type Codigo = { codigo: string; vence_em: string };

/** O código que a pessoa mostra no estabelecimento quando trocou de aparelho ou de número (20261124003497). */
export function CartaoDoAparelho({ userId }: { userId: string }) {
  const [situacao, setSituacao] = useState<MeuAparelho | null>(null);
  const [codigo, setCodigo] = useState<Codigo | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    setSituacao(null);
    setCodigo(null);
    lerMeuAparelho().then(
      (s) => ativo && setSituacao(s),
      (e: unknown) => logger.warn("[conta] situação do aparelho não consultada", e),
    );
    return () => {
      ativo = false;
    };
  }, [userId]);

  // vencido, o código some: ninguém mostra um que não vale
  useEffect(() => {
    if (!codigo) return;
    const falta = new Date(codigo.vence_em).getTime() - Date.now();
    const id = setTimeout(() => setCodigo(null), Math.max(falta, 0));
    return () => clearTimeout(id);
  }, [codigo]);

  async function mostrar() {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    const { data, error } = await supabase.rpc("brizu_codigo_deste_aparelho");
    setOcupado(false);
    if (error) {
      setErro(
        error.message === "aparelho_desconhecido"
          ? SEM_APARELHO
          : "Não foi possível agora. Tente de novo.",
      );
      return;
    }
    setCodigo(data as unknown as Codigo);
  }

  return (
    <Card id="codigo-do-aparelho" className="space-y-4 p-6">
      <h2 className="font-semibold">Não vê seus horários antigos?</h2>
      <p className="text-sm text-muted-foreground">
        Se você trocou de aparelho ou de número, mostre este código na recepção. O estabelecimento
        confere que é você e abre o seu cadastro aqui.
      </p>
      <div role="status">
        {codigo && (
          <p className="space-y-1">
            <strong className="block text-3xl font-semibold tabular-nums">
              {codigo.codigo.slice(0, 3)}-{codigo.codigo.slice(3)}
            </strong>
            <span className="block text-sm text-muted-foreground">
              Vale até {quandoLibera(codigo.vence_em)}. Mostre só no estabelecimento, nunca por
              mensagem.
            </span>
          </p>
        )}
      </div>
      {!codigo && (
        <Button
          variant="outline"
          className="min-h-11"
          disabled={ocupado}
          onClick={() => void mostrar()}
        >
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          Mostrar o código
        </Button>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      {situacao?.fichas_passadas.map((f) => (
        <p key={f.loja + f.em} className="text-sm">
          {f.loja} passou o seu cadastro para outra conta em {quandoLibera(f.em)}. Se não foi você
          quem pediu, fale com o estabelecimento.
        </p>
      ))}
      {situacao?.a_confirmar && (
        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-muted-foreground">
            Este número era de outra pessoa? Tire o número desta conta e comece a sua.
          </p>
          <ComecarContaNova />
        </div>
      )}
      {situacao?.a_confirmar && (
        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-muted-foreground">
            Não quer continuar nesta conta? Apague só o que você fez neste aparelho.
          </p>
          <ApagarDesteAparelho />
        </div>
      )}
    </Card>
  );
}
