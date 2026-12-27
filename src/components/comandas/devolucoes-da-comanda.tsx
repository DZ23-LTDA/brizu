import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { GorjetasDaComanda } from "@/components/gorjetas/gorjetas-da-comanda";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import {
  desfazerDevolucao,
  devolverNoBalcao,
  lerDevolucoes,
  TEXTOS_DA_DEVOLUCAO,
  type Devolucao,
} from "@/lib/financeiro/devolver-no-balcao";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { FORMAS_DO_BALCAO } from "@/lib/financeiro/formas-de-pagamento";
import { devolverGorjeta, TEXTOS_DA_GORJETA } from "@/lib/financeiro/gorjetas";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/**
 * A leitura da contestação, feita toda vez que a janela abre: a da tela pode ser antiga. Confirmar espera por ela;
 * se ela e a nova tentativa da pessoa falharem, a devolução é permitida com o aviso à vista: o estabelecimento não
 * fica preso por uma leitura.
 */
type LeituraDaContestacao = "conferindo" | "falhou" | "falhou_de_novo" | "feita";
type Contestacao = { contestado: boolean; perdida: boolean };

/**
 * O que já foi devolvido ao cliente nesta comanda fechada e, para a dona e a sócia, devolver e desfazer
 * (migração 20261124003161). Quem pode, quanto resta e até quando se desfaz: tudo vem do banco.
 */
export function DevolucoesDaComanda({
  shopId,
  comandaId,
  formaDaVenda,
  pagoOnline,
  contestado,
  perdida,
  conferirContestacao,
  fuso,
  acesso,
}: {
  shopId: string;
  comandaId: string;
  formaDaVenda: string | null;
  /** centavos pagos online nesta comanda: voltam pela Agenda, não daqui */
  pagoOnline: number;
  /** o cliente contestou no banco o que pagou online */
  contestado: boolean;
  /** contestado, e o banco já deu razão ao cliente */
  perdida: boolean;
  /** lê a contestação agora; rejeita se não conseguir */
  conferirContestacao: () => Promise<Contestacao>;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
}) {
  const qc = useQueryClient();
  const chaveDoCache = ["comanda-devolucoes", shopId, comandaId, acesso];
  const leitura = useQuery({ queryKey: chaveDoCache, queryFn: () => lerDevolucoes(comandaId) });
  const reler = () => qc.invalidateQueries({ queryKey: chaveDoCache });

  const [aberto, setAberto] = useState(false);
  const [valor, setValor] = useState("");
  const [forma, setForma] = useState("");
  const [motivo, setMotivo] = useState("");
  // a gorjeta não volta sozinha: a pessoa marca
  const [comGorjeta, setComGorjeta] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // o pedido que o banco devolveu com o aviso da forma: a confirmação vale só para ele, igual
  const [avisado, setAvisado] = useState<string | null>(null);
  const [desfazendo, setDesfazendo] = useState<Devolucao | null>(null);
  // a mesma chave até o banco responder, mesmo saindo da tela ou recarregando: repetir não devolve duas vezes.
  // Guarda só a chave: o motivo é texto livre e pode citar o cliente
  const envio = `brizu:devolucao:${comandaId}`;
  const semResposta = useRef(false);
  const [leituraOnline, setLeituraOnline] = useState<LeituraDaContestacao>("conferindo");
  const [lida, setLida] = useState<Contestacao | null>(null);
  // só a leitura mais recente vale: fechar e abrir a janela no meio de uma começa outra
  const vezDaLeitura = useRef(0);

  async function conferir(novaTentativa: boolean) {
    const vez = ++vezDaLeitura.current;
    setLeituraOnline("conferindo");
    let resultado: Contestacao | null = null;
    try {
      resultado = await conferirContestacao();
    } catch {
      // o aviso na janela diz que não deu
    }
    if (vez !== vezDaLeitura.current) return;
    if (resultado) setLida(resultado);
    setLeituraOnline(resultado ? "feita" : novaTentativa ? "falhou_de_novo" : "falhou");
  }

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar as devoluções desta comanda."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) return null;
  const { podeDevolver, saldo, devolucoes, gorjetas } = leitura.data;
  const temSaldo = podeDevolver && saldo > 0;
  const naoVoltaram = gorjetas.filter((g) => !g.devolvida);
  const listaDeGorjetas = (
    <GorjetasDaComanda
      gorjetas={gorjetas}
      podeDevolver={podeDevolver}
      aoMudar={() => void reler()}
    />
  );
  if (!temSaldo && devolucoes.length === 0 && !(podeDevolver && pagoOnline > 0)) {
    return listaDeGorjetas;
  }

  const centavos = centavosDoCampo(valor);
  const naJanela = lida ?? { contestado, perdida };
  const pedido = `${forma}:${centavos}`;
  const ciente = avisado === pedido;
  const valorOk = centavos !== null && centavos > 0 && centavos <= saldo;

  function abrir() {
    // um pedido sem resposta continua como estava, para ser repetido igual
    if (!semResposta.current) {
      setValor(centavosParaTexto(saldo));
      setForma(formaDaVenda && FORMAS_DO_BALCAO.includes(formaDaVenda) ? formaDaVenda : "");
      setMotivo("");
      setComGorjeta(false);
      setErro(null);
      setAvisado(null);
    }
    setLida(null);
    setAberto(true);
    void conferir(false);
  }

  async function devolver(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!valorOk) return setErro(TEXTOS_DA_DEVOLUCAO.valor(saldo));
    if (!forma) return setErro(TEXTOS_DA_DEVOLUCAO.forma);
    if (motivo.trim().length < 3) return setErro(TEXTOS_DA_DEVOLUCAO.motivo);
    setErro(null);
    setEnviando(true);
    const r = await devolverNoBalcao({
      comandaId,
      centavos,
      forma,
      motivo: motivo.trim(),
      chave: chaveDoEnvioGuardada(envio, ""),
      ciente,
    });
    // uma por vez, depois do serviço: a que falhar continua na lista, para devolver de lá
    const recusas = new Set<string>();
    if (r.ok && comGorjeta) {
      for (const g of naoVoltaram) {
        const volta = await devolverGorjeta(g.id, forma);
        if (!volta.ok) recusas.add(volta.mensagem);
      }
    }
    setEnviando(false);
    semResposta.current = !r.respondeu;
    if (r.respondeu) esquecerChaveDoEnvio(envio);
    if (!r.ok) {
      setErro(r.mensagem);
      if (r.pedeCiencia) setAvisado(pedido);
      if (r.respondeu) void reler();
      return;
    }
    setAberto(false);
    if (recusas.size > 0)
      toast.error(TEXTOS_DA_GORJETA.servicoSim, { description: [...recusas].join(" ") });
    else toast.success(`${formatCents(centavos)} devolvidos. A saída já está no Financeiro.`);
    void reler();
  }

  return (
    <>
      {listaDeGorjetas}
      <section aria-label="Devoluções ao cliente" className="space-y-3 border-t pt-4">
        {devolucoes.length > 0 ? (
          <>
            <h3 className="text-sm font-medium">Devoluções ao cliente</h3>
            <ul className="divide-y">
              {devolucoes.map((d) => (
                <li key={d.id} className="flex items-start justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium [overflow-wrap:anywhere]">
                      {d.motivo ?? "Motivo removido a pedido do cliente"}
                    </p>
                    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {d.feitaPor ?? "Pessoa sem nome no cadastro"}, {formatDateBR(d.feitaEm, fuso)}{" "}
                      às {formatTimeBR(d.feitaEm, fuso)}
                    </p>
                    {d.desfeitaEm ? (
                      <p className="text-xs [overflow-wrap:anywhere]">
                        Desfeita por {d.desfeitaPor ?? "pessoa sem nome no cadastro"},{" "}
                        {formatDateBR(d.desfeitaEm, fuso)} às {formatTimeBR(d.desfeitaEm, fuso)}
                      </p>
                    ) : podeDevolver && d.naoDesfaz ? (
                      <p className="text-xs text-muted-foreground">
                        {TEXTOS_DA_DEVOLUCAO.naoDesfaz[d.naoDesfaz]}
                      </p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={d.desfeitaEm ? "line-through" : "font-medium"}>
                      {formatCents(d.centavos)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {rotuloMetodoPagamento(d.forma)}
                    </p>
                    {podeDevolver && !d.desfeitaEm && !d.naoDesfaz ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Desfazer a devolução de ${formatCents(d.centavos)}`}
                        onClick={() => setDesfazendo(d)}
                      >
                        Desfazer
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {podeDevolver && pagoOnline > 0 ? (
          <p className="text-sm text-muted-foreground">
            {perdida
              ? TEXTOS_DA_DEVOLUCAO.perdida
              : contestado
                ? TEXTOS_DA_DEVOLUCAO.contestado
                : TEXTOS_DA_DEVOLUCAO.online(pagoOnline)}
          </p>
        ) : null}

        {temSaldo ? (
          <Button variant="outline" onClick={abrir}>
            <Undo2 className="mr-1 h-4 w-4" aria-hidden="true" /> Devolver ao cliente
          </Button>
        ) : null}

        <Dialog open={aberto} onOpenChange={(v) => !enviando && setAberto(v)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Devolver ao cliente</DialogTitle>
              <DialogDescription>
                É possível devolver até {formatCents(saldo)}. A saída entra hoje no Financeiro, e a
                venda continua no dia dela.
              </DialogDescription>
            </DialogHeader>
            {naJanela.contestado ? (
              <p role="note" className="rounded-md border border-destructive/40 p-3 text-sm">
                {naJanela.perdida
                  ? TEXTOS_DA_DEVOLUCAO.perdida
                  : TEXTOS_DA_DEVOLUCAO.contestadoAoConfirmar}
              </p>
            ) : null}
            {leituraOnline === "conferindo" ? (
              <p role="status" className="text-sm text-muted-foreground">
                {TEXTOS_DA_DEVOLUCAO.conferindoContestacao}
              </p>
            ) : leituraOnline !== "feita" ? (
              <div
                role="note"
                className="space-y-2 rounded-md border border-destructive/40 p-3 text-sm"
              >
                <p>{TEXTOS_DA_DEVOLUCAO.contestacaoNaoConferida}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void conferir(true)}
                >
                  Tentar de novo
                </Button>
              </div>
            ) : null}
            <form className="space-y-4" onSubmit={(e) => void devolver(e)} noValidate>
              <div className="space-y-1">
                <Label htmlFor="devolucao-valor">Valor (R$)</Label>
                <CampoDeReais
                  id="devolucao-valor"
                  value={valor}
                  onValueChange={setValor}
                  maxCentavos={saldo}
                  disabled={enviando}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="devolucao-forma">Como o dinheiro volta</Label>
                <Select value={forma} onValueChange={setForma} disabled={enviando}>
                  <SelectTrigger id="devolucao-forma">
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
                <p className="text-xs text-muted-foreground">
                  {forma === "cash" ? TEXTOS_DA_DEVOLUCAO.dinheiro : TEXTOS_DA_DEVOLUCAO.outras}
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="devolucao-motivo">Motivo</Label>
                <Input
                  id="devolucao-motivo"
                  value={motivo}
                  maxLength={200}
                  onChange={(e) => setMotivo(e.target.value)}
                  disabled={enviando}
                />
              </div>
              {naoVoltaram.length > 0 ? (
                <div className="space-y-1">
                  <div className="flex min-h-11 items-center gap-2">
                    <Checkbox
                      id="devolucao-gorjeta"
                      checked={comGorjeta}
                      onCheckedChange={(v) => setComGorjeta(v === true)}
                      disabled={enviando}
                    />
                    <Label htmlFor="devolucao-gorjeta">
                      Devolver também a gorjeta de{" "}
                      {formatCents(naoVoltaram.reduce((soma, g) => soma + g.centavos, 0))}?
                    </Label>
                  </div>
                  {comGorjeta && naoVoltaram.some((g) => g.entregue) ? (
                    <p className="text-xs">{TEXTOS_DA_GORJETA.saiDoEstabelecimento}</p>
                  ) : null}
                </div>
              ) : null}
              {erro ? (
                <p role="alert" className="text-sm text-destructive">
                  {erro}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={enviando}
                  onClick={() => setAberto(false)}
                >
                  Voltar
                </Button>
                <Button
                  type="submit"
                  disabled={
                    enviando || leituraOnline === "conferindo" || leituraOnline === "falhou"
                  }
                  aria-busy={enviando || leituraOnline === "conferindo"}
                >
                  {enviando ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  {valorOk
                    ? `Devolver ${formatCents(centavos)}${ciente ? " mesmo assim" : ""}`
                    : "Devolver"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <ConfirmarAcao
          aberto={desfazendo !== null}
          onFechar={() => setDesfazendo(null)}
          titulo="Desfazer esta devolução?"
          descricao={
            desfazendo
              ? TEXTOS_DA_DEVOLUCAO.desfazer(desfazendo.centavos, desfazendo.forma)
              : undefined
          }
          rotuloConfirmar="Desfazer devolução"
          rotuloCancelar="Voltar"
          onConfirmar={async () => {
            const r = await desfazerDevolucao(desfazendo!.id);
            void reler();
            if (!r.ok) throw new ErroComMensagemPronta(r.mensagem);
            toast.success("Devolução desfeita.");
          }}
        />
      </section>
    </>
  );
}
