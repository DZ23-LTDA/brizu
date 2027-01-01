import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CancelarNota } from "@/components/comandas/cancelar-nota";
import { ArquivosDaNota } from "@/components/fiscal/arquivos-da-nota";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  cancelamentoAndando,
  documentoDaNota,
  MOTIVOS_DA_NOTA,
  notaAndando,
  podePedirNota,
  RECUSAS_DA_NOTA,
  TEXTO_DO_ESTADO,
} from "@/lib/fiscal/nota";
import { pedirNotaDaComanda, verNotaDaComanda } from "@/lib/fiscal/nota.functions";

type Props = {
  shopId: string;
  comandaId: string;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
};

/** A nota fiscal de uma comanda fechada. Quem não usa emissor não vê nada aqui. */
export function NotaDaComanda({ shopId, comandaId, fuso, acesso }: Props) {
  const doRamo = useTextoDoRamo();
  const id = useId();
  const qc = useQueryClient();
  const ver = useServerFn(verNotaDaComanda);
  const pedir = useServerFn(pedirNotaDaComanda);
  const chave = ["comanda-nota", shopId, comandaId, acesso];
  const leitura = useQuery({
    queryKey: chave,
    queryFn: () => ver({ data: { shopId, comandaId } }),
    refetchInterval: (q) => {
      const lida = q.state.data?.nota;
      return notaAndando(lida?.estado) || cancelamentoAndando(lida?.cancelamento?.estado)
        ? 15_000
        : false;
    },
  });

  const [comCliente, setComCliente] = useState(false);
  const [nome, setNome] = useState("");
  const [documento, setDocumento] = useState("");
  const documentoErrado = documento.trim() !== "" && documentoDaNota(documento) === null;
  const falta = comCliente && (nome.trim().length < 2 || !documento.trim() || documentoErrado);

  const envio = useMutation({
    mutationFn: () =>
      pedir({ data: { shopId, comandaId, cliente: comCliente ? { nome, documento } : null } }),
    onSuccess: (r) => {
      if (r.ok) {
        toast.success("Nota pedida. Avisamos aqui quando sair.");
        setComCliente(false);
        setNome("");
        setDocumento("");
      } else toast.error(RECUSAS_DA_NOTA[r.porque]);
      void qc.invalidateQueries({ queryKey: chave });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  if (leitura.isError)
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar a nota fiscal desta comanda."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  const n = leitura.data;
  if (!n?.usaEmissor) return null;
  const { nota } = n;
  // a nota parada volta com os mesmos dados; só a recusada, a cancelada ou a que não existe aceita dados novos
  const nova = nota === null || nota.estado === "recusada" || nota.estado === "cancelada";

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (!falta && !envio.isPending) envio.mutate();
  };

  return (
    <section aria-labelledby={`${id}-titulo`} className="space-y-3 border-t pt-4">
      <h3 id={`${id}-titulo`} className="text-sm font-medium">
        Nota fiscal
      </h3>
      {nota ? (
        <div role="status" className="space-y-1 text-sm">
          <p className="font-medium">
            {TEXTO_DO_ESTADO[nota.estado]}
            {nota.numero ? `, nº ${nota.numero}` : ""}
            {nota.deTeste ? " (teste, sem valor fiscal)" : ""}
          </p>
          <p className="text-muted-foreground">
            {formatCents(nota.valorCentavos)}, {formatDateTimeLocal(nota.mudouEm, fuso)}
          </p>
          {nota.motivo && nota.estado !== "emitida" ? <p>{MOTIVOS_DA_NOTA[nota.motivo]}</p> : null}
          {nota.detalhe ? (
            <details>
              <summary className="min-h-11 cursor-pointer py-2.5">Detalhes para o contador</summary>
              <p className="text-muted-foreground [overflow-wrap:anywhere]">{nota.detalhe}</p>
            </details>
          ) : null}
        </div>
      ) : null}
      {nota && (nota.estado === "emitida" || nota.estado === "cancelada") ? (
        <ArquivosDaNota id={nota.id} pdf={nota.temPdf} xml={nota.temXml} />
      ) : null}
      {nota?.estado === "emitida" ? (
        <>
          {n.dinheiroVoltou ? (
            <p className="text-sm">
              {doRamo("O dinheiro voltou para o cliente, mas a nota fiscal continua valendo.")}
              {n.podeCancelar ? " Fale com o contador se for preciso cancelar." : ""}
            </p>
          ) : null}
          {n.recusa === "parceiro" ? (
            <p className="text-sm">
              Esta nota saiu sem separar a parte do profissional parceiro. Confira com o contador se
              é preciso cancelar.
            </p>
          ) : null}
          <CancelarNota
            shopId={shopId}
            nota={nota}
            pode={n.podeCancelar}
            aberto={n.cancelamentoAberto}
            onMudou={() => void qc.invalidateQueries({ queryKey: chave })}
          />
        </>
      ) : null}
      {n.canceladas.map((c) => (
        <div key={c.id} className="space-y-2 text-sm">
          <p>Nota cancelada antes desta{c.numero ? `, nº ${c.numero}` : ""}</p>
          <ArquivosDaNota id={c.id} pdf={c.temPdf} xml={c.temXml} />
        </div>
      ))}

      {n.recusa &&
      (nova ||
        nota.estado === "falta_configurar" ||
        (nota.estado === "na_fila" && n.recusa === "responda_parceiro")) ? (
        <p className="text-sm">{RECUSAS_DA_NOTA[n.recusa]}</p>
      ) : null}

      {podePedirNota(n) ? (
        <form onSubmit={enviar} className="space-y-3">
          {nova ? (
            <>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={comCliente}
                  onChange={(e) => setComCliente(e.target.checked)}
                />
                {doRamo("O cliente quer CPF ou CNPJ na nota")}
              </label>
              {comCliente ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-nome`}>Nome completo ou da empresa</Label>
                    <Input
                      id={`${id}-nome`}
                      value={nome}
                      maxLength={150}
                      autoComplete="off"
                      onChange={(e) => setNome(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-documento`}>CPF ou CNPJ</Label>
                    <Input
                      id={`${id}-documento`}
                      value={documento}
                      maxLength={30}
                      autoComplete="off"
                      aria-invalid={documentoErrado}
                      aria-describedby={`${id}-documento-ajuda`}
                      onChange={(e) => setDocumento(e.target.value)}
                    />
                    <p id={`${id}-documento-ajuda`} className="text-sm text-muted-foreground">
                      {documentoErrado
                        ? "Confira os números: este documento não existe."
                        : "Vai só para a nota."}
                    </p>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
          <Button
            type="submit"
            variant="outline"
            className="min-h-11"
            disabled={falta || envio.isPending}
          >
            {envio.isPending
              ? "Pedindo…"
              : nota === null
                ? `Pedir nota (${formatCents(n.valorCentavos)})`
                : nova
                  ? "Pedir outra nota"
                  : "Tentar de novo"}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
