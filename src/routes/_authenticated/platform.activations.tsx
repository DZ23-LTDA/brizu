import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import {
  Ban,
  Building2,
  CheckCircle2,
  CircleAlert,
  Link2,
  Search,
  Send,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getPreRegistrationMetrics,
  listPreRegistrations,
} from "@/lib/plataforma/pre-registration.server";
import { getBarberCatalogMetrics, updateCatalogReview } from "@/lib/loja/barber-catalog.server";
import { EmitirConvite } from "@/components/platform/emitir-convite";
import { IndicacoesEntreEstabelecimentos } from "@/components/platform/indicacoes-entre-estabelecimentos";
import { PedidosDeReivindicacao } from "@/components/platform/pedidos-de-reivindicacao";
import {
  rotulo,
  IDENTIDADE,
  PRONTIDAO,
  PRE_CADASTRO,
  CATALOGO,
  PROCEDENCIA,
} from "@/lib/comum/rotulos";

type Row = {
  id: string;
  name: string;
  status: string;
  readiness: string;
  /** versão do convite (20261124002080): a emissão manda a que a tela viu */
  invite_version: number;
  identity_classification: string;
  phone_e164: string | null;
  email: string | null;
  city: string | null;
  state: string | null;
  validation_issues: string[];
  slug: string;
  catalog_classification:
    | "NOT_REVIEWED"
    | "READY_FOR_CATALOG"
    | "NEEDS_REVIEW"
    | "DUPLICATE"
    | "INVALID";
  provenance_status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
  catalog_visible: boolean;
  seo_indexable: boolean;
  claimed_shop_id: string | null;
  ownership_verified_at: string | null;
  published_at: string | null;
};

export const Route = createFileRoute("/_authenticated/platform/activations")({
  component: ActivationsPage,
});

function Metric({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: number;
  icon: typeof Building2;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-bold">{value.toLocaleString("pt-BR")}</p>
        </div>
        <Icon className="size-5 text-primary" />
      </div>
    </Card>
  );
}

function ActivationsPage() {
  const metricsFn = useServerFn(getPreRegistrationMetrics);
  const listFn = useServerFn(listPreRegistrations);
  const catalogMetricsFn = useServerFn(getBarberCatalogMetrics);
  const updateReviewFn = useServerFn(updateCatalogReview);
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [page, setPage] = useState(0);

  const metricsQuery = useQuery({
    queryKey: ["pre-registration-metrics"],
    queryFn: () => metricsFn(),
  });
  const rowsQuery = useQuery({
    queryKey: ["pre-registrations", page, submittedSearch],
    queryFn: () => listFn({ data: { page, page_size: 50, search: submittedSearch || undefined } }),
  });
  const catalogMetricsQuery = useQuery({
    queryKey: ["barber-catalog-metrics"],
    queryFn: () => catalogMetricsFn(),
  });
  const reviewMutation = useMutation({
    mutationFn: updateReviewFn,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["pre-registrations"] }),
        queryClient.invalidateQueries({ queryKey: ["barber-catalog-metrics"] }),
      ]);
    },
  });
  const metrics = metricsQuery.data ?? {};
  const catalogMetrics = catalogMetricsQuery.data ?? {};
  const rows = (rowsQuery.data?.rows ?? []) as unknown as Row[];
  const total = rowsQuery.data?.total ?? 0;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold">Ativações de estabelecimentos</h1>
          <p className="text-sm text-muted-foreground">
            Pré-cadastros separados de tenants ativos, com revisão e reivindicação auditável.
          </p>
        </div>
        <Badge variant="outline" className="w-fit gap-2 border-destructive/40 text-destructive">
          <Ban className="size-3.5" />
          Campanhas desativadas
        </Badge>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <Metric label="Importados" value={Number(metrics.total ?? 0)} icon={Building2} />
        <Metric label="Prontos" value={Number(metrics.ready_for_invite ?? 0)} icon={CheckCircle2} />
        <Metric label="Convidados" value={Number(metrics.invited ?? 0)} icon={Send} />
        <Metric label="Abertos" value={Number(metrics.opened ?? 0)} icon={Link2} />
        <Metric label="Reivindicados" value={Number(metrics.claimed ?? 0)} icon={ShieldCheck} />
        <Metric
          label="Revisar"
          value={Number(metrics.needs_review ?? 0) + Number(metrics.incomplete ?? 0)}
          icon={CircleAlert}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <Metric
          label="Ready for catalog"
          value={Number(catalogMetrics.ready_for_catalog ?? 0)}
          icon={CheckCircle2}
        />
        <Metric
          label="Catalog visible"
          value={Number(catalogMetrics.visible_in_catalog ?? 0)}
          icon={Building2}
        />
        <Metric
          label="SEO indexable"
          value={Number(catalogMetrics.seo_indexable ?? 0)}
          icon={Link2}
        />
        <Metric
          label="Needs review"
          value={Number(catalogMetrics.needs_review ?? 0)}
          icon={CircleAlert}
        />
        <Metric label="Duplicates" value={Number(catalogMetrics.duplicates ?? 0)} icon={Ban} />
        <Metric
          label="Claim ready"
          value={Number(catalogMetrics.claim_ready ?? 0)}
          icon={ShieldCheck}
        />
      </div>

      <PedidosDeReivindicacao />
      <IndicacoesEntreEstabelecimentos />

      <Card className="p-4">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar por nome ou telefone"
              className="pl-9"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  setPage(0);
                  setSubmittedSearch(search.trim());
                }
              }}
            />
          </div>
          <Button
            variant="outline"
            onClick={() => {
              setPage(0);
              setSubmittedSearch(search.trim());
            }}
          >
            Buscar
          </Button>
        </div>
        <div className="overflow-x-auto">
          <Table rotuloDaRolagem="Estabelecimentos para ativar">
            <TableHeader>
              <TableRow>
                <TableHead>Estabelecimento</TableHead>
                <TableHead>Local</TableHead>
                <TableHead>Contato</TableHead>
                <TableHead>Identidade</TableHead>
                <TableHead>Prontidão</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Catálogo</TableHead>
                <TableHead>SEO</TableHead>
                <TableHead>Claim</TableHead>
                <TableHead>Pendências</TableHead>
                <TableHead>Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="min-w-52 font-medium">{row.name}</TableCell>
                  <TableCell>{[row.city, row.state].filter(Boolean).join("/") || "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {row.phone_e164 || row.email || "—"}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={row.identity_classification === "UNIQUE" ? "outline" : "secondary"}
                    >
                      {rotulo(IDENTIDADE, row.identity_classification)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={row.readiness === "READY" ? "default" : "outline"}>
                      {rotulo(PRONTIDAO, row.readiness)}
                    </Badge>
                  </TableCell>
                  <TableCell>{rotulo(PRE_CADASTRO, row.status)}</TableCell>
                  <TableCell>
                    <div className="space-y-1">
                      <Badge variant={row.catalog_visible ? "default" : "outline"}>
                        {row.catalog_visible
                          ? "Visível no catálogo"
                          : rotulo(CATALOGO, row.catalog_classification)}
                      </Badge>
                      <div className="text-xs text-muted-foreground">
                        {rotulo(PROCEDENCIA, row.provenance_status)}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {row.seo_indexable ? "Aparece no Google" : "Fora do Google"}
                  </TableCell>
                  <TableCell>
                    {row.claimed_shop_id
                      ? row.ownership_verified_at
                        ? "Verificado"
                        : "Assumido"
                      : "Sem dono"}
                    {row.published_at ? " · PUBLISHED" : ""}
                  </TableCell>
                  <TableCell
                    className="max-w-64 truncate text-xs text-muted-foreground"
                    title={(row.validation_issues ?? []).join(", ")}
                  >
                    {(row.validation_issues ?? []).slice(0, 3).join(", ") || "Nenhuma"}
                  </TableCell>
                  <TableCell>
                    <div className="flex min-w-60 flex-wrap gap-2">
                      <EmitirConvite
                        cadastro={row}
                        aoAtualizarLista={() => {
                          void queryClient.invalidateQueries({ queryKey: ["pre-registrations"] });
                          void queryClient.invalidateQueries({
                            queryKey: ["pre-registration-metrics"],
                          });
                        }}
                      />
                      {row.catalog_visible ? (
                        <Button asChild size="sm" variant="outline">
                          <a href={`/${row.slug}`} target="_blank" rel="noreferrer">
                            Visualizar
                          </a>
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reviewMutation.isPending}
                        onClick={() =>
                          reviewMutation.mutate({
                            data: {
                              id: row.id,
                              classification: row.catalog_classification,
                              provenance: row.provenance_status,
                              catalogVisible: false,
                              seoIndexable: false,
                              notes: "Ocultado manualmente no painel de ativações.",
                            },
                          })
                        }
                      >
                        Ocultar
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reviewMutation.isPending}
                        onClick={() =>
                          reviewMutation.mutate({
                            data: {
                              id: row.id,
                              classification: "NEEDS_REVIEW",
                              provenance: "PENDING_REVIEW",
                              catalogVisible: false,
                              seoIndexable: false,
                              notes: "Marcado para revisão no painel de ativações.",
                            },
                          })
                        }
                      >
                        Marcar revisão
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {!rowsQuery.isLoading && rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={12} className="py-8 text-center text-muted-foreground">
                    Nenhum pré-cadastro encontrado.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
          <span>{total.toLocaleString("pt-BR")} registros</span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page === 0}
              onClick={() => setPage((value) => Math.max(0, value - 1))}
            >
              Anterior
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={(page + 1) * 50 >= total}
              onClick={() => setPage((value) => value + 1)}
            >
              Próxima
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
