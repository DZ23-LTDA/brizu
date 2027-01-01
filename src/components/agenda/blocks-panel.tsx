import { useEffect, useId, useState } from "react";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { logger } from "@/lib/infra/logger";
import { supabase } from "@/integrations/supabase/client";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Plus, Trash2, Lock } from "lucide-react";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUserContexts } from "@/hooks/use-contexts";
import {
  atendimentosNoBloqueio,
  atendimentosNoBloqueioSemanal,
  createScheduleBlock,
  createWeeklyBlock,
  deleteScheduleBlock,
  endWeeklyBlock,
} from "@/lib/agenda-v2.functions";
import {
  type FormularioDoBloqueio,
  LIMITE_DO_DETALHE,
  LIMITE_DO_TITULO,
  MOTIVOS_DE_BLOQUEIO,
  type MotivoDeBloqueio,
  ROTULO_DO_MOTIVO,
  erroDoTexto,
  marcadosNovos,
  rotuloDosMarcados,
  periodoDoBloqueio,
  quandoComeca,
  repeticaoDoBloqueio,
  rotuloDaRepeticao,
  rotuloDoPeriodo,
  separarRepeticoes,
  textoReservado,
  veioDoGoogle,
} from "@/lib/agenda/bloqueio";
import { DIAS_DA_SEMANA } from "@/lib/agenda/expediente/expediente-da-semana";
import { useOnline } from "@/lib/comum/conexao";
import { AVISO_SEM_CONEXAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { diaNaLoja, hojeNaLoja } from "@/lib/shop-clock";

type Block = {
  id: string;
  professional_id: string | null;
  starts_at: string;
  ends_at: string;
  title: string;
  reason: string | null;
  professional: { name: string } | null;
  /** lançado pelo próprio profissional, no painel dele */
  pelo_profissional: boolean;
  serie_id: string | null;
  serie: {
    dia_da_semana: number;
    inicio: string | null;
    fim: string | null;
    vale_ate: string | null;
    encerrada_em: string | null;
  } | null;
};

/** Quantas datas da repetição a lista abre: dá para liberar uma só, sem encerrar. */
const PROXIMAS_DATAS = 12;

type Marcados = Awaited<ReturnType<typeof atendimentosNoBloqueioSemanal>>;

export const AVISO_BLOQUEIO_SEM_INTERNET =
  "Sem internet. Nada foi bloqueado: tente de novo quando a conexão voltar.";
export const ERRO_AO_CONFERIR =
  "Não deu para conferir os atendimentos marcados. Nada foi bloqueado.";

export const CLASSE_DO_SELECT =
  "h-9 any-pointer-coarse:h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

function formularioVazio(fuso: string): FormularioDoBloqueio {
  const hoje = hojeNaLoja(new Date(), fuso);
  return {
    motivo: "ferias",
    qual: "",
    detalhe: "",
    profissionalId: "",
    quando: "varios_dias",
    diaDaSemana: 1,
    semFim: true,
    de: hoje,
    ate: hoje,
    diaInteiro: true,
    inicio: "12:00",
    fim: "13:00",
  };
}

/** Bloqueio lançado pela equipe tem detalhe livre; o do sistema guarda a origem (não é texto para ler). */
function detalheVisivel(reason: string | null): string | null {
  return reason && !textoReservado(reason) ? reason : null;
}

export function DadosDoAtendimento({
  atendimento: a,
  fuso,
}: {
  atendimento: Marcados["atendimentos"][number];
  fuso: string;
}) {
  return (
    <div className="min-w-0">
      <div className="font-medium">{a.cliente}</div>
      <div className="text-xs text-muted-foreground">
        {quandoComeca(a.starts_at, fuso)}
        {a.servico ? `, ${a.servico}` : ""}
        {a.profissional ? `, com ${a.profissional}` : ""}
      </div>
    </div>
  );
}

function BotaoDeExcluir({
  bloqueio,
  fuso,
  onClick,
}: {
  bloqueio: Block;
  fuso: string;
  onClick: (b: Block) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="shrink-0"
      aria-label={`Excluir o bloqueio ${bloqueio.title}, ${rotuloDoPeriodo(bloqueio.starts_at, bloqueio.ends_at, fuso)}`}
      onClick={() => onClick(bloqueio)}
    >
      <Trash2 className="h-4 w-4" />
    </Button>
  );
}

export function BlocksPanel({
  shopId,
  fuso,
  blocks,
  professionals,
  onChange,
  onVerDia,
}: {
  shopId: string;
  /** Fuso da loja (shops.timezone): o bloqueio vale no relógio dela, não no do aparelho. */
  fuso: string;
  blocks: Block[];
  professionals: Array<{ id: string; name: string }>;
  onChange: () => void;
  /** Abre a agenda no dia (AAAA-MM-DD), onde o atendimento se remarca ou cancela. */
  onVerDia: (dia: string) => void;
}) {
  const id = useId();
  const online = useOnline();
  const { contexts, loading: lendoPapel, erro: erroNoPapel, recarregar } = useUserContexts();
  const podeLancar = gerenciaALoja(contexts, shopId);

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormularioDoBloqueio>(() => formularioVazio(fuso));
  const [passo, setPasso] = useState<"parado" | "conferindo" | "salvando">("parado");
  const [erro, setErro] = useState<string | null>(null);
  /** atendimentos que o período pega: a pessoa decide antes de bloquear */
  const [marcados, setMarcados] = useState<Marcados | null>(null);
  /** bloqueio já gravado: quem entrou depois da prévia e ficou embaixo dele */
  const [entraram, setEntraram] = useState<Marcados | null>(null);
  const [paraRemover, setParaRemover] = useState<Block | null>(null);
  const [paraEncerrar, setParaEncerrar] = useState<Block | null>(null);

  const conferirFn = useServerFn(atendimentosNoBloqueio);
  const createFn = useServerFn(createScheduleBlock);
  const deleteFn = useServerFn(deleteScheduleBlock);
  const conferirSemanalFn = useServerFn(atendimentosNoBloqueioSemanal);
  const createSemanalFn = useServerFn(createWeeklyBlock);
  const encerrarFn = useServerFn(endWeeklyBlock);
  const ocupado = passo !== "parado";

  // quem está marcado embaixo dos bloqueios da equipe, contado a cada leitura da lista
  const [embaixo, setEmbaixo] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    let cancelado = false;
    setEmbaixo(new Map());
    if (!blocks.some((b) => b.pelo_profissional)) return;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc("brizu_marcados_sob_bloqueios_da_equipe", {
          _shop_id: shopId,
        });
        if (error) throw error;
        if (!cancelado) setEmbaixo(new Map(data.map((l) => [l.bloqueio_id, l.marcados])));
      } catch (e) {
        logger.warn("[bloqueios] os marcados não foram contados", resumoDoErro(e));
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId, blocks]);

  // férias passadas não ajudam quem abre a lista para saber quem está fora
  const agora = Date.now();
  const vigentes = blocks.filter((b) => new Date(b.ends_at).getTime() > agora);
  const { avulsos, repeticoes } = separarRepeticoes(vigentes);
  const jaComecou = (b: Block) => new Date(b.starts_at).getTime() <= agora;

  function abrir(aberto: boolean) {
    if (ocupado) return;
    if (aberto) {
      setForm(formularioVazio(fuso));
      setErro(null);
      setMarcados(null);
      setEntraram(null);
    }
    setOpen(aberto);
  }

  function mudar(parte: Partial<FormularioDoBloqueio>) {
    setForm((atual) => ({ ...atual, ...parte }));
    setErro(null);
  }

  /** O que conferir e gravar, conforme o "Quando": um período só, ou toda semana. */
  function montarAlvo() {
    const quem = { shopId, professionalId: form.profissionalId || undefined };
    type Texto = { motivo: MotivoDeBloqueio; qual?: string; detalhe?: string };
    if (form.quando === "toda_semana") {
      const r = repeticaoDoBloqueio(form, fuso);
      if (!r.ok) return r;
      const data = { ...quem, ...r.repeticao };
      return {
        ok: true as const,
        conferir: () => conferirSemanalFn({ data }),
        gravar: (texto: Texto) => createSemanalFn({ data: { ...data, ...texto } }),
      };
    }
    const periodo = periodoDoBloqueio(form, fuso);
    if (!periodo.ok) return periodo;
    const data = { ...quem, startsAt: periodo.startsAt, endsAt: periodo.endsAt };
    return {
      ok: true as const,
      conferir: () => conferirFn({ data }),
      gravar: (texto: Texto) => createFn({ data: { ...data, ...texto } }),
    };
  }

  /** `confirmado`: a pessoa já viu os atendimentos marcados e quer bloquear mesmo assim. */
  async function bloquear(confirmado: boolean) {
    if (ocupado) return;
    const texto = erroDoTexto(form.motivo, form.qual, form.detalhe);
    const alvo = montarAlvo();
    if (texto || !alvo.ok) {
      setMarcados(null);
      setErro(!alvo.ok ? alvo.erro : texto);
      return;
    }
    if (!online) {
      setErro(AVISO_BLOQUEIO_SEM_INTERNET);
      return;
    }
    setErro(null);
    if (!confirmado) {
      setPasso("conferindo");
      try {
        const achados = await alvo.conferir();
        if (achados.total > 0) {
          setMarcados(achados);
          setPasso("parado");
          return;
        }
      } catch {
        // sem saber quem está marcado, não bloqueia: a pessoa tenta de novo
        setErro(ERRO_AO_CONFERIR);
        setPasso("parado");
        return;
      }
    }
    setPasso("salvando");
    try {
      const embaixo = await alvo.gravar({
        motivo: form.motivo,
        qual: form.motivo === "outro" ? form.qual.trim() : undefined,
        detalhe: form.detalhe.trim() || undefined,
      });
      onChange();
      const novos = marcadosNovos(marcados, embaixo);
      setMarcados(null);
      if (novos.total > 0) {
        setEntraram(novos);
        return;
      }
      toast.success("Bloqueio criado.");
      setOpen(false);
    } catch (e) {
      const mensagem = mensagemDeErroParaTela(e);
      setErro(mensagem === AVISO_SEM_CONEXAO ? AVISO_BLOQUEIO_SEM_INTERNET : mensagem);
    } finally {
      setPasso("parado");
    }
  }

  // a confirmação mostra o erro dentro do diálogo: aqui a falha só precisa subir
  async function removerBloqueio(b: Block) {
    await deleteFn({ data: { id: b.id } });
    toast.success("Removido");
    onChange();
  }

  async function encerrarRepeticao(b: Block, serieId: string) {
    await encerrarFn({ data: { serieId } });
    toast.success(
      jaComecou(b) ? "Repetição encerrada. Hoje continua bloqueado." : "Repetição encerrada.",
    );
    onChange();
  }

  const varios = form.quando === "varios_dias";
  const semanal = form.quando === "toda_semana";
  const comAte = varios || (semanal && !form.semFim);

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4" aria-hidden="true" />
          <h3 className="font-semibold">Bloqueios de agenda</h3>
        </div>
        {podeLancar && (
          <Button size="sm" onClick={() => abrir(true)}>
            <Plus className="h-4 w-4 mr-1" aria-hidden="true" /> Novo
          </Button>
        )}
      </div>
      {!podeLancar && !lendoPapel && erroNoPapel && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          Não deu para conferir a sua permissão.
          <Button size="sm" variant="outline" onClick={recarregar}>
            Tentar de novo
          </Button>
        </div>
      )}
      {!podeLancar && !lendoPapel && !erroNoPapel && (
        <p className="mb-3 text-sm text-muted-foreground">
          Sem permissão para lançar bloqueios. Peça à dona, à administração ou à gerência do
          estabelecimento.
        </p>
      )}

      <Dialog open={open} onOpenChange={abrir}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{entraram ? "Bloqueio criado" : "Bloquear agenda"}</DialogTitle>
            <DialogDescription>
              {entraram
                ? "Ninguém mais consegue agendar neste período."
                : "Ninguém consegue agendar neste período, nem pelo link do estabelecimento."}
            </DialogDescription>
          </DialogHeader>

          {entraram ? (
            <div className="space-y-3 text-sm">
              <p role="alert" className="font-medium">
                {entraram.total === 1
                  ? "1 atendimento foi marcado enquanto você bloqueava e ficou neste período. Ele continua na agenda até você remarcar ou cancelar."
                  : `${entraram.total} atendimentos foram marcados enquanto você bloqueava e ficaram neste período. Eles continuam na agenda até você remarcar ou cancelar cada um.`}
              </p>
              <ul
                aria-label="Atendimentos que entraram no período"
                className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border px-3"
              >
                {entraram.atendimentos.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <DadosDoAtendimento atendimento={a} fuso={fuso} />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      aria-label={`Ver na agenda: ${a.cliente}, ${quandoComeca(a.starts_at, fuso)}`}
                      onClick={() => {
                        abrir(false);
                        onVerDia(diaNaLoja(a.starts_at, fuso));
                      }}
                    >
                      Ver na agenda
                    </Button>
                  </li>
                ))}
              </ul>
              {entraram.total > entraram.atendimentos.length && (
                <p className="text-muted-foreground">
                  E mais {entraram.total - entraram.atendimentos.length}. Confira na agenda.
                </p>
              )}
            </div>
          ) : marcados ? (
            <div className="space-y-3 text-sm">
              <p role="alert" className="font-medium">
                {marcados.total === 1
                  ? "Há 1 atendimento marcado neste período. Nada será cancelado: ele continua na agenda até você remarcar ou cancelar."
                  : `Há ${marcados.total} atendimentos marcados neste período. Nada será cancelado: eles continuam na agenda até você remarcar ou cancelar cada um.`}
              </p>
              <ul
                aria-label="Atendimentos marcados no período"
                className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border px-3"
              >
                {marcados.atendimentos.map((a) => (
                  <li key={a.id} className="py-2">
                    <DadosDoAtendimento atendimento={a} fuso={fuso} />
                  </li>
                ))}
              </ul>
              {marcados.total > marcados.atendimentos.length && (
                <p className="text-muted-foreground">
                  E mais {marcados.total - marcados.atendimentos.length}.
                </p>
              )}
            </div>
          ) : (
            <form
              id={`${id}-form`}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void bloquear(false);
              }}
            >
              <fieldset disabled={ocupado} className="grid gap-3">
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
                  <Label htmlFor={`${id}-quem`}>Para quem</Label>
                  <select
                    id={`${id}-quem`}
                    className={CLASSE_DO_SELECT}
                    value={form.profissionalId}
                    onChange={(e) => mudar({ profissionalId: e.target.value })}
                  >
                    <option value="">Todos os profissionais</option>
                    {professionals.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-quando`}>Quando</Label>
                  <select
                    id={`${id}-quando`}
                    className={CLASSE_DO_SELECT}
                    value={form.quando}
                    onChange={(e) =>
                      mudar({ quando: e.target.value as FormularioDoBloqueio["quando"] })
                    }
                  >
                    <option value="um_dia">Um dia</option>
                    <option value="varios_dias">Vários dias</option>
                    <option value="toda_semana">Toda semana</option>
                  </select>
                </div>
                {semanal && (
                  <>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${id}-dia`}>Dia da semana</Label>
                      <select
                        id={`${id}-dia`}
                        className={CLASSE_DO_SELECT}
                        value={form.diaDaSemana}
                        onChange={(e) => mudar({ diaDaSemana: Number(e.target.value) })}
                      >
                        {DIAS_DA_SEMANA.map((d) => (
                          <option key={d.weekday} value={d.weekday}>
                            {d.nome}
                          </option>
                        ))}
                      </select>
                    </div>
                    <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
                      <input
                        type="checkbox"
                        className="h-5 w-5"
                        checked={form.semFim}
                        onChange={(e) => mudar({ semFim: e.target.checked })}
                      />
                      Sem data para acabar
                    </label>
                  </>
                )}
                <div className={comAte ? "grid grid-cols-2 gap-2" : "grid gap-2"}>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-de`}>
                      {semanal ? "A partir de" : varios ? "De" : "Data"}
                    </Label>
                    <Input
                      id={`${id}-de`}
                      type="date"
                      value={form.de}
                      onChange={(e) => mudar({ de: e.target.value })}
                    />
                  </div>
                  {comAte && (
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
                {!varios && (
                  <>
                    <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
                      <input
                        type="checkbox"
                        className="h-5 w-5"
                        checked={form.diaInteiro}
                        onChange={(e) => mudar({ diaInteiro: e.target.checked })}
                      />
                      Dia inteiro
                    </label>
                    {!form.diaInteiro && (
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
                  </>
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
            ) : marcados ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={ocupado}
                  onClick={() => {
                    setMarcados(null);
                    setErro(null);
                  }}
                >
                  Voltar
                </Button>
                <Button type="button" disabled={ocupado} onClick={() => void bloquear(true)}>
                  {ocupado && <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" />}
                  Bloquear mesmo assim
                </Button>
              </>
            ) : (
              <Button type="submit" form={`${id}-form`} disabled={ocupado}>
                {ocupado && <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" />}
                Bloquear
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {vigentes.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum bloqueio de hoje em diante.</p>
      ) : (
        <ul className="space-y-2">
          {repeticoes.map((datas) => {
            const b = datas[0]!;
            const rotulo = b.serie ? rotuloDaRepeticao(b.serie) : "Toda semana";
            return (
              <li key={b.serie_id} className="rounded-md border border-border p-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-sm break-words">{b.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {rotulo}, {b.professional?.name ?? "Todos os profissionais"}
                    </div>
                    {b.reason && (
                      <div className="text-xs text-muted-foreground break-words">{b.reason}</div>
                    )}
                    {b.serie?.encerrada_em && (
                      <div className="text-xs font-medium">
                        Repetição encerrada. O bloqueio de hoje vale até terminar.
                      </div>
                    )}
                  </div>
                  {podeLancar && !b.serie?.encerrada_em && (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Encerrar a repetição ${b.title}, ${rotulo}`}
                      onClick={() => setParaEncerrar(b)}
                    >
                      Encerrar a repetição
                    </Button>
                  )}
                </div>
                <details className="mt-1 text-xs">
                  <summary className="flex min-h-11 cursor-pointer items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Próximas datas
                  </summary>
                  <ul className="max-h-60 overflow-y-auto">
                    {datas.slice(0, PROXIMAS_DATAS).map((d) => (
                      <li key={d.id} className="flex items-center justify-between gap-3">
                        {rotuloDoPeriodo(d.starts_at, d.ends_at, fuso)}
                        {podeLancar && (
                          <BotaoDeExcluir bloqueio={d} fuso={fuso} onClick={setParaRemover} />
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            );
          })}
          {avulsos.map((b) => (
            <li
              key={b.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-2"
            >
              <div className="min-w-0">
                <div className="font-medium text-sm break-words">{b.title}</div>
                <div className="text-xs text-muted-foreground">
                  {rotuloDoPeriodo(b.starts_at, b.ends_at, fuso)},{" "}
                  {b.professional?.name ?? "Todos os profissionais"}
                </div>
                {detalheVisivel(b.reason) && (
                  <div className="text-xs text-muted-foreground break-words">{b.reason}</div>
                )}
                {b.pelo_profissional && (
                  <div className="text-xs font-medium">Lançado pelo próprio profissional.</div>
                )}
                {!!embaixo.get(b.id) && (
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {rotuloDosMarcados(embaixo.get(b.id)!)}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onVerDia(diaNaLoja(b.starts_at, fuso))}
                    >
                      Ver na agenda
                    </Button>
                  </div>
                )}
              </div>
              {podeLancar &&
                (veioDoGoogle(b.reason) ? (
                  <p className="text-xs text-muted-foreground">
                    Veio da agenda do Google. Para liberar, mude por lá.
                  </p>
                ) : (
                  <BotaoDeExcluir bloqueio={b} fuso={fuso} onClick={setParaRemover} />
                ))}
            </li>
          ))}
        </ul>
      )}
      <ConfirmarAcao
        aberto={paraRemover !== null}
        onFechar={() => setParaRemover(null)}
        titulo="Remover bloqueio?"
        descricao={
          paraRemover && (
            <>
              O bloqueio “{paraRemover.title}” de{" "}
              {rotuloDoPeriodo(paraRemover.starts_at, paraRemover.ends_at, fuso)} (
              {paraRemover.professional?.name ?? "todos os profissionais"}) deixa de existir e o
              horário volta a ficar livre para agendar.
            </>
          )
        }
        rotuloConfirmar="Remover bloqueio"
        onConfirmar={() => (paraRemover ? removerBloqueio(paraRemover) : undefined)}
      />
      <ConfirmarAcao
        aberto={paraEncerrar !== null}
        onFechar={() => setParaEncerrar(null)}
        titulo="Encerrar a repetição?"
        descricao={
          <>
            As próximas datas deixam de existir e os horários voltam a ficar livres. As que já
            passaram continuam no histórico.
            {paraEncerrar && jaComecou(paraEncerrar) && (
              <>
                {" "}
                O bloqueio de hoje já começou e continua valendo. Para liberar hoje, exclua a data
                de hoje em “Próximas datas”.
              </>
            )}
          </>
        }
        rotuloConfirmar="Encerrar a repetição"
        onConfirmar={() =>
          paraEncerrar?.serie_id
            ? encerrarRepeticao(paraEncerrar, paraEncerrar.serie_id)
            : undefined
        }
      />
    </Card>
  );
}
