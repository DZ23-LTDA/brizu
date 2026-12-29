import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { useQuery } from "@tanstack/react-query";
import { UserMinus } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";

type Saida = {
  profissional_id: string;
  nome: string;
  prazo: string;
  horarios: { id: string; inicio: string }[];
};

const DIA_MS = 24 * 60 * 60 * 1000;
/** O prazo é de 15 dias: a partir do 12º, o aviso ganha destaque. */
const DIAS_DE_DESTAQUE = 3;

function Prazo({ prazo }: { prazo: string }) {
  const faltam = Math.ceil((new Date(prazo).getTime() - Date.now()) / DIA_MS);
  if (faltam > DIAS_DE_DESTAQUE) return null;
  return (
    <Badge variant="destructive">
      {faltam <= 0 ? "Prazo vencido" : faltam === 1 ? "Falta 1 dia" : `Faltam ${faltam} dias`}
    </Badge>
  );
}

/**
 * Aviso PERSISTENTE à gestão: alguém da equipe pediu para excluir a conta. Lista os horários a remanejar antes do prazo,
 * porque depois dele a plataforma pode cancelá-los (20261124003521). O banco decide quem lê; sem ninguém, não aparece.
 */
export function SaidasPedidas({ shopId, fuso }: { shopId: string; fuso: string }) {
  const doRamo = useTextoDoRamo();
  const saidas = useQuery({
    queryKey: ["saidas-pedidas", shopId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_saidas_da_equipe", { _shop_id: shopId });
      // recepção e profissional também abrem a tela: para eles não há aviso
      if (error?.code === "42501") return [];
      if (error) throw error;
      return data as Saida[];
    },
  });

  if (saidas.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir se alguém da equipe pediu para excluir a conta."
        onTentar={() => void saidas.refetch()}
      />
    );
  }
  if (!saidas.data?.length) return null;

  return (
    <div className="space-y-3">
      {saidas.data.map((s) => (
        <Card key={s.profissional_id} role="status" className="space-y-2 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <UserMinus className="h-4 w-4 shrink-0" aria-hidden />
            <h2 className="min-w-0 font-semibold [overflow-wrap:anywhere]">
              {s.nome} pediu para excluir a conta
            </h2>
            {s.horarios.length > 0 && <Prazo prazo={s.prazo} />}
          </div>
          {s.horarios.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nenhum horário futuro está com esta pessoa. Não é preciso fazer nada.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {s.horarios.length === 1
                  ? `Passe este horário para outro profissional, ou cancele-o, até ${formatDateBR(s.prazo, fuso)}. Depois dessa data ele pode ser cancelado`
                  : `Passe estes horários para outro profissional, ou cancele-os, até ${formatDateBR(s.prazo, fuso)}. Depois dessa data eles podem ser cancelados`}
                {doRamo(", com aviso ao cliente e devolução do que foi pago pelo app.")}
              </p>
              <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
                {s.horarios.map((h) => (
                  <li key={h.id}>
                    {formatDateBR(h.inicio, fuso)} às {formatTimeBR(h.inicio, fuso)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      ))}
    </div>
  );
}
