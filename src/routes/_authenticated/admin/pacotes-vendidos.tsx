import { formatCents, formatDateBR } from "@/lib/comum/format";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2, Package, Plus, CheckCircle2, XCircle } from "lucide-react";
import { EditorDeFormas } from "@/components/comandas/editor-de-formas";
import { RecebidoEmDinheiro } from "@/components/comandas/recebido-em-dinheiro";
import { PagamentoDoPacote } from "@/components/pacotes/pagamento-do-pacote";
import { RecepcaoVendePacote } from "@/components/pacotes/recepcao-vende-pacote";
import { UsarSessao } from "@/components/pacotes/usar-sessao";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { useBuscaDeClientes } from "@/hooks/use-busca-de-clientes";
import { BuscaDeCliente } from "@/components/agenda/busca-de-cliente";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import {
  FORMAS_DE_PAGAMENTO_DO_PACOTE,
  rotuloMetodoPagamento,
  type FormaDePagamentoDoPacote,
} from "@/lib/financeiro/metodo-pagamento";
import {
  faltaEmDinheiro,
  formasDasPartes,
  somaDaForma,
  trocoDe,
  type Parte,
} from "@/lib/financeiro/formas-de-pagamento";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  lerVendaDePacotes,
  definirRecepcaoVendePacote,
  listClientPackages,
  purchaseClientPackage,
  cancelClientPackage,
  type VendaDePacotes,
} from "@/lib/financeiro/packages.functions";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { rotulo, PACOTE_VENDIDO } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * O pedido de venda leva a mesma chave até o servidor responder que ela terminou, mesmo saindo da tela
 * ou recarregando a página: se a resposta se perdeu, repetir não vende duas vezes, e com outros dados
 * o servidor avisa que a anterior já entrou. Guarda só a chave, uma por loja.
 */
const envioDaVenda = (shopId: string) => `brizu:venda-de-pacote:${shopId}`;

function formVazio(): {
  clientId: string;
  packageId: string;
  priceReais: string;
  paymentMethod: FormaDePagamentoDoPacote | "";
  /** a venda dividida em mais de uma forma; nula quando é uma só */
  partes: Parte[] | null;
  recebido: string;
} {
  return {
    clientId: "",
    packageId: "",
    priceReais: "",
    paymentMethod: "",
    partes: null,
    recebido: "",
  };
}

export const Route = createFileRoute("/_authenticated/admin/pacotes-vendidos")({
  component: PacotesVendidosPage,
});

type Sold = {
  id: string;
  client_id: string;
  package_id: string;
  total_sessions: number;
  sessions_used: number;
  purchased_at: string;
  expires_at: string | null;
  status: string;
  price_paid_cents: number;
  clients: { name: string } | null;
};

const money = (c: number) => formatCents(c);

type DadosDosPacotes = { sold: Sold[]; venda: VendaDePacotes };
const SEM_PACOTES: DadosDosPacotes = {
  sold: [],
  venda: {
    recepcao_vende: false,
    pode_mudar: false,
    pode_vender: false,
    preco_livre: false,
    pacotes: [],
  },
};

function PacotesVendidosPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const list = useServerFn(listClientPackages);
  const lerVenda = useServerFn(lerVendaDePacotes);
  const definirRecepcao = useServerFn(definirRecepcaoVendePacote);
  const purchase = useServerFn(purchaseClientPackage);
  const cancel = useServerFn(cancelClientPackage);

  // vendidos, pacotes e clientes presos à loja que os carregou
  const {
    dados: { sold, venda },
    carregado,
    iniciar,
    emVigor,
  } = useDadosDaLoja<DadosDosPacotes>(shop?.id ?? null, SEM_PACOTES);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(formVazio);
  // a escolha do cliente é uma BUSCA no servidor (nome ou telefone): a lista inteira não cabe numa
  // leitura, que o servidor corta em 1.000 linhas e esconderia quem está no fim do alfabeto
  const [clienteEscolhido, setClienteEscolhido] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [releitura, setReleitura] = useState(0);
  const busca = useBuscaDeClientes(open, shop?.id, releitura);
  const [saving, setSaving] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const [paraUsar, setParaUsar] = useState<Sold | null>(null);
  const [paraVerPagamento, setParaVerPagamento] = useState<Sold | null>(null);
  const [paraCancelar, setParaCancelar] = useState<Sold | null>(null);

  // troca de loja: fecha a venda em andamento (cliente e pacote eram da anterior)
  const [lojaDoForm, setLojaDoForm] = useState(shop?.id ?? null);
  // só numa troca real entre lojas (um "sem loja" passageiro não apaga o que foi digitado)
  if (shop?.id && shop.id !== lojaDoForm) {
    if (lojaDoForm) {
      setOpen(false);
      setForm(formVazio());
      setClienteEscolhido(null);
      setParaUsar(null);
      setParaVerPagamento(null);
    }
    setLojaDoForm(shop.id);
  }

  const reload = useCallback(async () => {
    if (!shop) return;
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setFalhou(false);
    try {
      const [s, v] = await Promise.all([
        list({ data: { shopId: shop.id } }),
        lerVenda({ data: { shopId: shop.id } }),
      ]);
      carga.gravar({ sold: s as Sold[], venda: v });
    } catch (e) {
      if (!carga.vale()) return;
      setFalhou(true);
      toast.error(mensagemDeErroParaTela(e, "Erro ao carregar pacotes"));
    }
  }, [shop, list, lerVenda, iniciar, emVigor]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // a recepção não lê service_packages: nome e serviços do que já foi vendido também vêm do catálogo
  const catalogo = useMemo(() => new Map(venda.pacotes.map((p) => [p.id, p])), [venda]);
  const selectedPkg = catalogo.get(form.packageId);
  const nomeDoPacote = (s: Sold) => catalogo.get(s.package_id)?.name ?? "Pacote";

  // o valor da venda que esta tela mostra; nulo enquanto não dá para saber
  const digitado = centavosDoCampo(form.priceReais);
  const valorDaVenda = Number.isNaN(digitado)
    ? null
    : (digitado ?? selectedPkg?.price_cents ?? null);
  const emDinheiro = form.partes
    ? somaDaForma(form.partes, "cash")
    : form.paymentMethod === "cash"
      ? (valorDaVenda ?? 0)
      : 0;

  async function handlePurchase() {
    if (!shop || !form.clientId || !form.packageId) {
      toast.error(doRamo("Selecione cliente e pacote"));
      return;
    }
    if (!form.paymentMethod && !form.partes) {
      toast.error("Escolha a forma de pagamento");
      return;
    }
    // vazio = preço padrão do pacote; ambíguo ("1,234") não vende com valor adivinhado
    const lido = centavosDoCampo(form.priceReais);
    if (lido !== null && Number.isNaN(lido)) {
      toast.error(`Preço pago: ${AVISO_FORMATO_REAIS}`);
      return;
    }
    const dividida = form.partes ? formasDasPartes(form.partes, valorDaVenda) : null;
    if (dividida && "erro" in dividida) {
      toast.error(dividida.erro);
      return;
    }
    const troco = emDinheiro > 0 ? trocoDe(form.recebido, emDinheiro) : null;
    if (troco && "falta" in troco) {
      toast.error(faltaEmDinheiro(troco.falta));
      return;
    }
    // a venda é da loja onde foi pedida; o que vier depois só mexe na tela se ela continuar a mesma
    const lojaDaVenda = shop.id;
    setSaving(true);
    try {
      // sem mudar o preço, a recepção e a venda dividida mandam o que a tela mostrou: se ele mudou no meio, a venda é recusada
      const mostrado = dividida || !venda.preco_livre ? (valorDaVenda ?? undefined) : undefined;
      const priceCents = lido ?? mostrado;
      const r = await purchase({
        data: {
          shopId: lojaDaVenda,
          clientId: form.clientId,
          packageId: form.packageId,
          ...(dividida
            ? { formas: dividida.formas }
            : { paymentMethod: form.paymentMethod || undefined }),
          pedidoId: chaveDoEnvioGuardada(envioDaVenda(lojaDaVenda), ""),
          pricePaidCents: priceCents,
        },
      });
      esquecerChaveDoEnvio(envioDaVenda(lojaDaVenda));
      if (r.vendaAnteriorEntrou) {
        toast.error(
          "A venda anterior já tinha entrado, com os dados de antes. Confira na lista antes de vender de novo.",
        );
      } else {
        toast.success(
          r.jaVendido
            ? "A tentativa anterior já tinha entrado: é uma venda só. Para vender outro pacote igual, faça uma nova venda."
            : "Pacote vendido",
        );
      }
      if (emVigor(lojaDaVenda)) {
        setOpen(false);
        setForm(formVazio());
        setClienteEscolhido(null);
        void reload();
      }
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      // a recusa pode ser por preço ou permissão que mudou: mostra o que vale agora
      if (!venda.preco_livre && emVigor(lojaDaVenda)) void reload();
    } finally {
      setSaving(false);
    }
  }

  async function mudarRecepcao(ligada: boolean) {
    if (!shop) return;
    await definirRecepcao({ data: { shopId: shop.id, ligada } });
    if (emVigor(shop.id)) await reload();
  }

  // quem chama é o ConfirmarAcao: a falha sobe e aparece dentro do diálogo
  async function handleCancel(id: string) {
    await cancel({ data: { clientPackageId: id } });
    toast.success("Pacote cancelado");
    reload();
  }

  return (
    <div className="container mx-auto px-4 py-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Package className="h-6 w-6 text-primary" /> Pacotes Vendidos
          </h1>
          <p className="text-muted-foreground text-sm">
            {doRamo("Registre vendas de pacotes e consuma sessões dos clientes.")}
          </p>
          <p className="text-muted-foreground text-sm">
            A sessão usada gera comissão para quem atendeu, com a regra que está em Comissões.
          </p>
          {carregado && !venda.preco_livre && (
            <p className="text-muted-foreground text-sm">
              Para cancelar um pacote ou vender por outro preço, peça a quem é responsável.
            </p>
          )}
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          {venda.pode_vender && (
            <DialogTrigger asChild>
              <Button>
                <Plus className="h-4 w-4 mr-2" />
                Vender pacote
              </Button>
            </DialogTrigger>
          )}
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Registrar venda de pacote</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>{doRamo("Cliente")}</Label>
                {busca.erro ? (
                  <AvisoDeErro
                    mensagem={doRamo("Não foi possível buscar os clientes.")}
                    onTentar={() => setReleitura((n) => n + 1)}
                    tentando={busca.lendo}
                  />
                ) : null}
                <BuscaDeCliente
                  busca={busca}
                  escolhido={clienteEscolhido}
                  onEscolher={(c) => {
                    setClienteEscolhido({ id: c.id, name: c.name });
                    setForm((f) => ({ ...f, clientId: c.id }));
                  }}
                />
              </div>
              <div>
                <Label>Pacote</Label>
                <Select
                  value={form.packageId}
                  onValueChange={(v) => setForm((f) => ({ ...f, packageId: v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione" />
                  </SelectTrigger>
                  <SelectContent>
                    {venda.pacotes
                      .filter((p) => p.a_venda)
                      .map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name} ({p.total_sessions} sessões, {money(p.price_cents)})
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              {venda.preco_livre ? (
                <div>
                  <Label htmlFor="pacote-preco-pago">
                    Preço pago (R$){" "}
                    <span className="text-xs text-muted-foreground">
                      deixe vazio para usar{" "}
                      {selectedPkg ? money(selectedPkg.price_cents) : "o padrão"}
                    </span>
                  </Label>
                  <CampoDeReais
                    id="pacote-preco-pago"
                    value={form.priceReais}
                    onValueChange={(texto) => setForm((f) => ({ ...f, priceReais: texto }))}
                    placeholder="Ex: 200,00"
                  />
                </div>
              ) : selectedPkg ? (
                <p className="text-sm">
                  Valor da venda: <strong>{money(selectedPkg.price_cents)}</strong>
                </p>
              ) : null}
              {form.partes ? (
                <EditorDeFormas
                  id="pacote-partes"
                  partes={form.partes}
                  onPartes={(partes) => setForm((f) => ({ ...f, partes }))}
                  falta={valorDaVenda}
                  minimo={2}
                  disabled={saving}
                />
              ) : (
                <div>
                  <Label>Forma de pagamento</Label>
                  <Select
                    value={form.paymentMethod}
                    onValueChange={(v) =>
                      setForm((f) => ({
                        ...f,
                        paymentMethod: v as FormaDePagamentoDoPacote,
                      }))
                    }
                  >
                    <SelectTrigger aria-label="Forma de pagamento">
                      <SelectValue placeholder="Selecione" />
                    </SelectTrigger>
                    <SelectContent>
                      {FORMAS_DE_PAGAMENTO_DO_PACOTE.map((m) => (
                        <SelectItem key={m} value={m}>
                          {m === "other" ? "Outro" : rotuloMetodoPagamento(m)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    partes: f.partes
                      ? null
                      : [
                          { forma: f.paymentMethod, valor: "" },
                          { forma: "", valor: "" },
                        ],
                  }))
                }
              >
                {form.partes ? "Usar uma forma só" : "Dividir em mais de uma forma"}
              </Button>
              {emDinheiro > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Em dinheiro, a venda entra no caixa aberto.
                </p>
              ) : null}
              <RecebidoEmDinheiro
                id="pacote-recebido"
                emDinheiro={emDinheiro}
                recebido={form.recebido}
                onRecebido={(recebido) => setForm((f) => ({ ...f, recebido }))}
                disabled={saving}
              />
            </div>
            <DialogFooter>
              <Button onClick={handlePurchase} disabled={saving}>
                {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Confirmar venda
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {venda.pode_mudar && (
        <RecepcaoVendePacote ligada={venda.recepcao_vende} onMudar={mudarRecepcao} />
      )}

      {!carregado && falhou ? (
        <Card className="p-8 text-center text-sm" role="alert">
          Não foi possível carregar os pacotes deste estabelecimento.{" "}
          <Button size="sm" variant="outline" onClick={() => void reload()}>
            Tentar de novo
          </Button>
        </Card>
      ) : !carregado ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : sold.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">Nenhum pacote vendido ainda.</Card>
      ) : (
        <div className="grid gap-3">
          {sold.map((s) => {
            const left = s.total_sessions - s.sessions_used;
            const active = s.status === "active";
            return (
              <Card key={s.id} className="p-4 flex flex-wrap items-center gap-3 justify-between">
                <div className="space-y-1">
                  <div className="font-medium">{nomeDoPacote(s)}</div>
                  <div className="text-sm text-muted-foreground">
                    {doRamo("Cliente: ")}
                    {s.clients?.name ?? "-"}, Comprado em{" "}
                    {formatDateBR(s.purchased_at, relogioDaLoja(shop))}
                    {s.expires_at && `, Vence ${formatDateBR(s.expires_at, relogioDaLoja(shop))}`}
                  </div>
                  {s.price_paid_cents === 0 && (
                    <div className="text-sm text-muted-foreground">
                      Sem valor registrado: não gera comissão.
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={active ? "default" : "secondary"}>
                    {s.sessions_used}/{s.total_sessions} usadas
                  </Badge>
                  <Badge variant="outline">{rotulo(PACOTE_VENDIDO, s.status)}</Badge>
                  {active && left > 0 && (
                    <Button size="sm" variant="outline" onClick={() => setParaUsar(s)}>
                      <CheckCircle2 className="h-4 w-4 mr-1" /> Usar sessão
                    </Button>
                  )}
                  {s.price_paid_cents > 0 && venda.preco_livre && (
                    <Button size="sm" variant="ghost" onClick={() => setParaVerPagamento(s)}>
                      Pagamento
                    </Button>
                  )}
                  {active && venda.preco_livre && (
                    <Button size="sm" variant="ghost" onClick={() => setParaCancelar(s)}>
                      <XCircle className="h-4 w-4 mr-1" /> Cancelar
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {shop && paraUsar && (
        <UsarSessao
          key={paraUsar.id}
          loja={shop.id}
          pacote={{
            id: paraUsar.id,
            nome: nomeDoPacote(paraUsar),
            cliente: paraUsar.clients?.name ?? doRamo("cliente"),
            servicos: catalogo.get(paraUsar.package_id)?.service_ids ?? [],
            semValor: paraUsar.price_paid_cents === 0,
          }}
          onFechar={() => setParaUsar(null)}
          onUsada={() => void reload()}
        />
      )}
      {shop && paraVerPagamento && (
        <PagamentoDoPacote
          key={paraVerPagamento.id}
          pacote={{
            id: paraVerPagamento.id,
            nome: nomeDoPacote(paraVerPagamento),
            cliente: paraVerPagamento.clients?.name ?? doRamo("cliente"),
            // o da lista relida: devolver e desfazer mudam o status com a janela aberta
            cancelado: sold.find((s) => s.id === paraVerPagamento.id)?.status === "canceled",
          }}
          fuso={relogioDaLoja(shop)}
          onFechar={() => setParaVerPagamento(null)}
          aoMudar={() => void reload()}
        />
      )}
      <ConfirmarAcao
        aberto={paraCancelar !== null}
        onFechar={() => setParaCancelar(null)}
        titulo="Cancelar este pacote?"
        descricao={
          paraCancelar &&
          `O pacote “${nomeDoPacote(paraCancelar)}” de ${paraCancelar.clients?.name ?? doRamo("um cliente")} será cancelado. Sobram ${paraCancelar.total_sessions - paraCancelar.sessions_used} de ${paraCancelar.total_sessions} sessões, que deixam de poder ser usadas.${paraCancelar.price_paid_cents > 0 ? " Cancelar não devolve o valor: para devolver, use “Pagamento”." : ""}`
        }
        rotuloConfirmar="Cancelar pacote"
        rotuloCancelar="Voltar"
        onConfirmar={() => (paraCancelar ? handleCancel(paraCancelar.id) : undefined)}
      />
    </div>
  );
}
