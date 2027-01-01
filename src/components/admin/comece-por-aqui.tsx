import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { passosDoComeco, type Respostas } from "@/lib/loja/comece-por-aqui";

type Loja = {
  id: string;
  cover_url: string | null;
  marketplace_visible: boolean | null;
};

/**
 * "Comece por aqui" do Início, na ordem das respostas do cadastro. Só a dona principal (quem chama
 * confere). Sem resposta, sem bloco; dispensado, não volta. As pendências para receber agendamento
 * (AvisoDeProntidao) ficam acima dele.
 */
export function ComecePorAqui({ loja }: { loja: Loja }) {
  const cache = useQueryClient();
  const [dispensado, setDispensado] = useState(false);
  const [falhou, setFalhou] = useState(false);

  const { data, isError } = useQuery({
    queryKey: ["comece-por-aqui", loja.id],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const estado = await supabase
        .from("shop_onboarding_state")
        .select("integrations_state")
        .eq("shop_id", loja.id)
        .maybeSingle();
      if (estado.error) throw estado.error;
      const respostas = (estado.data?.integrations_state as Record<string, unknown> | null)
        ?.primeiras_respostas as (Respostas & { dispensado?: boolean }) | undefined;
      if (!respostas || respostas.dispensado) return null;
      // duas contagens sem trazer linhas
      const [clientes, equipe] = await Promise.all([
        supabase
          .from("clients")
          .select("id", { count: "exact", head: true })
          .eq("shop_id", loja.id),
        supabase
          .from("professionals")
          .select("id", { count: "exact", head: true })
          .eq("shop_id", loja.id),
      ]);
      // sem a contagem, o bloco não aparece: melhor que pedir o que já foi feito
      if (clientes.error) throw clientes.error;
      if (equipe.error) throw equipe.error;
      return { respostas, clientes: clientes.count ?? 0, equipe: equipe.count ?? 0 };
    },
  });

  if (!data || isError || dispensado) return null;
  const passos = passosDoComeco(data.respostas, {
    temClientes: data.clientes > 0,
    temEquipe: data.equipe > 1,
    temFoto: !!loja.cover_url,
    naVitrine: loja.marketplace_visible === true,
  });
  if (passos.length === 0) return null;

  async function dispensar() {
    setFalhou(false);
    setDispensado(true);
    const { error } = await supabase.rpc("brizu_dispensar_comece_por_aqui", { _shop_id: loja.id });
    if (error) {
      setDispensado(false);
      setFalhou(true);
      return;
    }
    // voltar ao Início antes do staleTime não pode trazer o bloco de volta
    cache.setQueryData(["comece-por-aqui", loja.id], null);
  }

  return (
    <Card aria-labelledby="comece-por-aqui-titulo" role="region">
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-3">
        <CardTitle id="comece-por-aqui-titulo" className="titulo-cartao">
          Comece por aqui
        </CardTitle>
        <Button type="button" variant="ghost" size="sm" className="h-11" onClick={dispensar}>
          <X className="mr-1 h-4 w-4" aria-hidden="true" />
          Dispensar
        </Button>
      </CardHeader>
      <CardContent>
        {falhou && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            Não deu para dispensar agora. Tente de novo.
          </p>
        )}
        <ul className="divide-y divide-border">
          {passos.map((p) => (
            <li key={p.id}>
              <Link
                to={p.para}
                className="flex min-h-11 items-center gap-3 rounded-md py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex-1">
                  <span className="block text-sm font-semibold">{p.titulo}</span>
                  <span className="block text-sm text-muted-foreground">{p.texto}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
