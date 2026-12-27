import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useUserContexts } from "@/hooks/use-contexts";
import { ConviteChaveDeAcesso } from "@/components/conta/convite-chave-de-acesso";
import { AppointmentActions } from "@/components/app/appointment-actions";
import {
  filtroDeAgendamentosDoUsuario,
  idsDeClienteDoUsuario,
} from "@/lib/cliente/ids-de-cliente-do-usuario";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { contatosDasLojas, type ContatoParaChegar } from "@/lib/cliente/contatos-das-lojas";
import {
  FalhaAoCarregar,
  SemEnderecoDaLoja,
  SemNomeDaLoja,
} from "@/components/app/avisos-de-leitura";
import { ChegadaEPresenca } from "@/components/app/chegada-e-presenca";
import { DadosDoAgendamento } from "@/components/app/dados-do-agendamento";
import { ComprovanteDoSinal } from "@/components/app/comprovante-do-sinal";
import { useAgendamentosComComprovante } from "@/hooks/use-agendamentos-com-comprovante";
import { ONDE_PEDIR_O_COMPROVANTE } from "@/lib/cliente/comprovante";

export const Route = createFileRoute("/_authenticated/app/")({
  component: AppHome,
});

type Row = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  client_confirmed_at: string | null;
  price: number;
  preco_a_confirmar: boolean;
  status: string;
  service: { name: string } | null;
  professional: { name: string } | null;
  shop_id: string;
  shop: { name: string } | null;
  fuso: string | null;
  contato: ContatoParaChegar | null;
};

type LinhaDoBanco = Omit<Row, "shop" | "contato">;

function AppHome() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const comComprovante = useAgendamentosComComprovante(rows.map((r) => r.id));
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
  const [semEndereco, setSemEndereco] = useState(false);
  const [tick, setTick] = useState(0);
  // depois de cancelar ou remarcar, a lista recarrega e o botão que abriu o diálogo
  // some: o foco vai ao título, em vez de cair no <body>
  const titulo = useRef<HTMLHeadingElement>(null);
  const focarTitulo = useRef(false);
  useEffect(() => {
    if (loading || !focarTitulo.current) return;
    focarTitulo.current = false;
    titulo.current?.focus();
  }, [loading]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErro(false);
      setSemNomeDaLoja(false);
      setSemEndereco(false);
      // Falha de leitura vira aviso, nunca "Você não tem agendamentos futuros":
      // a lista vazia faria o cliente achar que o horário dele sumiu.
      const falhou = () => {
        if (!cancelled) {
          setRows([]);
          setErro(true);
          setLoading(false);
        }
      };
      try {
        const { ids, erro: erroClientes } = await idsDeClienteDoUsuario(user.id);
        if (erroClientes) return falhou();
        // fichas do usuário E agendamentos feitos logado em ficha que não é
        // dele (agendado_por): sem ficha própria ainda pode haver agendamento.
        // Id inválido lança e cai no catch (aviso de falha, nunca sem escopo)
        // Serviço e profissional pelas views client_booked_* (a RLS das tabelas só
        // libera a equipe: o cliente via os dois vazios). A loja vem numa segunda
        // consulta (nomesDasLojas): sem chave estrangeira, o embed recusava a
        // consulta toda (PGRST200).
        const { data, error } = await supabase
          .from("appointments")
          .select(
            "id, starts_at, ends_at, client_confirmed_at, price, preco_a_confirmar, status, shop_id, service:client_booked_services(name), professional:client_booked_professionals(name)",
          )
          .or(filtroDeAgendamentosDoUsuario(user.id, ids))
          .gte("starts_at", new Date().toISOString())
          // "Próximos agendamentos" listava também os cancelados: a consulta
          // filtrava só por data. Quem cancelasse continuava vendo o horário na
          // lista como se ainda valesse — e a loja recebia a pessoa que achou que
          // o cancelamento não pegou.
          .not("status", "in", FILTRO_LIBERA_HORARIO)
          .order("starts_at", { ascending: true });
        if (error) return falhou();
        const linhas = (data ?? []) as unknown as LinhaDoBanco[];
        // Nome da loja à parte (ver nomesDasLojas, que traz também loja fora da
        // vitrine): erro de leitura vira aviso discreto, a lista aparece assim mesmo.
        const lojas = linhas.map((l) => l.shop_id);
        const [{ nomes, fusos, falhou: falhouNomes }, { contatos, falhou: falhouContatos }] =
          await Promise.all([nomesDasLojas(lojas), contatosDasLojas(lojas)]);
        if (!cancelled) {
          setSemNomeDaLoja(falhouNomes);
          setSemEndereco(falhouContatos);
          setRows(
            linhas.map((l) => ({
              ...l,
              shop: nomes.has(l.shop_id) ? { name: nomes.get(l.shop_id)! } : null,
              fuso: fusos.get(l.shop_id) ?? null,
              contato: contatos.get(l.shop_id) ?? null,
            })),
          );
          setLoading(false);
        }
      } catch {
        // rejeição (rede, cancelamento): mesmo aviso, com tentar de novo
        falhou();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, tick]);

  // Realtime: refletir mudanças do lock global (qualquer canal) na visão do cliente
  useAppointmentsRealtime({ enabled: !!user }, () => setTick((t) => t + 1));

  return (
    <div className="space-y-4">
      <h1 ref={titulo} tabIndex={-1} className="titulo-tela outline-none">
        Próximos agendamentos
      </h1>
      <ConviteChaveDeAcesso />
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : erro ? (
        <FalhaAoCarregar oQue="seus agendamentos" onTentar={() => setTick((t) => t + 1)} />
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Você não tem agendamentos futuros.
        </Card>
      ) : (
        <div className="grid gap-2">
          {semNomeDaLoja && <SemNomeDaLoja onTentar={() => setTick((t) => t + 1)} />}
          {semEndereco && <SemEnderecoDaLoja onTentar={() => setTick((t) => t + 1)} />}
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              <DadosDoAgendamento
                inicio={r.starts_at}
                fuso={r.fuso}
                servico={r.service?.name}
                profissional={r.professional?.name}
                estabelecimento={r.shop?.name}
                valor={precoDoAtendimento(r)}
              />
              <ComprovanteDoSinal agendamentoId={r.id} disponivel={comComprovante.has(r.id)} />
              <ChegadaEPresenca
                horario={{
                  id: r.id,
                  starts_at: r.starts_at,
                  ends_at: r.ends_at,
                  client_confirmed_at: r.client_confirmed_at,
                  status: r.status,
                  servico: r.service?.name ?? null,
                  profissional: r.professional?.name ?? null,
                  loja: r.shop?.name ?? null,
                  fuso: r.fuso,
                }}
                contato={r.contato}
              />
              <AppointmentActions
                appointment={r}
                onChanged={() => {
                  focarTitulo.current = true;
                  setTick((t) => t + 1);
                }}
              />
            </Card>
          ))}
          <p className="text-xs text-muted-foreground">{ONDE_PEDIR_O_COMPROVANTE}</p>
        </div>
      )}

      <ConviteParaCriarBarbearia />
    </div>
  );
}

/**
 * Caminho para o painel, para quem tem barbearia e entrou como cliente.
 *
 * O cadastro pelo site cria conta com papéis `user, customer` e leva para cá.
 * Sem este convite, a única saída seria adivinhar a URL — e a pessoa que clicou
 * em "Cadastre sua barbearia" fica olhando a agenda vazia de cliente achando
 * que o produto não faz o que prometeu.
 */
function ConviteParaCriarBarbearia() {
  const { contexts, loading } = useUserContexts();
  if (loading || contexts.some((c) => c.kind === "admin")) return null;
  return (
    <Card className="p-4 flex items-center justify-between gap-4">
      <div className="text-sm">
        <div className="font-medium">Tem uma empresa?</div>
        <div className="text-muted-foreground">
          Crie o painel dela e comece a receber agendamentos.
        </div>
      </div>
      <Button asChild size="sm" variant="outline">
        <Link to="/comecar" data-testid="link-criar-barbearia">
          Criar empresa
        </Link>
      </Button>
    </Card>
  );
}
