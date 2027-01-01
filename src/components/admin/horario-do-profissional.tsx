import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { HorarioDaSemana } from "@/components/admin/horario-da-semana";
import { QuemFicaDeFora } from "@/components/admin/quem-fica-de-fora";
import { SemanaSoLeitura } from "@/components/admin/semana-so-leitura";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import type { FicamDeFora } from "@/lib/agenda/expediente/dia-especial";
import { diasAlterados, type DiaEditavel } from "@/lib/agenda/expediente/expediente-da-semana";
import {
  avisoDoTurno,
  corpoDoHorario,
  erroDoTurno,
  mensagemDaRecusa,
  semanaDoProfissional,
  type HorarioDeQuemAtende,
  type RespostaDoHorario,
} from "@/lib/agenda/expediente/horario-do-profissional";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/**
 * O horário de um profissional. Ligado, "Usa o horário do estabelecimento"; desligado, os sete dias dele. Quem já
 * está marcado fora do novo horário aparece ANTES de gravar, e nada é cancelado. Quem usa passa a versão na `key`:
 * o que outra tela gravou descarta a edição feita sobre o horário antigo.
 */
export function HorarioDoProfissional({
  pessoa,
  daLoja,
  fuso,
  podeEditar,
  onMudou,
}: {
  pessoa: HorarioDeQuemAtende;
  daLoja: readonly DiaEditavel[];
  fuso: string;
  podeEditar: boolean;
  /** gravou, ou descobriu que outra tela gravou: é preciso ler de novo */
  onMudou: () => void;
}) {
  const id = `horario-${pessoa.professional_id}`;
  const gravados = pessoa.dias ? semanaDoProfissional(pessoa.dias) : null;
  const [usaODaLoja, setUsaODaLoja] = useState(!pessoa.proprio);
  /** null: fechado para edição */
  const [dias, setDias] = useState<readonly DiaEditavel[] | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, setPendente] = useState<FicamDeFora | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const editando = dias !== null;

  // o botão "Alterar" some ao abrir: o foco vai para o que apareceu
  useEffect(() => {
    if (editando) editor.current?.focus();
  }, [editando]);

  const lojaNoDia = (d: DiaEditavel) => daLoja.find((x) => x.weekday === d.weekday);
  const comErro = !!dias?.some((d) => erroDoTurno(d, lojaNoDia(d)) !== null);
  const voltaAoDaLoja = usaODaLoja && pessoa.proprio;
  const mudou =
    voltaAoDaLoja ||
    (dias !== null && (!gravados || diasAlterados(dias, gravados, true).length > 0));

  function limparAvisos() {
    setErro(null);
    setPendente(null);
  }

  function alternar(usa: boolean) {
    limparAvisos();
    setUsaODaLoja(usa);
    // o próprio começa igual ao do estabelecimento: a pessoa só muda o que é diferente
    setDias(usa ? null : (gravados ?? daLoja));
  }

  function desfazer() {
    limparAvisos();
    setUsaODaLoja(!pessoa.proprio);
    setDias(null);
    document.getElementById(`${id}-da-loja`)?.focus();
  }

  async function salvar(vistos?: string) {
    setOcupado(true);
    setErro(null);
    const { data, error } = await supabase.rpc("brizu_salvar_horario_do_profissional", {
      _professional_id: pessoa.professional_id,
      _dias: usaODaLoja || !dias ? null : corpoDoHorario(dias),
      _versao: pessoa.versao,
      ...(vistos ? { _vistos: vistos } : {}),
    });
    setOcupado(false);
    if (error) {
      setErro(mensagemDeErroParaTela(error, "Não foi possível salvar agora. Tente de novo."));
      return;
    }
    const r = data as unknown as RespostaDoHorario;
    if (r.ok) {
      toast.success(
        usaODaLoja
          ? `${pessoa.nome} voltou ao horário do estabelecimento.`
          : `Horário de ${pessoa.nome} salvo.`,
      );
      onMudou();
      return;
    }
    if (r.code === "FICAM_DE_FORA") {
      setPendente(r);
      return;
    }
    setPendente(null);
    if (r.code === "MUDOU") {
      // ler de novo troca este cartão: a mensagem precisa ficar fora dele
      toast.error(mensagemDaRecusa(r));
      onMudou();
      return;
    }
    setErro(mensagemDaRecusa(r));
  }

  return (
    <Card className="space-y-4 p-4" aria-busy={ocupado}>
      <div>
        <h2 className="break-words text-base font-semibold">{pessoa.nome}</h2>
        {!podeEditar && !gravados && (
          <p className="text-sm text-muted-foreground">Usa o horário do estabelecimento.</p>
        )}
      </div>

      {podeEditar && (
        <div className="flex items-center gap-3">
          <Switch
            id={`${id}-da-loja`}
            checked={usaODaLoja}
            disabled={ocupado}
            aria-label={`${pessoa.nome}: usa o horário do estabelecimento`}
            onCheckedChange={alternar}
          />
          <Label htmlFor={`${id}-da-loja`}>Usa o horário do estabelecimento</Label>
        </div>
      )}

      {gravados && !editando && !voltaAoDaLoja && (
        <div className="space-y-3">
          <SemanaSoLeitura
            dias={gravados}
            fechado="Não trabalha"
            rotulo={`Horário de ${pessoa.nome}`}
          />
          {podeEditar && (
            <Button
              type="button"
              variant="outline"
              aria-label={`Alterar o horário de ${pessoa.nome}`}
              onClick={() => setDias(gravados)}
            >
              Alterar
            </Button>
          )}
        </div>
      )}

      {dias && (
        <div
          ref={editor}
          tabIndex={-1}
          role="group"
          aria-label={`Horário de ${pessoa.nome}`}
          className="space-y-3 rounded-lg outline-none"
        >
          <HorarioDaSemana
            dias={dias}
            onMudar={(weekday, novo) => {
              limparAvisos();
              setDias((atuais) => atuais?.map((d) => (d.weekday === weekday ? novo : d)) ?? null);
            }}
            comIntervalo
            desabilitado={ocupado}
            idBase={id}
            rotulos={{
              lista: `Dias e horas de ${pessoa.nome}`,
              aberto: "Trabalha",
              fechado: "Não trabalha",
              inicio: "Início",
              fim: "Fim",
              viraODia: "Termina depois da meia-noite (no dia seguinte).",
            }}
            erroDe={(d) => erroDoTurno(d, lojaNoDia(d))}
            avisoDe={(d) => avisoDoTurno(d, lojaNoDia(d))}
          />
          {comErro && (
            <p role="status" className="text-sm text-status-faltou-fg">
              Corrija os dias com aviso para salvar.
            </p>
          )}
        </div>
      )}

      {voltaAoDaLoja && !pendente && (
        <p className="text-sm text-muted-foreground">
          Ao salvar, o horário próprio de {pessoa.nome} deixa de valer.
        </p>
      )}

      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}

      {pendente ? (
        <div role="alert" className="space-y-3 rounded-md border border-border p-3">
          <QuemFicaDeFora lista={pendente} fuso={fuso} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={ocupado}
              onClick={() => void salvar(pendente.conferencia)}
            >
              {ocupado ? "Salvando…" : "Salvar mesmo assim"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={ocupado}
              onClick={() => setPendente(null)}
            >
              Voltar
            </Button>
          </div>
        </div>
      ) : (
        (editando || voltaAoDaLoja) && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={ocupado || comErro || !mudou}
              onClick={() => void salvar()}
            >
              {ocupado ? "Salvando…" : "Salvar"}
            </Button>
            <Button type="button" variant="outline" disabled={ocupado} onClick={desfazer}>
              Cancelar
            </Button>
          </div>
        )
      )}
    </Card>
  );
}
