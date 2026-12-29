import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CampoDeReais } from "@/components/campo-de-reais";
import { FormaDePagamento } from "@/components/clube/forma-de-pagamento";
import { Button } from "@/components/ui/button";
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
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { comoPagou, encerrarClube, type Assinante } from "@/lib/financeiro/clube";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import type { FormaDePagamentoDoPacote } from "@/lib/financeiro/metodo-pagamento";
import { rotuloDia } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** No fim do período pago, qualquer pessoa da gestão. Na hora, com ou sem devolução, só a dona e a sócia. */
export function EncerrarClube({
  assinante,
  podeDevolver,
  onFechar,
  onMudou,
}: {
  assinante: Assinante;
  podeDevolver: boolean;
  onFechar: () => void;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const jaNaoRenova = assinante.situacao === "nao_renova";
  const [agora, setAgora] = useState(jaNaoRenova);
  const [valor, setValor] = useState("");
  const [forma, setForma] = useState<FormaDePagamentoDoPacote | "">("");
  const [motivo, setMotivo] = useState("");
  const [salvando, setSalvando] = useState(false);

  const maximo = assinante.devolvivel_centavos ?? 0;
  const centavos = agora ? (centavosDoCampo(valor) ?? 0) : 0;
  const devolve = centavos !== 0;
  const erroDoValor = Number.isNaN(centavos)
    ? AVISO_FORMATO_REAIS
    : centavos > maximo
      ? `No máximo ${formatCents(maximo)}, o que foi pago neste período.`
      : null;
  const pronto = !erroDoValor && (!devolve || (forma !== "" && motivo.trim().length >= 3));

  async function encerrar() {
    if (!pronto || salvando) return;
    const nome = `brizu:clube-encerrar:${assinante.id}`;
    const devolucao = devolve && forma !== "" ? { centavos, forma, motivo: motivo.trim() } : null;
    setSalvando(true);
    try {
      const r = await encerrarClube({
        assinatura: assinante.id,
        agora,
        devolucao,
        pedido: chaveDoEnvioGuardada(nome, JSON.stringify([agora, devolucao])),
      });
      esquecerChaveDoEnvio(nome);
      if (!r.ok) {
        toast.error(r.aviso);
        setSalvando(false);
        return;
      }
      toast.success(
        devolucao
          ? `Clube encerrado. ${formatCents(centavos)} saíram do financeiro como devolução.`
          : "Clube encerrado.",
      );
      onMudou();
      onFechar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      setSalvando(false);
    }
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !salvando && onFechar()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Encerrar o clube de {assinante.cliente}</DialogTitle>
          <DialogDescription>
            {assinante.plano}, pago até a véspera de{" "}
            {rotuloDia(assinante.pago_ate, { day: "2-digit", month: "2-digit", year: "numeric" })}.
          </DialogDescription>
        </DialogHeader>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Quando?</legend>
          {!jaNaoRenova && (
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input
                type="radio"
                name="quando"
                className="mt-1"
                checked={!agora}
                onChange={() => setAgora(false)}
              />
              <span>
                {doRamo(
                  "No fim do período já pago. O cliente usa o que resta, e nada é devolvido.",
                )}
              </span>
            </label>
          )}
          {podeDevolver && (
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input
                type="radio"
                name="quando"
                className="mt-1"
                checked={agora}
                onChange={() => setAgora(true)}
              />
              <span>Agora. O benefício para hoje, inclusive para os horários já marcados.</span>
            </label>
          )}
        </fieldset>
        {agora && maximo > 0 && (
          <div className="space-y-4">
            <div>
              <Label htmlFor="clube-devolver">{doRamo("Devolver ao cliente (R$)")}</Label>
              <CampoDeReais
                id="clube-devolver"
                value={valor}
                onValueChange={setValor}
                aria-invalid={erroDoValor !== null}
                aria-describedby="clube-devolver-ajuda"
              />
              <p
                id="clube-devolver-ajuda"
                className={`mt-1 text-xs ${erroDoValor ? "text-destructive" : "text-muted-foreground"}`}
              >
                {erroDoValor ?? `Até ${formatCents(maximo)}. Vazio, nada é devolvido.`}
              </p>
            </div>
            {devolve && !erroDoValor && (
              <>
                <p className="text-sm">{comoPagou(assinante.pagos ?? [], doRamo)}</p>
                <FormaDePagamento
                  id="clube-forma-devolver"
                  rotulo="Como o dinheiro volta?"
                  valor={forma}
                  onEscolher={setForma}
                />
                <div>
                  <Label htmlFor="clube-motivo">Motivo</Label>
                  <Input
                    id="clube-motivo"
                    value={motivo}
                    maxLength={200}
                    onChange={(e) => setMotivo(e.target.value)}
                  />
                </div>
              </>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            onClick={() => void encerrar()}
            disabled={!pronto || salvando}
          >
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {devolve && !erroDoValor ? `Encerrar e devolver ${formatCents(centavos)}` : "Encerrar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
