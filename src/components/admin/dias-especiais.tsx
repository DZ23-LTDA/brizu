import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { QuemFicaDeFora } from "@/components/admin/quem-fica-de-fora";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import {
  avisoDeQueFicaFechado,
  dataPorExtenso,
  MENSAGEM_DO_DIA_ESPECIAL,
  type DiaEspecialDaEquipe,
  type FicamDeFora,
  type RespostaDoDiaEspecial,
} from "@/lib/agenda/expediente/dia-especial";
import { toast } from "sonner";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { hojeNaLoja, somarDias } from "@/lib/shop-clock";

type Formulario = {
  dia: string;
  abre: string;
  fecha: string;
  pausaInicio: string;
  pausaFim: string;
  motivo: string;
};

/** até onde a lista lê; além disso a data salva não apareceria nela */
const DIAS_A_FRENTE = 400;

const VAZIO: Formulario = {
  dia: "",
  abre: "",
  fecha: "",
  pausaInicio: "",
  pausaFim: "",
  motivo: "",
};

type Horario = Record<string, string | boolean>;

/** O que espera confirmação: quem fica de fora, o dia fechado a reabrir ou o dia que fica fechado. */
type Pendente = (FicamDeFora | { code: "DIA_FECHADO" | "FICA_FECHADO" }) & {
  dia: string;
  horario: Horario | null;
  /** ao remover, o nome do feriado com que a data fica */
  fechado: string | null;
};

/**
 * Horário de uma data (véspera, feriado, plantão): vale no lugar do dia da semana. A gestão cria e remove;
 * o resto da equipe só lê. Quem fica fora do novo horário aparece ANTES de gravar, e nada é cancelado.
 */
export function DiasEspeciais({
  shopId,
  fuso,
  podeEditar,
  dataEscolhida,
  onFechamentoMudou,
}: {
  shopId: string;
  fuso: string;
  podeEditar: boolean;
  /** data tocada em "Horário especial" nos feriados; a marca muda a cada toque */
  dataEscolhida?: { dia: string; marca: number };
  /** um dia fechado foi reaberto, ou voltou a fechar: as listas de feriados precisam ler de novo */
  onFechamentoMudou?: () => void;
}) {
  const hoje = hojeNaLoja(new Date(), fuso);
  const [lidos, setLidos] = useState<DiaEspecialDaEquipe[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [form, setForm] = useState<Formulario>(VAZIO);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, setPendente] = useState<Pendente | null>(null);
  const campoDoDia = useRef<HTMLInputElement>(null);
  const confirmacao = useRef<HTMLDivElement>(null);
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const id = ++pedido.current;
    setFalhou(false);
    const { data, error } = await supabase.rpc("brizu_dias_especiais", {
      _shop_id: shopId,
      _de: hoje,
      _ate: somarDias(hoje, DIAS_A_FRENTE),
    });
    if (id !== pedido.current) return;
    if (error) {
      setFalhou(true);
      return;
    }
    const dias = (data ?? []) as unknown as DiaEspecialDaEquipe[];
    setLidos(dias);
    return dias;
  }, [shopId, hoje]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    if (!dataEscolhida) return;
    setForm({ ...VAZIO, dia: dataEscolhida.dia });
    setErro(null);
    setPendente(null);
    campoDoDia.current?.scrollIntoView({ block: "center" });
    campoDoDia.current?.focus({ preventScroll: true });
  }, [dataEscolhida]);

  // o pedido de remover sai do alto da lista, e a pergunta fica depois do formulário
  useEffect(() => {
    if (pendente) confirmacao.current?.scrollIntoView?.({ block: "nearest" });
  }, [pendente]);

  const mudar = (campo: keyof Formulario) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [campo]: e.target.value }));
    setErro(null);
    setPendente(null);
  };

  /** `horario` nulo remove: a data volta ao horário da semana ou, com `fechado`, fica fechada. */
  async function gravar(
    dia: string,
    horario: Horario | null,
    fechado: string | null = null,
    vistos?: string,
  ) {
    setOcupado(true);
    setErro(null);
    const { data, error } = await supabase.rpc("brizu_salvar_dia_especial", {
      _shop_id: shopId,
      _dia: dia,
      _horario: horario,
      _versao: lidos?.find((d) => d.dia === dia)?.versao ?? 0,
      ...(vistos ? { _vistos: vistos } : {}),
    });
    setOcupado(false);
    if (error) {
      setErro(mensagemDeErroParaTela(error, "Não foi possível salvar agora. Tente de novo."));
      return;
    }
    const r = data as unknown as RespostaDoDiaEspecial;
    if (r.ok) {
      toast.success(
        horario
          ? "Horário especial salvo."
          : fechado
            ? "Horário removido. O dia fica fechado."
            : "A data voltou ao horário da semana.",
      );
      setForm(VAZIO);
      setPendente(null);
      if (horario?.reabrir || fechado) onFechamentoMudou?.();
      await carregar();
      return;
    }
    if (r.code === "FICAM_DE_FORA") {
      setPendente({ ...r, dia, horario, fechado });
      return;
    }
    if (r.code === "DIA_FECHADO" && horario) {
      setPendente({ code: r.code, dia, horario, fechado });
      return;
    }
    setPendente(null);
    setErro(MENSAGEM_DO_DIA_ESPECIAL[r.code]);
    if (r.code === "MUDOU") await carregar();
  }

  async function remover(dia: string) {
    setErro(null);
    setOcupado(true);
    // lê de novo: o dia pode ter sido fechado ou reaberto na lista de feriados, nesta página
    const dias = await carregar();
    setOcupado(false);
    if (!dias) return;
    const fechado = dias.find((d) => d.dia === dia)?.fica_fechado ?? null;
    if (fechado) setPendente({ code: "FICA_FECHADO", dia, horario: null, fechado });
    else await gravar(dia, null);
  }

  function confirmar(p: Pendente) {
    if (p.code === "DIA_FECHADO") void gravar(p.dia, { ...p.horario, reabrir: true });
    else
      void gravar(
        p.dia,
        p.horario,
        p.fechado,
        p.code === "FICAM_DE_FORA" ? p.conferencia : undefined,
      );
  }

  function salvar(e: FormEvent) {
    e.preventDefault();
    void gravar(form.dia, {
      abre: form.abre,
      fecha: form.fecha,
      ...(form.pausaInicio ? { pausa_inicio: form.pausaInicio } : {}),
      ...(form.pausaFim ? { pausa_fim: form.pausaFim } : {}),
      ...(form.motivo.trim() ? { motivo: form.motivo.trim() } : {}),
    });
  }

  const marcados = lidos?.filter((d) => d.abre) ?? [];

  return (
    <Card className="space-y-4 p-4" aria-busy={ocupado}>
      <div>
        <h2 className="text-base font-semibold">Dias com horário especial</h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Véspera, feriado ou plantão: o horário da data vale no lugar do dia da semana, inclusive
          num dia que costuma fechar.
        </p>
      </div>

      {falhou ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar os dias especiais."
          onTentar={() => void carregar()}
        />
      ) : lidos === null ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
        </p>
      ) : marcados.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma data com horário especial.</p>
      ) : (
        <ul className="divide-y divide-border">
          {marcados.map((d) => (
            <li key={d.dia} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium">{dataPorExtenso(d.dia)}</p>
                <p className="text-sm tabular-nums">
                  {d.abre} às {d.fecha}
                  {d.pausa_inicio && `, intervalo das ${d.pausa_inicio} às ${d.pausa_fim}`}
                </p>
                {d.motivo && (
                  <p className="break-words text-xs text-muted-foreground">{d.motivo}</p>
                )}
              </div>
              {podeEditar && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={ocupado}
                  aria-label={`Remover o horário especial de ${dataPorExtenso(d.dia)}`}
                  onClick={() => void remover(d.dia)}
                >
                  Remover
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {podeEditar && lidos !== null && !falhou && (
        <form onSubmit={salvar} className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="especial-dia">Data</Label>
              <Input
                ref={campoDoDia}
                id="especial-dia"
                type="date"
                className="w-44"
                min={hoje}
                max={somarDias(hoje, DIAS_A_FRENTE)}
                required
                value={form.dia}
                onChange={mudar("dia")}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="especial-abre">Abre</Label>
              <Input
                id="especial-abre"
                type="time"
                className="w-32"
                required
                value={form.abre}
                onChange={mudar("abre")}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="especial-fecha">Fecha</Label>
              <Input
                id="especial-fecha"
                type="time"
                className="w-32"
                required
                value={form.fecha}
                onChange={mudar("fecha")}
              />
            </div>
          </div>
          <fieldset className="flex flex-wrap items-end gap-3">
            <legend className="mb-1 text-sm text-muted-foreground">Intervalo (opcional)</legend>
            <Input
              type="time"
              className="w-32"
              aria-label="Início do intervalo"
              required={!!form.pausaFim}
              value={form.pausaInicio}
              onChange={mudar("pausaInicio")}
            />
            <Input
              type="time"
              className="w-32"
              aria-label="Fim do intervalo"
              required={!!form.pausaInicio}
              value={form.pausaFim}
              onChange={mudar("pausaFim")}
            />
          </fieldset>
          <div className="max-w-md space-y-1">
            <Label htmlFor="especial-motivo">Motivo (só a equipe vê)</Label>
            <Input
              id="especial-motivo"
              maxLength={120}
              value={form.motivo}
              onChange={mudar("motivo")}
            />
          </div>
          {!pendente && (
            <Button type="submit" disabled={ocupado}>
              {ocupado ? "Salvando…" : "Salvar horário especial"}
            </Button>
          )}
        </form>
      )}

      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}

      {pendente && (
        <div
          ref={confirmacao}
          role="alert"
          className="space-y-3 rounded-md border border-border p-3"
        >
          {pendente.fechado && (
            <p className="text-sm font-medium">
              {avisoDeQueFicaFechado(pendente.dia, pendente.fechado)}
            </p>
          )}
          {pendente.code === "DIA_FECHADO" && (
            <p className="text-sm font-medium">{MENSAGEM_DO_DIA_ESPECIAL.DIA_FECHADO}</p>
          )}
          {pendente.code === "FICAM_DE_FORA" && <QuemFicaDeFora lista={pendente} fuso={fuso} />}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={ocupado} onClick={() => confirmar(pendente)}>
              {pendente.code === "DIA_FECHADO"
                ? "Reabrir e salvar"
                : pendente.fechado
                  ? "Remover e fechar o dia"
                  : pendente.horario
                    ? "Salvar mesmo assim"
                    : "Remover mesmo assim"}
            </Button>
            <Button type="button" variant="outline" onClick={() => setPendente(null)}>
              Voltar
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
