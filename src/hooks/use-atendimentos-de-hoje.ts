import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { lerAtendimentosDoDia } from "@/lib/loja/inicio-hoje";
import { hojeNaLoja } from "@/lib/shop-clock";

const UM_MINUTO = 60_000;

/**
 * Os atendimentos de hoje da loja. Um relógio de um minuto move a marca "Agora"
 * e vira o dia à meia-noite da loja (`fuso`); a lista é relida no mesmo ritmo. Loja e pessoa
 * entram na chave: o que uma leu sob a RLS nunca aparece para outra.
 */
export function useAtendimentosDeHoje(
  shopId: string | undefined,
  userId: string | undefined,
  fuso: string | undefined,
) {
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setAgora(new Date()), UM_MINUTO);
    return () => clearInterval(id);
  }, []);
  const dia = hojeNaLoja(agora, fuso);
  const consulta = useQuery({
    queryKey: ["inicio-hoje", userId, shopId, dia, fuso],
    enabled: !!shopId && !!userId,
    queryFn: () => lerAtendimentosDoDia(shopId!, dia, fuso),
    refetchInterval: UM_MINUTO,
  });
  return {
    agora,
    dia,
    fuso,
    linhas: consulta.data ?? null,
    carregando: !consulta.data && !consulta.isError,
    erro: consulta.isError,
    tentando: consulta.isFetching,
    tentar: () => void consulta.refetch(),
  };
}

export type AtendimentosDeHoje = ReturnType<typeof useAtendimentosDeHoje>;
