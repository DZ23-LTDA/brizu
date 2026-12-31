import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useUserContexts } from "@/hooks/use-contexts";
import { ConviteChaveDeAcesso } from "@/components/conta/convite-chave-de-acesso";
import { AppointmentActions } from "@/components/app/appointment-actions";
import { useProximosAgendamentos } from "@/hooks/use-proximos-agendamentos";
import {
  FalhaAoCarregar,
  SemEnderecoDaLoja,
  SemNomeDaLoja,
} from "@/components/app/avisos-de-leitura";
import { PuxarParaAtualizar } from "@/components/app/puxar-para-atualizar";
import { MinhasEsperas } from "@/components/app/minhas-esperas";
import { ChegadaEPresenca } from "@/components/app/chegada-e-presenca";
import { DadosDoAgendamento } from "@/components/app/dados-do-agendamento";
import { ComprovanteDoSinal } from "@/components/app/comprovante-do-sinal";
import { NovidadesDosEstabelecimentos } from "@/components/app/novidades-dos-estabelecimentos";
import { useAgendamentosComComprovante } from "@/hooks/use-agendamentos-com-comprovante";
import { ONDE_PEDIR_O_COMPROVANTE } from "@/lib/cliente/comprovante";

export const Route = createFileRoute("/_authenticated/app/")({
  component: AppHome,
});

function AppHome() {
  const { rows, loading, erro, semNomeDaLoja, semEndereco, recarregar, atualizar } =
    useProximosAgendamentos();
  // a lista de espera tem leitura própria: remontar é o que a lê de novo
  const [versao, setVersao] = useState(0);
  const comComprovante = useAgendamentosComComprovante(rows.map((r) => r.id));
  // depois de cancelar ou remarcar, a lista recarrega e o botão que abriu o diálogo
  // some: o foco vai ao título, em vez de cair no <body>
  const titulo = useRef<HTMLHeadingElement>(null);
  const focarTitulo = useRef(false);
  useEffect(() => {
    if (loading || !focarTitulo.current) return;
    focarTitulo.current = false;
    titulo.current?.focus();
  }, [loading]);

  return (
    <PuxarParaAtualizar
      titulo={
        <h1 ref={titulo} tabIndex={-1} className="titulo-tela outline-none">
          Próximos agendamentos
        </h1>
      }
      aoAtualizar={async () => {
        const ok = await atualizar();
        if (ok) setVersao((v) => v + 1);
        return ok;
      }}
    >
      <ConviteChaveDeAcesso />
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : erro ? (
        <FalhaAoCarregar oQue="seus agendamentos" onTentar={recarregar} />
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Você não tem agendamentos futuros.
        </Card>
      ) : (
        <div className="grid gap-2">
          {semNomeDaLoja && <SemNomeDaLoja onTentar={recarregar} />}
          {semEndereco && <SemEnderecoDaLoja onTentar={recarregar} />}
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
                  recarregar();
                }}
              />
            </Card>
          ))}
          <p className="text-xs text-muted-foreground">{ONDE_PEDIR_O_COMPROVANTE}</p>
        </div>
      )}

      <MinhasEsperas key={versao} />

      <NovidadesDosEstabelecimentos key={`novidades-${versao}`} />

      <ConviteParaCriarBarbearia />
    </PuxarParaAtualizar>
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
