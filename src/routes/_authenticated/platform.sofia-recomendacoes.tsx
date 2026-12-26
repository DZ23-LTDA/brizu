// Sofia Manager — Recommendation Review Queue UI (PR-040).
//
// Administrative-only screen. NO PII fields, NO automation, NO customer
// outreach. Allows authorized reviewers to transition recommendation status
// via `updateSofiaActionRecommendationStatus` (PR-039).

import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  listSofiaActionRecommendations,
  type RecommendationRow,
} from "@/lib/sofia/sofia-action-review-list.functions";
import { updateSofiaActionRecommendationStatus } from "@/lib/sofia/sofia-action-review.functions";
import {
  rotulo,
  ACAO_DA_SOFIA,
  MOMENTO,
  PRIORIDADE,
  RISCO,
  SITUACAO_DA_RECOMENDACAO,
} from "@/lib/comum/rotulos";

export const Route = createFileRoute("/_authenticated/platform/sofia-recomendacoes")({
  component: SofiaRecommendationsQueuePage,
});

type StatusFilter = "" | "recommended" | "completed" | "dismissed" | "expired";
type PriorityFilter = "" | "low" | "medium" | "high" | "critical";
type HumanFilter = "" | "yes" | "no";

const REASON_BY_STATUS: Record<
  "completed" | "dismissed" | "expired",
  { value: string; label: string }
> = {
  completed: { value: "completed_action_taken", label: "Concluir" },
  dismissed: { value: "dismissed_not_relevant", label: "Descartar" },
  expired: { value: "expired_window_passed", label: "Expirar" },
};

function priorityVariant(p: string | null): "default" | "secondary" | "destructive" | "outline" {
  if (p === "critical") return "destructive";
  if (p === "high") return "default";
  if (p === "medium") return "secondary";
  return "outline";
}

function statusVariant(s: string): "default" | "secondary" | "destructive" | "outline" {
  if (s === "recommended") return "default";
  if (s === "completed") return "secondary";
  if (s === "dismissed") return "outline";
  return "outline";
}

function SofiaRecommendationsQueuePage() {
  const [status, setStatus] = useState<StatusFilter>("recommended");
  const [priority, setPriority] = useState<PriorityFilter>("");
  const [actionType, setActionType] = useState("");
  const [requiresHuman, setRequiresHuman] = useState<HumanFilter>("");
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");

  const listFn = useServerFn(listSofiaActionRecommendations);
  const updateFn = useServerFn(updateSofiaActionRecommendationStatus);
  const qc = useQueryClient();

  const filters = {
    status: status || null,
    priority: priority || null,
    actionType: actionType.trim() || null,
    requiresHuman: requiresHuman === "yes" ? true : requiresHuman === "no" ? false : null,
    createdFrom: createdFrom ? new Date(createdFrom).toISOString() : null,
    createdTo: createdTo ? new Date(createdTo).toISOString() : null,
  };

  const queryKey = [
    "sofia-recomendacoes",
    status,
    priority,
    actionType,
    requiresHuman,
    createdFrom,
    createdTo,
  ];

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey,
    queryFn: () => listFn({ data: filters }),
    staleTime: 30_000,
  });

  const mutation = useMutation({
    mutationFn: async (input: {
      recommendationId: string;
      newStatus: "completed" | "dismissed" | "expired";
    }) => {
      const reason = REASON_BY_STATUS[input.newStatus].value as
        | "completed_action_taken"
        | "dismissed_not_relevant"
        | "expired_window_passed";
      return updateFn({
        data: {
          recommendationId: input.recommendationId,
          newStatus: input.newStatus,
          reasonCode: reason,
          reviewSource: "dashboard",
        },
      });
    },
    onSuccess: (res) => {
      if (res.ok) {
        toast.success("Recomendação atualizada");
        qc.invalidateQueries({ queryKey: ["sofia-recomendacoes"] });
      } else {
        toast.error(`Falha: ${res.code}`);
      }
    },
    onError: () => toast.error("Erro ao atualizar recomendação"),
  });

  const rows: RecommendationRow[] = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Fila de Recomendações Sofia</h1>
        <p className="text-sm text-muted-foreground">
          Revisão administrativa das recomendações geradas pela Relationship Engine. Apenas dados
          agregados; nenhuma informação pessoal de clientes é exibida.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Filtros</CardTitle>
          <CardDescription>Refine a fila por status, prioridade ou janela.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-6">
            <select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as StatusFilter)}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm any-pointer-coarse:min-h-11"
            >
              <option value="">Status: todos</option>
              <option value="recommended">Recomendado</option>
              <option value="completed">Concluído</option>
              <option value="dismissed">Descartado</option>
              <option value="expired">Expirado</option>
            </select>
            <select
              aria-label="Prioridade"
              value={priority}
              onChange={(e) => setPriority(e.target.value as PriorityFilter)}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm any-pointer-coarse:min-h-11"
            >
              <option value="">Prioridade: todas</option>
              <option value="critical">Crítica</option>
              <option value="high">Alta</option>
              <option value="medium">Média</option>
              <option value="low">Baixa</option>
            </select>
            <Input
              aria-label="Tipo de ação"
              placeholder="action_type"
              value={actionType}
              onChange={(e) => setActionType(e.target.value)}
            />
            <select
              aria-label="Exige humano"
              value={requiresHuman}
              onChange={(e) => setRequiresHuman(e.target.value as HumanFilter)}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm any-pointer-coarse:min-h-11"
            >
              <option value="">Humano: todos</option>
              <option value="yes">Requer humano</option>
              <option value="no">Automático</option>
            </select>
            <Input
              type="date"
              aria-label="Criado a partir de"
              value={createdFrom}
              onChange={(e) => setCreatedFrom(e.target.value)}
            />
            <Input
              type="date"
              aria-label="Criado até"
              value={createdTo}
              onChange={(e) => setCreatedTo(e.target.value)}
            />
          </div>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="outline" onClick={() => refetch()}>
              Atualizar
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setStatus("recommended");
                setPriority("");
                setActionType("");
                setRequiresHuman("");
                setCreatedFrom("");
                setCreatedTo("");
              }}
            >
              Limpar filtros
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recomendações ({rows.length})</CardTitle>
          <CardDescription>
            Transições válidas: recomendado → concluído | descartado | expirado.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Carregando…</p>
          ) : isError ? (
            <p className="text-sm text-destructive">Erro ao carregar recomendações.</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nenhuma recomendação encontrada para os filtros atuais.
            </p>
          ) : (
            <Table rotuloDaRolagem="Recomendações da Sofia">
              <TableHeader>
                <TableRow>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Prioridade</TableHead>
                  <TableHead>Confiança</TableHead>
                  <TableHead>Risco</TableHead>
                  <TableHead>Momento</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Criada em</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const isPending = r.status === "recommended";
                  const isMutating =
                    mutation.isPending && mutation.variables?.recommendationId === r.id;
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="text-xs">
                        {rotulo(ACAO_DA_SOFIA, r.action_type)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={priorityVariant(r.priority)}>
                          {rotulo(PRIORIDADE, r.priority)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {typeof r.confidence === "number" ? r.confidence.toFixed(1) : "—"}
                      </TableCell>
                      <TableCell className="text-xs">{rotulo(RISCO, r.churn_risk)}</TableCell>
                      <TableCell className="text-xs">
                        {rotulo(MOMENTO, r.suggested_timing)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(r.status)}>
                          {rotulo(SITUACAO_DA_RECOMENDACAO, r.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {new Date(r.created_at).toLocaleString("pt-BR")}
                      </TableCell>
                      <TableCell className="text-right">
                        {isPending ? (
                          <div className="flex justify-end gap-1">
                            <Button
                              size="sm"
                              variant="default"
                              disabled={isMutating}
                              onClick={() =>
                                mutation.mutate({
                                  recommendationId: r.id,
                                  newStatus: "completed",
                                })
                              }
                            >
                              Concluir
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isMutating}
                              onClick={() =>
                                mutation.mutate({
                                  recommendationId: r.id,
                                  newStatus: "dismissed",
                                })
                              }
                            >
                              Descartar
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={isMutating}
                              onClick={() =>
                                mutation.mutate({
                                  recommendationId: r.id,
                                  newStatus: "expired",
                                })
                              }
                            >
                              Expirar
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
