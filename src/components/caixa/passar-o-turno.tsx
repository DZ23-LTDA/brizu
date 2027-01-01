import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CampoDaContagem } from "@/components/caixa/contagem-do-caixa";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/comum/format";
import { ERRO_PADRAO } from "@/lib/comum/mensagem-de-erro";
import {
  contarCaixa,
  esperadoDaResposta,
  passarCaixa,
  resultado,
} from "@/lib/financeiro/caixa-acoes";
import { contadoDoCampo } from "@/lib/financeiro/dinheiro";
import { fraseDaDiferenca, nomeOu, type QuemRecebe } from "@/lib/financeiro/turnos-do-caixa";

/** Contar, explicar a diferença e escolher quem recebe. O caixa de quem sai fecha e o de quem entra abre juntos. */
export function PassarOTurno({
  sessaoId,
  pessoas,
  onFechar,
  onMudou,
}: {
  sessaoId: string;
  pessoas: QuemRecebe[];
  onFechar: () => void;
  onMudou: () => void;
}) {
  const [valor, setValor] = useState("");
  // só existe depois de contar: o banco não o entrega antes
  const [esperado, setEsperado] = useState<number | null>(null);
  const [explicacao, setExplicacao] = useState("");
  const [para, setPara] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  const contado = contadoDoCampo(valor);
  const diferenca = esperado !== null && contado !== null ? contado - esperado : null;
  const falta = !para || (diferenca !== 0 && !explicacao.trim());

  async function conferir() {
    if (contado === null) return;
    setEnviando(true);
    let resposta: { data: unknown; error: unknown };
    try {
      resposta = await contarCaixa(sessaoId, contado);
    } catch (erro) {
      resposta = { data: null, error: erro };
    }
    setEnviando(false);
    const v = esperadoDaResposta(resposta.data);
    if (v !== null) return setEsperado(v);
    const r = resultado(resposta);
    toast.error(r.ok ? ERRO_PADRAO : r.mensagem);
    // o caixa mudou enquanto a tela estava aberta (fechado, passado): a lista diz como ele está
    if (!r.ok && r.atualizar) sair();
  }

  function sair() {
    onFechar();
    onMudou();
  }

  async function passar() {
    if (contado === null || !para) return;
    setEnviando(true);
    const r = await passarCaixa(sessaoId, contado, para, diferenca ? explicacao.trim() : "");
    setEnviando(false);
    if (!r.ok) {
      // entrou ou saiu dinheiro depois da contagem: a diferença nova aparece, com o campo para explicar
      if (r.esperadoCents !== null && r.esperadoCents !== esperado)
        return setEsperado(r.esperadoCents);
      if (!r.atualizar) {
        toast.error(r.mensagem);
        return;
      }
      toast.error(`${r.mensagem} Confira a lista antes de tentar de novo.`);
      return sair();
    }
    const quem = pessoas.find((p) => p.conta === para);
    const nome = nomeOu(quem?.nome ?? null);
    toast.success(
      quem?.voce
        ? "O caixa agora está com você."
        : `Turno passado para ${nome}. Falta ${nome} conferir o dinheiro.`,
    );
    sair();
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !enviando && onFechar()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Passar o turno</DialogTitle>
          <DialogDescription>
            Conte o dinheiro do caixa e digite o valor. O esperado aparece depois.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Confira as formas de pagamento antes de passar. Depois, a forma de pagamento das vendas
            deste turno não pode mais ser corrigida.
          </p>
          <CampoDaContagem valor={valor} onValor={setValor} travado={esperado !== null} />
          <div aria-live="polite" className="text-sm">
            {esperado !== null && diferenca !== null && (
              <p>
                Esperado: {formatCents(esperado)}.{" "}
                <span className="font-medium">{fraseDaDiferenca(diferenca)}</span>
              </p>
            )}
          </div>
          {esperado !== null && diferenca !== 0 && (
            <div>
              <Label htmlFor="caixa-explicacao">Explique a diferença para continuar.</Label>
              <Textarea
                id="caixa-explicacao"
                value={explicacao}
                maxLength={500}
                onChange={(e) => setExplicacao(e.target.value)}
              />
            </div>
          )}
          {esperado !== null && (
            <fieldset>
              <legend className="text-sm font-medium">Quem recebe o caixa?</legend>
              {pessoas.map((p) => (
                <label key={p.conta} className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="radio"
                    name="caixa-quem-recebe"
                    className="h-5 w-5 accent-primary"
                    checked={para === p.conta}
                    onChange={() => setPara(p.conta)}
                  />
                  {nomeOu(p.nome)}
                  {p.voce ? " (você)" : ""}
                </label>
              ))}
            </fieldset>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={enviando}>
            Cancelar
          </Button>
          {esperado === null ? (
            <Button onClick={conferir} disabled={enviando || contado === null}>
              {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Conferir
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={enviando}
                onClick={() => {
                  setValor("");
                  setEsperado(null);
                }}
              >
                Contar de novo
              </Button>
              <Button onClick={passar} disabled={enviando || falta}>
                {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Passar o turno
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
