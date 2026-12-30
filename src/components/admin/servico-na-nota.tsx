import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  codigoDeServico,
  mostrarCodigo,
  RECUSAS,
  TEXTO_NA_NOTA_MAX,
  type EmissorNaTela,
} from "@/lib/fiscal/emissor";
import { gravarServicoNaNota } from "@/lib/fiscal/emissor.functions";

type Props = {
  shopId: string;
  servico: EmissorNaTela["servicos"][number];
  /** o código que está no emissor; null enquanto a chave não foi testada com sucesso */
  codigoNoEmissor: string | null;
  chaveDaConsulta: readonly unknown[];
};

/** Um serviço: o texto que o cliente lê na nota e o código que o contador informou. Vazio volta ao padrão. */
export function ServicoNaNota({ shopId, servico, codigoNoEmissor, chaveDaConsulta }: Props) {
  const id = useId();
  const queryClient = useQueryClient();
  const gravar = useServerFn(gravarServicoNaNota);
  const [texto, setTexto] = useState(servico.texto ?? "");
  const [codigo, setCodigo] = useState(servico.codigo ? mostrarCodigo(servico.codigo) : "");

  const limpo = codigo.trim() ? codigoDeServico(codigo) : null;
  const codigoErrado = codigo.trim() !== "" && limpo === null;
  const mudou = (texto.trim() || null) !== servico.texto || limpo !== servico.codigo;

  const salvar = useMutation({
    mutationFn: () =>
      gravar({
        data: { shopId, servicoId: servico.id, texto: texto.trim() || null, codigo: limpo },
      }),
    onSuccess: (r) => {
      if (!r.ok) {
        toast.error(RECUSAS[r.porque]);
        if (r.porque !== "nao_encontrado") return;
      } else toast.success(`${servico.nome}: salvo`);
      void queryClient.invalidateQueries({ queryKey: chaveDaConsulta });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (!codigoErrado && !salvar.isPending) salvar.mutate();
  };

  return (
    <li className="py-4">
      <form onSubmit={enviar} className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
        <p className="break-words text-sm font-medium sm:col-span-3">{servico.nome}</p>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-texto`}>Como aparece na nota</Label>
          <Input
            id={`${id}-texto`}
            value={texto}
            maxLength={TEXTO_NA_NOTA_MAX}
            placeholder={servico.nome}
            onChange={(e) => setTexto(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-codigo`}>Código do serviço</Label>
          <Input
            id={`${id}-codigo`}
            value={codigo}
            inputMode="numeric"
            placeholder={codigoNoEmissor ? mostrarCodigo(codigoNoEmissor) : "00.00.00"}
            aria-invalid={codigoErrado}
            aria-describedby={`${id}-ajuda`}
            onChange={(e) => setCodigo(e.target.value)}
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          className="min-h-11"
          aria-label={`Salvar ${servico.nome}`}
          disabled={!mudou || codigoErrado || salvar.isPending}
        >
          {salvar.isPending ? "Salvando…" : "Salvar"}
        </Button>
        <p id={`${id}-ajuda`} className="text-sm text-muted-foreground sm:col-span-3">
          {codigoErrado
            ? "O código tem seis números, como 06.01.01."
            : limpo && codigoNoEmissor && limpo !== codigoNoEmissor
              ? `Este código é diferente do que está no emissor (${mostrarCodigo(codigoNoEmissor)}). Por enquanto, não será possível pedir a nota deste serviço.`
              : ""}
        </p>
      </form>
    </li>
  );
}
