import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { ListaDeDevolucoes } from "@/components/comandas/lista-de-devolucoes";
import { Button } from "@/components/ui/button";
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
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import {
  devolverDoPacote,
  lerDevolucoesDoPacote,
  TEXTOS_DO_PACOTE,
} from "@/lib/financeiro/devolver-do-pacote";
import { TEXTOS_DA_DEVOLUCAO } from "@/lib/financeiro/devolver-no-balcao";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { FORMAS_DO_BALCAO } from "@/lib/financeiro/formas-de-pagamento";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/**
 * O que já voltou ao cliente deste pacote e, para a dona e a sócia, a conta aberta e o devolver (migração
 * 20261124003519). Fica dentro da janela "Pagamento do pacote".
 */
export function DevolverOPacote({
  pacoteId,
  cancelado,
  fuso,
  aoMudar,
}: {
  pacoteId: string;
  cancelado: boolean;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** devolveu ou desfez: o status do pacote e a forma que se corrige mudaram */
  aoMudar: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const chaveDoCache = ["devolucoes-do-pacote", pacoteId];
  const leitura = useQuery({
    queryKey: chaveDoCache,
    queryFn: () => lerDevolucoesDoPacote(pacoteId),
  });
  const [aberto, setAberto] = useState(false);
  const [valor, setValor] = useState("");
  const [forma, setForma] = useState("");
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // o pedido que o banco devolveu com o aviso da forma: a confirmação vale só para ele, igual
  const [avisado, setAvisado] = useState<string | null>(null);
  // a mesma chave até o banco responder: repetir não devolve duas vezes
  const envio = `brizu:devolucao-do-pacote:${pacoteId}`;
  const semResposta = useRef(false);

  function mudou() {
    void qc.invalidateQueries({ queryKey: chaveDoCache });
    aoMudar();
  }

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar as devoluções deste pacote."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) return null;
  const { podeDevolver, conta, horarios, devolucoes } = leitura.data;
  const temSaldo = podeDevolver && conta !== null && conta.saldo > 0;
  if (!temSaldo && devolucoes.length === 0) return null;

  const saldo = conta?.saldo ?? 0;
  const sugerido = conta?.sugerido ?? 0;
  const centavos = centavosDoCampo(valor);
  const valorOk = centavos !== null && centavos > 0 && centavos <= saldo;
  const pedido = `${forma}:${centavos}`;
  const ciente = avisado === pedido;

  function abrir() {
    // um pedido sem resposta continua como estava, para ser repetido igual
    if (!semResposta.current) {
      setValor(sugerido > 0 ? centavosParaTexto(sugerido) : "");
      setForma(conta?.forma && FORMAS_DO_BALCAO.includes(conta.forma) ? conta.forma : "");
      setMotivo("");
      setErro(null);
      setAvisado(null);
    }
    setAberto(true);
  }

  async function devolver(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!valorOk) return setErro(TEXTOS_DA_DEVOLUCAO.valor(saldo));
    if (!forma) return setErro(TEXTOS_DA_DEVOLUCAO.forma);
    const escrito = motivo.trim();
    if (centavos !== sugerido && escrito.length < 3) return setErro(TEXTOS_DO_PACOTE.outroValor);
    if (escrito && escrito.length < 3) return setErro(TEXTOS_DA_DEVOLUCAO.motivo);
    setErro(null);
    setEnviando(true);
    const r = await devolverDoPacote({
      pacoteId,
      centavos,
      forma,
      motivo: escrito,
      chave: chaveDoEnvioGuardada(envio, ""),
      ciente,
    });
    setEnviando(false);
    semResposta.current = !r.respondeu;
    if (r.respondeu) esquecerChaveDoEnvio(envio);
    if (!r.ok) {
      setErro(r.mensagem);
      if (r.pedeCiencia) setAvisado(pedido);
      else if (r.respondeu) mudou();
      return;
    }
    setAberto(false);
    toast.success(
      `Devolução de ${formatCents(centavos)} registrada${cancelado ? "" : ", e o pacote foi cancelado"}. A saída já está no Financeiro.`,
    );
    mudou();
  }

  return (
    <section aria-label={doRamo("Devoluções ao cliente")} className="space-y-3 border-t pt-4">
      <ListaDeDevolucoes
        devolucoes={devolucoes}
        podeDevolver={podeDevolver}
        fuso={fuso}
        aoDesfazer={mudou}
        avisoAoDesfazer={TEXTOS_DO_PACOTE.desfeito(devolucoes.filter((d) => !d.desfeitaEm).length)}
      />
      {temSaldo && horarios.length > 0 ? (
        <div role="note" className="space-y-2 text-sm">
          <p>{TEXTOS_DO_PACOTE.horarios(horarios.length)}</p>
          <ul className="list-disc pl-5 text-muted-foreground">
            {horarios.map((h) => (
              <li key={h.id} className="[overflow-wrap:anywhere]">
                {formatDateBR(h.inicio, fuso)} às {formatTimeBR(h.inicio, fuso)}
                {h.servico ? `, ${h.servico}` : null}
              </li>
            ))}
          </ul>
        </div>
      ) : temSaldo && !aberto ? (
        <Button variant="outline" onClick={abrir}>
          <Undo2 className="mr-1 h-4 w-4" aria-hidden="true" /> {doRamo("Devolver ao cliente")}
        </Button>
      ) : temSaldo ? (
        <form className="space-y-4" onSubmit={(e) => void devolver(e)} noValidate>
          <h3 className="text-sm font-medium">{doRamo("Devolver ao cliente")}</h3>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            <dt>Pago</dt>
            <dd className="text-right">{formatCents(conta.pago)}</dd>
            <dt>
              Sessões usadas: {conta.usadas} de {conta.total}
            </dt>
            <dd className="text-right">{formatCents(conta.usado)}</dd>
            {conta.devolvido > 0 ? (
              <>
                <dt>Já devolvido</dt>
                <dd className="text-right">{formatCents(conta.devolvido)}</dd>
              </>
            ) : null}
            <dt className="font-medium">Valor sugerido</dt>
            <dd className="text-right font-medium">{formatCents(sugerido)}</dd>
          </dl>
          <p className="text-xs text-muted-foreground">
            {conta.faltas > 0 ? `${TEXTOS_DO_PACOTE.faltas(conta.faltas)} ` : ""}
            {TEXTOS_DO_PACOTE.comissao}
            {cancelado ? "" : ` ${TEXTOS_DO_PACOTE.cancela}`}
          </p>
          <div className="space-y-1">
            <Label htmlFor="pacote-devolucao-valor">Valor (R$)</Label>
            <CampoDeReais
              id="pacote-devolucao-valor"
              value={valor}
              onValueChange={setValor}
              maxCentavos={saldo}
              disabled={enviando}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pacote-devolucao-forma">Como o dinheiro volta</Label>
            <Select value={forma} onValueChange={setForma} disabled={enviando}>
              <SelectTrigger id="pacote-devolucao-forma">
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
            <Label htmlFor="pacote-devolucao-motivo">
              Motivo{centavos === sugerido ? " (opcional)" : ""}
            </Label>
            <Input
              id="pacote-devolucao-motivo"
              value={motivo}
              maxLength={200}
              onChange={(e) => setMotivo(e.target.value)}
              disabled={enviando}
            />
          </div>
          {erro ? (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={enviando}
              onClick={() => setAberto(false)}
            >
              Voltar
            </Button>
            <Button type="submit" disabled={enviando} aria-busy={enviando}>
              {enviando ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              {valorOk
                ? `Devolver ${formatCents(centavos)}${ciente ? " mesmo assim" : ""}`
                : "Devolver"}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
