import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useUserContexts } from "@/hooks/use-contexts";
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/comum/format";
import { AppointmentActions } from "@/components/app/appointment-actions";
import {
  filtroDeAgendamentosDoUsuario,
  idsDeClienteDoUsuario,
} from "@/lib/cliente/ids-de-cliente-do-usuario";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { FalhaAoCarregar, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";

export const Route = createFileRoute("/_authenticated/app/")({
  component: AppHome,
});

type Row = {
  id: string;
  starts_at: string;
  price: number;
  status: string;
  service: { name: string } | null;
  professional: { name: string } | null;
  shop_id: string;
  shop: { name: string } | null;
};

type LinhaDoBanco = Omit<Row, "shop">;

function AppHome() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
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
            "id, starts_at, price, status, shop_id, service:client_booked_services(name), professional:client_booked_professionals(name)",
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
        const { nomes, falhou: falhouNomes } = await nomesDasLojas(linhas.map((l) => l.shop_id));
        if (!cancelled) {
          setSemNomeDaLoja(falhouNomes);
          setRows(
            linhas.map((l) => ({
              ...l,
              shop: nomes.has(l.shop_id) ? { name: nomes.get(l.shop_id)! } : null,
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
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              {/* "quando" lidera: é a pergunta de quem abre o app. O resto vem com rótulo, um dado
                  por linha, em vez de colado por ponto no meio. */}
              <p className="text-base font-semibold tabular-nums sm:text-lg">
                <time dateTime={r.starts_at}>
                  {formatDateBR(r.starts_at)} às {formatTimeBR(r.starts_at)}
                </time>
              </p>
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="rotulo text-muted-foreground">Serviço</dt>
                <dd className="[overflow-wrap:anywhere]">{r.service?.name ?? "Serviço"}</dd>
                {r.professional?.name ? (
                  <>
                    <dt className="rotulo text-muted-foreground">Profissional</dt>
                    <dd className="[overflow-wrap:anywhere]">{r.professional.name}</dd>
                  </>
                ) : null}
                {r.shop?.name ? (
                  <>
                    <dt className="rotulo text-muted-foreground">Estabelecimento</dt>
                    <dd className="[overflow-wrap:anywhere]">{r.shop.name}</dd>
                  </>
                ) : null}
                <dt className="rotulo text-muted-foreground">Valor</dt>
                <dd className="tabular-nums">{formatMoney(r.price)}</dd>
              </dl>
              <AppointmentActions
                appointment={r}
                onChanged={() => {
                  focarTitulo.current = true;
                  setTick((t) => t + 1);
                }}
              />
            </Card>
          ))}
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
