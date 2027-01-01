import { createFileRoute } from "@tanstack/react-router";
import { textoDoPreco } from "@/lib/agenda/valor-do-servico";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Receipt, CheckCircle2, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { AVISO_FORMATO_REAIS, centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { previstoAoFechar, valorDaComanda } from "@/lib/financeiro/comanda-valores";
import {
  contaDaRecusa,
  FORMAS_DO_BALCAO,
  faltaEmDinheiro,
  formasDasPartes,
  somaDaForma,
  trocoDe,
  type ContaDoBanco,
  type Formas,
  type Parte,
} from "@/lib/financeiro/formas-de-pagamento";
import {
  gorjetasDasPartes,
  TEXTOS_DA_GORJETA,
  type ParteDaGorjeta,
} from "@/lib/financeiro/gorjetas";
import { lerDevolucoes } from "@/lib/financeiro/devolver-no-balcao";
import { caixaEstaFechado, DINHEIRO_FORA_DO_CAIXA } from "@/lib/financeiro/turnos-do-caixa";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { mensagemDoErro, mensagemDoMotivo } from "@/lib/financeiro/comanda-acoes";
import { contaComOnline, lerPagoOnline } from "@/lib/financeiro/pago-online-na-comanda";
import { pedeQuemFez, quantosSemQuemFez, repeteOAgendado } from "@/lib/financeiro/quem-fez";
import { TEXTOS_DO_ONLINE } from "@/lib/financeiro/textos-do-pago-online";
import {
  AVISO_SUSPENSO_NAO_FECHA_COMANDA,
  MOTIVO_SUSPENSO_NAO_FECHA_COMANDA,
} from "@/lib/loja/loja-somente-leitura";
import {
  abrirComandaDoAtendimento,
  atendimentosDeHojeSemComanda,
  type AtendimentoSemComanda,
} from "@/lib/financeiro/abrir-comanda";
import {
  chaveDosProdutosAVenda,
  faltaNoEstoque,
  produtosAVenda,
  quantidade,
} from "@/lib/loja/venda-de-produto";
import { AdicionarProduto, type ProdutoEscolhido } from "@/components/comandas/adicionar-produto";
import { EscolherAtendimento } from "@/components/comandas/escolher-atendimento";
import { ComprovanteDaEquipe } from "@/components/agenda/comprovante-da-equipe";
import { DevolucoesDaComanda } from "@/components/comandas/devolucoes-da-comanda";
import { ReciboDaComanda } from "@/components/comandas/recibo-da-comanda";
import { AbrirOCaixa } from "@/components/caixa/abrir-o-caixa";
import { CaixaFechadoNaComanda } from "@/components/caixa/caixa-fechado-na-comanda";
import { EditorDeFormas } from "@/components/comandas/editor-de-formas";
import { RecebidoEmDinheiro } from "@/components/comandas/recebido-em-dinheiro";
import { EditorDeGorjeta } from "@/components/gorjetas/editor-de-gorjeta";
import { FormasDaComanda } from "@/components/comandas/formas-da-comanda";
import { QuemFez } from "@/components/comandas/quem-fez";
import { NotaDaComanda } from "@/components/comandas/nota-da-comanda";
import { PrecosDiferentes } from "@/components/comandas/precos-diferentes";
import { JaCobertoPeloClube } from "@/components/clube/ja-coberto-pelo-clube";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { rotulo, TIPO_DE_ITEM } from "@/lib/comum/rotulos";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/comandas")({
  head: () => ({ meta: [{ title: "Comandas — Brizu" }] }),
  // "Abrir comanda" em Hoje e na Agenda chega com a comanda já escolhida
  validateSearch: (s: Record<string, unknown>): { comanda?: string } =>
    typeof s.comanda === "string" && /^[0-9a-f-]{36}$/i.test(s.comanda)
      ? { comanda: s.comanda }
      : {},
  component: ComandasPage,
});

type Comanda = {
  id: string;
  status: "open" | "closed" | "canceled";
  total_cents: number;
  discount_cents: number;
  payment_method: string | null;
  opened_at: string;
  closed_at: string | null;
  notes: string | null;
  client_id: string | null;
  professional_id: string | null;
  appointment_id: string | null;
  /** quanto do total veio online; gravado no fechamento */
  pago_online_cents: number;
  /** só no detalhe: a comanda aberta pelo atendimento já nasce com os dois */
  client?: { name: string } | null;
  professional?: { name: string } | null;
};

type Item = {
  id: string;
  comanda_id: string;
  kind: "service" | "product" | "other";
  name: string;
  unit_price_cents: number;
  quantity: number;
  total_cents: number;
  /** o produto do estoque; nulo no serviço e no avulso */
  product_id: string | null;
  /** o preço do cadastro quando a equipe incluiu; nulo no avulso e no que veio do agendamento */
  preco_cadastro_cents: number | null;
  service_id: string | null;
  /** quem da equipe incluiu; nulo no que veio do agendamento */
  incluido_por: string | null;
  /** quem fez o serviço incluído; nulo enquanto ninguém disse */
  professional_id: string | null;
};

type Service = { id: string; name: string; price: number | null; preco_tipo: string };

// Os códigos são exatamente os que `dz23_redeem_coupon` devolve.
const CUPOM_RECUSADO: Record<string, string> = {
  nao_encontrado: "esse cupom não existe nesta empresa",
  expirado: "esse cupom já venceu",
  inativo: "esse cupom está desativado",
  limite_atingido: "esse cupom já atingiu o limite de usos",
  ja_resgatado_nesta_comanda: "esse cupom já tinha sido aplicado nesta comanda",
  forbidden: "você não tem permissão para aplicar cupom nesta comanda",
};
const SEM_FALTA: ReturnType<typeof faltaNoEstoque> = new Map();

/** Sem "*": a API não lê comandas.notes (20261124003734). */
const COLUNAS_DA_COMANDA =
  "id, shop_id, appointment_id, client_id, professional_id, status, payment_method, total_cents, discount_cents, pago_online_cents, opened_by, opened_at, closed_at, created_at, updated_at";

const fmt = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function ComandasPage() {
  const { user } = useAuth();
  const { shop, loading: loadingShop } = useActiveShop({ kind: "admin" });
  const fuso = relogioDaLoja(shop);
  const { contexts } = useUserContexts();
  // a recepção só lê as comandas fechadas de HOJE no fuso da loja (RLS da
  // migração 20261124002210, PLANO-BRIZU R24): a aba diz isso, para não parecer
  // que o histórico sumiu. Gestão (dona, admin, gerente) vê o histórico todo.
  const papelNaLoja = contexts.find((c) => c.kind === "admin" && c.shopId === shop?.id)?.role;
  const soFechadasDeHoje = papelNaLoja === "reception";
  // o cache das comandas é de QUEM lê e com QUAL papel: a leitura depende da RLS
  // por papel; trocar de pessoa ou de papel nunca reaproveita o que outro leu
  const acesso = `${user?.id ?? "-"}:${papelNaLoja ?? "-"}`;
  const qc = useQueryClient();
  const [tab, setTab] = useState<"open" | "closed">("open");
  const { comanda: pedida } = Route.useSearch();
  const [selected, setSelected] = useState<string | null>(pedida ?? null);
  // trocou de loja: a comanda selecionada é da anterior (adicionar item nela
  // gravaria comanda_id da loja A com shop_id da B)
  const [lojaDaSelecao, setLojaDaSelecao] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDaSelecao) {
    setLojaDaSelecao(shop?.id ?? null);
    setSelected(null);
  }

  const { data: comandas = [], isLoading } = useQuery({
    enabled: !!shop?.id,
    queryKey: ["comandas", shop?.id, tab, acesso],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("comandas")
        .select(COLUNAS_DA_COMANDA)
        .eq("shop_id", shop!.id)
        // aba das fechadas: fechadas E canceladas (a cancelada aparece marcada)
        .in("status", tab === "open" ? ["open"] : ["closed", "canceled"])
        // abertas pela abertura; fechadas e canceladas pelo fechamento (uma aberta
        // há dias e fechada hoje vem no topo)
        .order(tab === "open" ? "opened_at" : "closed_at", {
          ascending: false,
          nullsFirst: false,
        })
        .limit(50);
      if (error) throw error;
      return (data ?? []) as unknown as Comanda[];
    },
  });

  useEffect(() => {
    if (!selected && comandas[0]) setSelected(comandas[0].id);
  }, [comandas, selected]);

  // "Nova comanda" num dia com atendimentos sem comanda pergunta se é de um deles
  const [escolha, setEscolha] = useState<{
    shopId: string;
    atendimentos: AtendimentoSemComanda[] | null;
  } | null>(null);
  const [abrindo, setAbrindo] = useState(false);
  const escolhaVisivel = escolha && escolha.shopId === shop?.id ? escolha : null;

  function mostrarAberta(comandaId: string) {
    setEscolha(null);
    setTab("open");
    setSelected(comandaId);
    void qc.invalidateQueries({ queryKey: ["comandas", shop?.id] });
  }

  async function novaComanda() {
    if (!shop?.id || !user?.id) return;
    const shopId = shop.id;
    setAbrindo(true);
    try {
      const atendimentos = await atendimentosDeHojeSemComanda(shopId, fuso);
      if (atendimentos?.length === 0) await abrirAvulsa();
      else setEscolha({ shopId, atendimentos });
    } finally {
      setAbrindo(false);
    }
  }

  async function ligarAoAtendimento(shopId: string, appointmentId: string) {
    setAbrindo(true);
    try {
      const r = await abrirComandaDoAtendimento(shopId, appointmentId);
      if (r.ok) mostrarAberta(r.comandaId);
      else toast.error(r.mensagem);
    } finally {
      setAbrindo(false);
    }
  }

  async function abrirAvulsa() {
    if (!shop?.id) return;
    // abre pela RPC (authenticated não grava direto em comandas; PLANO-BRIZU R28)
    const { data, error } = await supabase.rpc("dz23_open_comanda", { _shop_id: shop.id });
    if (error) {
      console.error("[comandas] abrir falhou", { shop_id: shop.id, motivo: error.message });
      return toast.error(mensagemDoErro("abrir", error));
    }
    const aberta = (Array.isArray(data) ? data[0] : data) as { id?: string } | null;
    if (!aberta?.id) return toast.error(mensagemDoMotivo("abrir", null));
    mostrarAberta(aberta.id);
  }

  if (loadingShop) {
    return (
      <div className="p-8 flex justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!shop) {
    return <div className="p-8 text-muted-foreground">Nenhuma empresa vinculada.</div>;
  }

  return (
    <div className="container max-w-6xl py-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <Receipt className="h-5 w-5" /> Comandas
          </h1>
          <p className="text-sm text-muted-foreground">
            Abra atendimentos, lance serviços/produtos e feche para gerar receita.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {gerenciaALoja(contexts, shop.id) ? (
            <PrecosDiferentes key={shop.id} shopId={shop.id} fuso={fuso} acesso={acesso} />
          ) : null}
          <Button onClick={() => void novaComanda()} disabled={abrindo}>
            <Plus className="h-4 w-4 mr-1" /> Nova comanda
          </Button>
        </div>
      </div>

      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v as "open" | "closed");
          setSelected(null);
        }}
      >
        <TabsList>
          <TabsTrigger value="open">Abertas</TabsTrigger>
          <TabsTrigger value="closed">
            {soFechadasDeHoje ? "Fechadas hoje" : "Fechadas"}
          </TabsTrigger>
        </TabsList>

        <TabsContent value={tab} className="pt-4">
          {tab === "closed" && soFechadasDeHoje && (
            <p className="mb-3 text-xs text-muted-foreground">
              Aqui aparecem as comandas fechadas hoje. O histórico completo fica com a gestão do
              estabelecimento.
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-[280px_1fr]">
            <Card className="p-2 max-h-[70vh] overflow-y-auto">
              {isLoading && <div className="p-4 text-sm text-muted-foreground">Carregando…</div>}
              {!isLoading && comandas.length === 0 && (
                <div className="p-4 text-sm text-muted-foreground">
                  {tab === "open"
                    ? "Nenhuma comanda aberta."
                    : soFechadasDeHoje
                      ? "Nenhuma comanda fechada hoje."
                      : "Nenhuma comanda fechada."}
                </div>
              )}
              {comandas.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSelected(c.id)}
                  className={`w-full text-left p-3 rounded-md transition-colors ${
                    selected === c.id ? "bg-muted" : "hover:bg-muted/50"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs">#{c.id.slice(0, 8)}</span>
                    <Badge variant={c.status === "open" ? "default" : "secondary"}>
                      {c.status === "canceled" ? "Cancelada" : fmt(valorDaComanda(c))}
                    </Badge>
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {formatDateTimeLocal(c.opened_at, fuso)}
                  </div>
                </button>
              ))}
            </Card>

            <div>
              {selected ? (
                <ComandaDetail
                  key={`${shop.id}:${selected}`}
                  comandaId={selected}
                  shopId={shop.id}
                  userId={user?.id ?? null}
                  acesso={acesso}
                  fuso={fuso}
                  podeConfigurar={papelNaLoja === "owner" || papelNaLoja === "admin"}
                  onChanged={() => qc.invalidateQueries({ queryKey: ["comandas", shop.id] })}
                />
              ) : (
                <Card className="p-8 text-center text-sm text-muted-foreground">
                  Selecione uma comanda ou crie uma nova.
                </Card>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {escolhaVisivel ? (
        <EscolherAtendimento
          atendimentos={escolhaVisivel.atendimentos}
          fuso={fuso}
          ocupado={abrindo}
          onLigar={(id) => void ligarAoAtendimento(escolhaVisivel.shopId, id)}
          onAvulsa={() => {
            setAbrindo(true);
            void abrirAvulsa().finally(() => setAbrindo(false));
          }}
          onFechar={() => setEscolha(null)}
        />
      ) : null}
    </div>
  );
}

function ComandaDetail({
  comandaId,
  shopId,
  userId,
  acesso,
  fuso,
  podeConfigurar,
  onChanged,
}: {
  comandaId: string;
  shopId: string;
  podeConfigurar: boolean;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** Vai para `finance_entries.created_by`: quem fechou o caixa fica registrado. */
  userId: string | null;
  /** pessoa e papel de quem lê: entra nas chaves do cache */
  acesso: string;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const doRamo = useTextoDoRamo();

  const { data: comanda } = useQuery({
    queryKey: ["comanda", shopId, comandaId, acesso],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("comandas")
        .select(`${COLUNAS_DA_COMANDA}, client:clients(name), professional:professionals(name)`)
        .eq("id", comandaId)
        .eq("shop_id", shopId)
        .single();
      if (error) throw error;
      return data as unknown as Comanda;
    },
  });

  const {
    data: items = [],
    isSuccess: itensCarregados,
    isFetching: itensAtualizando,
  } = useQuery({
    queryKey: ["comanda-items", shopId, comandaId, acesso],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("comanda_items")
        .select("*")
        .eq("comanda_id", comandaId)
        .eq("shop_id", shopId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as unknown as Item[];
    },
  });

  const { data: services = [] } = useQuery({
    queryKey: ["services", shopId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("services")
        .select("id,name,price,preco_tipo")
        .eq("shop_id", shopId)
        .eq("active", true);
      if (error) throw error;
      return (data ?? []) as unknown as Service[];
    },
  });

  const produtos = useQuery({
    enabled: comanda?.status === "open",
    queryKey: chaveDosProdutosAVenda(shopId),
    queryFn: () => produtosAVenda(shopId),
  });
  const semEstoque =
    comanda?.status === "open" ? faltaNoEstoque(items, produtos.data ?? []) : SEM_FALTA;

  // o que o atendimento já tem pago online: quem cobra pede só o que falta
  const temAtendimento = comanda?.status === "open" && !!comanda.appointment_id;
  const online = useQuery({
    // a fechada também lê: devolver no balcão precisa saber da contestação
    enabled: !!comanda?.appointment_id && comanda.status !== "canceled",
    queryKey: ["comanda-online", shopId, comandaId, acesso],
    queryFn: () => lerPagoOnline(shopId, comandaId),
    // com o cliente na frente: falha uma vez e oferece "Tentar de novo", sem repetir sozinha nem esperar a internet
    retry: false,
    networkMode: "always",
  });

  // o serviço que o clube ou o pacote já pagou não vira item. Sem resposta, a tela fica como sempre: quem recusa é o banco
  const semValor = itensCarregados && items.every((i) => i.total_cents === 0);
  const { data: quemCobre } = useQuery({
    enabled: temAtendimento && semValor,
    queryKey: ["comanda-coberta", shopId, comandaId, acesso],
    queryFn: async () => (await lerDevolucoes(comandaId)).cobertaPor,
    staleTime: 0,
  });
  const coberta = temAtendimento && semValor ? (quemCobre ?? null) : null;

  // a mesma regra que o banco aplica ao fechar. Sem resposta, a tela segue: quem recusa é o banco
  const { data: podeEncerrar } = useQuery({
    enabled: comanda?.status === "open",
    queryKey: ["pode-encerrar", shopId, acesso],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_pode_encerrar", { _shop_id: shopId });
      if (error) throw error;
      return data;
    },
  });
  const suspenso = podeEncerrar === false;

  const [serviceId, setServiceId] = useState<string>("");
  // começa no preço do cadastro; cobrar outro é permitido, e o banco registra a diferença
  const [servicePrice, setServicePrice] = useState("");
  const [customName, setCustomName] = useState("");
  const [customPrice, setCustomPrice] = useState("");
  const [payment, setPayment] = useState<string>("");
  // nulo = uma forma só, no campo de sempre
  const [partes, setPartes] = useState<Parte[] | null>(null);
  const [recebido, setRecebido] = useState("");
  // a gorjeta é do profissional: vai no mesmo fechamento, fora da conta
  const [gorjetas, setGorjetas] = useState<ParteDaGorjeta[]>([]);
  // com cupom só o banco sabe a conta: a recusa traz a certa, e ela vale até o cupom ou o desconto mudar
  const [contaDoBanco, setContaDoBanco] = useState<ContaDoBanco | null>(null);
  const [discount, setDiscount] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [closing, setClosing] = useState(false);
  const [confirmandoCancelar, setConfirmandoCancelar] = useState(false);
  // dinheiro com o caixa fechado: primeiro o aviso e, se a pessoa quiser, a abertura ali mesmo
  const [caixaFechado, setCaixaFechado] = useState<"aviso" | "abrindo" | null>(null);

  useEffect(() => {
    setPayment(comanda?.payment_method ?? "");
    setDiscount(comanda?.discount_cents ? centavosParaTexto(comanda.discount_cents) : "");
    setPartes(null);
    setRecebido("");
    setGorjetas([]);
  }, [comanda?.id, comanda?.payment_method, comanda?.discount_cents]);

  // total_cents já é o líquido (o desconto não é subtraído de novo; R27)
  const valor = comanda ? valorDaComanda(comanda) : 0;

  function escolherServico(id: string) {
    setServiceId(id);
    const svc = services.find((s) => s.id === id);
    // sem preço fixo, o valor final é da equipe: o campo começa vazio
    setServicePrice(
      svc?.preco_tipo === "fixo" ? centavosParaTexto(Math.round((svc.price ?? 0) * 100)) : "",
    );
  }

  async function addService() {
    const svc = services.find((s) => s.id === serviceId);
    if (!svc) return;
    const price = centavosDoCampo(servicePrice);
    if (price !== null && Number.isNaN(price)) return toast.error(AVISO_FORMATO_REAIS);
    if (price === null || price < 0) return toast.error("Informe o preço do serviço.");
    const { error } = await supabase.from("comanda_items").insert({
      comanda_id: comandaId,
      shop_id: shopId,
      kind: "service",
      service_id: svc.id,
      name: svc.name,
      unit_price_cents: price,
      quantity: 1,
      total_cents: price,
    });
    if (error) {
      console.error("[comandas] incluir item falhou", { shop_id: shopId, motivo: error.message });
      return toast.error(mensagemDoErro("incluir_item", error));
    }
    escolherServico("");
    qc.invalidateQueries({ queryKey: ["comanda-items", shopId, comandaId] });
    qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
    onChanged();
  }

  async function addCustom() {
    if (!customName.trim()) return;
    const price = centavosDoCampo(customPrice);
    if (price !== null && Number.isNaN(price)) return toast.error(AVISO_FORMATO_REAIS);
    if (price === null || price <= 0) return toast.error("Informe um preço maior que zero.");
    const { error } = await supabase.from("comanda_items").insert({
      comanda_id: comandaId,
      shop_id: shopId,
      kind: "product",
      name: customName.trim(),
      unit_price_cents: price,
      quantity: 1,
      total_cents: price,
    });
    if (error) {
      console.error("[comandas] incluir item falhou", { shop_id: shopId, motivo: error.message });
      return toast.error(mensagemDoErro("incluir_item", error));
    }
    setCustomName("");
    setCustomPrice("");
    qc.invalidateQueries({ queryKey: ["comanda-items", shopId, comandaId] });
    qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
    onChanged();
  }

  async function addProduto({ produto, precoCents, quantos }: ProdutoEscolhido) {
    const { error } = await supabase.from("comanda_items").insert({
      comanda_id: comandaId,
      shop_id: shopId,
      kind: "product",
      product_id: produto.id,
      name: produto.name,
      unit_price_cents: precoCents,
      quantity: quantos,
      total_cents: precoCents * quantos,
    });
    if (error) {
      console.error("[comandas] incluir item falhou", { shop_id: shopId, motivo: error.message });
      toast.error(mensagemDoErro("incluir_item", error));
      return false;
    }
    qc.invalidateQueries({ queryKey: ["comanda-items", shopId, comandaId] });
    qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
    onChanged();
    return true;
  }

  async function removeItem(id: string) {
    // remove pela RPC, que confere loja e comanda aberta (authenticated não apaga
    // direto em comanda_items; PLANO-BRIZU R28)
    const { data, error } = await supabase.rpc("dz23_remove_comanda_item", {
      _shop_id: shopId,
      _item_id: id,
    });
    const atualizar = () => {
      qc.invalidateQueries({ queryKey: ["comanda-items", shopId, comandaId] });
      qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
      onChanged();
    };
    if (error) {
      console.error("[comandas] remover item falhou", { shop_id: shopId, motivo: error.message });
      return toast.error(mensagemDoErro("remover_item", error));
    }
    const r = (Array.isArray(data) ? data[0] : data) as { ok?: boolean; reason?: string } | null;
    if (!r?.ok) {
      toast.error(mensagemDoMotivo("remover_item", r?.reason));
      return atualizar();
    }
    atualizar();
  }

  // o que o fechamento vai gravar: soma dos itens menos o desconto digitado (mesma
  // regra de dz23_close_comanda). Sem valor previsto com cupom, desconto ilegível ou
  // itens ainda carregando/recarregando (nunca "R$ 0,00" por lista vazia). O valor que
  // vale é o que o servidor devolve no aviso de comanda fechada.
  const previsto =
    itensCarregados && !itensAtualizando
      ? previstoAoFechar(items, {
          centavos: centavosDoCampo(discount),
          temCupom: couponCode.trim().length > 0,
        })
      : null;
  // o sinal é do serviço: numa comanda só com produto ele não desconta (regra do banco)
  const pagoOnline = items.some((i) => i.kind === "service") ? (online.data?.centavos ?? 0) : 0;
  // enquanto não se sabe o que já foi pago, o botão não mostra valor nenhum
  const conta = temAtendimento && !online.isSuccess ? null : contaComOnline(previsto, pagoOnline);
  const semFalta = coberta !== null || (pagoOnline > 0 && conta?.falta === 0);
  const falta = conta?.falta ?? contaDoBanco?.falta ?? null;
  // com cupom e uma forma só, a tela não sabe a conta: não promete troco nem total
  const venda: Formas | null = semFalta
    ? {}
    : partes
      ? Object.fromEntries(FORMAS_DO_BALCAO.map((f) => [f, somaDaForma(partes, f)]))
      : falta === null
        ? null
        : { [payment]: falta };
  const emDinheiro = venda ? (venda.cash ?? 0) + somaDaForma(gorjetas, "cash") : 0;
  // com cupom a conta é do banco: vale a forma escolhida
  const recebeDinheiro = venda ? (venda.cash ?? 0) > 0 : payment === "cash";
  const troco = emDinheiro > 0 ? trocoDe(recebido, emDinheiro) : null;
  const somaDosItens = items.reduce((soma, i) => soma + i.total_cents, 0);
  useEffect(() => setContaDoBanco(null), [comandaId, couponCode, discount, somaDosItens]);

  const semQuemFez = quantosSemQuemFez(items);
  const [confirmandoSemQuemFez, setConfirmandoSemQuemFez] = useState(false);

  // o que quem fecha já respondeu: cada pergunta aparece uma vez só, e responder uma não pula a outra
  async function closeComanda(jaSabe: { semQuemFez?: true; caixaFechado?: true } = {}) {
    const dividida = partes && !semFalta ? formasDasPartes(partes, falta) : null;
    if (dividida && "erro" in dividida) return toast.error(dividida.erro);
    if (!payment && !semFalta && !dividida) return toast.error("Selecione a forma de pagamento");
    if (!items.length && !coberta) return toast.error("Adicione ao menos um item");
    const comGorjeta = gorjetasDasPartes(gorjetas);
    if ("erro" in comGorjeta) return toast.error(comGorjeta.erro);
    if (troco && "falta" in troco) return toast.error(faltaEmDinheiro(troco.falta));
    const code = coberta ? "" : couponCode.trim();
    // desconto ilegível não vira "sem desconto" em silêncio: a comanda não fecha até corrigir.
    // Com cupom o campo fica travado e quem calcula o desconto é o servidor.
    const lido = coberta ? 0 : (centavosDoCampo(discount) ?? 0);
    if (!code && Number.isNaN(lido)) return toast.error(`Desconto: ${AVISO_FORMATO_REAIS}`);
    if (semQuemFez > 0 && !jaSabe.semQuemFez) return setConfirmandoSemQuemFez(true);
    setClosing(true);
    if (recebeDinheiro && !jaSabe.caixaFechado && (await caixaEstaFechado(shopId))) {
      setClosing(false);
      return setCaixaFechado("aviso");
    }

    /*
     * TUDO numa transação só. Antes, o NAVEGADOR escrevia `discount_cents`
     * direto na tabela e o resgate do cupom era uma chamada separada, ANTES do
     * fechamento: qualquer falha depois disso deixava o cupom consumido numa
     * comanda que nunca fechou. Agora o browser manda o CÓDIGO e a forma de
     * pagamento; quem decide valor, desconto e lançamento no caixa é o servidor,
     * e os quatro passos desfazem juntos se um falhar.
     */
    const manual = Number.isFinite(lido) ? lido : 0;
    const { data, error } = await supabase.rpc(
      "dz23_close_comanda" as never,
      {
        _shop_id: shopId,
        _comanda_id: comandaId,
        _payment_method: semFalta || dividida ? null : payment,
        ...(dividida ? { _formas: dividida.formas } : {}),
        ...(comGorjeta.gorjetas.length ? { _gorjetas: comGorjeta.gorjetas } : {}),
        _discount_cents: Number.isFinite(manual) ? manual : 0,
        _coupon_code: code || null,
        _created_by: userId,
        // o que esta tela mostrou: se mudou (devolução, outro pagamento), o banco recusa
        _pago_online_esperado: pagoOnline,
      } as never,
    );
    setClosing(false);

    const certa = error ? contaDaRecusa(error) : null;
    if (certa) {
      setContaDoBanco(certa);
      return toast.error(
        certa.cupomErro
          ? `A comanda não foi fechada: ${CUPOM_RECUSADO[certa.cupomErro] ?? "não foi possível aplicar esse cupom"}.`
          : "A comanda não foi fechada: o desconto mudou a conta. Ajuste as formas.",
      );
    }
    if (error)
      return toast.error(
        /shop_is_read_only/.test(error.message)
          ? AVISO_SUSPENSO_NAO_FECHA_COMANDA
          : /gorjeta_sem_caixa/.test(error.message)
            ? TEXTOS_DA_GORJETA.semCaixa
            : /gorjeta_invalida/.test(error.message)
              ? TEXTOS_DA_GORJETA.recusada
              : "Não foi possível fechar a comanda. Tente de novo.",
      );
    const res = (Array.isArray(data) ? data[0] : data) as unknown as
      | {
          ok: boolean;
          total_cents: number;
          discount_cents: number;
          coupon_error: string | null;
          cash_linked: boolean;
          reason: string | null;
          sobra_online_cents: number;
        }
      | undefined;

    if (!res?.ok && res?.reason === "pago_online_mudou") {
      void qc.invalidateQueries({ queryKey: ["comanda-online", shopId, comandaId] });
      return toast.error(TEXTOS_DO_ONLINE.mudou);
    }
    // entrou um item, ou o clube deixou de cobrir, com a tela aberta
    if (!res?.ok && coberta) {
      for (const lista of ["comanda-items", "comanda-coberta"]) {
        void qc.invalidateQueries({ queryKey: [lista, shopId, comandaId] });
      }
      if (res?.reason !== "comanda_nao_esta_aberta") {
        return toast.error("A comanda mudou. Confira o que falta receber.");
      }
    }
    if (!res?.ok) {
      const motivos: Record<string, string> = {
        comanda_nao_encontrada: "Comanda não encontrada.",
        comanda_nao_esta_aberta: "Essa comanda já foi fechada.",
        comanda_sem_itens: "Adicione ao menos um item antes de fechar.",
        forma_de_pagamento_invalida: "Escolha uma forma de pagamento válida.",
        gorjeta_invalida: TEXTOS_DA_GORJETA.recusada,
      };
      return toast.error(motivos[res?.reason ?? ""] ?? "Não foi possível fechar a comanda.");
    }

    if (res.coupon_error) {
      toast.warning(
        `Comanda fechada sem desconto: ${CUPOM_RECUSADO[res.coupon_error] ?? "não foi possível aplicar esse cupom"}.`,
      );
    } else if (coberta) {
      toast.success("Comanda concluída sem cobrança.");
    } else {
      toast.success(
        `Comanda fechada: ${fmt(res.total_cents)}` +
          (res.discount_cents ? ` (desconto: −${fmt(res.discount_cents)})` : "") +
          (res.cash_linked ? " (lançada no caixa)" : "") +
          ".",
      );
    }
    if (res.sobra_online_cents > 0) toast.warning(TEXTOS_DO_ONLINE.sobra(res.sobra_online_cents));
    // o caixa fechou no meio, ou não deu para saber antes. Com o cupom cobrindo tudo, não houve dinheiro
    if (
      recebeDinheiro &&
      !jaSabe.caixaFechado &&
      res.total_cents > 0 &&
      res.cash_linked === false
    ) {
      toast.warning(DINHEIRO_FORA_DO_CAIXA);
    }
    // a venda saiu do estoque: a próxima comanda e a tela de estoque leem o número novo
    void qc.invalidateQueries({ queryKey: chaveDosProdutosAVenda(shopId) });
    void qc.invalidateQueries({ queryKey: ["products", shopId] });

    qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
    onChanged();
  }

  // quem chama é o ConfirmarAcao: a falha sobe (com o texto pronto) e aparece no diálogo
  async function cancelComanda() {
    // cancela pela RPC: só comanda aberta, e ela grava closed_at com o relógio do
    // banco (authenticated não atualiza comandas direto; PLANO-BRIZU R28)
    const { data, error } = await supabase.rpc("dz23_cancel_comanda", {
      _shop_id: shopId,
      _comanda_id: comandaId,
    });
    if (error) {
      console.error("[comandas] cancelar falhou", { shop_id: shopId, motivo: error.message });
      throw new ErroComMensagemPronta(mensagemDoErro("cancelar", error));
    }
    const r = (Array.isArray(data) ? data[0] : data) as { ok?: boolean; reason?: string } | null;
    // recusa do banco (ex.: a comanda já não está aberta): os dados recarregam e o diálogo mostra o motivo
    if (!r?.ok) {
      qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
      throw new ErroComMensagemPronta(mensagemDoMotivo("cancelar", r?.reason));
    }
    toast.success("Comanda cancelada.");
    qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
    onChanged();
  }

  if (!comanda) {
    return (
      <Card className="p-6">
        <Loader2 className="h-4 w-4 animate-spin" />
      </Card>
    );
  }

  const isOpen = comanda.status === "open";
  const cancelada = comanda.status === "canceled";
  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-mono text-sm text-muted-foreground">#{comanda.id.slice(0, 8)}</div>
          {comanda.client || comanda.professional ? (
            <p className="text-sm [overflow-wrap:anywhere]">
              {[comanda.client?.name, comanda.professional && `com ${comanda.professional.name}`]
                .filter(Boolean)
                .join(", ")}
            </p>
          ) : null}
          {/* cancelada não tem cobrança: sem valor no cabeçalho nem nos itens */}
          <h2 className="text-xl font-semibold">{cancelada ? "Sem cobrança" : fmt(valor)}</h2>
          {comanda.status === "closed" && comanda.pago_online_cents > 0 ? (
            <p className="text-sm text-muted-foreground">
              Pago online {fmt(comanda.pago_online_cents)}
              {valor > comanda.pago_online_cents
                ? `, no local ${fmt(valor - comanda.pago_online_cents)}`
                : null}
            </p>
          ) : null}
          {comanda.appointment_id ? (
            <ComprovanteDaEquipe
              key={comanda.appointment_id}
              appointmentId={comanda.appointment_id}
              avisarSemOnline={comanda.status === "closed"}
            />
          ) : null}
        </div>
        <Badge variant={isOpen ? "default" : "secondary"}>
          {comanda.status === "open"
            ? "Aberta"
            : comanda.status === "closed"
              ? "Fechada"
              : "Cancelada"}
        </Badge>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Itens</h3>
        {items.length === 0 && <p className="text-sm text-muted-foreground">Nenhum item.</p>}
        {items.map((it) => (
          <div
            key={it.id}
            className="flex items-center justify-between border rounded-md px-3 py-2"
          >
            <div className="min-w-0">
              <div className="font-medium [overflow-wrap:anywhere]">{it.name}</div>
              <div className="text-xs text-muted-foreground">
                {cancelada
                  ? `${it.quantity}×, ${rotulo(TIPO_DE_ITEM, it.kind)}`
                  : `${it.quantity}× ${fmt(it.unit_price_cents)}, ${rotulo(TIPO_DE_ITEM, it.kind)}`}
                {it.preco_cadastro_cents != null && it.preco_cadastro_cents !== it.unit_price_cents
                  ? ` (no cadastro: ${fmt(it.preco_cadastro_cents)})`
                  : ""}
              </div>
              {it.product_id && semEstoque.has(it.product_id) ? (
                <p className="text-xs text-status-aviso-fg">
                  No estoque só há{" "}
                  {quantidade(
                    semEstoque.get(it.product_id)!.stock_qty,
                    semEstoque.get(it.product_id)!.unit,
                  )}
                  . Dá para fechar assim mesmo: a gestão confere a diferença em Produtos / Estoque.
                </p>
              ) : null}
              {!cancelada && pedeQuemFez(it) ? (
                <QuemFez
                  shopId={shopId}
                  item={it}
                  nome={it.name}
                  sugerido={comanda.professional_id}
                  aberta={isOpen}
                  repetido={repeteOAgendado(it, items)}
                  onMudou={() =>
                    void qc.invalidateQueries({ queryKey: ["comanda-items", shopId, comandaId] })
                  }
                />
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {!cancelada && <span className="font-medium">{fmt(it.total_cents)}</span>}
              {isOpen && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remover ${it.name} da comanda`}
                  onClick={() => removeItem(it.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      {comanda.status === "closed" ? (
        <ReciboDaComanda
          key={comanda.id}
          comandaId={comanda.id}
          podeConfigurar={podeConfigurar}
          acesso={acesso}
        />
      ) : null}

      {comanda.status === "closed" ? (
        <FormasDaComanda
          shopId={shopId}
          comandaId={comanda.id}
          fuso={fuso}
          acesso={acesso}
          aoMudar={() => {
            void qc.invalidateQueries({ queryKey: ["comanda", shopId, comandaId] });
            onChanged();
          }}
        />
      ) : null}
      {comanda.status === "closed" ? (
        <>
          <DevolucoesDaComanda
            shopId={shopId}
            comandaId={comanda.id}
            formaDaVenda={comanda.payment_method}
            pagoOnline={comanda.pago_online_cents}
            contestado={online.data?.contestado ?? false}
            perdida={online.data?.perdida ?? false}
            conferirContestacao={async () => {
              if (!comanda.appointment_id) return { contestado: false, perdida: false };
              const lido = await lerPagoOnline(shopId, comandaId);
              qc.setQueryData(["comanda-online", shopId, comandaId, acesso], lido);
              return lido;
            }}
            fuso={fuso}
            acesso={acesso}
          />
          <NotaDaComanda shopId={shopId} comandaId={comanda.id} fuso={fuso} acesso={acesso} />
        </>
      ) : null}

      {isOpen && (
        <>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_140px_auto]">
            <Select value={serviceId} onValueChange={escolherServico}>
              <SelectTrigger aria-label="Serviço para adicionar">
                <SelectValue placeholder="Adicionar serviço…" />
              </SelectTrigger>
              <SelectContent>
                {services.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} ({textoDoPreco(Number(s.price ?? 0), s.preco_tipo)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div>
              <CampoDeReais
                id="comanda-servico-preco"
                placeholder="Preço R$"
                aria-label="Preço do serviço (R$)"
                value={servicePrice}
                onValueChange={setServicePrice}
                disabled={!serviceId}
              />
            </div>
            <Button onClick={addService} disabled={!serviceId}>
              <Plus className="h-4 w-4 mr-1" /> Adicionar
            </Button>
          </div>
          {comanda.appointment_id ? (
            <JaCobertoPeloClube
              shopId={shopId}
              comandaId={comandaId}
              servico={services.find((s) => s.id === serviceId)}
              cliente={comanda.client?.name}
              acesso={acesso}
            />
          ) : null}

          {produtos.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="text-destructive">
                Não foi possível ver os produtos do estoque.
              </p>
              <Button variant="outline" size="sm" onClick={() => void produtos.refetch()}>
                Tentar de novo
              </Button>
            </div>
          ) : produtos.data?.length ? (
            <AdicionarProduto key={comandaId} produtos={produtos.data} onAdicionar={addProduto} />
          ) : null}

          <div className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_140px_auto]">
            <Input
              placeholder="Item avulso (produto)"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
            />
            <div>
              <CampoDeReais
                id="comanda-avulso-preco"
                placeholder="Preço R$"
                aria-label="Preço do item avulso (R$)"
                value={customPrice}
                onValueChange={setCustomPrice}
              />
            </div>
            <Button variant="outline" onClick={addCustom}>
              <Plus className="h-4 w-4 mr-1" /> Avulso
            </Button>
          </div>

          {coberta ? (
            <p className="border-t pt-4 text-sm">
              {doRamo`O ${coberta} do cliente já cobre este atendimento. Nada a receber.`}
            </p>
          ) : (
            <div className="border-t pt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
              {semFalta || partes ? null : (
                <div>
                  <label htmlFor="comanda-pagamento" className="text-xs text-muted-foreground">
                    Forma de pagamento
                  </label>
                  <Select value={payment} onValueChange={setPayment}>
                    <SelectTrigger id="comanda-pagamento">
                      <SelectValue placeholder="Selecionar…" />
                    </SelectTrigger>
                    <SelectContent>
                      {FORMAS_DO_BALCAO.map((f) => (
                        <SelectItem key={f} value={f}>
                          {rotuloMetodoPagamento(f)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div>
                <label htmlFor="comanda-desconto" className="text-xs text-muted-foreground">
                  Desconto R$
                </label>
                <CampoDeReais
                  id="comanda-desconto"
                  value={discount}
                  onValueChange={setDiscount}
                  disabled={couponCode.trim().length > 0}
                />
              </div>
              <div>
                <label htmlFor="comanda-cupom" className="text-xs text-muted-foreground">
                  Cupom
                </label>
                <Input
                  id="comanda-cupom"
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  placeholder="Ex.: VOLTA10"
                  autoCapitalize="characters"
                />
              </div>
            </div>
          )}
          {!coberta && couponCode.trim().length > 0 && (
            <p className="text-xs text-muted-foreground">
              {doRamo`O desconto é calculado ao fechar a comanda e não muda a comissão do serviço que veio do agendamento. Se o cliente já usou este cupom ao marcar, ele só vale para o que foi acrescentado, e o de uso único não vale de novo.`}
            </p>
          )}

          {semFalta ? null : (
            <div className="space-y-3">
              {partes ? (
                <EditorDeFormas
                  id="comanda-partes"
                  partes={partes}
                  onPartes={setPartes}
                  falta={falta}
                  minimo={2}
                  disabled={closing}
                />
              ) : null}
              {partes && conta === null && contaDoBanco ? (
                <p role="alert" className="text-sm">
                  As formas precisam somar {fmt(contaDoBanco.falta)}.
                </p>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={closing}
                onClick={() =>
                  setPartes(
                    partes
                      ? null
                      : [
                          { forma: payment, valor: "" },
                          { forma: "", valor: "" },
                        ],
                  )
                }
              >
                {partes ? "Usar uma forma só" : "Dividir em mais de uma forma"}
              </Button>
            </div>
          )}

          <EditorDeGorjeta
            shopId={shopId}
            profissional={comanda.professional_id}
            forma={partes || semFalta ? "" : payment}
            partes={gorjetas}
            onPartes={setGorjetas}
            venda={venda}
            disabled={closing}
          />
          <RecebidoEmDinheiro
            id="comanda-recebido"
            emDinheiro={emDinheiro}
            recebido={recebido}
            onRecebido={setRecebido}
            disabled={closing}
          />

          {temAtendimento && online.isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm text-destructive"
            >
              <span>{TEXTOS_DO_ONLINE.naoConferido}</span>
              <Button variant="outline" size="sm" onClick={() => void online.refetch()}>
                Tentar de novo
              </Button>
            </div>
          ) : null}
          {online.data?.contestado ? (
            <p className="text-sm text-muted-foreground">
              {online.data.perdida ? TEXTOS_DO_ONLINE.perdida : TEXTOS_DO_ONLINE.contestado}
            </p>
          ) : null}
          {pagoOnline > 0 ? (
            conta && previsto !== null ? (
              <dl
                aria-label="Conta da comanda"
                className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t pt-4 text-sm"
              >
                <dt>Total</dt>
                <dd className="text-right tabular-nums">{fmt(previsto)}</dd>
                <dt>Pago online</dt>
                <dd className="text-right tabular-nums">{fmt(conta.usado)}</dd>
                <dt className="font-semibold">Falta receber</dt>
                <dd className="text-right font-semibold tabular-nums">{fmt(conta.falta)}</dd>
              </dl>
            ) : (
              <p className="text-sm">{TEXTOS_DO_ONLINE.descontaAoFechar(pagoOnline)}</p>
            )
          ) : null}
          {conta && conta.sobra > 0 ? (
            <p className="text-sm">{TEXTOS_DO_ONLINE.sobra(conta.sobra)}</p>
          ) : null}

          {suspenso ? (
            <p id="comanda-suspenso" className="border-t pt-4 text-sm font-medium">
              {MOTIVO_SUSPENSO_NAO_FECHA_COMANDA}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
            <Button variant="ghost" onClick={() => setConfirmandoCancelar(true)}>
              <X className="h-4 w-4 mr-1" /> Cancelar
            </Button>
            {/* sem saber o que já foi pago, fechar cobraria duas vezes */}
            <Button
              onClick={() => void closeComanda()}
              aria-describedby={suspenso ? "comanda-suspenso" : undefined}
              disabled={closing || (temAtendimento && !online.isSuccess)}
            >
              {closing ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4 mr-1" />
              )}
              {coberta
                ? "Concluir sem cobrança"
                : conta === null
                  ? "Fechar comanda"
                  : pagoOnline > 0
                    ? `Fechar comanda (receber ${fmt(conta.falta)})`
                    : `Fechar comanda (${fmt(conta.falta)})`}
            </Button>
          </div>
        </>
      )}
      {caixaFechado === "aviso" ? (
        <CaixaFechadoNaComanda
          onVoltar={() => setCaixaFechado(null)}
          onAbrir={() => setCaixaFechado("abrindo")}
          onSeguir={() => {
            setCaixaFechado(null);
            void closeComanda({ semQuemFez: true, caixaFechado: true });
          }}
        />
      ) : null}
      {caixaFechado === "abrindo" ? (
        <AbrirOCaixa
          open
          onOpenChange={(abrir) => !abrir && setCaixaFechado(null)}
          shopId={shopId}
          onSaved={() => setCaixaFechado(null)}
        />
      ) : null}
      <ConfirmarAcao
        aberto={confirmandoSemQuemFez}
        onFechar={() => setConfirmandoSemQuemFez(false)}
        titulo={`${semQuemFez} ${semQuemFez === 1 ? "serviço" : "serviços"} sem dizer quem fez. Fechar assim?`}
        descricao="Sem isso, não há comissão. A dona ou a sócia pode dizer depois, em Comissões, por 90 dias."
        rotuloConfirmar="Fechar assim"
        rotuloCancelar="Voltar"
        destrutiva={false}
        onConfirmar={() => closeComanda({ semQuemFez: true })}
      />
      <ConfirmarAcao
        aberto={confirmandoCancelar}
        onFechar={() => setConfirmandoCancelar(false)}
        titulo="Cancelar esta comanda?"
        descricao={`A comanda #${comanda.id.slice(0, 8)} (${items.length} ${items.length === 1 ? "item" : "itens"}, ${fmt(valor)}) fica cancelada, sem cobrança e sem lançamento no caixa. Só comanda aberta pode ser cancelada, e isso não se desfaz.`}
        rotuloConfirmar="Cancelar comanda"
        rotuloCancelar="Voltar"
        onConfirmar={cancelComanda}
      />
    </Card>
  );
}
