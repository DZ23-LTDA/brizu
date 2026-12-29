import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ajustarRetorno,
  lerRetorno,
  textoDoErroDoRetorno,
  type RetornoDoAtendimento,
} from "@/lib/agenda/retorno";
import { somarDias } from "@/lib/shop-clock";

const dataBR = (dia: string) => dia.split("-").reverse().join("/");

function resumo(r: RetornoDoAtendimento): string {
  if (!r.data) return "Sem data de retorno.";
  const origem = r.ajustado ? "ajustada" : `${r.dias_do_servico} dias depois do atendimento`;
  return `Volta sugerida em ${dataBR(r.data)} (${origem}).`;
}

const SITUACAO: Partial<Record<RetornoDoAtendimento["situacao"], string>> = {
  sending: "O convite está saindo agora.",
  sent: "O convite já saiu.",
  uncertain: "O convite pode ter saído: não foi possível confirmar.",
  not_sent: "O convite desta data não saiu.",
};

/**
 * A data de volta de um atendimento concluído (3484), para a agenda da equipe e a do profissional: fechada por padrão, e só ao
 * abrir é que lê, para a lista não fazer uma leitura por linha.
 */
export function RetornoSugerido({
  appointmentId,
  status,
  descricao,
  onMarcar,
}: {
  appointmentId: string;
  status: string;
  /** "Ana às 10:00": para o nome acessível do botão */
  descricao: string;
  /** Quem marca para o cliente: abre o agendamento no dia de volta. Sem isto, só a data. */
  onMarcar?: (dia: string) => void;
}) {
  const [aberto, setAberto] = useState(false);
  const idDoPainel = useId();
  if (status !== "completed") return null;
  return (
    <div className="w-full">
      <button
        type="button"
        aria-label={`Retorno sugerido de ${descricao}`}
        aria-expanded={aberto}
        aria-controls={idDoPainel}
        onClick={() => setAberto((v) => !v)}
        className="min-h-11 rounded-md px-1 text-sm font-medium text-gold-ink underline-offset-4 hover:underline"
      >
        Retorno sugerido
      </button>
      <div id={idDoPainel} hidden={!aberto}>
        {aberto ? <Ajuste appointmentId={appointmentId} onMarcar={onMarcar} /> : null}
      </div>
    </div>
  );
}

function Ajuste({
  appointmentId,
  onMarcar,
}: {
  appointmentId: string;
  onMarcar?: (dia: string) => void;
}) {
  const cliente = useQueryClient();
  const chave = ["retorno-do-atendimento", appointmentId];
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: chave,
    queryFn: () => lerRetorno(appointmentId),
  });
  const [dia, setDia] = useState<string | null>(null);
  const idDaData = useId();
  const salvar = useMutation({
    mutationFn: (novo: string | null) => ajustarRetorno(appointmentId, novo),
    onSuccess: (novo) => {
      cliente.setQueryData(chave, novo);
      setDia(null);
      toast.success(novo.data ? `Retorno em ${dataBR(novo.data)}.` : "Retorno retirado.");
    },
    onError: (erro) => {
      toast.error(textoDoErroDoRetorno(erro));
      void refetch();
    },
  });

  if (isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar o retorno."
        onTentar={() => void refetch()}
        tentando={isFetching}
      />
    );
  }
  if (!data) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Carregando o retorno…
      </p>
    );
  }
  const amanha = somarDias(data.hoje, 1);
  const escolhido = dia ?? data.data ?? "";
  const valido = escolhido >= amanha && escolhido <= data.ate;
  // a data gravada, não a que está sendo digitada; a de hoje para trás já passou
  const diaDeVolta = data.data && data.data >= amanha ? data.data : null;
  return (
    <div className="space-y-3 rounded-md border p-3 text-sm">
      <p role="status">
        {resumo(data)} {SITUACAO[data.situacao] ?? ""}
      </p>
      {onMarcar && diaDeVolta ? (
        <Button
          type="button"
          className="min-h-11"
          disabled={salvar.isPending}
          onClick={() => onMarcar(diaDeVolta)}
        >
          Marcar retorno em {dataBR(diaDeVolta)}
        </Button>
      ) : null}
      {data.pode_mudar ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (valido) salvar.mutate(escolhido);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={idDaData}>Voltar em</Label>
            <Input
              id={idDaData}
              type="date"
              className="min-h-11 w-44"
              min={amanha}
              max={data.ate}
              value={escolhido}
              onChange={(e) => setDia(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            className="min-h-11"
            disabled={salvar.isPending || !valido || escolhido === data.data}
          >
            Salvar data
          </Button>
          {data.data ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={salvar.isPending}
              onClick={() => salvar.mutate(null)}
            >
              Tirar retorno
            </Button>
          ) : null}
        </form>
      ) : null}
      <p className="text-xs text-muted-foreground">
        O convite por WhatsApp só sai se o estabelecimento ligou o envio em Automações e a pessoa
        aceitou receber divulgação.
      </p>
    </div>
  );
}
