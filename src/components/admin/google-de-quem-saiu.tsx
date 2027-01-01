import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { supabase } from "@/integrations/supabase/client";

type Conexao = { professional_id: string; nome: string; ativo: boolean };

/**
 * Fichas sem acesso ao painel com um Google conectado (R64-G). Pode ser alguém que saiu da equipe antes de a saída
 * desligar o Google, ou alguém que conectou por convite e nunca teve acesso: só a dona sabe, então nada é desligado
 * sozinho. Sem nenhuma, não aparece.
 */
export function GoogleDeQuemSaiu({ shopId }: { shopId: string }) {
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const [aDesligar, setADesligar] = useState<Conexao | null>(null);
  const chave = ["google-sem-acesso", shopId];
  const conexoes = useQuery({
    queryKey: chave,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_google_sem_acesso", { _shop_id: shopId });
      if (error) throw error;
      return data;
    },
  });

  async function desligar(c: Conexao) {
    const { error } = await supabase.rpc("brizu_desligar_google_sem_acesso", {
      _shop_id: shopId,
      _professional_id: c.professional_id,
    });
    if (error) throw error;
    toast.success(`Google Agenda de ${c.nome} desligado.`);
    await qc.invalidateQueries({ queryKey: chave });
  }

  if (conexoes.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir quem recebe os agendamentos no Google."
        onTentar={() => void conexoes.refetch()}
      />
    );
  }
  if (!conexoes.data?.length) return null;

  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="font-semibold">Google conectado sem acesso ao painel</h2>
        <p className="text-sm text-muted-foreground">
          {doRamo(
            "Estas pessoas não entram no painel, mas recebem os agendamentos no Google delas, com nome e telefone dos clientes. Se alguém já saiu da equipe, desligue.",
          )}
        </p>
      </div>
      <ul className="divide-y">
        {conexoes.data.map((c) => (
          <li key={c.professional_id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
              {c.nome}
              {!c.ativo && <span className="text-muted-foreground"> (inativo)</span>}
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Desligar o Google de ${c.nome}`}
              onClick={() => setADesligar(c)}
            >
              <CalendarX className="mr-2 h-4 w-4" />
              Desligar
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmarAcao
        aberto={aDesligar !== null}
        onFechar={() => setADesligar(null)}
        titulo={`Desligar o Google de ${aDesligar?.nome ?? "quem saiu"}?`}
        descricao="Os próximos agendamentos deixam de ir para o Google desta pessoa. Para voltar, ela precisa conectar de novo."
        rotuloConfirmar="Desligar o Google"
        onConfirmar={() => desligar(aDesligar!)}
      />
    </Card>
  );
}
