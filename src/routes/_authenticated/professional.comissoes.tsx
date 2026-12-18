import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useActiveShop } from "@/hooks/use-active-shop";
import { ContextSwitcher } from "@/components/context-switcher";
import { format } from "date-fns";

export const Route = createFileRoute("/_authenticated/professional/comissoes")({
  component: ProComissoes,
});

type Row = {
  id: string;
  amount: number;
  status: string;
  created_at: string;
  appointment_id: string | null;
};

function brl(n: number) {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function ProComissoes() {
  // loja do contexto de profissional ativo, ou a única possível (nunca a "primeira")
  const {
    shop,
    shopId: lojaResolvida,
    precisaEscolher,
    loading: lojaCarregando,
  } = useActiveShop({ kind: "professional" });
  // terminou sem loja resolvida e sem escolha pendente: não há loja de profissional (não fica
  // "carregando"). Usa a loja RESOLVIDA, não a carregada: logo após uma troca válida o
  // objeto da loja nova ainda não chegou, e isso não é "sem loja".
  const semLoja = !lojaCarregando && !lojaResolvida && !precisaEscolher;
  // loja de onde vieram os dados na tela: na troca A→B os da A não aparecem
  const [lojaDosDados, setLojaDosDados] = useState<string | null>(null);
  const carregado = !!shop?.id && lojaDosDados === shop.id;
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  // loja cuja última carga falhou: totais "—" e o erro com "Tentar de novo", nunca R$ 0,00
  // inventado nem "Carregando…" para sempre
  const [lojaComFalha, setLojaComFalha] = useState<string | null>(null);
  const falhou = !!shop?.id && lojaComFalha === shop.id;
  const [tentativa, setTentativa] = useState(0);
  // troca de loja: a carga nova começa já neste render (nenhum quadro com dado da carga
  // anterior antes de o efeito rodar)
  const [lojaDaTela, setLojaDaTela] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDaTela) {
    setLojaDaTela(shop?.id ?? null);
    setLoading(true);
    setLojaComFalha(null);
  }

  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLojaComFalha(null);
      try {
        const { data: pros, error: erroPros } = await supabase.rpc("my_professional_records");
        if (erroPros) throw erroPros;
        const prof = (pros ?? []).find((p: { shop_id: string }) => p.shop_id === loja) ?? null;
        const profId = (prof as { id?: string } | null)?.id;
        if (!profId) {
          if (!cancelled) {
            setRows([]);
            setLojaDosDados(loja);
            setLoading(false);
          }
          return;
        }
        const { data, error } = await supabase
          .from("commissions")
          .select("id,amount,status,created_at,appointment_id")
          .eq("professional_id", profId)
          .order("created_at", { ascending: false })
          .limit(200);
        if (error) throw error;
        if (cancelled) return;
        setRows((data as Row[]) ?? []);
        setLojaDosDados(loja);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        logger.error("Comissões do profissional: falha ao carregar", resumoDoErro(e));
        setLojaComFalha(loja);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop?.id, tentativa]);

  // totais e histórico só da loja em vigor (na troca, nada da anterior aparece)
  // e só depois que a carga em curso termina: num "Tentar de novo" os totais antigos não
  // reaparecem como se fossem atuais enquanto a consulta nova ainda está em voo
  const mostra = carregado && !falhou && !loading;
  const daLoja = mostra ? rows : [];
  const pending = daLoja.filter((r) => r.status === "pending");
  const paid = daLoja.filter((r) => r.status === "paid");
  const totalPending = pending.reduce((s, r) => s + Number(r.amount), 0);
  const totalPaid = paid.reduce((s, r) => s + Number(r.amount), 0);

  return (
    <div className="space-y-6">
      {precisaEscolher && (
        // você atende em mais de uma loja e nenhuma está escolhida: a tela não adivinha
        <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span role="status">Você atende em mais de uma loja. Escolha a loja para continuar:</span>
          <ContextSwitcher compact />
        </Card>
      )}
      {semLoja && (
        <Card role="status" className="p-4 text-sm">
          Nenhuma loja encontrada para o seu perfil de profissional.
        </Card>
      )}
      <div>
        <h1 className="text-2xl font-bold">Minhas comissões</h1>
        <p className="text-sm text-muted-foreground">Visualize valores pendentes e pagos.</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="p-5">
          <div className="text-sm text-muted-foreground">Pendente</div>
          <div className="mt-2 text-2xl font-bold text-status-aviso-fg">
            {mostra ? brl(totalPending) : falhou ? "—" : "…"}
          </div>
          <div className="text-xs text-muted-foreground mt-1">
            {mostra ? `${pending.length} lançamento(s)` : falhou ? "—" : "…"}
          </div>
        </Card>
        <Card className="p-5">
          <div className="text-sm text-muted-foreground">Pago</div>
          <div className="mt-2 text-2xl font-bold text-status-sucesso-fg">
            {mostra ? brl(totalPaid) : falhou ? "—" : "…"}
          </div>
          <div className="text-xs text-muted-foreground mt-1">
            {mostra ? `${paid.length} lançamento(s)` : falhou ? "—" : "…"}
          </div>
        </Card>
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3 border-b text-sm font-medium">Histórico</div>
        {precisaEscolher || semLoja ? null : falhou ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 p-6 text-sm">
            <span>Não foi possível carregar as suas comissões. Confira a conexão.</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                // o alerta (e o botão) somem já: duplo clique não dispara duas cargas
                setLojaComFalha(null);
                setLoading(true);
                setTentativa((t) => t + 1);
              }}
            >
              Tentar de novo
            </Button>
          </div>
        ) : loading || !carregado ? (
          <div className="p-6 text-sm text-muted-foreground">Carregando…</div>
        ) : rows.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground">
            Nenhuma comissão registrada ainda.
          </div>
        ) : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="px-5 py-3 flex items-center justify-between">
                <div className="text-sm">
                  <div>{format(new Date(r.created_at), "dd/MM/yyyy HH:mm")}</div>
                  {r.appointment_id && (
                    <div className="text-xs text-muted-foreground">
                      Atendimento {r.appointment_id.slice(0, 8)}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-medium">{brl(Number(r.amount))}</span>
                  <Badge variant={r.status === "paid" ? "default" : "secondary"}>
                    {r.status === "paid" ? "Pago" : "Pendente"}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
