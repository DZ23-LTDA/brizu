import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { ListaOcultaAoSuporte } from "@/components/admin/lista-oculta-ao-suporte";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { formatCents } from "@/lib/comum/format";
import { reaisParaCentavos } from "@/lib/financeiro/dinheiro";
import { createFileRoute } from "@tanstack/react-router";
import { exemploDePremio } from "@/lib/loja/servicos-sugeridos";
import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Gift, Plus, Loader2, Trophy, Ticket } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { BuscaDeCliente } from "@/components/agenda/busca-de-cliente";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { cn } from "@/lib/utils";
import { useTextoAtrasado } from "@/hooks/use-texto-atrasado";
import {
  CLIENTES_NA_LISTA,
  TAMANHO_DA_BUSCA,
  consultarContasDeFidelidade,
} from "@/lib/clientes/busca-de-cliente";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useChaveDeIntencao } from "@/hooks/use-chave-de-intencao";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  redeemReward,
  listRedemptions,
  createLoyaltyReward,
  setRewardMinTier,
} from "@/lib/clientes/loyalty.functions";
import {
  exigeAgendamento,
  mensagemDeResgate,
  NIVEIS_AINDA_NAO_SOBEM,
  nivelAcimaDeBronze,
  nomeDoNivel,
  type Nivel,
} from "@/lib/clientes/loyalty-mensagens";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useRamosDaTela, useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/fidelidade")({
  head: () => ({ meta: [{ title: "Fidelidade — Brizu" }] }),
  component: LoyaltyPage,
});

const TIER_COLOR: Record<string, string> = {
  // cor de texto fixa por nível (o fundo é igual nos dois temas)
  bronze: "bg-nivel-bronze text-white",
  silver: "bg-nivel-prata text-marinho",
  gold: "bg-nivel-ouro text-marinho",
  vip: "bg-nivel-diamante text-marinho",
};

const TIPO_DA_RECOMPENSA: Record<string, string> = {
  discount: "Desconto",
  service: "Serviço de brinde",
  product: "Produto/brinde",
  cashback: "Cashback",
};

type Recompensa = {
  id: string;
  name: string;
  description: string | null;
  cost_points: number;
  cost_cashback_cents: number;
  discount_pct: number | null;
  min_tier: string;
  kind: string;
  service_id: string | null;
  active: boolean;
};

function LoyaltyPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();
  const setTierFn = useServerFn(setRewardMinTier);

  const contas = useBuscaNaFidelidade(shop?.id, CONTAS_NA_LISTA);

  const rewards = useQuery({
    queryKey: ["loyalty-rewards", shop?.id],
    enabled: !!shop?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("loyalty_rewards")
        .select(
          "id, name, description, cost_points, cost_cashback_cents, discount_pct, min_tier, kind, service_id, active",
        )
        .eq("shop_id", shop!.id)
        .order("cost_points");
      if (error) throw error;
      return (data ?? []) as Recompensa[];
    },
  });

  const mudarNivel = useMutation({
    mutationFn: (v: { rewardId: string; minTier: Nivel }) =>
      setTierFn({ data: { shopId: shop!.id, rewardId: v.rewardId, minTier: v.minTier } }),
    onSuccess: () => {
      toast.success(doRamo("Recompensa liberada para todos os clientes."));
      qc.invalidateQueries({ queryKey: ["loyalty-rewards", shop?.id] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Gift className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">Fidelidade & Clube VIP</h1>
      </div>

      <Tabs defaultValue="clientes">
        <TabsList>
          <TabsTrigger value="clientes">{doRamo("Clientes")}</TabsTrigger>
          <TabsTrigger value="recompensas">Recompensas</TabsTrigger>
          <TabsTrigger value="resgates">Resgates</TabsTrigger>
        </TabsList>

        <TabsContent value="clientes" className="mt-4">
          <Input
            className="mb-3 max-w-sm"
            aria-label={doRamo("Buscar cliente por nome ou telefone")}
            placeholder="Buscar por nome ou telefone"
            maxLength={TAMANHO_DA_BUSCA}
            value={contas.termo}
            onChange={(e) => contas.setTermo(e.target.value)}
          />
          {contas.erro ? (
            <AvisoDeErro
              className="mb-3"
              mensagem={doRamo("Não foi possível carregar os clientes da fidelidade.")}
              onTentar={contas.tentar}
              tentando={contas.buscando}
            />
          ) : null}
          <Card
            className={cn(
              "p-0 overflow-hidden",
              contas.erro && contas.clientes.length === 0 && "hidden",
            )}
          >
            {contas.carregando && (
              <div className="p-6 text-center">
                <Loader2 className="h-4 w-4 animate-spin mx-auto" />
              </div>
            )}
            {!contas.buscando && !contas.erro && contas.clientes.length === 0 && (
              <div className="p-8 text-center text-sm text-muted-foreground" role="status">
                {contas.termo
                  ? doRamo("Nenhum cliente encontrado.")
                  : doRamo("Nenhum cliente com saldo de pontos ainda.")}
              </div>
            )}
            <div className="divide-y divide-border">
              {contas.clientes.map((a) => (
                <div key={a.contaId} className="flex flex-wrap items-center gap-3 p-3">
                  <Trophy className="h-5 w-5 text-muted-foreground" />
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="font-medium">{a.name}</div>
                    <div className="text-xs text-muted-foreground">{a.phone ?? ""}</div>
                  </div>
                  <Badge className={TIER_COLOR[a.tier]}>{nomeDoNivel(a.tier)}</Badge>
                  <div className="basis-full text-right sm:basis-auto">
                    <div className="font-bold">{a.points} pts</div>
                    <div className="text-xs text-muted-foreground">
                      {formatCents(a.cashback_cents)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {contas.mais && (
              <p className="border-t border-border p-3 text-xs text-muted-foreground">
                {contas.termo
                  ? doRamo("Há mais clientes: continue digitando para achar.")
                  : `Mostrando ${CONTAS_NA_LISTA}, por pontos. Busque pelo nome ou telefone para achar os demais.`}
              </p>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="recompensas" className="mt-4 space-y-4">
          {shop && <NovaRecompensaForm key={shop.id} shopId={shop.id} />}
          <Card className="p-0 overflow-hidden">
            <div className="divide-y divide-border">
              {(rewards.data ?? []).map((r) => (
                <div key={r.id} className="p-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">{r.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {TIPO_DA_RECOMPENSA[r.kind] ?? r.kind}
                      {r.description ? `, ${r.description}` : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {/* os níveis ainda não sobem sozinhos (todo cliente é Bronze): recompensa
                        acima de Bronze é inalcançável; o dado não muda sem a dona pedir */}
                    {nivelAcimaDeBronze(r.min_tier) ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-md border border-status-aviso/60 bg-status-aviso/10 px-2 py-1 text-xs">
                        <span>
                          A partir do nível {nomeDoNivel(r.min_tier)}: só quem já tem esse nível
                          gravado alcança. Os níveis ainda não sobem sozinhos.
                        </span>
                        {/* pede confirmação: a tela não oferece mais o nível acima de Bronze,
                            então liberar não tem volta por aqui */}
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8"
                              disabled={mudarNivel.isPending}
                              aria-label={doRamo`Liberar para todos os clientes: ${r.name} (nível Bronze)`}
                            >
                              Liberar para todos
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Liberar “{r.name}” para todos?</AlertDialogTitle>
                              <AlertDialogDescription>
                                O nível mínimo passa de {nomeDoNivel(r.min_tier)}
                                {doRamo(
                                  " para Bronze: a recompensa passa a valer para todos os clientes, com o mesmo custo. Esta tela não volta ao nível anterior.",
                                )}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Manter como está</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() =>
                                  mudarNivel.mutate({ rewardId: r.id, minTier: "bronze" })
                                }
                              >
                                Liberar para todos
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    ) : null}
                    <div className="text-right">
                      <div className="font-bold">{resumoDaRecompensa(r)}</div>
                      {!r.active && (
                        <Badge variant="outline" className="text-xs">
                          inativa
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {(rewards.data?.length ?? 0) === 0 && (
                <div className="p-6 text-center text-sm text-muted-foreground">
                  Crie sua primeira recompensa acima.
                </div>
              )}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="resgates" className="mt-4">
          {emSuporte() && <ListaOcultaAoSuporte />}
          {shop && !emSuporte() && (
            <RedeemPanel
              // na troca de loja o painel recomeça (cliente, recompensa e chave da anterior somem)
              key={shop.id}
              shopId={shop.id}
              fuso={shop.timezone}
              rewards={(rewards.data ?? []).filter((r) => r.active)}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * A lista da aba Clientes mostra até este número; o resto, pela busca. 3661: a função
 * `brizu_contas_de_fidelidade` tem teto de contato em massa e devolve no máximo 50 (+1 para
 * sinalizar que há mais). Pedir mais que isso quebrava o aviso "há mais" (o servidor nunca
 * devolvia _quantas+1) e truncava a lista em ~50 SEM avisar; por isso a lista pede o próprio teto.
 */
const CONTAS_NA_LISTA = 50;

/** Contas de fidelidade da loja com busca no servidor; o resgate relê por invalidação. */
function useBuscaNaFidelidade(shopId: string | undefined, quantas: number) {
  // o texto é da loja em que foi digitado: na troca, a outra começa sem busca
  const [digitado, setDigitado] = useState({ loja: shopId, termo: "" });
  const termo = digitado.loja === shopId ? digitado.termo : "";
  const setTermo = (novo: string) => setDigitado({ loja: shopId, termo: novo });
  const atrasado = useTextoAtrasado(termo);
  const termoLido = termo ? atrasado : "";
  const consulta = useQuery({
    queryKey: ["loyalty-accounts", shopId, quantas, termoLido],
    enabled: !!shopId,
    queryFn: () => consultarContasDeFidelidade(shopId!, termoLido, quantas),
    // enquanto a busca nova chega, fica a anterior DA MESMA loja
    placeholderData: (anterior, consultaAnterior) =>
      consultaAnterior?.queryKey[1] === shopId ? anterior : undefined,
  });
  return {
    termo,
    setTermo,
    clientes: consulta.data?.contas ?? [],
    mais: consulta.data?.mais ?? false,
    carregando: consulta.isLoading,
    buscando: consulta.isFetching || termo !== termoLido,
    erro: consulta.isError,
    tentar: () => void consulta.refetch(),
  };
}

/** Custo e benefício reais da recompensa, por tipo (não só os pontos). */
function resumoDaRecompensa(r: {
  kind: string;
  cost_points: number;
  cost_cashback_cents?: number;
  discount_pct?: number | null;
}): string {
  const partes: string[] = [];
  if (r.cost_points > 0) partes.push(`${r.cost_points} pts`);
  if ((r.cost_cashback_cents ?? 0) > 0) {
    partes.push(`${formatCents(r.cost_cashback_cents ?? 0)} em cashback`);
  }
  if (r.kind === "discount" && r.discount_pct) partes.push(`${r.discount_pct}% de desconto`);
  return partes.join(", ") || "sem custo";
}
type TipoDeRecompensa = "discount" | "service" | "product" | "cashback";

/** Centavos do valor digitado ("1.234,56", "R$ 12,50", "12.5"); ambíguo ou inválido vira NaN. */
const centavos = reaisParaCentavos;
/** Mesmo teto do servidor (createLoyaltyReward): até R$ 1.000.000,00. */
const MAX_CASHBACK_CENTAVOS = 100_000_000;
function valorDeCashbackAceito(c: number): boolean {
  return Number.isInteger(c) && c >= 0 && c <= MAX_CASHBACK_CENTAVOS;
}

function NovaRecompensaForm({ shopId }: { shopId: string }) {
  const exemplo = exemploDePremio(useRamosDaTela());
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const createFn = useServerFn(createLoyaltyReward);
  const [kind, setKind] = useState<TipoDeRecompensa>("discount");
  const [name, setName] = useState("");
  const [points, setPoints] = useState("100");
  const [pct, setPct] = useState("10");
  const [serviceId, setServiceId] = useState("");
  const [cashback, setCashback] = useState("");
  // uma chave por intenção de criar: o retry (resposta perdida, duplo clique)
  // leva a mesma chave e o servidor devolve a recompensa já criada
  const chave = useChaveDeIntencao();
  // mudar qualquer campo é outra intenção (outra recompensa)
  useEffect(() => {
    chave.nova();
  }, [chave, kind, name, points, pct, serviceId, cashback]);

  // serviços ativos desta loja (para o brinde); o servidor confere de novo
  const servicos = useQuery({
    queryKey: ["loyalty-servicos", shopId],
    enabled: kind === "service",
    queryFn: async () => {
      const { data, error } = await supabase
        .from("services")
        .select("id, name")
        .eq("shop_id", shopId)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string }>;
    },
  });

  const criar = useMutation({
    mutationFn: () => {
      const base = {
        shopId,
        name: name.trim(),
        // os níveis ainda não sobem sozinhos: toda recompensa nova vale para todos (Bronze)
        minTier: "bronze" as const,
        costPoints: Math.max(0, Math.round(Number(points) || 0)),
        idempotencyKey: chave.atual(),
      };
      if (kind === "discount")
        return createFn({ data: { ...base, kind, discountPct: Number(pct) } });
      if (kind === "service") return createFn({ data: { ...base, kind, serviceId } });
      // dinheiro só sai daqui como inteiro conferido; o botão já trava, isto é a última barreira
      const valor = cashback.trim() ? centavos(cashback) : 0;
      if (!valorDeCashbackAceito(valor) || (kind === "cashback" && valor < 1)) {
        return Promise.reject(new Error("Confira o valor em reais (formato 1.234,56)."));
      }
      return createFn({ data: { ...base, kind, costCashbackCents: valor } });
    },
    onSuccess: () => {
      toast.success("Recompensa criada");
      chave.nova();
      // a próxima começa do zero (nada herdado da que acabou de ser criada)
      setKind("discount");
      setName("");
      setPoints("100");
      setPct("10");
      setCashback("");
      setServiceId("");
      qc.invalidateQueries({ queryKey: ["loyalty-rewards", shopId] });
    },
    onError: (e: Error) =>
      toast.error(
        // erro de validação do servidor chega como lista técnica: vira frase
        e.message.trim().startsWith("[")
          ? "Confira os campos da recompensa (tipo, valores e nível)."
          : mensagemDeErroParaTela(e, "Não foi possível salvar a recompensa. Tente de novo."),
      ),
  });

  // valor digitado que não dá para ler sem adivinhar ("1,234", "12abc"): trava e explica,
  // nunca grava um valor diferente do que a dona quis
  const cashbackInvalido =
    (kind === "product" || kind === "cashback") &&
    cashback.trim() !== "" &&
    !valorDeCashbackAceito(centavos(cashback));
  const faltaCampo =
    !name.trim() ||
    cashbackInvalido ||
    (kind === "discount" &&
      !(Number.isInteger(Number(pct)) && Number(pct) >= 1 && Number(pct) <= 100)) ||
    (kind === "product" && !(Math.round(Number(points) || 0) >= 1 || centavos(cashback) >= 1)) ||
    (kind === "service" && !serviceId) ||
    (kind === "cashback" && !(centavos(cashback) >= 1)) ||
    ((kind === "discount" || kind === "service") && !(Math.round(Number(points) || 0) >= 1));

  return (
    <Card className="p-4 space-y-3">
      <p className="text-sm text-muted-foreground">{doRamo(NIVEIS_AINDA_NAO_SOBEM)}</p>
      {/* travado enquanto a criação está em voo: a resposta não apaga um rascunho novo */}
      <fieldset disabled={criar.isPending} className="contents">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <div className="md:col-span-2">
            <Label htmlFor="recompensa-nome">Nome</Label>
            <Input
              id="recompensa-nome"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={exemplo}
            />
          </div>
          <div>
            <Label>Tipo</Label>
            <Select
              value={kind}
              onValueChange={(v) => {
                if (v === "discount" || v === "service" || v === "product" || v === "cashback") {
                  // cada tipo começa limpo: nada de custo herdado de outro tipo
                  setKind(v);
                  setCashback("");
                  setServiceId("");
                  setPoints(v === "cashback" ? "0" : "100");
                }
              }}
            >
              <SelectTrigger aria-label="Tipo da nova recompensa">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["discount", "service", "product", "cashback"] as const).map((k) => (
                  <SelectItem key={k} value={k}>
                    {TIPO_DA_RECOMPENSA[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {kind !== "cashback" && (
            <div>
              <Label htmlFor="recompensa-custo">Custo (pts)</Label>
              <Input
                id="recompensa-custo"
                type="number"
                min={0}
                value={points}
                onChange={(e) => setPoints(e.target.value)}
              />
            </div>
          )}
          {kind === "discount" && (
            <div>
              <Label htmlFor="recompensa-pct">Desconto (%)</Label>
              <Input
                id="recompensa-pct"
                type="number"
                step={1}
                min={1}
                max={100}
                value={pct}
                onChange={(e) => setPct(e.target.value)}
              />
            </div>
          )}
          {kind === "service" && (
            <div className="md:col-span-2">
              <Label>Serviço de brinde</Label>
              <Select value={serviceId} onValueChange={setServiceId}>
                <SelectTrigger aria-label="Serviço de brinde">
                  <SelectValue placeholder="Selecione o serviço" />
                </SelectTrigger>
                <SelectContent>
                  {(servicos.data ?? []).map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {(kind === "product" || kind === "cashback") && (
            <div>
              <Label htmlFor="recompensa-cashback">
                {kind === "cashback"
                  ? "Valor de cashback (R$)"
                  : "Custo em cashback (R$, opcional)"}
              </Label>
              <Input
                id="recompensa-cashback"
                inputMode="decimal"
                value={cashback}
                onChange={(e) => setCashback(e.target.value)}
                placeholder="0,00"
                aria-invalid={cashbackInvalido || undefined}
                aria-describedby={cashbackInvalido ? "recompensa-cashback-erro" : undefined}
              />
              {cashbackInvalido && (
                <p id="recompensa-cashback-erro" className="mt-1 text-xs text-destructive">
                  Use o formato 1.234,56 (até 2 casas depois da vírgula e até R$ 1.000.000,00).
                </p>
              )}
            </div>
          )}
          <div className="flex items-end">
            <Button onClick={() => criar.mutate()} disabled={faltaCampo || criar.isPending}>
              <Plus className="h-4 w-4 mr-1" /> Adicionar
            </Button>
          </div>
        </div>
      </fieldset>
      <p className="text-xs text-muted-foreground">
        {kind === "discount" || kind === "service"
          ? doRamo(
              "Desconto e serviço de brinde só valem aplicados a um agendamento ativo do cliente.",
            )
          : kind === "product"
            ? "Produto ou brinde entregue no balcão."
            : doRamo("O cliente usa o saldo de cashback dele.")}
      </p>
    </Card>
  );
}
type AgendamentoDoCliente = {
  id: string;
  starts_at: string;
  service_id: string | null;
  price: number | null;
  services: { name: string | null } | null;
};

function RedeemPanel({
  fuso,
  shopId,
  rewards,
}: {
  shopId: string;
  /** shops.timezone: as datas são as da loja */
  fuso: string;
  rewards: Array<
    Pick<
      Recompensa,
      | "id"
      | "name"
      | "cost_points"
      | "cost_cashback_cents"
      | "discount_pct"
      | "min_tier"
      | "kind"
      | "service_id"
    >
  >;
}) {
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const redeemFn = useServerFn(redeemReward);
  const listFn = useServerFn(listRedemptions);
  const contas = useBuscaNaFidelidade(shopId, CLIENTES_NA_LISTA);
  const [escolhido, setEscolhido] = useState<{ id: string; name: string } | null>(null);
  const clientId = escolhido?.id ?? "";
  const [rewardId, setRewardId] = useState("");
  const [appointmentId, setAppointmentId] = useState("");
  // uma chave por intenção de resgate: o retry (resposta perdida, clique
  // repetido) leva a mesma chave e o servidor não debita de novo
  const chave = useChaveDeIntencao();
  const campoDaBusca = useRef<HTMLInputElement>(null);

  const recompensa = rewards.find((r) => r.id === rewardId) ?? null;
  const precisaDeAgendamento = exigeAgendamento(recompensa?.kind);

  const list = useQuery({
    queryKey: ["loyalty-redemptions", shopId],
    queryFn: () => listFn({ data: { shopId, limit: 50 } }),
  });

  // Desconto e serviço só valem num agendamento ATIVO do cliente, que ainda não
  // terminou e tem valor (a RPC confere de novo; aqui é só a lista para escolher).
  // Brinde de serviço: só agendamento do mesmo serviço da recompensa.
  const agendamentos = useQuery({
    queryKey: ["loyalty-agendamentos", shopId, clientId, recompensa?.kind, recompensa?.service_id],
    enabled: !!clientId && precisaDeAgendamento,
    queryFn: async () => {
      let consulta = supabase
        .from("appointments")
        .select("id, starts_at, service_id, price, services(name)")
        .eq("shop_id", shopId)
        .eq("client_id", clientId)
        .in("status", ["pending", "confirmed"])
        .gt("ends_at", new Date().toISOString())
        .gt("price", 0)
        .order("starts_at", { ascending: true })
        .limit(20);
      if (recompensa?.kind === "service" && recompensa.service_id) {
        consulta = consulta.eq("service_id", recompensa.service_id);
      }
      const { data, error } = await consulta;
      if (error) throw error;
      return (data ?? []) as unknown as AgendamentoDoCliente[];
    },
  });
  const opcoes = agendamentos.data ?? [];

  const redeem = useMutation({
    mutationFn: () =>
      redeemFn({
        data: {
          shopId,
          clientId,
          rewardId,
          appointmentId: precisaDeAgendamento ? appointmentId || undefined : undefined,
          idempotencyKey: chave.atual(),
        },
      }),
    onSuccess: () => {
      chave.nova();
      toast.success("Resgate realizado");
      setEscolhido(null);
      setRewardId("");
      setAppointmentId("");
      qc.invalidateQueries({ queryKey: ["loyalty-redemptions", shopId] });
      qc.invalidateQueries({ queryKey: ["loyalty-accounts", shopId] });
      // o resgate muda o valor do agendamento: a lista é relida
      qc.invalidateQueries({ queryKey: ["loyalty-agendamentos", shopId] });
    },
    onError: (e: Error) => toast.error(mensagemDeResgate(e.message, doRamo)),
  });

  const podeResgatar =
    !!clientId && !!rewardId && (!precisaDeAgendamento || !!appointmentId) && !redeem.isPending;

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2">
          <div>
            <Label onClick={() => campoDaBusca.current?.focus()}>{doRamo("Cliente")}</Label>
            <BuscaDeCliente
              busca={contas}
              campoRef={campoDaBusca}
              escolhido={escolhido}
              onEscolher={(c) => {
                if (c.id === clientId) return;
                chave.nova();
                setEscolhido({ id: c.id, name: c.name });
                setAppointmentId("");
              }}
              detalhe={(c) => `${c.points} pts, ${nomeDoNivel(c.tier)}`}
            />
            {contas.erro ? (
              <AvisoDeErro
                mensagem={doRamo("Não foi possível carregar os clientes da fidelidade.")}
                onTentar={contas.tentar}
                tentando={contas.buscando}
              />
            ) : null}
          </div>
          <div>
            <Label>Recompensa</Label>
            <Select
              value={rewardId}
              onValueChange={(v) => {
                chave.nova();
                setRewardId(v);
                setAppointmentId("");
              }}
            >
              <SelectTrigger aria-label="Recompensa">
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {rewards.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name} ({resumoDaRecompensa(r)}, a partir de {nomeDoNivel(r.min_tier)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button onClick={() => redeem.mutate()} disabled={!podeResgatar}>
              {redeem.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <Ticket className="h-4 w-4 mr-1" /> Resgatar
                </>
              )}
            </Button>
          </div>
        </div>

        {precisaDeAgendamento && (
          <div>
            <Label>Agendamento</Label>
            <p className="mb-1 text-xs text-muted-foreground">
              {doRamo(
                "Desconto e serviço de brinde só valem aplicados a um agendamento ativo do cliente",
              )}
              {recompensa?.kind === "service" ? ", do mesmo serviço da recompensa" : ""}.
            </p>
            {!clientId ? (
              <p className="text-sm text-muted-foreground">
                {doRamo("Escolha o cliente primeiro.")}
              </p>
            ) : agendamentos.isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-label="Carregando agendamentos" />
            ) : agendamentos.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {doRamo("Não foi possível carregar os agendamentos do cliente.")}
              </p>
            ) : opcoes.length === 0 ? (
              <p role="status" className="text-sm">
                {doRamo(
                  "O cliente não tem agendamento ativo que aceite esta recompensa. Agende antes de resgatar.",
                )}
              </p>
            ) : (
              <Select
                value={appointmentId}
                onValueChange={(v) => {
                  chave.nova();
                  setAppointmentId(v);
                }}
              >
                <SelectTrigger aria-label="Agendamento">
                  <SelectValue placeholder="Selecione o agendamento" />
                </SelectTrigger>
                <SelectContent>
                  {opcoes.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {formatDateTimeLocal(a.starts_at, fuso)}
                      {a.services?.name ? `, ${a.services.name}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="divide-y divide-border">
          {(list.data ?? []).map((r) => (
            <div key={r.id} className="p-3 flex items-center justify-between">
              <div>
                <div className="font-medium">{r.reward?.name ?? "—"}</div>
                <div className="text-xs text-muted-foreground">
                  {r.client?.name ?? "—"}, {formatDateTimeLocal(r.created_at, fuso)}
                </div>
              </div>
              <Badge variant="outline">{r.points_spent} pts</Badge>
            </div>
          ))}
          {(list.data?.length ?? 0) === 0 && (
            <div className="p-6 text-center text-sm text-muted-foreground">
              Nenhum resgate ainda.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
