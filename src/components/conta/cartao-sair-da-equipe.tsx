import { useState } from "react";
import { LogOut } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import type { ContextKind } from "@/lib/loja/active-context";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

/**
 * A própria pessoa sai da equipe (R64-G), sem depender de alguém tirar o acesso. A dona principal não vê o cartão: ela
 * transfere o estabelecimento antes, e o banco também recusa.
 */
export function CartaoSairDaEquipe({ tela }: { tela: ContextKind }) {
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: tela });
  const [perguntando, setPerguntando] = useState(false);
  if (!user || !shop || shop.owner_id === user.id) return null;

  async function sair(shopId: string) {
    const { error } = await supabase.rpc("brizu_sair_da_equipe", { _shop_id: shopId });
    if (error?.message.includes("DONA_NAO_SAI"))
      throw new ErroComMensagemPronta(
        "Você é a responsável por este estabelecimento. Transfira para outra pessoa antes de sair.",
      );
    if (error) throw error;
    // página nova de propósito: nada do estabelecimento continua na memória do aparelho
    window.location.assign("/app");
  }

  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Sair da equipe</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Você deixa de acessar {shop.name}. Sua conta no Brizu continua.
        </p>
      </div>
      <Button variant="outline" onClick={() => setPerguntando(true)}>
        <LogOut className="mr-2 h-4 w-4" />
        Sair da equipe
      </Button>
      <ConfirmarAcao
        aberto={perguntando}
        onFechar={() => setPerguntando(false)}
        titulo={`Sair da equipe de ${shop.name}?`}
        descricao="Você perde o acesso agora, e o Google Agenda ligado a este trabalho é desligado. Seus horários já marcados continuam na agenda do estabelecimento: combine com a gestão quem vai atender. Para voltar, você precisa de um novo convite. Seu nome continua no histórico deste estabelecimento, nos atendimentos e nas comissões. Ele só sai de lá se você excluir a sua conta no Brizu."
        rotuloConfirmar="Sair da equipe"
        onConfirmar={() => sair(shop.id)}
      />
    </Card>
  );
}
