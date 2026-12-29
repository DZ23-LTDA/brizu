import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { useServerFn } from "@tanstack/react-start";
import { HorarioDoAviso } from "@/components/agenda/horario-do-aviso";
import { lerHorarioDoAviso } from "@/lib/loja/link-para-a-tela";
import { HistoricoSobDemanda } from "@/components/agenda/historico-sob-demanda";
import { ObservacaoDoCliente } from "@/components/agenda/observacao-do-cliente";
import { useObservacoesDoCliente } from "@/hooks/use-observacoes-do-cliente";
import { RetornoSugerido } from "@/components/agenda/retorno-sugerido";
import { AtenderAgora } from "@/components/agenda/atender-agora";
import { Ausencias } from "@/components/agenda/ausencias";
import { MeusBloqueios } from "@/components/agenda/meus-bloqueios";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useActiveShop } from "@/hooks/use-active-shop";
import { ContextSwitcher } from "@/components/context-switcher";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import { setAppointmentStatusServer } from "@/lib/financeiro/consumption.functions";
import { AcoesDoAtendimento } from "@/components/agenda/acoes-do-atendimento";
import { FixarValorFinal } from "@/components/agenda/fixar-valor-final";
import type { AlvoDoValorFinal } from "@/lib/agenda/valor-final";
import { AdiantarConclusao, type AlvoDoAdiantar } from "@/components/agenda/adiantar-conclusao";
import { mensagemAntesDoDia } from "@/lib/agenda/antes-do-dia";
import { ConfirmarFalta, type AlvoDaFalta } from "@/components/agenda/confirmar-falta";
import { useRegistrarChegada } from "@/hooks/use-registrar-chegada";
import type { AcaoDoAtendimento } from "@/lib/agenda/acoes-da-situacao";
import {
  MENSAGEM_FALTA_SEM_CONFIRMACAO,
  marcarFalta,
  mensagemDaFaltaRegistrada,
} from "@/lib/marcar-falta";
import {
  MENSAGEM_PROFISSIONAL_AUSENTE,
  MENSAGEM_SO_A_DONA_CANCELA,
  MENSAGEM_LOJA_SOMENTE_LEITURA,
} from "@/lib/loja/loja-somente-leitura";
import {
  diaNaLoja,
  hojeNaLoja,
  horarioNaLoja,
  instanteNaLoja,
  rotuloDia,
  somarDias,
  relogioDaLoja,
} from "@/lib/shop-clock";

import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { textoDoRamo } from "@/lib/loja/ramos";

export const Route = createFileRoute("/_authenticated/professional/agenda")({
  validateSearch: (s: Record<string, unknown>): { aviso?: string } =>
    lerHorarioDoAviso(s.aviso) ? { aviso: String(s.aviso) } : {},
  component: ProAgenda,
});

type Appt = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  checked_in_at: string | null;
  price: number | null;
  preco_a_confirmar: boolean;
  client_id: string | null;
  service_id: string | null;
  /** quem chegou sem ficha, ou quem é atendido quando não é o dono da ficha (R61) */
  atendido_nome: string | null;
};

type Chaves = {
  profissional_pausa: boolean;
  profissional_folga: boolean;
  profissional_atende_sem_hora: boolean;
};

const STATUS_LABEL: Record<string, string> = {
  pending: "Pendente",
  confirmed: "Confirmado",
  completed: "Concluído",
  canceled: "Cancelado",
  no_show: "Faltou",
};

/**
 * O que o profissional faz no PRÓPRIO atendimento: confirmar, registrar a chegada, concluir e marcar a
 * falta (o banco confere de novo, por atendimento: brizu_mudar_status_atendimento e
 * brizu_checkin_atendimento). Cancelar, remarcar e desfazer chegada ou falta ficam com a gerência.
 */
const ACOES_DO_PROFISSIONAL: readonly AcaoDoAtendimento[] = [
  "confirmar",
  "chegou",
  "concluir",
  "faltou",
];

/** A tolerância (min) depois do horário marcado: antes dela o cliente ainda pode chegar, nada de falta. */
const TOLERANCIA_DA_FALTA_MIN = 15;

/** Dentro da tolerância o cliente ainda pode chegar, e falta desfeita não se refaz: nada de falta. */
const ACOES_ANTES_DO_HORARIO = ACOES_DO_PROFISSIONAL.filter((acao) => acao !== "faltou");

function mensagemDoStatus(code: string): string {
  return code === "INSUFFICIENT_STOCK"
    ? "Estoque insuficiente. Avise a gerência antes de concluir o atendimento."
    : code === "LEGACY_COMPLETED"
      ? "Este atendimento antigo já estava concluído."
      : code === "READ_ONLY"
        ? MENSAGEM_LOJA_SOMENTE_LEITURA
        : code === "TOO_EARLY"
          ? "A falta só pode ser marcada 15 minutos depois do horário do atendimento."
          : code === "REVIEWED"
            ? "A gerência já desfez a falta deste atendimento. Fale com ela para marcar de novo."
            : code === "SIGNAL_OWNER"
              ? MENSAGEM_SO_A_DONA_CANCELA
              : code === "ABSENT"
                ? MENSAGEM_PROFISSIONAL_AUSENTE
                : code === "ARRIVED"
                  ? "O cliente já chegou: o atendimento segue para concluir."
                  : code === "SESSION_EXPIRED"
                    ? "Sua sessão expirou. Entre de novo para continuar."
                    : code === "INVALID_STATE"
                      ? "Este atendimento não pode mudar de situação agora. A lista foi atualizada."
                      : "Atendimento não encontrado ou sem acesso.";
}

/** 14 dias do calendário da loja, da meia-noite de lá */
function listaDoDia(fuso: string) {
  const hoje = hojeNaLoja(new Date(), fuso);
  return {
    de: instanteNaLoja(hoje, "00:00", fuso),
    ate: instanteNaLoja(somarDias(hoje, 14), "00:00", fuso),
  };
}

function ProAgenda() {
  const { aviso } = Route.useSearch();
  const navegar = useNavigate();
  // loja do contexto de profissional ativo, ou a única possível (nunca a "primeira")
  const {
    shop,
    shopId: lojaResolvida,
    precisaEscolher,
    loading: lojaCarregando,
  } = useActiveShop({ kind: "professional" });
  const doRamo = textoDoRamo(shop?.ramos);
  // terminou sem loja resolvida e sem escolha pendente: não há loja de profissional (não fica
  // "carregando"). Usa a loja RESOLVIDA, não a carregada: logo após uma troca válida o
  // objeto da loja nova ainda não chegou, e isso não é "sem loja".
  const semLoja = !lojaCarregando && !lojaResolvida && !precisaEscolher;
  // loja de onde vieram os dados na tela: na troca A→B os da A não aparecem
  const [lojaDosDados, setLojaDosDados] = useState<string | null>(null);
  const carregado = !!shop?.id && lojaDosDados === shop.id;
  const [appts, setAppts] = useState<Appt[]>([]);
  const observacoes = useObservacoesDoCliente(appts.map((a) => a.id));
  const [names, setNames] = useState<Record<string, string>>({});
  // atendimentos cuja falta a gerência já desfez: o banco não deixa o profissional marcar de novo
  const [faltaDesfeita, setFaltaDesfeita] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [profId, setProfId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // loja cuja última carga falhou: mostra o erro com "Tentar de novo" em vez de ficar presa
  // em "Carregando…" ou mostrar "Sem atendimentos" quando a consulta nem respondeu
  const [lojaComFalha, setLojaComFalha] = useState<string | null>(null);
  const falhou = !!shop?.id && lojaComFalha === shop.id;
  // troca de loja: a carga nova começa já neste render (nenhum quadro com dado da carga
  // anterior antes de o efeito rodar)
  const [lojaDaTela, setLojaDaTela] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDaTela) {
    setLojaDaTela(shop?.id ?? null);
    setLoading(true);
    setLojaComFalha(null);
  }
  const statusFn = useServerFn(setAppointmentStatusServer);
  // falta pede confirmação (com a prévia da cobrança), como na Agenda e no Hoje; a confirmação é da loja
  // em que foi aberta: trocou de loja, ela some e é descartada
  const [faltaPara, setFaltaPara] = useState<AlvoDaFalta | null>(null);
  const faltaVisivel = faltaPara && faltaPara.shopId === shop?.id ? faltaPara : null;
  if (faltaPara && !faltaVisivel) setFaltaPara(null);
  // serviço "a partir de" ou "a combinar": o banco só conclui depois do valor final (mesma regra de loja)
  const [valorPara, setValorPara] = useState<AlvoDoValorFinal | null>(null);
  const valorVisivel = valorPara && valorPara.shopId === shop?.id ? valorPara : null;
  if (valorPara && !valorVisivel) setValorPara(null);
  // quem também opera a agenda (a dona que atende) pode concluir antes do dia, depois do aviso
  const [adiantarPara, setAdiantarPara] = useState<AlvoDoAdiantar | null>(null);
  const adiantarVisivel = adiantarPara && adiantarPara.shopId === shop?.id ? adiantarPara : null;
  if (adiantarPara && !adiantarVisivel) setAdiantarPara(null);
  // o que a dona deixa o profissional fazer sozinho; sem a leitura, nada disso aparece
  const [chavesLidas, setChavesLidas] = useState<{ loja: string; chaves: Chaves } | null>(null);
  const chaves = chavesLidas && chavesLidas.loja === shop?.id ? chavesLidas.chaves : null;
  const registrarChegada = useRegistrarChegada(shop?.id, () => setTick((t) => t + 1));

  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    const fuso = shop.timezone;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLojaComFalha(null);
      try {
        const { data: pros, error: erroPros } = await supabase.rpc("my_professional_records");
        if (erroPros) throw erroPros;
        const prof = (pros ?? []).find((p: { shop_id: string }) => p.shop_id === loja) ?? null;
        const pid = (prof as { id?: string } | null)?.id ?? null;
        if (!cancelled) setProfId(pid);
        if (!pid) {
          if (!cancelled) {
            setAppts([]);
            setLojaDosDados(loja);
            setLoading(false);
          }
          return;
        }

        const { de: inicio, ate: fim } = listaDoDia(fuso);

        const { data, error: erroAgenda } = await supabase
          .from("appointments")
          .select(
            "id,starts_at,ends_at,status,checked_in_at,price,preco_a_confirmar,client_id,service_id,atendido_nome",
          )
          .eq("professional_id", pid)
          .gte("starts_at", inicio.toISOString())
          .lt("starts_at", fim.toISOString())
          .order("starts_at", { ascending: true });
        if (erroAgenda) throw erroAgenda;

        const list = (data as Appt[]) ?? [];
        const clientIds = Array.from(new Set(list.map((a) => a.client_id).filter(Boolean)));
        const serviceIds = Array.from(new Set(list.map((a) => a.service_id).filter(Boolean)));
        const nameMap: Record<string, string> = {};
        // Nomes são complemento: os agendamentos já chegaram. Se a busca de nomes falhar,
        // a agenda aparece com "Cliente"/"Serviço" (e segue concluível) em vez de sumir.
        if (clientIds.length) {
          // O profissional não tem (nem deve ter) acesso à tabela `clients` — ela
          // guarda PII (telefone, e-mail, notas, stripe_id) restrita à equipe.
          // A agenda só precisa do NOME; vem por uma RPC de projeção que devolve
          // id+name apenas dos clientes dos agendamentos do próprio profissional.
          try {
            const { data: cs, error: erroNomes } = await supabase.rpc(
              "client_names_for_my_appointments",
              { _client_ids: clientIds as string[] },
            );
            if (erroNomes) throw erroNomes;
            for (const c of (cs as Array<{ id: string; name: string }>) ?? []) {
              nameMap[`c:${c.id}`] = c.name;
            }
          } catch (e) {
            logger.warn(
              "Agenda do profissional: nomes dos clientes indisponíveis",
              resumoDoErro(e),
            );
          }
        }
        if (serviceIds.length) {
          try {
            const { data: ss, error: erroServicos } = await supabase
              .from("services")
              .select("id,name")
              .in("id", serviceIds as string[]);
            if (erroServicos) throw erroServicos;
            for (const s of (ss as Array<{ id: string; name: string }>) ?? []) {
              nameMap[`s:${s.id}`] = s.name;
            }
          } catch (e) {
            logger.warn(
              "Agenda do profissional: nomes dos serviços indisponíveis",
              resumoDoErro(e),
            );
          }
        }
        // sinal por atendimento: falta já desfeita pela gerência (a tela não oferece o que o banco recusa).
        // Se a leitura falhar, a tela oferece e o banco recusa com mensagem: nunca esconde nada à toa.
        const desfeitas = new Set<string>();
        if (list.length) {
          try {
            // o banco responde por até 200 atendimentos por chamada: a lista vai em blocos
            for (let ini = 0; ini < list.length; ini += 200) {
              const { data: ids, error: erroDesfeitas } = await supabase.rpc(
                "brizu_atendimentos_com_falta_desfeita",
                { _appointment_ids: list.slice(ini, ini + 200).map((a) => a.id) },
              );
              if (erroDesfeitas) throw erroDesfeitas;
              for (const id of (ids as string[] | null) ?? []) desfeitas.add(id);
            }
          } catch (e) {
            logger.warn("Agenda do profissional: faltas desfeitas indisponíveis", resumoDoErro(e));
          }
        }
        if (cancelled) return;
        setFaltaDesfeita(desfeitas);
        setAppts(list);
        setNames(nameMap);
        setLojaDosDados(loja);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        logger.error("Agenda do profissional: falha ao carregar", resumoDoErro(e));
        setLojaComFalha(loja);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop?.id, shop?.timezone, tick]);

  useAppointmentsRealtime({ shopId: shop?.id ?? null, professionalId: profId }, () =>
    setTick((t) => t + 1),
  );

  useEffect(() => {
    const loja = shop?.id;
    if (!loja) return;
    let cancelado = false;
    void (async () => {
      try {
        const { data, error } = await supabase
          .from("shops")
          .select("profissional_pausa, profissional_folga, profissional_atende_sem_hora")
          .eq("id", loja)
          .maybeSingle();
        if (error) throw error;
        if (!cancelado && data) setChavesLidas({ loja, chaves: data });
      } catch (e) {
        logger.warn("Agenda do profissional: chaves não lidas", resumoDoErro(e));
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [shop?.id, tick]);

  async function completeAppointment(appointmentId: string, adiantar = false) {
    // só conclui atendimento da lista da loja em vigor
    if (!shop?.id || !carregado || falhou || completingId) return;
    setCompletingId(appointmentId);
    try {
      const result = await statusFn({
        data: {
          shopId: shop.id,
          appointmentId,
          status: "completed",
          ...(adiantar ? { adiantar } : {}),
        },
      });
      const a = appts.find((x) => x.id === appointmentId);
      if (!result.ok && result.code === "CONFIRM_EARLY" && a) {
        setAdiantarPara({ shopId: shop.id, appointmentId, inicio: a.starts_at });
        return;
      }
      if (!result.ok && result.code === "PRICE_TO_CONFIRM") {
        setValorPara({
          shopId: shop.id,
          appointmentId,
          descricao: a ? descricaoDoAtendimento(a) : "Atendimento selecionado",
          anunciado: Number(a?.price ?? 0),
        });
        return;
      }
      if (!result.ok) {
        toast.error(
          result.code === "DAY_NOT_REACHED"
            ? mensagemAntesDoDia(a?.starts_at, relogioDaLoja(shop))
            : mensagemDoStatus(result.code),
        );
        setTick((t) => t + 1);
        return;
      }
      toast.success(
        result.idempotentHit
          ? "Atendimento já estava concluído."
          : `Atendimento concluído com ${result.consumptionsCreated} baixa(s) de insumo.`,
      );
      setTick((t) => t + 1);
    } catch {
      toast.error("Não foi possível concluir o atendimento. Tente novamente.");
      setTick((t) => t + 1);
    } finally {
      setCompletingId(null);
    }
  }

  async function mudarSituacao(appointmentId: string, status: "confirmed") {
    if (!shop?.id || !carregado || falhou || completingId) return;
    setCompletingId(appointmentId);
    try {
      const result = await statusFn({ data: { shopId: shop.id, appointmentId, status } });
      if (result.ok) toast.success("Atendimento confirmado.");
      else toast.error(mensagemDoStatus(result.code));
    } catch {
      toast.error("Não foi possível confirmar o atendimento. Tente novamente.");
    } finally {
      setCompletingId(null);
      setTick((t) => t + 1);
    }
  }

  async function confirmarFalta(alvo: AlvoDaFalta) {
    setFaltaPara(null);
    if (alvo.shopId !== shop?.id || !carregado || falhou) return;
    const r = await marcarFalta({ gravarStatus: statusFn }, alvo.shopId, alvo.appointmentId);
    if (r.tipo === "status_falhou")
      toast.error("Não foi possível marcar a falta. Confira a conexão e tente de novo.");
    else if (r.tipo === "status_recusado") toast.error(mensagemDoStatus(r.code));
    else if (r.tipo === "sem_confirmacao") toast.warning(MENSAGEM_FALTA_SEM_CONFIRMACAO);
    else toast.success(mensagemDaFaltaRegistrada(r.valorGravado));
    setTick((t) => t + 1);
  }

  function aoEscolherAcao(a: Appt, acao: AcaoDoAtendimento) {
    if (!shop?.id || !carregado || falhou) return;
    if (acao === "concluir") void completeAppointment(a.id);
    else if (acao === "chegou") void registrarChegada(a.id);
    else if (acao === "confirmar") void mudarSituacao(a.id, "confirmed");
    else if (acao === "faltou")
      setFaltaPara({
        shopId: shop.id,
        appointmentId: a.id,
        descricao: descricaoDoAtendimento(a),
      });
  }

  function descricaoDoAtendimento(a: Appt): string {
    const servico = a.service_id ? names[`s:${a.service_id}`] : undefined;
    return `${nomeDoCliente(a)} às ${horarioNaLoja(a.starts_at, relogioDaLoja(shop))}${servico ? ` (${servico})` : ""}`;
  }

  /** R61: quem senta na cadeira primeiro ("Pedro, por Ana"); sem atendido, o nome da ficha */
  function nomeDoCliente(a: Appt): string {
    const daFicha = a.client_id ? names[`c:${a.client_id}`] : undefined;
    return quemNoHorario(
      {
        atendido_nome: a.atendido_nome,
        client_id: a.client_id,
        client: a.client_id ? { name: daFicha } : null,
      },
      doRamo("Cliente"),
    ).rotulo;
  }

  // o dia e a hora são os da loja, em qualquer fuso do aparelho
  const horario = (iso: string) => horarioNaLoja(iso, relogioDaLoja(shop));
  const grouped: Record<string, Appt[]> = {};
  for (const a of appts) {
    const k = diaNaLoja(a.starts_at, relogioDaLoja(shop));
    (grouped[k] ??= []).push(a);
  }

  return (
    <RamosDaTelaProvider value={shop?.ramos}>
      <div className="space-y-6">
        {precisaEscolher && (
          // você atende em mais de uma loja e nenhuma está escolhida: a tela não adivinha
          <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <span role="status">
              Você atende em mais de um estabelecimento. Escolha qual para continuar:
            </span>
            <ContextSwitcher compact />
          </Card>
        )}
        {semLoja && (
          <Card role="status" className="p-4 text-sm">
            Nenhum estabelecimento encontrado para o seu perfil de profissional.
          </Card>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">Minha agenda</h1>
            <p className="text-sm text-muted-foreground">Próximos 14 dias</p>
          </div>
          {carregado && !falhou && profId && chaves?.profissional_atende_sem_hora && (
            <AtenderAgora
              key={profId}
              shopId={shop!.id}
              professionalId={profId}
              onAtendido={() => setTick((t) => t + 1)}
            />
          )}
        </div>
        <HorarioDoAviso
          aviso={aviso}
          shopId={shop?.id ?? null}
          fuso={relogioDaLoja(shop)}
          lista={listaDoDia(relogioDaLoja(shop))}
          aoFechar={() => void navegar({ to: "/professional/agenda", search: {}, replace: true })}
        />

        {/* só com o cadastro DESTA loja lido: na troca, o da anterior ainda está no estado */}
        {carregado && !falhou && profId && shop && (
          <Ausencias
            key={`a-${profId}`}
            shopId={shop.id}
            fuso={relogioDaLoja(shop)}
            propria={profId}
          />
        )}

        {carregado && !falhou && profId && (
          <MeusBloqueios
            key={profId}
            professionalId={profId}
            fuso={relogioDaLoja(shop)}
            pausa={chaves?.profissional_pausa}
            folga={chaves?.profissional_folga}
          />
        )}

        {precisaEscolher || semLoja ? null : falhou ? (
          <Card role="alert" className="flex flex-wrap items-center gap-3 p-6 text-sm">
            <span>Não foi possível carregar a sua agenda. Confira a conexão.</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                // o alerta (e o botão) somem já: duplo clique não dispara duas cargas
                setLojaComFalha(null);
                setLoading(true);
                setTick((t) => t + 1);
              }}
            >
              Tentar de novo
            </Button>
          </Card>
        ) : loading || !carregado ? (
          <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>
        ) : appts.length === 0 ? (
          <Card className="p-6 text-sm text-muted-foreground">Sem atendimentos agendados.</Card>
        ) : (
          <div className="space-y-4">
            {Object.entries(grouped).map(([day, list]) => {
              return (
                <Card key={day} className="p-0 overflow-hidden">
                  <div className="px-5 py-2 border-b bg-muted/30 text-sm font-medium first-letter:uppercase">
                    {rotuloDia(day, { weekday: "long", day: "numeric", month: "long" })}
                  </div>
                  <ul className="divide-y">
                    {list.map((a) => (
                      <li key={a.id} className="px-5 py-3">
                        <div className="flex items-center justify-between">
                          <div className="text-sm">
                            <div className="font-medium">
                              {horario(a.starts_at)} às {horario(a.ends_at)}
                            </div>
                            <div className="text-muted-foreground">
                              {a.client_id || a.atendido_nome ? nomeDoCliente(a) : "—"}
                              {a.service_id ? ` • ${names[`s:${a.service_id}`] ?? "Serviço"}` : ""}
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            {a.price != null && (
                              <span className="text-sm">{precoDoAtendimento(a)}</span>
                            )}
                            <AcoesDoAtendimento
                              fuso={relogioDaLoja(shop)}
                              atendimento={{
                                status: a.status,
                                checked_in_at: a.checked_in_at,
                                starts_at: a.starts_at,
                                clientName: nomeDoCliente(a),
                              }}
                              permitidas={
                                // a falta só depois do horário marcado mais a tolerância e nunca numa falta já desfeita (o banco confere de novo)
                                !faltaDesfeita.has(a.id) &&
                                new Date(a.starts_at).getTime() +
                                  TOLERANCIA_DA_FALTA_MIN * 60_000 <=
                                  Date.now()
                                  ? ACOES_DO_PROFISSIONAL
                                  : ACOES_ANTES_DO_HORARIO
                              }
                              onAcao={(acao) => aoEscolherAcao(a, acao)}
                            />
                            <Badge variant="secondary">{STATUS_LABEL[a.status] ?? a.status}</Badge>
                          </div>
                        </div>
                        <ObservacaoDoCliente texto={observacoes.textos.get(a.id)} />
                        <RetornoSugerido
                          appointmentId={a.id}
                          status={a.status}
                          descricao={`${nomeDoCliente(a)} às ${horario(a.starts_at)}`}
                        />
                        <HistoricoSobDemanda
                          appointmentId={a.id}
                          descricao={`${nomeDoCliente(a)} às ${horario(a.starts_at)}`}
                          fuso={relogioDaLoja(shop)}
                        />
                      </li>
                    ))}
                  </ul>
                </Card>
              );
            })}
          </div>
        )}
        {valorVisivel && (
          <FixarValorFinal
            key={valorVisivel.appointmentId}
            alvo={valorVisivel}
            onFechar={() => setValorPara(null)}
            onFixado={(alvo, concluir) => {
              setValorPara(null);
              if (concluir) void completeAppointment(alvo.appointmentId);
              else {
                toast.success("Valor final gravado.");
                setTick((t) => t + 1);
              }
            }}
          />
        )}
        <AdiantarConclusao
          alvo={adiantarVisivel}
          fuso={relogioDaLoja(shop)}
          onFechar={() => setAdiantarPara(null)}
          onConfirmar={(alvo) => void completeAppointment(alvo.appointmentId, true)}
        />
        <ConfirmarFalta
          alvo={faltaVisivel}
          onCancelar={() => setFaltaPara(null)}
          onConfirmar={(alvo) => void confirmarFalta(alvo)}
        />
      </div>
    </RamosDaTelaProvider>
  );
}
