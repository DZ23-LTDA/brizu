import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertCircle, AlertTriangle, ChevronRight } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { PublicBookingLink } from "@/components/shop/public-booking-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useUserContexts } from "@/hooks/use-contexts";
import { useEstadoDoPlano } from "@/hooks/use-estado-do-plano";
import { useServicosSemProfissional } from "@/hooks/use-servicos-sem-profissional";
import { supabase } from "@/integrations/supabase/client";
import { useVencimentoDoPlano } from "@/hooks/use-vencimento-do-plano";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { podeAbrirRotaAdmin } from "@/lib/plataforma/rbac-matrix";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { itensDeProntidao } from "@/lib/loja/motivos-de-prontidao";
import { jaRecebeuAgendamentoDeCliente } from "@/lib/loja/primeiro-agendamento.functions";
import { textoDosServicosSoltos } from "@/lib/loja/servicos-sem-profissional";

/**
 * Aviso do Início com o que falta para a empresa receber agendamento online (o contexto e a razão de ser
 * estão em src/lib/loja/motivos-de-prontidao.ts). A leitura (barber_onboarding_readiness) é da gestão:
 * dona, sócia, administração e gerência. Quem não gerencia não consulta. O botão de cada item só aparece para quem abre a
 * tela de destino (a mesma trava das rotas); os outros leem a quem pedir.
 */
type ItemDeProntidao = ReturnType<typeof itensDeProntidao>[number];

/** Motivos da RPC que já falam de serviço sem profissional (a linha por serviço não repete a causa). */
const CAUSAS_DE_SERVICO_DA_RPC = [
  "no_public_active_service",
  "no_active_professional",
  "no_bookable_service_professional",
  "no_bookable_service_assignment",
];

export function AvisoDeProntidao({
  shopId,
  fuso,
  slug,
  nome,
  publicado = true,
}: {
  shopId: string | undefined;
  /** o link público e o nome, para o "envie o link" do teste */
  slug?: string;
  nome?: string;
  /** `false`: o link abre "não encontrado", então não se convida a enviar */
  publicado?: boolean;
  /** shops.timezone: o dia em que a carência acaba é o da loja */
  fuso: string;
}) {
  const estadoDoPlano = useEstadoDoPlano(shopId);
  // o vencimento (shops.plan_expires_at) só é lido na CARÊNCIA, para dizer até quando ela vai: o hook da loja
  // não o traz (use-vencimento-do-plano.ts, a mesma leitura de Minha Assinatura)
  const naCarencia =
    String(estadoDoPlano?.access ?? "")
      .trim()
      .toUpperCase() === "GRACE";
  const { vencimento: planExpiresAt } = useVencimentoDoPlano(shopId, naCarencia);
  const { contexts } = useUserContexts();
  const gere = gerenciaALoja(contexts, shopId);
  const papelNaLoja = contexts.find((c) => c.kind === "admin" && c.shopId === shopId)?.role;
  const abre = (para: string) =>
    podeAbrirRotaAdmin(papelNaLoja ? [papelNaLoja as AppRoleStr] : [], para);
  // serviço ativo e visível que nenhum profissional ativo atende: a RPC só diz isso quando NENHUM serviço da
  // loja tem vínculo; aqui é por serviço, e entra como mais uma linha do mesmo aviso
  const soltos = useServicosSemProfissional(shopId);
  const prontidao = useQuery({
    queryKey: ["shop-readiness", shopId],
    enabled: !!shopId && gere,
    queryFn: async () => {
      // `barber_onboarding_readiness`, NÃO `shop_ready_for_bookings`: a segunda só o servidor chama.
      // Esta confere a gerência de quem chama e delega o diagnóstico à segunda.
      const { data, error } = await supabase.rpc(
        "barber_onboarding_readiness" as never,
        {
          _shop_id: shopId,
        } as never,
      );
      if (error) throw error;
      const linha = Array.isArray(data) ? data[0] : data;
      return (linha ?? { ready: true, missing: [] }) as {
        ready: boolean;
        missing: string[];
      };
    },
    refetchInterval: 60_000,
  });

  // item 1.281: no teste, um passo por vez; pronta e sem agendamento de cliente, o convite para
  // enviar o link. Quem responde é o servidor (link ou WhatsApp), só sim ou não.
  const emTeste =
    String(estadoDoPlano?.access ?? "")
      .trim()
      .toUpperCase() === "TRIAL";
  const doRamo = useTextoDoRamo();
  const jaRecebeu = useServerFn(jaRecebeuAgendamentoDeCliente);
  const agendamentos = useQuery({
    queryKey: ["primeiro-agendamento-do-cliente", shopId],
    enabled: !!shopId && !!slug && publicado && emTeste && gere && prontidao.data?.ready === true,
    queryFn: () => jaRecebeu({ data: { shopId: shopId! } }),
    // depois do primeiro agendamento o cartão some: não há mais o que consultar
    refetchInterval: (consulta) => (consulta.state.data?.ja ? false : 60_000),
  });

  if (!shopId) return null;
  // sem a conferência, o dono não pode achar que a página está no ar só porque
  // nada apareceu (PLANO-BRIZU 2.3b)
  const dados = prontidao.data;
  const itensDaRpc: ItemDeProntidao[] =
    !prontidao.isError && dados && !dados.ready
      ? itensDeProntidao(dados.missing ?? [], estadoDoPlano, fuso, planExpiresAt)
      : [];
  // a RPC já diz "serviço sem profissional" quando NENHUM serviço tem vínculo: não repete a causa na mesma lista
  const rpcJaDizOsServicos = (dados?.missing ?? []).some((m) =>
    CAUSAS_DE_SERVICO_DA_RPC.includes(m),
  );
  const textoSoltos =
    soltos.erro || (itensDaRpc.length > 0 && rpcJaDizOsServicos)
      ? null
      : textoDosServicosSoltos(soltos.soltos);
  const faltas: Array<ItemDeProntidao & { deServico?: boolean }> = [
    ...itensDaRpc,
    ...(textoSoltos
      ? [
          {
            texto: textoSoltos,
            para: "/admin/servicos",
            acao: "Vincular profissional",
            ehDePlano: false,
            deServico: true,
          },
        ]
      : []),
  ];
  const erros = (
    <>
      {prontidao.isError && (
        <AvisoDeErro
          mensagem="Não foi possível conferir se a sua empresa já recebe agendamentos online."
          onTentar={() => void prontidao.refetch()}
          tentando={prontidao.isFetching}
        />
      )}
      {soltos.erro && (
        <AvisoDeErro
          mensagem="Não foi possível conferir se algum serviço está sem ninguém para atender."
          onTentar={soltos.refazer}
          tentando={soltos.refazendo}
        />
      )}
    </>
  );
  if (faltas.length === 0) {
    return (
      <>
        {erros}
        {slug && publicado && gere && emTeste && agendamentos.data?.ja === false && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle id="titulo-do-envio-do-link" className="titulo-cartao">
                {doRamo("Sua página está pronta. Envie o link para os seus clientes.")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <PublicBookingLink
                rotuladoPor="titulo-do-envio-do-link"
                slug={slug}
                shopName={nome}
                compact
              />
            </CardContent>
          </Card>
        )}
        {soltos.carregando && !soltos.erro && (
          <p role="status" className="text-xs text-muted-foreground">
            Conferindo se algum serviço está sem ninguém para atender…
          </p>
        )}
      </>
    );
  }
  const soCausaDeServico = itensDaRpc.length === 0;
  const passoUnico = emTeste && !soCausaDeServico;
  const linhas = passoUnico ? faltas.slice(0, 1) : faltas;

  return (
    <>
      {erros}
      <Card className="border-status-aviso/40 bg-status-aviso/5">
        <CardHeader className="pb-3">
          <CardTitle className="titulo-cartao flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-status-aviso-fg" aria-hidden="true" />
            {passoUnico
              ? `Próximo passo para receber agendamentos: ${faltas[0].texto}.`
              : soCausaDeServico
                ? "Há serviços que não aparecem no agendamento"
                : "Sua empresa ainda não aparece para agendamento online"}
          </CardTitle>
          {!passoUnico && (
            <CardDescription>
              Falta {faltas.length === 1 ? "1 item" : `${faltas.length} itens`}.{" "}
              {soCausaDeServico
                ? "Enquanto isso, esses serviços não aparecem no link público nem na Sofia."
                : "Enquanto isso, o link público responde “agendamento online indisponível no momento”."}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-2">
          {linhas.map((falta) => (
            <div
              key={falta.texto}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background/70 px-3 py-2 text-sm"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-status-aviso-fg" aria-hidden="true" />
                {passoUnico ? "Resolver agora" : falta.texto}
              </span>
              {falta.deServico && !gere ? (
                <span className="text-xs text-muted-foreground">
                  Avise quem gerencia o estabelecimento.
                </span>
              ) : !abre(falta.para) ? (
                <span className="text-xs text-muted-foreground">
                  Peça à dona ou à sócia do estabelecimento.
                </span>
              ) : (
                <Button asChild size="sm" variant="outline">
                  <Link to={falta.para}>
                    {falta.acao}
                    <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </>
  );
}
