import { hojeNaLoja, relogioDaLoja } from "@/lib/shop-clock";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  DollarSign,
  ArrowUpRight,
  Clock,
  Search,
  Download,
  Loader2,
  AlertTriangle,
  Inbox,
  XCircle,
} from "lucide-react";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { formatMoney } from "@/lib/comum/format";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { useActiveShop } from "@/hooks/use-active-shop";
import { baixarCsv, gerarCsv } from "@/lib/comum/csv";
import { listCustomerReceipts, type CustomerReceipt } from "@/lib/financeiro/receivables.functions";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/financeiro/recebimentos")({
  head: () => ({ meta: [{ title: "Pagamentos dos clientes — Brizu" }] }),
  component: AdminRecebimentosPage,
});

type StatusFilter = "ALL" | "PAID" | "PENDING" | "CANCELED";

const STATUS_LABEL: Record<CustomerReceipt["status"], string> = {
  PAID: "PAGO",
  PENDING: "PENDENTE",
  CANCELED: "CANCELADO",
};

function csvDosRecebimentos(rows: CustomerReceipt[]): string {
  return gerarCsv([
    ["data", "cliente", "metodo", "valor_centavos", "status"],
    ...rows.map((r) => [
      r.date,
      r.customer,
      r.paymentMethod ? rotuloMetodoPagamento(r.paymentMethod) : "",
      r.amountCents,
      r.status,
    ]),
  ]);
}

function AdminRecebimentosPage() {
  const doRamo = useTextoDoRamo();
  const { shop, loading: shopLoading, error: shopError } = useActiveShop({ kind: "admin" });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("ALL");

  const fetchReceipts = useServerFn(listCustomerReceipts);

  const query = useQuery({
    // Query key sempre tenant-scoped: nunca reaproveitar cache entre lojas.
    queryKey: ["receivables", shop?.id, shop?.timezone, search],
    enabled: !!shop?.id,
    queryFn: () => fetchReceipts({ data: { shopId: shop!.id, search: search || undefined } }),
  });

  const visible = useMemo(
    () =>
      (query.data?.receipts ?? []).filter((r) => (status === "ALL" ? true : r.status === status)),
    [query.data, status],
  );

  function exportCsv() {
    baixarCsv(
      `recebimentos-${hojeNaLoja(new Date(), relogioDaLoja(shop))}.csv`,
      csvDosRecebimentos(visible),
    );
  }

  const kpis = query.data?.kpis;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <DollarSign className="h-6 w-6 text-primary" aria-hidden="true" />
          <h1 className="text-2xl font-bold">{doRamo("Pagamentos dos clientes")}</h1>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={exportCsv}
          disabled={visible.length === 0}
          title={visible.length === 0 ? "Nada para exportar" : "Exportar CSV do resultado atual"}
        >
          <Download className="h-4 w-4 mr-2" aria-hidden="true" /> Exportar
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(
          [
            ["Hoje", kpis?.todayCents, "text-status-sucesso-fg"],
            ["Esta Semana", kpis?.weekCents, ""],
            ["Este Mês", kpis?.monthCents, ""],
          ] as const
        ).map(([label, value, cls]) => (
          <Card key={label} className="p-4">
            <div className="text-xs text-muted-foreground font-bold">{label}</div>
            <div className={`text-2xl font-bold mt-1 ${cls}`}>
              {query.isPending ? (
                <span className="inline-flex items-center gap-2 text-base font-medium text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> carregando…
                </span>
              ) : query.isError || !kpis ? (
                // indicadores que não puderam ser somados por inteiro vêm nulos:
                // "Indisponível", nunca um total menor que o real
                <span className="text-base font-medium text-muted-foreground">Indisponível</span>
              ) : (
                // os KPIs vêm em centavos (total_cents); formatMoney recebe reais
                formatMoney((value ?? 0) / 100)
              )}
            </div>
          </Card>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Estes totais somam só comandas fechadas. Pacotes e clube estão em Total por forma de
        pagamento. Devoluções e lançamentos estão em Entradas e saídas.
      </p>

      <Card className="overflow-hidden">
        <CardHeader className="border-b bg-muted/20">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="relative flex-1 max-w-sm">
              <Search
                className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                placeholder={doRamo("Buscar cliente ou método...")}
                className="pl-9"
                aria-label={doRamo("Buscar recebimentos por cliente ou método de pagamento")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
              <SelectTrigger className="w-full md:w-48" aria-label="Filtrar por situação">
                <SelectValue placeholder="Situação" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todas as situações</SelectItem>
                <SelectItem value="PAID">Pagos</SelectItem>
                <SelectItem value="PENDING">Pendentes</SelectItem>
                <SelectItem value="CANCELED">Cancelados</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>

        {shopLoading || query.isPending ? (
          <div className="p-10 flex items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            <span>Carregando recebimentos…</span>
          </div>
        ) : shopError || !shop ? (
          <div className="p-10 text-center space-y-2">
            <AlertTriangle className="h-6 w-6 mx-auto text-status-aviso-fg" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">
              {shopError ?? "Nenhum estabelecimento ativo selecionado."}
            </p>
          </div>
        ) : query.isError ? (
          <div className="p-10 text-center space-y-3" role="alert">
            <AlertTriangle className="h-6 w-6 mx-auto text-destructive" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">
              Não foi possível carregar os recebimentos.
            </p>
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Inbox className="h-6 w-6 mx-auto text-muted-foreground" aria-hidden="true" />
            {/* lista cortada e vazia NÃO confirma que não existe: a busca parou
                antes do fim dos 90 dias (PLANO-BRIZU 2.3h) */}
            <p className="text-sm text-muted-foreground" role="status">
              {query.data?.truncatedBy === "scan"
                ? doRamo(
                    "A busca parou antes de percorrer os 90 dias e não achou nada até ali. Refine a busca (por exemplo, pelo nome do cliente) para procurar o restante.",
                  )
                : query.data?.truncatedBy === "limit"
                  ? doRamo(
                      "Nenhum recebimento com esse filtro entre os 100 mais recentes. Refine a busca pelo nome do cliente ou pelo método para procurar nos 90 dias.",
                    )
                  : "Nenhum recebimento encontrado nos últimos 90 dias com os filtros atuais."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {visible.map((p) => (
              <div key={p.id} className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div
                    className={
                      p.status === "PAID"
                        ? "p-2 rounded-full bg-status-sucesso-bg text-status-sucesso-fg shrink-0"
                        : p.status === "CANCELED"
                          ? "p-2 rounded-full bg-destructive/10 text-destructive shrink-0"
                          : "p-2 rounded-full bg-status-aviso-bg text-status-aviso-fg shrink-0"
                    }
                    aria-hidden="true"
                  >
                    {p.status === "PAID" ? (
                      <ArrowUpRight className="h-4 w-4" />
                    ) : p.status === "CANCELED" ? (
                      <XCircle className="h-4 w-4" />
                    ) : (
                      <Clock className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold text-sm truncate">
                      {p.customer ?? doRamo("Cliente não identificado")}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      {formatDateTimeLocal(p.date, relogioDaLoja(shop))}
                      {p.paymentMethod ? ` • ${rotuloMetodoPagamento(p.paymentMethod)}` : ""}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-bold text-sm">{formatMoney((p.amountCents ?? 0) / 100)}</div>
                  <Badge
                    variant="outline"
                    className={
                      p.status === "PAID"
                        ? "text-xs bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/20"
                        : p.status === "CANCELED"
                          ? "text-xs bg-destructive/10 text-destructive border-destructive/20"
                          : "text-xs bg-status-aviso-bg text-status-aviso-fg border-status-aviso/20"
                    }
                  >
                    {STATUS_LABEL[p.status]}
                  </Badge>
                </div>
              </div>
            ))}
            {query.data?.truncatedBy === "scan" ? (
              <p className="p-3 text-center text-xs text-muted-foreground">
                A busca parou antes de percorrer os 90 dias: exibindo o que achou até ali. Refine a
                busca para procurar o restante.
              </p>
            ) : query.data?.truncatedBy === "limit" ? (
              <p className="p-3 text-center text-xs text-muted-foreground">
                Lista cortada: exibindo até 100 recebimentos, dos mais recentes. Refine a busca para
                ver outros.
              </p>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  );
}
