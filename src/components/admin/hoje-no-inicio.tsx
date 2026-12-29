import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { Fragment, useId } from "react";
import { Link } from "@tanstack/react-router";
import { CalendarDays, ChevronRight, Clock } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { AtendimentosDeHoje } from "@/hooks/use-atendimentos-de-hoje";
import { getStatusDef, toUiStatus } from "@/lib/appointment-status";
import {
  agruparPorProfissional,
  posicaoDoAgora,
  resumoDoDia,
  type AtendimentoDeHoje,
} from "@/lib/loja/inicio-hoje";
import { horarioNaLoja, rotuloDia } from "@/lib/shop-clock";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export function HojeNoInicio({
  agora,
  dia,
  linhas,
  carregando,
  erro,
  tentando,
  tentar,
  fuso,
}: AtendimentosDeHoje) {
  const idDoBloco = useId();
  return (
    <Card className="border-gold/5 overflow-hidden">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b border-border/50 bg-muted/20 pb-3">
        <div className="space-y-1">
          <h2 className="titulo-subsecao flex items-center gap-2">
            <Clock className="h-4 w-4 text-gold-ink" aria-hidden="true" /> Hoje,{" "}
            {rotuloDia(dia, { weekday: "long", day: "numeric", month: "long" })}
          </h2>
          {linhas && linhas.length > 0 ? (
            <CardDescription>{resumoDoDia(linhas, agora)}</CardDescription>
          ) : null}
        </div>
        <Button variant="ghost" size="sm" asChild className="text-xs">
          <Link to="/admin/hoje">
            Abrir operação de hoje <ChevronRight className="ml-1 h-3 w-3" aria-hidden="true" />
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        {/* releitura que falhou: a lista anterior continua, com o aviso */}
        {erro ? (
          <div className="p-4">
            <AvisoDeErro
              mensagem={
                linhas
                  ? "Não foi possível atualizar os atendimentos de hoje."
                  : "Não foi possível carregar os atendimentos de hoje."
              }
              onTentar={tentar}
              tentando={tentando}
            />
          </div>
        ) : null}
        {carregando ? (
          <div className="space-y-4 p-6" aria-busy="true">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : linhas && linhas.length === 0 ? (
          <div className="space-y-3 p-8 text-center">
            <CalendarDays
              className="mx-auto h-10 w-10 text-muted-foreground opacity-30"
              aria-hidden="true"
            />
            <p className="text-sm text-muted-foreground">Nenhum atendimento hoje.</p>
            <Button variant="outline" size="sm" asChild>
              <Link to="/admin/agenda">Abrir a Agenda</Link>
            </Button>
          </div>
        ) : linhas ? (
          <div className="grid md:grid-cols-2">
            {agruparPorProfissional(linhas).map((grupo) => {
              const corte = posicaoDoAgora(grupo.atendimentos, agora);
              return (
                <section
                  key={grupo.chave}
                  aria-labelledby={`${idDoBloco}-${grupo.chave}`}
                  className="min-w-0 border-b border-border/50 md:odd:border-r"
                >
                  <h3
                    id={`${idDoBloco}-${grupo.chave}`}
                    className="titulo-item bg-muted/30 px-4 py-2 break-words"
                  >
                    {grupo.nome}
                  </h3>
                  <ul>
                    {grupo.atendimentos.map((a, i) => (
                      <Fragment key={a.id}>
                        {i === corte ? <MarcaDeAgora agora={agora} fuso={fuso} /> : null}
                        <Linha atendimento={a} fuso={fuso} />
                      </Fragment>
                    ))}
                    {corte === grupo.atendimentos.length ? (
                      <MarcaDeAgora agora={agora} fuso={fuso} />
                    ) : null}
                  </ul>
                </section>
              );
            })}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function MarcaDeAgora({ agora, fuso }: { agora: Date; fuso: string }) {
  return (
    <li className="flex items-center gap-2 px-4 py-1 text-xs font-bold text-gold-ink">
      <span className="h-px flex-1 bg-gold/60" aria-hidden="true" />
      Agora, {horarioNaLoja(agora, fuso)}
      <span className="h-px flex-1 bg-gold/60" aria-hidden="true" />
    </li>
  );
}

function Linha({ atendimento: a, fuso }: { atendimento: AtendimentoDeHoje; fuso: string }) {
  const doRamo = useTextoDoRamo();
  const def = getStatusDef(toUiStatus(a.status, a.checked_in_at));
  const Icone = def.icon;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="shrink-0 font-bold tabular-nums">{horarioNaLoja(a.starts_at, fuso)}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p className="font-semibold break-words">
            {quemNoHorario(a, doRamo("Cliente")).principal}
          </p>
          {quemNoHorario(a, doRamo("Cliente")).por && (
            <p className="text-xs break-words text-muted-foreground">
              por {quemNoHorario(a, doRamo("Cliente")).por}
            </p>
          )}
          <p className="text-xs break-words text-muted-foreground">
            {a.service?.name ?? "Serviço"}
          </p>
        </div>
        <span
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-bold",
            def.bgClass,
            def.borderClass,
            def.textClass,
          )}
        >
          <Icone className="h-3 w-3" aria-hidden="true" />
          {def.label}
        </span>
      </div>
    </li>
  );
}
