/** Plataforma: recuperação de conta por quem perdeu o e-mail (migração 20261124003445). Quem decide o que pode é o banco. */
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ContasGuardadas } from "@/components/plataforma/resgates/contas-guardadas";
import { chamar, type Resgate } from "@/components/plataforma/resgates/dados";
import { ListaDaConferencia } from "@/components/plataforma/resgates/lista-da-conferencia";
import { PedidoDeResgate } from "@/components/plataforma/resgates/pedido-de-resgate";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/platform/resgates")({
  component: Resgates,
});

const ABERTOS = ["pedido", "em_espera", "liberado"];

function Resgates() {
  const [resgates, setResgates] = useState<Resgate[] | null>(null);
  const [lista, setLista] = useState<string[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [lendo, setLendo] = useState(true);

  const carregar = useCallback(async () => {
    setLendo(true);
    try {
      const itens = await chamar<string[]>(supabase.rpc("brizu_lista_do_resgate"));
      const pedidos = await chamar<Resgate[]>(supabase.rpc("brizu_resgates_da_plataforma"));
      setLista(itens);
      setResgates(pedidos);
      setErro(null);
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha, "Não foi possível carregar os pedidos."));
    } finally {
      setLendo(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const abertos = resgates?.filter((r) => ABERTOS.includes(r.estado)) ?? [];
  const encerrados = resgates?.filter((r) => !ABERTOS.includes(r.estado)) ?? [];
  const mostrar = (rs: Resgate[]) =>
    rs.map((r) => (
      <PedidoDeResgate key={r.id} resgate={r} lista={lista} onMudou={() => void carregar()} />
    ));

  return (
    <div className="max-w-4xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Resgate de conta</h1>
        <p className="text-sm text-muted-foreground">
          Para dona, sócia ou equipe que perdeu o e-mail. Você confere quem é a pessoa; o link e a
          senha só ela vê.
        </p>
      </div>
      {erro && <AvisoDeErro mensagem={erro} onTentar={() => void carregar()} tentando={lendo} />}
      {!resgates && !erro && <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />}
      {resgates && (
        <>
          <section className="space-y-3" aria-labelledby="resgates-abertos">
            <h2 id="resgates-abertos" className="text-lg font-semibold">
              Em aberto
            </h2>
            {abertos.length > 0 ? (
              mostrar(abertos)
            ) : (
              <Card className="p-5 text-sm text-muted-foreground">
                Nenhum pedido em aberto. A pessoa pede pela tela de entrada, em “Perdi o acesso ao
                meu e-mail”.
              </Card>
            )}
          </section>
          {encerrados.length > 0 && (
            <details className="space-y-3">
              <summary className="flex min-h-11 cursor-pointer items-center text-lg font-semibold">
                Encerrados nos últimos 90 dias ({encerrados.length})
              </summary>
              {mostrar(encerrados)}
            </details>
          )}
          <ContasGuardadas lista={lista} />
          <ListaDaConferencia lista={lista} onGravou={setLista} />
        </>
      )}
    </div>
  );
}
