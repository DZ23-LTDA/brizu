import { useEffect, useRef, useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { lerHorarioDoAviso } from "@/lib/loja/link-para-a-tela";

type Lido = { id: string; starts_at: string; status: string };

/**
 * O horário do aviso que a pessoa tocou, como ele está AGORA: cancelado, remarcado ou fora da agenda dela, a tela diz.
 * Lê com o acesso de quem abriu: horário de outra pessoa ou de outro estabelecimento dá na mesma frase de um que não existe.
 */
export function HorarioDoAviso({
  aviso,
  shopId,
  fuso,
  lista,
  aoAchar,
  aoFechar,
}: {
  aviso: string | undefined;
  shopId: string | null;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** os dias que a lista desta tela mostra: um horário fora deles não aparece nela */
  lista?: { de: Date; ate: Date };
  aoAchar?: (horario: Lido) => void;
  aoFechar: () => void;
}) {
  const [resposta, setResposta] = useState<{ de: string; horario: Lido | null | "falhou" } | null>(
    null,
  );
  const [tentativa, setTentativa] = useState(0);
  // o aviso é do estabelecimento em que a tela abriu: trocou, ele some
  const lojaDoAviso = useRef<{ aviso: string; loja: string } | null>(null);
  if (aviso && shopId && lojaDoAviso.current?.aviso !== aviso)
    lojaDoAviso.current = { aviso, loja: shopId };
  const vale = lojaDoAviso.current?.loja === shopId;
  const achar = useRef(aoAchar);
  achar.current = aoAchar;

  useEffect(() => {
    const pedido = lerHorarioDoAviso(aviso);
    if (!aviso || !pedido || !shopId || lojaDoAviso.current?.loja !== shopId) return;
    let saiu = false;
    void supabase
      .from("appointments")
      .select("id, starts_at, status")
      .eq("id", pedido.id)
      .eq("shop_id", shopId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (saiu) return;
        setResposta({ de: aviso, horario: error ? "falhou" : data });
        if (!error && data) achar.current?.(data);
      });
    return () => {
      saiu = true;
    };
  }, [aviso, shopId, tentativa]);

  const pedido = lerHorarioDoAviso(aviso);
  if (!pedido || !vale || !resposta || resposta.de !== aviso) return null;
  const { horario } = resposta;
  if (horario === "falhou")
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir o horário deste aviso."
        onTentar={() => {
          setResposta(null);
          setTentativa((n) => n + 1);
        }}
      />
    );
  const quando = horario
    ? `${formatDateBR(horario.starts_at, fuso)} às ${formatTimeBR(horario.starts_at, fuso)}`
    : "";
  const texto = !horario
    ? "O horário deste aviso não está nesta agenda."
    : horario.status === "canceled"
      ? `O horário de ${quando} foi cancelado.`
      : Math.floor(Date.parse(horario.starts_at) / 1000) !== pedido.inicio
        ? `O horário deste aviso foi remarcado para ${quando}.`
        : lista && Date.parse(horario.starts_at) < lista.de.getTime()
          ? `O horário deste aviso foi em ${quando} e já saiu desta lista.`
          : lista && Date.parse(horario.starts_at) >= lista.ate.getTime()
            ? `O horário deste aviso é em ${quando}, depois dos dias desta lista.`
            : null;
  if (!texto) return null;
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
      <span role="status" className="min-w-0 flex-1">
        {texto}
      </span>
      <Button size="sm" variant="outline" onClick={aoFechar}>
        Entendi
      </Button>
    </Card>
  );
}
