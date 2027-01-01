/**
 * Plataforma: destaque patrocinado do marketplace (migração 20261124003640). Liga e desliga a venda, define os preços,
 * concede e encerra destaques e mostra quem disputa cada cidade e ramo. Quem pode é o banco que confere: super
 * administração com o segundo fator.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AtoComTexto, type PedidoDeAto } from "@/components/platform/ato-com-texto";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { formatDateBR } from "@/lib/comum/format";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { RAMOS, ramosDaEmpresa } from "@/lib/loja/ramos";
import {
  DIAS_DOS_PACOTES,
  fraseDaRecusa,
  type EstabelecimentoParaDestaque,
  type ItemDoPainel,
  type PainelDoDestaque,
} from "@/lib/marketplace/destaque";

export const Route = createFileRoute("/_authenticated/platform/destaques")({
  component: PlatformDestaquesPage,
});

const nomeDoRamo = (id: string) => RAMOS.find((r) => r.id === id)?.nome ?? id;
const dia = (iso: string) => formatDateBR(iso, "America/Sao_Paulo");

function PlatformDestaquesPage() {
  const [painel, setPainel] = useState<PainelDoDestaque | null>(null);
  const [erro, setErro] = useState(false);
  const [pedido, setPedido] = useState<PedidoDeAto | null>(null);

  const carregar = useCallback(async () => {
    setErro(false);
    const r = await supabase.rpc("brizu_destaque_painel");
    if (r.error || !r.data) return setErro(true);
    setPainel(r.data as unknown as PainelDoDestaque);
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  function encerrar(item: ItemDoPainel) {
    setPedido({
      titulo: `Encerrar o destaque de ${item.nome}`,
      explicacao: "O estabelecimento sai do topo na hora. O motivo fica registrado.",
      acao: "Encerrar destaque",
      rotuloDoTexto: "Motivo",
      minimo: 10,
      destrutivo: true,
      confirmar: (motivo) =>
        void (async () => {
          const r = await supabase.rpc("brizu_destaque_encerrar", {
            _destaque_id: item.id,
            _motivo: motivo,
          });
          if (r.error) toast.error(fraseDaRecusa(r.error));
          else toast.success("Destaque encerrado.");
          await carregar();
        })(),
    });
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Destaques patrocinados</h1>
        <p className="text-sm text-muted-foreground">
          Posição paga no topo da vitrine, com o selo Patrocinado. Sai sozinha no vencimento.
        </p>
      </div>

      {erro ? (
        <Card className="space-y-3 p-6" role="alert">
          <p className="text-sm text-destructive">Não foi possível carregar os destaques.</p>
          <Button size="sm" variant="outline" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </Card>
      ) : painel === null ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
      ) : (
        <>
          {/* recarregou com outra configuração: o formulário recomeça dela, sem reenviar a antiga */}
          <Configuracao
            key={JSON.stringify([
              painel.venda_ligada,
              painel.vagas,
              painel.max_participantes,
              painel.pacotes,
            ])}
            painel={painel}
            salvo={carregar}
          />
          <Concessao salvo={carregar} />
          <section aria-labelledby="em-andamento" className="space-y-2">
            <h2 id="em-andamento" className="text-lg font-semibold">
              Em andamento, por cidade e ramo
            </h2>
            {painel.grupos.length === 0 ? (
              <Card className="p-6 text-sm text-muted-foreground">
                Nenhum destaque em andamento.
              </Card>
            ) : (
              <ul className="space-y-3">
                {painel.grupos.map((g) => (
                  <li key={`${g.uf}-${g.city_slug}-${g.ramo}`}>
                    <Card className="space-y-2 p-4">
                      <h3 className="font-semibold">
                        {g.city_slug.replaceAll("-", " ")} ({g.uf}), {nomeDoRamo(g.ramo)}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        {g.participantes} de {painel.max_participantes} lugares ocupados (quem está
                        fora do ar mantém o seu) para {painel.vagas} posições
                        {g.participantes > painel.vagas ? ", revezando a cada hora" : ""}.
                      </p>
                      <ul className="space-y-2">
                        {g.itens.map((item) => (
                          <li
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-sm"
                          >
                            <div className="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
                              {item.nome}, até {dia(item.fim)}
                              {item.origem === "compra" ? ", comprado" : ""}{" "}
                              {item.posicao !== null ? (
                                <Badge variant="secondary">No ar agora</Badge>
                              ) : (
                                <Badge variant="outline">Aguardando a vez</Badge>
                              )}
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              className="any-pointer-coarse:min-h-11"
                              onClick={() => encerrar(item)}
                            >
                              Encerrar
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      <AtoComTexto pedido={pedido} fechar={() => setPedido(null)} />
    </div>
  );
}

function Configuracao({ painel, salvo }: { painel: PainelDoDestaque; salvo: () => Promise<void> }) {
  const precoDe = (d: number) => painel.pacotes.find((p) => p.dias === d)?.preco_cents ?? null;
  const [ligada, setLigada] = useState(painel.venda_ligada);
  const [vagas, setVagas] = useState(String(painel.vagas));
  const [maximo, setMaximo] = useState(String(painel.max_participantes));
  const [precos, setPrecos] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      DIAS_DOS_PACOTES.map((d) => {
        const v = precoDe(d);
        return [d, v === null ? "" : centavosParaTexto(v)];
      }),
    ),
  );
  const [ocupado, setOcupado] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    const lidos = DIAS_DOS_PACOTES.map((d) => centavosDoCampo(precos[d] ?? ""));
    if (lidos.some((v) => v !== null && !Number.isFinite(v))) {
      toast.error("Use o preço no formato 1.234,56.");
      return;
    }
    setOcupado(true);
    const r = await supabase.rpc("brizu_destaque_configurar", {
      _venda_ligada: ligada,
      _vagas: Number(vagas),
      _max_participantes: Number(maximo),
      _preco_7: lidos[0] ?? null,
      _preco_15: lidos[1] ?? null,
      _preco_30: lidos[2] ?? null,
    });
    setOcupado(false);
    if (r.error) return void toast.error(fraseDaRecusa(r.error));
    toast.success("Configuração salva.");
    await salvo();
  }

  return (
    <Card className="p-4">
      <form onSubmit={(e) => void salvar(e)} className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold">Venda</h2>
          <Badge variant={painel.venda_ligada ? "default" : "outline"}>
            {painel.venda_ligada ? "Ligada" : "Desligada"}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Desligada: ninguém vê preço nem botão de contratar; só você concede destaque. Ligada: cada
          estabelecimento vê os pacotes e fala com o Brizu para contratar. A cobrança online ainda
          não está integrada, então, depois de receber, conceda o destaque aqui.
        </p>
        <div className="flex items-center gap-2">
          <Switch id="venda" checked={ligada} onCheckedChange={setLigada} />
          <Label htmlFor="venda">Vender destaques</Label>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {DIAS_DOS_PACOTES.map((d) => (
            <div key={d} className="space-y-1">
              <Label htmlFor={`preco-${d}`}>Preço de {d} dias (R$)</Label>
              <Input
                id={`preco-${d}`}
                inputMode="decimal"
                value={precos[d] ?? ""}
                placeholder="Sem preço"
                onChange={(e) => setPrecos((p) => ({ ...p, [d]: e.target.value }))}
              />
            </div>
          ))}
          <div className="space-y-1">
            <Label htmlFor="vagas">Posições por cidade e ramo</Label>
            <Input
              id="vagas"
              type="number"
              min={1}
              max={10}
              required
              value={vagas}
              onChange={(e) => setVagas(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="maximo">Máximo de estabelecimentos revezando</Label>
            <Input
              id="maximo"
              type="number"
              min={1}
              max={100}
              required
              value={maximo}
              onChange={(e) => setMaximo(e.target.value)}
            />
          </div>
        </div>
        <Button type="submit" disabled={ocupado} className="any-pointer-coarse:min-h-11">
          Salvar configuração
        </Button>
      </form>
    </Card>
  );
}

function Concessao({ salvo }: { salvo: () => Promise<void> }) {
  const [link, setLink] = useState("");
  const [achado, setAchado] = useState<EstabelecimentoParaDestaque | null>(null);
  const [ramo, setRamo] = useState("");
  const [dias, setDias] = useState<number>(7);
  const [ocupado, setOcupado] = useState(false);
  const ramos = ramosDaEmpresa(achado?.ramos);

  async function buscar(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    const r = await supabase.rpc("brizu_destaque_buscar", { _slug: link });
    setOcupado(false);
    if (r.error) return void toast.error(fraseDaRecusa(r.error));
    const loja = r.data as unknown as EstabelecimentoParaDestaque | null;
    setAchado(loja);
    setRamo(loja ? (ramosDaEmpresa(loja.ramos)[0]?.id ?? "") : "");
    if (!loja) toast.error("Nenhum estabelecimento com este link.");
  }

  async function conceder(e: FormEvent) {
    e.preventDefault();
    if (!achado) return;
    setOcupado(true);
    // confere de novo: concede o que a tela mostra (cidade, ramos e situação na vitrine); o banco recusa de todo jeito
    const agora = await supabase.rpc("brizu_destaque_buscar", { _slug: link });
    if (agora.error) {
      setOcupado(false);
      return void toast.error(fraseDaRecusa(agora.error));
    }
    const loja = agora.data as unknown as EstabelecimentoParaDestaque | null;
    if (
      loja?.shop_id !== achado.shop_id ||
      loja.cidade !== achado.cidade ||
      loja.uf !== achado.uf ||
      loja.assumido !== achado.assumido ||
      loja.na_vitrine !== achado.na_vitrine ||
      String(loja.ramos) !== String(achado.ramos)
    ) {
      setOcupado(false);
      setAchado(loja);
      setRamo(ramosDaEmpresa(loja?.ramos)[0]?.id ?? "");
      return void toast.error("O estabelecimento mudou desde a busca. Confira e conceda de novo.");
    }
    const r = await supabase.rpc("brizu_destaque_conceder", {
      _shop_id: achado.shop_id,
      _ramo: ramo,
      _dias: dias,
    });
    setOcupado(false);
    if (r.error) return void toast.error(fraseDaRecusa(r.error));
    toast.success(`Destaque de ${dias} dias concedido a ${achado.nome}.`);
    setAchado(null);
    setLink("");
    await salvo();
  }

  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-lg font-semibold">Conceder destaque</h2>
      <form onSubmit={(e) => void buscar(e)} className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor="link">Link do estabelecimento (o que vem depois de /)</Label>
          <Input
            id="link"
            required
            maxLength={160}
            value={link}
            onChange={(e) => {
              setLink(e.target.value);
              setAchado(null);
            }}
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          disabled={ocupado}
          className="any-pointer-coarse:min-h-11"
        >
          Buscar
        </Button>
      </form>
      {achado ? (
        <form onSubmit={(e) => void conceder(e)} className="space-y-2">
          <p className="text-sm font-medium [overflow-wrap:anywhere]">
            {achado.nome}
            {achado.cidade ? `, ${achado.cidade}` : ""}
            {achado.uf ? ` (${achado.uf})` : ""}
          </p>
          {!achado.assumido ? (
            <p className="text-sm text-destructive">
              {fraseDaRecusa({ message: "perfil_nao_assumido" })}
            </p>
          ) : !achado.na_vitrine ? (
            <p className="text-sm text-destructive">
              {fraseDaRecusa({ message: "fora_da_vitrine" })}
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor="ramo">Ramo</Label>
                <select
                  id="ramo"
                  className="h-10 rounded-md border border-input bg-background px-3 text-sm any-pointer-coarse:min-h-11"
                  value={ramo}
                  onChange={(e) => setRamo(e.target.value)}
                >
                  {ramos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.nome}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="dias">Duração</Label>
                <select
                  id="dias"
                  className="h-10 rounded-md border border-input bg-background px-3 text-sm any-pointer-coarse:min-h-11"
                  value={dias}
                  onChange={(e) => setDias(Number(e.target.value))}
                >
                  {DIAS_DOS_PACOTES.map((d) => (
                    <option key={d} value={d}>
                      {d} dias
                    </option>
                  ))}
                </select>
              </div>
              <Button type="submit" disabled={ocupado} className="any-pointer-coarse:min-h-11">
                Conceder destaque
              </Button>
            </div>
          )}
        </form>
      ) : null}
    </Card>
  );
}
