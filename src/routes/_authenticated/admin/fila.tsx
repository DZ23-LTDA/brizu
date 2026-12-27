import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { emSuporte, OBSERVACAO_OCULTA } from "@/lib/conta/aba-do-suporte";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { situacaoNaFila } from "@/lib/agenda/situacao-na-fila";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/fila")({
  component: FilaPage,
});

type Opcao = { id: string; name: string };

function FilaPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const [clients, setClients] = useState<Array<{ id: string; name: string; phone: string }>>([]);
  const [servicos, setServicos] = useState<Opcao[]>([]);
  const [profissionais, setProfissionais] = useState<Opcao[]>([]);
  const [reservaram, setReservaram] = useState<ReadonlySet<string>>(() => new Set());
  const [loadingClients, setLoadingClients] = useState(true);
  const [clientError, setClientError] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!shop?.id) {
      setClients([]);
      setLoadingClients(false);
      return;
    }
    let cancelled = false;
    setLoadingClients(true);
    setClientError(false);
    void (async () => {
      try {
        const [srv, pros, quem] = await Promise.all([
          supabase
            .from("services")
            .select("id,name")
            .eq("shop_id", shop.id)
            .eq("active", true)
            .order("name"),
          supabase
            .from("professionals")
            .select("id,name")
            .eq("shop_id", shop.id)
            .eq("active", true)
            .order("name"),
          supabase.rpc("brizu_fila_quem_reservou", { _shop_id: shop.id }),
        ]);
        const falhou = srv.error ?? pros.error ?? quem.error;
        if (falhou) throw falhou;
        const all: Array<{ id: string; name: string; phone: string }> = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await supabase
            .from("clients")
            .select("id,name,phone")
            .eq("shop_id", shop.id)
            .order("name", { ascending: true })
            .range(from, from + 999);
          if (error) throw error;
          all.push(...(data ?? []));
          if ((data?.length ?? 0) < 1000) break;
        }
        if (cancelled) return;
        setClients(all);
        setServicos(srv.data ?? []);
        setProfissionais(pros.data ?? []);
        setReservaram(new Set(quem.data ?? []));
      } catch {
        if (!cancelled) {
          setClientError(true);
          setClients([]);
        }
      } finally {
        if (!cancelled) setLoadingClients(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reload, shop?.id]);

  const clientOptions = useMemo(
    () =>
      clients.map((client) => ({
        value: client.id,
        label: `${client.name}, ${client.phone}`,
      })),
    [clients],
  );

  if (loadingClients) {
    return <Skeleton className="h-64 w-full" />;
  }

  if (clientError) {
    return (
      <Card className="p-8 text-center space-y-3" role="alert">
        <p className="text-sm text-muted-foreground">
          Não foi possível carregar a lista de espera.
        </p>
        <Button variant="outline" onClick={() => setReload((value) => value + 1)}>
          Tentar novamente
        </Button>
      </Card>
    );
  }

  const suporte = emSuporte();
  return (
    <SimpleCrud
      title="Lista de espera / Fila"
      description={`Quem espera uma vaga recebe um WhatsApp quando alguém desmarca. A vaga é de quem reservar primeiro, e quem não conseguiu continua na lista até o fim da janela.${suporte ? ` ${OBSERVACAO_OCULTA}.` : ""}`}
      table="barber_waiting_list"
      // a tabela não entrega a observação (20261124003514)
      leitura="fila_de_espera"
      orderBy={{ column: "created_at", ascending: true }}
      defaults={{ status: "waiting" }}
      fields={[
        {
          name: "client_id",
          label: doRamo("Cliente"),
          type: "select",
          required: true,
          options: clientOptions,
        },
        {
          name: "service_id",
          label: "Serviço",
          type: "select",
          options: paraOpcoes(servicos),
          vazio: "Qualquer serviço",
        },
        {
          name: "professional_id",
          label: "Profissional",
          type: "select",
          options: paraOpcoes(profissionais),
          vazio: "Qualquer profissional",
        },
        { name: "window_start", label: "Janela início", type: "datetime", required: true },
        { name: "window_end", label: "Janela fim", type: "datetime", required: true },
        ...(suporte ? [] : [{ name: "notes", label: "Observações", type: "textarea" } as const]),
        {
          name: "status",
          label: "Status",
          type: "select",
          required: true,
          options: [
            { value: "waiting", label: "Aguardando" },
            { value: "accepted", label: "Aceita" },
            { value: "declined", label: "Recusada" },
            { value: "canceled", label: "Cancelada" },
            { value: "expired", label: "Expirada" },
          ],
        },
      ]}
      columns={[
        {
          key: "client_id",
          label: doRamo("Cliente"),
          render: (value) =>
            clients.find((client) => client.id === value)?.name ?? doRamo("Cliente não encontrado"),
        },
        {
          key: "status",
          label: "Situação",
          render: (_valor, linha) =>
            situacaoNaFila(linha, reservaram.has(String(linha.id)), new Date()),
        },
        { key: "window_start", label: "De" },
        { key: "window_end", label: "Até" },
        { key: "offered_at", label: "Último aviso" },
        { key: "created_at", label: "Entrou em" },
        {
          key: "pedido_por",
          label: "Quem pediu",
          render: (conta) => (conta ? doRamo("O cliente, pelo app") : "A equipe"),
        },
      ]}
    />
  );
}

function paraOpcoes(lista: Opcao[]) {
  return lista.map((o) => ({ value: o.id, label: o.name }));
}
