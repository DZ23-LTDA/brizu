import { useId, useRef, useState } from "react";
import { Loader2, Repeat } from "lucide-react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  createRecurringAppointments,
  previewRecurringAppointments,
  type DataDaPrevia,
} from "@/lib/agenda-v2.functions";

type Freq = "WEEKLY" | "BIWEEKLY" | "MONTHLY";

const FREQUENCIAS: Array<{ valor: Freq; rotulo: string }> = [
  { valor: "WEEKLY", rotulo: "Toda semana" },
  { valor: "BIWEEKLY", rotulo: "A cada 2 semanas" },
  { valor: "MONTHLY", rotulo: "Todo mês (mesmo dia)" },
];

const AVISO: Record<string, string> = {
  fora_do_expediente: "fora do expediente do estabelecimento",
  conflito_google: "compromisso na agenda do Google",
};

/** por que uma data não foi (ou não será) criada, em português */
const MOTIVO_DA_DATA: Record<string, string> = {
  feriado: "feriado, estabelecimento fechado",
  bloqueio: "horário bloqueado na agenda",
  ocupado: "o profissional já tem atendimento nesse horário",
  reservado_pagamento: "horário reservado por um pagamento online em andamento",
  passado: "a data já passou",
  fora_do_expediente: "fora do expediente (não confirmado)",
  conflito_google: "compromisso no Google (não confirmado)",
  // a 2450: o plano da loja deixou de incluir a agenda no meio da série
  shop_read_only: "o estabelecimento não está aceitando novos agendamentos agora (plano)",
};
const motivo = (m: string) => MOTIVO_DA_DATA[m] ?? "horário indisponível";

/** recusa da série inteira (o banco decide), em português */
const RECUSA_DA_SERIE: Record<string, string> = {
  not_authorized: "Você não pode repetir este atendimento.",
  plan_no_agenda: "O plano do estabelecimento não inclui a agenda.",
  JA_RECORRENTE: "Este atendimento já tem repetições.",
  PACOTE_SEM_RECORRENCIA: "Atendimento pago por pacote não se repete por aqui.",
  PRECO_ZERO_SEM_RECORRENCIA:
    "Atendimento sem preço não se repete por aqui: agende cada cortesia separadamente.",
  ESTADO_INVALIDO: "Atendimento cancelado ou com falta não se repete.",
  DADOS_INCOMPLETOS: "Falta profissional, serviço ou cliente neste atendimento.",
  LOJA_SOMENTE_LEITURA: "O estabelecimento está em modo somente leitura.",
  DADOS_INVALIDOS: "Escolha de 1 a 52 repetições.",
  SEM_SESSAO: "Sua sessão expirou. Entre de novo para continuar.",
};
const recusaDaSerie = (e: unknown) =>
  RECUSA_DA_SERIE[e instanceof Error ? e.message : ""] ??
  "Não deu para concluir agora. Tente de novo.";

function quando(iso: string, tz: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
  });
}

type Etapa =
  | { tipo: "escolher" }
  | { tipo: "datas"; datas: DataDaPrevia[]; freq: Freq; count: number }
  | {
      tipo: "resultado";
      criadas: Array<{ starts_at: string; ultimo_dia_do_mes: boolean }>;
      puladas: Array<{ starts_at: string; reason: string }>;
    };

/**
 * "Repetir" no detalhe do atendimento (R021): escolhe a frequência e quantas
 * vezes, vê ANTES cada data com o que conflita (o banco decide), confirma por
 * data os avisos que dá para confirmar e, no fim, vê o que foi criado e o que
 * ficou de fora, e por quê. A criação revalida tudo no banco.
 */
export function RepetirAtendimento({
  appointmentId,
  descricao,
  fuso,
  onCriadas,
}: {
  appointmentId: string;
  /** cliente, horário e serviço, para o título */
  descricao: string;
  fuso: string;
  /** a série entrou: a agenda recarrega */
  onCriadas: () => void;
}) {
  const [aberto, setAberto] = useState(false);
  const [freq, setFreq] = useState<Freq>("WEEKLY");
  const [quantidade, setQuantidade] = useState("4");
  const [etapa, setEtapa] = useState<Etapa>({ tipo: "escolher" });
  const [confirmadas, setConfirmadas] = useState<Set<string>>(new Set());
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // a série já existe: não há nova tentativa, só o aviso (a agenda recarregou)
  const [jaExiste, setJaExiste] = useState(false);
  // a resposta de uma abertura anterior do diálogo não entra na atual
  const geracao = useRef(0);
  // a série entrou: a agenda só recarrega quando o diálogo fecha (o recarregar
  // tira o botão "Repetir" do cartão e, com ele, o diálogo e o resultado)
  const recarregarAoFechar = useRef(false);
  // geração diferente não prova que fechou: o diálogo pode ter sido reaberto
  const abertoAgora = useRef(false);
  const idQuantidade = useId();

  // só dígitos: "4.9" ou "1e2" não viram 4 ou 1 escondidos
  const count = /^\d+$/.test(quantidade.trim()) ? Number(quantidade.trim()) : Number.NaN;
  const quantidadeValida = Number.isInteger(count) && count >= 1 && count <= 52;

  function abrir(sim: boolean) {
    geracao.current += 1;
    abertoAgora.current = sim;
    setAberto(sim);
    if (!sim && recarregarAoFechar.current) {
      recarregarAoFechar.current = false;
      onCriadas();
    }
    if (sim) {
      setEtapa({ tipo: "escolher" });
      setConfirmadas(new Set());
      setErro(null);
      setJaExiste(false);
      setCarregando(false);
    }
  }

  async function verDatas() {
    if (!quantidadeValida) return;
    const minha = geracao.current;
    setCarregando(true);
    setErro(null);
    try {
      const r = await previewRecurringAppointments({
        data: { parentId: appointmentId, freq, count },
      });
      if (minha !== geracao.current) return;
      setConfirmadas(new Set());
      setEtapa({ tipo: "datas", datas: r.datas, freq, count });
    } catch (e) {
      if (minha === geracao.current) setErro(recusaDaSerie(e));
    } finally {
      if (minha === geracao.current) setCarregando(false);
    }
  }

  async function criar(datas: DataDaPrevia[], f: Freq, n: number) {
    const minha = geracao.current;
    const confirmar = datas.filter((d) => confirmadas.has(d.starts_at));
    setCarregando(true);
    setErro(null);
    try {
      const r = await createRecurringAppointments({
        data: {
          parentId: appointmentId,
          freq: f,
          count: n,
          confirmarExpedienteEm: confirmar
            .filter((d) => d.avisos.includes("fora_do_expediente"))
            .map((d) => d.starts_at),
          confirmarGoogleEm: confirmar
            .filter((d) => d.avisos.includes("conflito_google"))
            .map((d) => d.starts_at),
        },
      });
      if (minha !== geracao.current) {
        // resposta de uma abertura anterior: com o diálogo fechado recarrega
        // agora; reaberto, recarrega quando ele fechar (não o desmonta)
        if (r.created > 0) {
          if (abertoAgora.current) recarregarAoFechar.current = true;
          else onCriadas();
        }
        return;
      }
      setEtapa({ tipo: "resultado", criadas: r.criadas, puladas: r.skipped });
      if (r.created > 0) recarregarAoFechar.current = true;
    } catch (e) {
      if (minha !== geracao.current) {
        // erro de uma abertura anterior: a série pode ter entrado mesmo assim
        // (resposta perdida); recarregar a mais não faz mal
        if (abertoAgora.current) recarregarAoFechar.current = true;
        else onCriadas();
        return;
      }
      if (e instanceof Error && e.message === "JA_RECORRENTE") {
        // a série já entrou (por exemplo, a resposta de uma tentativa anterior
        // se perdeu): ao fechar, a agenda recarrega para mostrar o que existe
        setJaExiste(true);
        recarregarAoFechar.current = true;
        return;
      }
      setErro(recusaDaSerie(e));
    } finally {
      if (minha === geracao.current) setCarregando(false);
    }
  }

  const vaoEntrar =
    etapa.tipo === "datas"
      ? etapa.datas.filter(
          (d) => !d.recusa && (d.avisos.length === 0 || confirmadas.has(d.starts_at)),
        ).length
      : 0;

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => abrir(true)}>
        <Repeat className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        Repetir
      </Button>
      <Dialog open={aberto} onOpenChange={abrir}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Repetir atendimento</DialogTitle>
            <DialogDescription>{descricao}</DialogDescription>
          </DialogHeader>

          {jaExiste && (
            <p role="alert" className="rounded-md border p-3 text-sm">
              Este atendimento já tem repetições. Ao fechar, a agenda mostra a série.
            </p>
          )}

          {erro && (
            <AvisoDeErro
              mensagem={erro}
              tentando={carregando}
              onTentar={() =>
                etapa.tipo === "datas"
                  ? void criar(etapa.datas, etapa.freq, etapa.count)
                  : void verDatas()
              }
            />
          )}

          {etapa.tipo === "escolher" && (
            <div className="space-y-4">
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Com que frequência</legend>
                {FREQUENCIAS.map((f) => (
                  <label key={f.valor} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={`frequencia-${appointmentId}`}
                      value={f.valor}
                      checked={freq === f.valor}
                      onChange={() => setFreq(f.valor)}
                    />
                    {f.rotulo}
                  </label>
                ))}
              </fieldset>
              <div className="space-y-1">
                <Label htmlFor={idQuantidade}>Quantas vezes (de 1 a 52)</Label>
                <Input
                  id={idQuantidade}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={52}
                  value={quantidade}
                  onChange={(e) => setQuantidade(e.target.value)}
                  aria-invalid={!quantidadeValida}
                  aria-describedby={quantidadeValida ? undefined : `${idQuantidade}-erro`}
                />
                {!quantidadeValida && (
                  <p id={`${idQuantidade}-erro`} className="text-sm text-destructive">
                    Escolha de 1 a 52 repetições.
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button onClick={() => void verDatas()} disabled={!quantidadeValida || carregando}>
                  {carregando && (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  Ver datas
                </Button>
              </DialogFooter>
            </div>
          )}

          {etapa.tipo === "datas" && (
            <div className="space-y-4" aria-busy={carregando}>
              <p className="text-sm text-muted-foreground">
                Confira cada data antes de criar. As que pedem confirmação só entram se você marcar.
              </p>
              <ul className="space-y-2" aria-label="Datas da repetição">
                {etapa.datas.map((d) => {
                  const idCaixa = `${idQuantidade}-data-${d.ordem}`;
                  return (
                    <li key={d.ordem} className="rounded-md border border-border p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{quando(d.starts_at, fuso)}</span>
                        {d.ultimo_dia_do_mes && (
                          <span className="rounded bg-status-aviso-bg px-1.5 py-0.5 text-xs font-medium text-status-aviso-fg">
                            último dia do mês
                          </span>
                        )}
                      </div>
                      {d.recusa ? (
                        <p className="mt-1 text-muted-foreground">
                          Não será criada: {motivo(d.recusa)}.
                        </p>
                      ) : d.avisos.length === 0 ? (
                        <p className="mt-1 text-status-sucesso-fg">Livre.</p>
                      ) : (
                        <div className="mt-1 space-y-1">
                          <p className="text-status-aviso-fg">
                            Atenção: {d.avisos.map((a) => AVISO[a] ?? a).join(" e ")}.
                          </p>
                          <div className="flex min-h-11 items-center gap-3">
                            <Checkbox
                              id={idCaixa}
                              checked={confirmadas.has(d.starts_at)}
                              onCheckedChange={(v) =>
                                setConfirmadas((atual) => {
                                  const novo = new Set(atual);
                                  if (v === true) novo.add(d.starts_at);
                                  else novo.delete(d.starts_at);
                                  return novo;
                                })
                              }
                            />
                            <Label
                              htmlFor={idCaixa}
                              className="flex min-h-11 items-center font-normal leading-snug"
                            >
                              Marcar mesmo assim
                            </Label>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <DialogFooter className="gap-2">
                <Button
                  variant="outline"
                  onClick={() => setEtapa({ tipo: "escolher" })}
                  disabled={carregando}
                >
                  Voltar
                </Button>
                <Button
                  onClick={() => void criar(etapa.datas, etapa.freq, etapa.count)}
                  disabled={vaoEntrar === 0 || carregando}
                >
                  {carregando && (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  {vaoEntrar === 0
                    ? "Nenhuma data para criar"
                    : `Criar ${vaoEntrar} ${vaoEntrar === 1 ? "agendamento" : "agendamentos"}`}
                </Button>
              </DialogFooter>
            </div>
          )}

          {etapa.tipo === "resultado" && (
            <div className="space-y-4" role="status">
              <p className="font-medium">
                {etapa.criadas.length === 0
                  ? "Nenhum agendamento foi criado."
                  : `${etapa.criadas.length} ${
                      etapa.criadas.length === 1 ? "agendamento criado" : "agendamentos criados"
                    }.`}
              </p>
              {etapa.criadas.length > 0 && (
                <ul className="space-y-1 text-sm" aria-label="Agendamentos criados">
                  {etapa.criadas.map((c) => (
                    <li key={c.starts_at}>
                      {quando(c.starts_at, fuso)}
                      {c.ultimo_dia_do_mes ? " (último dia do mês)" : ""}
                    </li>
                  ))}
                </ul>
              )}
              {etapa.puladas.length > 0 && (
                <div className="space-y-1 text-sm">
                  <p className="font-medium">Ficaram de fora:</p>
                  <ul className="space-y-1" aria-label="Datas que ficaram de fora">
                    {etapa.puladas.map((p) => (
                      <li key={p.starts_at}>
                        {quando(p.starts_at, fuso)}: {motivo(p.reason)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <DialogFooter>
                <Button onClick={() => abrir(false)}>Fechar</Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
