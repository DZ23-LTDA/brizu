import { useEffect, useId, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Lock, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
  AVISO_BLOQUEIO_SEM_INTERNET,
  CLASSE_DO_SELECT,
  DadosDoAtendimento,
  ERRO_AO_CONFERIR,
} from "@/components/agenda/blocks-panel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import {
  type FormularioDoBloqueio,
  LIMITE_DO_DETALHE,
  LIMITE_DO_TITULO,
  MOTIVOS_DE_BLOQUEIO,
  type MotivoDeBloqueio,
  ROTULO_DO_MOTIVO,
  erroDoTexto,
  marcadosNovos,
  periodoDoBloqueio,
  restoDeHoje,
  rotuloDoPeriodo,
} from "@/lib/agenda/bloqueio";
import {
  bloquearMinhaAgenda,
  desbloquearMinhaAgenda,
  meusMarcadosNoPeriodo,
} from "@/lib/agenda-v2.functions";
import { useOnline } from "@/lib/comum/conexao";
import { AVISO_SEM_CONEXAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { hojeNaLoja, horarioNaLoja, instanteNaLoja } from "@/lib/shop-clock";

type Quando = "resto_de_hoje" | "um_horario" | "dia_inteiro" | "varios_dias" | "ate_as";
const PAUSA_RAPIDA_MIN = 30;
const ERRO_HORA_PASSADA = "Escolha um horário depois de agora.";
/** tempo para tocar em "Desfazer" */
const PRAZO_DE_DESFAZER_MS = 15_000;
/** agora, no minuto cheio */
const agoraNoMinuto = () => Math.floor(Date.now() / 60_000) * 60_000;
const QUANDO: Array<[Quando, string]> = [
  ["resto_de_hoje", "O resto de hoje"],
  ["um_horario", "Um horário"],
  ["dia_inteiro", "Um dia inteiro"],
  ["varios_dias", "Vários dias"],
];

type Formulario = Pick<
  FormularioDoBloqueio,
  "motivo" | "qual" | "detalhe" | "de" | "ate" | "inicio" | "fim"
> & { quando: Quando };

type Bloqueio = {
  id: string;
  starts_at: string;
  ends_at: string;
  title: string;
  reason: string | null;
};
type Marcados = Awaited<ReturnType<typeof meusMarcadosNoPeriodo>>;
type Periodo = { startsAt: string; endsAt: string };

function formularioVazio(fuso: string): Formulario {
  const hoje = hojeNaLoja(new Date(), fuso);
  return {
    motivo: "folga",
    qual: "",
    detalhe: "",
    quando: "resto_de_hoje",
    de: hoje,
    ate: hoje,
    inicio: "12:00",
    fim: "13:00",
  };
}

function periodoDoFormulario(form: Formulario, fuso: string) {
  if (form.quando === "resto_de_hoje") return { ok: true as const, ...restoDeHoje(fuso) };
  if (form.quando === "ate_as") {
    const agora = agoraNoMinuto();
    const fim = form.fim ? instanteNaLoja(hojeNaLoja(new Date(agora), fuso), form.fim, fuso) : null;
    if (!fim || fim.getTime() <= agora) return { ok: false as const, erro: ERRO_HORA_PASSADA };
    return {
      ok: true as const,
      startsAt: new Date(agora).toISOString(),
      endsAt: fim.toISOString(),
    };
  }
  return periodoDoBloqueio(
    {
      ...form,
      quando: form.quando === "varios_dias" ? "varios_dias" : "um_dia",
      diaInteiro: form.quando !== "um_horario",
      profissionalId: "",
      diaDaSemana: 0,
      semFim: false,
    },
    fuso,
  );
}

/** O botão diz o que vai fechar: um toque distraído não fecha o dia sem a pessoa ler. */
function rotuloDeBloquear(form: Formulario, fuso: string): string {
  if (form.quando === "resto_de_hoje") {
    const { startsAt } = restoDeHoje(fuso);
    return `Bloquear das ${horarioNaLoja(startsAt, fuso)} até o fim do dia`;
  }
  if (form.quando === "um_horario" && form.inicio && form.fim)
    return `Bloquear das ${form.inicio} às ${form.fim}`;
  if (form.quando === "ate_as" && form.fim) return `Bloquear até ${form.fim}`;
  return "Bloquear";
}

/** Quem está marcado no período; `marcados` vem cortado, e o total conta todos. */
function ListaDeMarcados({
  marcados,
  fuso,
  rotulo,
}: {
  marcados: Marcados;
  fuso: string;
  rotulo: string;
}) {
  const resto = marcados.total - marcados.atendimentos.length;
  return (
    <>
      <ul
        aria-label={rotulo}
        className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border px-3"
      >
        {marcados.atendimentos.map((a) => (
          <li key={a.id} className="py-2">
            <DadosDoAtendimento atendimento={a} fuso={fuso} />
          </li>
        ))}
      </ul>
      {resto > 0 && <p className="text-muted-foreground">E mais {resto}.</p>}
    </>
  );
}

/**
 * O profissional fecha a PRÓPRIA agenda sem pedir a ninguém (A1 da agenda da equipe): um período, com motivo,
 * vendo antes quem já está marcado. Nada é cancelado, e a gestão é avisada. A lista traz só o que ele mesmo
 * lançou, que é o que ele pode remover; o banco confere de novo nas três rotinas.
 *
 * `pausa` e `folga` são as chaves do estabelecimento; sem a leitura delas, fica só o formulário completo.
 *
 * Monte com `key={professionalId}`: trocar de estabelecimento descarta o que estava aberto.
 */
export function MeusBloqueios({
  professionalId,
  fuso,
  pausa,
  folga,
}: {
  professionalId: string;
  fuso: string;
  pausa?: boolean;
  folga?: boolean;
}) {
  const id = useId();
  const online = useOnline();
  const [bloqueios, setBloqueios] = useState<Bloqueio[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [releitura, setReleitura] = useState(0);

  const [aberto, setAberto] = useState(false);
  const [form, setForm] = useState<Formulario>(() => formularioVazio(fuso));
  const [passo, setPasso] = useState<"parado" | "conferindo" | "salvando">("parado");
  const [erro, setErro] = useState<string | null>(null);
  /** o período conferido e quem está nele: confirmar grava exatamente o que a pessoa viu */
  const [previa, setPrevia] = useState<{ periodo: Periodo; marcados: Marcados } | null>(null);
  /** já gravado: quem entrou depois da prévia e ficou embaixo */
  const [entraram, setEntraram] = useState<Marcados | null>(null);
  const [paraRemover, setParaRemover] = useState<Bloqueio | null>(null);

  const conferirFn = useServerFn(meusMarcadosNoPeriodo);
  const bloquearFn = useServerFn(bloquearMinhaAgenda);
  const removerFn = useServerFn(desbloquearMinhaAgenda);
  const ocupado = passo !== "parado";

  useEffect(() => {
    let cancelado = false;
    void (async () => {
      const { data, error } = await supabase
        .from("barber_schedule_blocks")
        .select("id, starts_at, ends_at, title, reason")
        .eq("professional_id", professionalId)
        .eq("pelo_profissional", true)
        .gt("ends_at", new Date().toISOString())
        .order("starts_at", { ascending: true });
      if (cancelado) return;
      if (error) logger.error("Meus bloqueios: falha ao carregar", resumoDoErro(error));
      setFalhou(!!error);
      if (!error) setBloqueios(data);
    })();
    return () => {
      cancelado = true;
    };
  }, [professionalId, releitura]);
  const reler = () => setReleitura((n) => n + 1);

  function abrir(abre: boolean) {
    if (ocupado) return;
    if (abre) {
      setForm(formularioVazio(fuso));
      setErro(null);
      setPrevia(null);
      setEntraram(null);
    }
    setAberto(abre);
  }

  function mudar(parte: Partial<Formulario>) {
    setForm((atual) => ({ ...atual, ...parte }));
    setErro(null);
  }

  /** o toque rápido não tem diálogo aberto para mostrar o erro */
  function falhar(mensagem: string, dados: Formulario) {
    if (dados.quando === "um_horario" && dados.motivo === "pausa" && !aberto) {
      toast.error(mensagem);
    } else setErro(mensagem);
  }

  async function desfazer(bloqueioId: string) {
    try {
      await removerFn({ data: { id: bloqueioId } });
      toast.success("Bloqueio removido.");
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
    } finally {
      reler();
    }
  }

  async function gravar(periodo: Periodo, vistos: Marcados, texto: Formulario = form) {
    setPasso("salvando");
    try {
      const embaixo = await bloquearFn({
        data: {
          professionalId,
          ...periodo,
          motivo: texto.motivo,
          qual: texto.motivo === "outro" ? texto.qual.trim() : undefined,
          detalhe: texto.detalhe.trim() || undefined,
        },
      });
      reler();
      setPrevia(null);
      const novos = marcadosNovos(vistos, embaixo);
      if (novos.total > 0) {
        setEntraram(novos);
        setAberto(true);
        return;
      }
      toast.success("Horário bloqueado.", {
        duration: PRAZO_DE_DESFAZER_MS,
        action: { label: "Desfazer", onClick: () => void desfazer(embaixo.id) },
      });
      setAberto(false);
    } catch (e) {
      const mensagem = mensagemDeErroParaTela(e);
      falhar(mensagem === AVISO_SEM_CONEXAO ? AVISO_BLOQUEIO_SEM_INTERNET : mensagem, texto);
    } finally {
      setPasso("parado");
    }
  }

  async function conferir(dados: Formulario = form, pronto?: Periodo) {
    if (ocupado) return;
    const r = pronto ? { ok: true as const, ...pronto } : periodoDoFormulario(dados, fuso);
    const texto = erroDoTexto(dados.motivo, dados.qual, dados.detalhe);
    if (!r.ok || texto) {
      setErro(!r.ok ? r.erro : texto);
      return;
    }
    if (!online) {
      falhar(AVISO_BLOQUEIO_SEM_INTERNET, dados);
      return;
    }
    setErro(null);
    setPasso("conferindo");
    const periodo = { startsAt: r.startsAt, endsAt: r.endsAt };
    let marcados: Marcados;
    try {
      marcados = await conferirFn({ data: { professionalId, ...periodo } });
    } catch {
      // sem saber quem está marcado, não bloqueia: a pessoa tenta de novo
      falhar(ERRO_AO_CONFERIR, dados);
      setPasso("parado");
      return;
    }
    if (marcados.total > 0) {
      setPrevia({ periodo, marcados });
      setAberto(true);
      setPasso("parado");
      return;
    }
    await gravar(periodo, marcados, dados);
  }

  function pausaRapida() {
    if (ocupado) return;
    const dados: Formulario = { ...formularioVazio(fuso), motivo: "pausa", quando: "um_horario" };
    setForm(dados);
    setErro(null);
    setPrevia(null);
    setEntraram(null);
    const inicio = agoraNoMinuto();
    void conferir(dados, {
      startsAt: new Date(inicio).toISOString(),
      // perto da meia-noite a pausa para no fim do dia: passando dele, o banco a leria como folga
      endsAt: new Date(
        Math.min(inicio + PAUSA_RAPIDA_MIN * 60_000, Date.parse(restoDeHoje(fuso).endsAt)),
      ).toISOString(),
    });
  }

  function naoAtendoAte() {
    abrir(true);
    setForm({ ...formularioVazio(fuso), motivo: "pausa", quando: "ate_as", fim: "" });
  }

  const umaData = form.quando === "um_horario" || form.quando === "dia_inteiro";
  const variosDias = form.quando === "varios_dias";

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <Lock className="h-4 w-4" aria-hidden="true" />
          Horários que você bloqueou
        </h2>
        <div className="flex flex-wrap gap-2">
          {pausa && (
            <>
              <Button className="min-h-11" disabled={ocupado} onClick={pausaRapida}>
                Pausa de 30 min
              </Button>
              <Button
                variant="outline"
                className="min-h-11"
                disabled={ocupado}
                onClick={naoAtendoAte}
              >
                Não atendo até…
              </Button>
            </>
          )}
          {folga !== false && (
            <Button
              variant={pausa ? "outline" : "default"}
              className="min-h-11"
              onClick={() => abrir(true)}
            >
              Bloquear horário
            </Button>
          )}
        </div>
      </div>

      {falhou ? (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          Não deu para carregar os seus bloqueios.
          <Button size="sm" variant="outline" onClick={reler}>
            Tentar de novo
          </Button>
        </div>
      ) : bloqueios === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Carregando…
        </p>
      ) : bloqueios.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Nenhum de hoje em diante.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {bloqueios.map((b) => (
            <li
              key={b.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-2"
            >
              <div className="min-w-0">
                <div className="break-words text-sm font-medium">{b.title}</div>
                <div className="text-xs text-muted-foreground">
                  {rotuloDoPeriodo(b.starts_at, b.ends_at, fuso)}
                </div>
                {b.reason && (
                  <div className="break-words text-xs text-muted-foreground">{b.reason}</div>
                )}
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={`Remover o bloqueio ${b.title}, ${rotuloDoPeriodo(b.starts_at, b.ends_at, fuso)}`}
                onClick={() => setParaRemover(b)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={aberto} onOpenChange={abrir}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{entraram ? "Horário bloqueado" : "Bloquear a minha agenda"}</DialogTitle>
            <DialogDescription>
              {entraram
                ? "Ninguém mais consegue agendar com você neste período."
                : "Ninguém consegue agendar com você neste período. A gerência recebe um aviso, e a equipe do estabelecimento vê o motivo."}
            </DialogDescription>
          </DialogHeader>

          {entraram ? (
            <div className="space-y-3 text-sm">
              <p role="alert" className="font-medium">
                {entraram.total === 1
                  ? "1 atendimento foi marcado enquanto você bloqueava. Ele continua valendo: combine com a recepção se precisar remarcar."
                  : `${entraram.total} atendimentos foram marcados enquanto você bloqueava. Eles continuam valendo: combine com a recepção se precisar remarcar.`}
              </p>
              <ListaDeMarcados
                marcados={entraram}
                fuso={fuso}
                rotulo="Atendimentos que entraram no período"
              />
            </div>
          ) : previa ? (
            <div className="space-y-3 text-sm">
              <p role="alert" className="font-medium">
                {previa.marcados.total === 1
                  ? "Você tem 1 atendimento neste período. Ele não será cancelado: combine com a recepção se precisar remarcar."
                  : `Você tem ${previa.marcados.total} atendimentos neste período. Nenhum será cancelado: combine com a recepção se precisar remarcar.`}
              </p>
              <ListaDeMarcados
                marcados={previa.marcados}
                fuso={fuso}
                rotulo="Atendimentos marcados no período"
              />
            </div>
          ) : (
            <form
              id={`${id}-form`}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void conferir();
              }}
            >
              <fieldset disabled={ocupado} className="grid gap-3">
                {form.quando === "ate_as" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-fim`}>Não atendo até</Label>
                    <Input
                      id={`${id}-fim`}
                      type="time"
                      value={form.fim}
                      onChange={(e) => mudar({ fim: e.target.value })}
                    />
                  </div>
                ) : (
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-quando`}>Quando</Label>
                    <select
                      id={`${id}-quando`}
                      className={CLASSE_DO_SELECT}
                      value={form.quando}
                      onChange={(e) => mudar({ quando: e.target.value as Quando })}
                    >
                      {QUANDO.map(([valor, rotulo]) => (
                        <option key={valor} value={valor}>
                          {rotulo}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {(umaData || variosDias) && (
                  <div className={variosDias ? "grid grid-cols-2 gap-2" : "grid gap-2"}>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${id}-de`}>{variosDias ? "De" : "Data"}</Label>
                      <Input
                        id={`${id}-de`}
                        type="date"
                        value={form.de}
                        onChange={(e) => mudar({ de: e.target.value })}
                      />
                    </div>
                    {variosDias && (
                      <div className="grid gap-1.5">
                        <Label htmlFor={`${id}-ate`}>Até</Label>
                        <Input
                          id={`${id}-ate`}
                          type="date"
                          min={form.de}
                          value={form.ate}
                          onChange={(e) => mudar({ ate: e.target.value })}
                        />
                      </div>
                    )}
                  </div>
                )}
                {form.quando === "um_horario" && (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${id}-inicio`}>Início</Label>
                      <Input
                        id={`${id}-inicio`}
                        type="time"
                        value={form.inicio}
                        onChange={(e) => mudar({ inicio: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${id}-fim`}>Fim</Label>
                      <Input
                        id={`${id}-fim`}
                        type="time"
                        value={form.fim}
                        onChange={(e) => mudar({ fim: e.target.value })}
                      />
                    </div>
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-motivo`}>Motivo</Label>
                  <select
                    id={`${id}-motivo`}
                    className={CLASSE_DO_SELECT}
                    value={form.motivo}
                    onChange={(e) => mudar({ motivo: e.target.value as MotivoDeBloqueio })}
                  >
                    {MOTIVOS_DE_BLOQUEIO.map((m) => (
                      <option key={m} value={m}>
                        {ROTULO_DO_MOTIVO[m]}
                      </option>
                    ))}
                  </select>
                </div>
                {form.motivo === "outro" && (
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-qual`}>Qual o motivo?</Label>
                    <Input
                      id={`${id}-qual`}
                      value={form.qual}
                      maxLength={LIMITE_DO_TITULO}
                      onChange={(e) => mudar({ qual: e.target.value })}
                    />
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-detalhe`}>Detalhe (opcional)</Label>
                  <Textarea
                    id={`${id}-detalhe`}
                    rows={2}
                    maxLength={LIMITE_DO_DETALHE}
                    value={form.detalhe}
                    onChange={(e) => mudar({ detalhe: e.target.value })}
                  />
                </div>
              </fieldset>
            </form>
          )}

          {passo === "conferindo" && (
            <p role="status" className="text-sm text-muted-foreground">
              Conferindo os atendimentos já marcados…
            </p>
          )}
          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}

          <DialogFooter>
            {entraram ? (
              <Button type="button" onClick={() => abrir(false)}>
                Fechar
              </Button>
            ) : previa ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={ocupado}
                  onClick={() => {
                    setPrevia(null);
                    setErro(null);
                  }}
                >
                  Voltar
                </Button>
                <Button
                  type="button"
                  disabled={ocupado}
                  onClick={() => void gravar(previa.periodo, previa.marcados)}
                >
                  {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  Bloquear mesmo assim
                </Button>
              </>
            ) : (
              <Button type="submit" form={`${id}-form`} disabled={ocupado}>
                {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {rotuloDeBloquear(form, fuso)}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmarAcao
        aberto={paraRemover !== null}
        onFechar={() => setParaRemover(null)}
        titulo="Remover bloqueio?"
        descricao={
          paraRemover && (
            <>
              O bloqueio “{paraRemover.title}” de{" "}
              {rotuloDoPeriodo(paraRemover.starts_at, paraRemover.ends_at, fuso)} deixa de existir e
              o horário volta a ficar livre para agendar.
            </>
          )
        }
        rotuloConfirmar="Remover bloqueio"
        onConfirmar={async () => {
          if (!paraRemover) return;
          try {
            await removerFn({ data: { id: paraRemover.id } });
            toast.success("Bloqueio removido.");
          } finally {
            // também na recusa: a gerência pode ter removido antes, e a lista daqui está velha
            reler();
          }
        }}
      />
    </Card>
  );
}
