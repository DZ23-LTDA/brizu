/** Plataforma: contestações de pagamento de todos os estabelecimentos (20261124003396). Só leitura. */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import {
  platformListarContestacoes,
  type ContestacaoDaPlataforma,
} from "@/lib/plataforma/platform-contestacoes.functions";

export const Route = createFileRoute("/_authenticated/platform/contestacoes")({
  component: PlatformContestacoesPage,
});

/** O relógio de quem opera a plataforma. */
const FUSO = "America/Sao_Paulo";
const quando = (iso: string) => `${formatDateBR(iso, FUSO)} às ${formatTimeBR(iso, FUSO)}`;

const SITUACAO: Record<string, string> = {
  consulta: "Consulta do banco",
  aberta: "Aberta",
  ganha: "Ganha",
  perdida: "Perdida",
};

const MOTIVO: Record<string, string> = {
  recusado: "A Stripe recusou o movimento. Confira o pagamento no painel da Stripe.",
  taxa_a_conferir: "A taxa devolvida não confere com a venda. Confira na Stripe.",
  nada_a_reverter: "Não há repasse para tirar nesta venda. Confira na Stripe se ele já voltou.",
};

function textoDoRepasse(c: ContestacaoDaPlataforma): string | null {
  const valor = c.repasse_cents === null ? "" : ` ${formatarReais(c.repasse_cents)}`;
  switch (c.repasse) {
    case "vai_sair":
      return `Repasse:${valor} vão sair da conta do estabelecimento.`;
    case "sem_saldo":
      return `Repasse: sem saldo para tirar${valor}. O sistema tenta de novo.`;
    case "saiu":
      return `Repasse:${valor} saíram da conta do estabelecimento.`;
    case "a_devolver":
      return `Repasse:${valor} a devolver ao estabelecimento.`;
    case "voltou":
      return `Repasse:${valor} voltaram ao estabelecimento.`;
    default:
      return c.situacao === "perdida" ? "O prejuízo ficou com o Brizu." : null;
  }
}

function PlatformContestacoesPage() {
  const listar = useServerFn(platformListarContestacoes);
  const [lista, setLista] = useState<ContestacaoDaPlataforma[] | null>(null);
  // erro de leitura é diferente de lista vazia: o prazo do banco continua correndo
  const [falhou, setFalhou] = useState(false);

  const carregar = useCallback(async () => {
    try {
      setLista(await listar());
      setFalhou(false);
    } catch {
      setFalhou(true);
    }
  }, [listar]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Contestações</h1>
        <p className="text-sm text-muted-foreground">
          Pagamentos contestados no banco. O estabelecimento manda as provas até 3 dias antes do
          prazo; daí em diante, responda na Stripe com o que houver ou aceite a contestação. Sem
          resposta, o banco dá razão ao cliente.
        </p>
      </div>

      {falhou ? (
        <Card className="space-y-3 p-6" role="alert">
          <p className="text-sm text-destructive">Não foi possível carregar as contestações.</p>
          <Button size="sm" variant="outline" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </Card>
      ) : lista === null ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
      ) : lista.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">Nenhuma contestação.</Card>
      ) : (
        <ul className="space-y-2">
          {lista.map((c) => (
            <li key={c.contestacao}>
              <Contestacao c={c} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Contestacao({ c }: { c: ContestacaoDaPlataforma }) {
  const emAberto = c.situacao === "aberta" || c.situacao === "consulta";
  const repasse = textoDoRepasse(c);
  return (
    <Card className="space-y-2 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words font-medium">
          {c.loja} · {formatarReais(c.valor_cents)}
        </span>
        <Badge variant="outline">{SITUACAO[c.situacao] ?? c.situacao}</Badge>
        {c.pede_pessoa ? <Badge variant="destructive">Pede uma pessoa</Badge> : null}
      </div>
      {emAberto ? (
        <p>
          {c.prazo ? `Responder até ${quando(c.prazo)}. ` : "Sem prazo de resposta informado. "}
          {c.provas_enviadas_em ? "Provas enviadas." : "Nenhuma prova enviada."}
        </p>
      ) : null}
      {repasse ? <p>{repasse}</p> : null}
      {c.motivo && MOTIVO[c.motivo] ? <p>{MOTIVO[c.motivo]}</p> : null}
      {c.tarifa_cents ? <p>Tarifa paga pelo Brizu: {formatarReais(c.tarifa_cents)}.</p> : null}
      {c.negativo_cents > 0 && c.negativo_lido_em ? (
        <p>
          Conta do estabelecimento negativa em {formatarReais(c.negativo_cents)}, lida em{" "}
          {quando(c.negativo_lido_em)}.
        </p>
      ) : null}
      {c.sem_ficha ? (
        <p>
          Sem cliente ligado ao pagamento: nenhuma conversa do WhatsApp está guardada como prova.
        </p>
      ) : null}
      <p className="break-all text-xs text-muted-foreground">
        {c.contestacao} · aberta em {quando(c.aberta_em)}
        {c.encerrada_em ? ` · encerrada em ${quando(c.encerrada_em)}` : ""}
      </p>
    </Card>
  );
}
