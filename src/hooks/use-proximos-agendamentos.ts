/**
 * Próximos agendamentos da pessoa logada como cliente: os das fichas dela e os
 * que marcou para outra pessoa. Usado no início do app e antes de excluir a
 * conta. Falha de leitura é `erro`, nunca lista vazia.
 */
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useAtualizacaoSilenciosa } from "@/hooks/use-atualizacao-silenciosa";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import {
  filtroDeAgendamentosDoUsuario,
  idsDeClienteDoUsuario,
} from "@/lib/cliente/ids-de-cliente-do-usuario";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { contatosDasLojas, type ContatoParaChegar } from "@/lib/cliente/contatos-das-lojas";
import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";

export type ProximoAgendamento = {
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

type LinhaDoBanco = Omit<ProximoAgendamento, "shop" | "contato">;

export function useProximosAgendamentos() {
  const { user } = useAuth();
  const [rows, setRows] = useState<ProximoAgendamento[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
  const [semEndereco, setSemEndereco] = useState(false);
  const [tick, setTick] = useState(0);
  const recarregar = () => setTick((t) => t + 1);
  const { atualizar, emAndamento, terminar } = useAtualizacaoSilenciosa(recarregar);
  // de quem é a lista que está na tela
  const listaDe = useRef<string | null>(null);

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
        setSemEndereco(false);
      }
      // Falha de leitura vira aviso, nunca "Você não tem agendamentos futuros":
      // a lista vazia faria o cliente achar que o horário dele sumiu.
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
  }, [user, tick, emAndamento, terminar]);

  // Realtime: refletir mudanças do lock global (qualquer canal) na visão do cliente
  useAppointmentsRealtime({ enabled: !!user }, recarregar);

  return { rows, loading, erro, semNomeDaLoja, semEndereco, recarregar, atualizar };
}
