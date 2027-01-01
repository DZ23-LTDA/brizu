import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useUserContexts } from "@/hooks/use-contexts";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { nomesDosRamos } from "@/lib/loja/ramos";

/**
 * Pede à dona que confirme o ramo quando foi outra pessoa que o marcou (plataforma, pré-cadastro ou importação). Gravar
 * o ramo, mesmo igual, confirma: o banco desliga a marca (20261124003451).
 */
export function ConfirmarRamo({ shopId }: { shopId: string | undefined }) {
  const doRamo = useTextoDoRamo();
  const { contexts } = useUserContexts();
  const ehDona = contexts.some(
    (c) => c.kind === "admin" && c.shopId === shopId && c.role === "owner",
  );
  const [salvando, setSalvando] = useState(false);
  const { data, refetch } = useQuery({
    queryKey: ["ramo-a-confirmar", shopId],
    enabled: !!shopId && ehDona,
    // quem trocou em Configurações e voltou não pode achar o aviso ainda aqui
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shops")
        .select("ramos, ramos_a_confirmar")
        .eq("id", shopId!)
        .single();
      if (error) throw error;
      return data;
    },
  });
  if (!ehDona || !data?.ramos_a_confirmar) return null;

  async function confirmar() {
    setSalvando(true);
    const { data: gravado, error } = await supabase
      .from("shops")
      .update({ ramos: data!.ramos })
      .eq("id", shopId!)
      // o ramo mudou com esta tela aberta (a sócia, a administração ou o servidor): não desfaz a troca
      .eq("ramos_a_confirmar", true)
      .filter("ramos", "eq", `{${data!.ramos.join(",")}}`)
      .select("id");
    if (error || gravado.length === 0)
      toast.error(mensagemDeErroParaTela(error, "Não foi possível confirmar. Tente de novo."));
    else toast.success("Ramo confirmado.");
    await refetch();
    setSalvando(false);
  }

  return (
    <Card role="status" className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
      <div>
        <p className="font-semibold">Confirme o ramo do seu estabelecimento</p>
        <p className="text-muted-foreground">
          Ele está como {nomesDosRamos(data.ramos)}
          {doRamo(", e é assim que os clientes o encontram na busca.")}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void confirmar()} disabled={salvando}>
          {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Está certo
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link to="/admin/configuracoes">Trocar ramo</Link>
        </Button>
      </div>
    </Card>
  );
}
