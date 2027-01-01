import { createFileRoute } from "@tanstack/react-router";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw, Star } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import {
  filtroDeAgendamentosDoUsuario,
  idsDeClienteDoUsuario,
} from "@/lib/cliente/ids-de-cliente-do-usuario";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { lojasJaAvaliadas } from "@/lib/cliente/lojas-avaliadas";
import { slugsParaAgendar } from "@/lib/cliente/slugs-para-agendar";
import { linkDeAgendarDeNovo } from "@/lib/link-de-agendamento";
import { NotasDoHorario, OutrasNotas } from "@/components/app/notas-do-cliente";
import { useMinhasNotas } from "@/hooks/use-minhas-notas";
import type { StatusAgendamento } from "@/lib/estados-agendamento";
import { FalhaAoCarregar, FaltouUmaParte, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";
import { DadosDoAgendamento } from "@/components/app/dados-do-agendamento";
import { ComprovanteDoSinal } from "@/components/app/comprovante-do-sinal";
import { ReciboDoCliente } from "@/components/app/recibo-do-cliente";
import {
  useAgendamentosComRecibo,
  useAgendamentosComSessao,
} from "@/hooks/use-agendamentos-com-recibo";
import { PuxarParaAtualizar } from "@/components/app/puxar-para-atualizar";
import { useAtualizacaoSilenciosa } from "@/hooks/use-atualizacao-silenciosa";
import { BotaoDaSessao } from "@/components/comandas/comprovante-de-sessao";
import { lerMinhaSessao } from "@/lib/cliente/recibo";
import { useAgendamentosComComprovante } from "@/hooks/use-agendamentos-com-comprovante";
import { ONDE_PEDIR_O_COMPROVANTE } from "@/lib/cliente/comprovante";

// o banco guarda o estado em inglês; o cliente lê (e ouve) em português
const ROTULO_STATUS: Record<StatusAgendamento, string> = {
  pending: "Aguardando confirmação",
  confirmed: "Confirmado",
  completed: "Concluído",
  canceled: "Cancelado",
  no_show: "Não compareceu",
};

export const Route = createFileRoute("/_authenticated/app/historico")({
  component: History,
});

type Row = {
  id: string;
  service_id: string | null;
  professional_id: string | null;
  starts_at: string;
  price: number;
  preco_a_confirmar: boolean;
  status: string;
  shop_id: string;
  service: { name: string } | null;
  professional: { name: string } | null;
  shop: { name: string } | null;
  fuso: string | null;
  /** link "Agendar de novo"; null quando a loja não está recebendo pela vitrine */
  deNovo: string | null;
  /** formulário de avaliação da loja (`/<loja>#avaliar`); só concluído e ainda sem avaliação */
  avaliar: string | null;
};
type LinhaDoBanco = Omit<Row, "shop" | "deNovo" | "avaliar">;

/** "Agendar de novo: Corte com Mateo". */
function rotuloDeNovo(r: Row): string {
  const oQue = [r.service?.name, r.professional?.name && `com ${r.professional.name}`]
    .filter(Boolean)
    .join(" ");
  return oQue ? `Agendar de novo: ${oQue}` : "Agendar de novo";
}

function History() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const comComprovante = useAgendamentosComComprovante(rows.map((r) => r.id));
  const comRecibo = useAgendamentosComRecibo(rows.map((r) => r.id));
  const comSessao = useAgendamentosComSessao(rows.map((r) => r.id));
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
  const {
    notas,
    falhou: faltouUmaParte,
    tentar,
    atualizar: atualizarNotas,
  } = useMinhasNotas(user?.id);
  const { atualizar, emAndamento, terminar } = useAtualizacaoSilenciosa(() =>
    setTentativa((t) => t + 1),
  );
  const listaDe = useRef<string | null>(null);
  const atualizarTudo = async () => {
    const [lista, asNotas] = await Promise.all([atualizar(), atualizarNotas()]);
    return lista && asNotas;
  };

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      // pedido pela pessoa com a lista já na tela: ela fica, mesmo se a leitura falhar
      const quieto = emAndamento() && listaDe.current === user.id;
      if (!quieto) {
        setLoading(true);
        setErro(false);
        setSemNomeDaLoja(false);
      }
      // Falha de leitura vira aviso, nunca "Sem histórico ainda".
      const falhou = () => {
        if (cancelled) return;
        if (!quieto) {
          listaDe.current = null;
          setRows([]);
          setErro(true);
        }
        setLoading(false);
        terminar(false);
      };
      try {
        const { ids, erro: erroClientes } = await idsDeClienteDoUsuario(user.id);
        if (erroClientes) return falhou();
        // fichas do usuário E agendamentos feitos logado em ficha que não é
        // dele (agendado_por): sem ficha própria ainda pode haver histórico.
        // Id inválido lança e cai no catch (aviso de falha, nunca sem escopo)
        const { data, error } = await supabase
          .from("appointments")
          .select(
            "id, starts_at, price, preco_a_confirmar, status, shop_id, service_id, professional_id, service:client_booked_services(name), professional:client_booked_professionals(name)",
          )
          .or(filtroDeAgendamentosDoUsuario(user.id, ids))
          .lt("starts_at", new Date().toISOString())
          .order("starts_at", { ascending: false })
          .limit(50);
        if (error) return falhou();
        const linhas = (data ?? []) as unknown as LinhaDoBanco[];
        // nome da loja à parte (nomesDasLojas: view client_booked_shops, também
        // loja fora da vitrine); falha só no nome vira aviso discreto
        const lojas = linhas.map((l) => l.shop_id);
        const concluidas = linhas.filter((l) => l.status === "completed").map((l) => l.shop_id);
        const [
          { nomes, fusos, falhou: falhouNomes },
          slugs,
          { avaliadas, falhou: falhouAvaliadas },
        ] = await Promise.all([
          nomesDasLojas(lojas),
          // só lê o endereço das lojas que podem ganhar um botão
          slugsParaAgendar([
            ...linhas.filter((l) => l.service_id && l.professional_id).map((l) => l.shop_id),
            ...concluidas,
          ]),
          lojasJaAvaliadas(user.id, concluidas),
        ]);
        if (!cancelled) {
          setSemNomeDaLoja(falhouNomes);
          setRows(
            linhas.map((l) => ({
              ...l,
              shop: nomes.has(l.shop_id) ? { name: nomes.get(l.shop_id)! } : null,
              fuso: fusos.get(l.shop_id) ?? null,
              deNovo: linkDeAgendarDeNovo({
                origem: "",
                slug: slugs.get(l.shop_id),
                servicoId: l.service_id,
                profissionalId: l.professional_id,
              }),
              // sem saber se já avaliou (leitura falhou), não convida
              avaliar:
                l.status === "completed" &&
                !falhouAvaliadas &&
                !avaliadas.has(l.shop_id) &&
                slugs.get(l.shop_id)
                  ? `/${slugs.get(l.shop_id)}#avaliar`
                  : null,
            })),
          );
          setErro(false);
          setLoading(false);
          listaDe.current = user.id;
          terminar(true);
        }
      } catch {
        // rejeição (rede, cancelamento): mesmo aviso, com tentar de novo
        falhou();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, tentativa, emAndamento, terminar]);

  return (
    <PuxarParaAtualizar
      titulo={<h1 className="titulo-tela">Histórico</h1>}
      aoAtualizar={atualizarTudo}
    >
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : erro ? (
        <FalhaAoCarregar oQue="seu histórico" onTentar={() => setTentativa((t) => t + 1)} />
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">Sem histórico ainda.</Card>
      ) : (
        <div className="grid gap-2">
          {semNomeDaLoja && <SemNomeDaLoja onTentar={() => setTentativa((t) => t + 1)} />}
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              <DadosDoAgendamento
                inicio={r.starts_at}
                fuso={r.fuso}
                servico={r.service?.name}
                profissional={r.professional?.name}
                estabelecimento={r.shop?.name}
                valor={precoDoAtendimento(r)}
                situacao={ROTULO_STATUS[r.status as StatusAgendamento] ?? r.status}
              />
              <ComprovanteDoSinal agendamentoId={r.id} disponivel={comComprovante.has(r.id)} />
              {comRecibo.has(r.id) && <ReciboDoCliente agendamentoId={r.id} />}
              {comSessao.has(r.id) && (
                <BotaoDaSessao agendamentoId={r.id} ler={() => lerMinhaSessao(r.id)} />
              )}
              {r.avaliar && (
                // <a>: a página da loja abre do zero, direto no formulário que já existe
                <a
                  href={r.avaliar}
                  className="mt-2 mr-2 inline-flex max-w-full items-center gap-1 rounded-md border border-border px-3 py-1.5 any-pointer-coarse:min-h-11 text-sm font-medium hover:bg-muted"
                >
                  <Star className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">Avaliar</span>
                  {r.shop?.name ? <span className="sr-only"> {r.shop.name}</span> : null}
                </a>
              )}
              {r.deNovo && (
                // <a>, e não Link: o /agendar abre do zero, como no link das mensagens
                <a
                  href={r.deNovo}
                  className="mt-2 inline-flex max-w-full items-center gap-1 rounded-md border border-border px-3 py-1.5 any-pointer-coarse:min-h-11 text-sm font-medium hover:bg-muted"
                >
                  <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{rotuloDeNovo(r)}</span>
                </a>
              )}
              <NotasDoHorario notas={notas} agendamentoId={r.id} />
            </Card>
          ))}
          <p className="text-xs text-muted-foreground">{ONDE_PEDIR_O_COMPROVANTE}</p>
        </div>
      )}
      {!loading && !erro && faltouUmaParte && <FaltouUmaParte onTentar={tentar} />}
      {!loading && !erro && <OutrasNotas notas={notas} mostrados={rows.map((r) => r.id)} />}
    </PuxarParaAtualizar>
  );
}
