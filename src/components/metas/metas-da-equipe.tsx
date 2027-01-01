import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";

import { CampoDeReais } from "@/components/campo-de-reais";
import { AndamentoDaMeta, DeOndeVem } from "@/components/metas/andamento-da-meta";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { AVISO_FORMATO_REAIS, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import {
  diaEMes,
  lerCamposDaMeta,
  textoDeAtendimentos,
  valorRealizado,
  type ErrosDaMeta,
  type LinhaDaEquipe,
  type MetasDaEquipe,
  type ValoresDaMeta,
} from "@/lib/financeiro/metas";

type Salvar = (profissional: string, meta: ValoresDaMeta) => Promise<void>;

/**
 * As metas do mês, uma linha por profissional, em ordem de nome: nunca pela meta alcançada, porque a lista não é
 * ranking. A mudança é feita na própria linha. Quem carrega e grava é a tela; `onSalvar` que falha mantém a linha
 * aberta com o que foi digitado.
 */
export function ListaDeMetas({ dados, onSalvar }: { dados: MetasDaEquipe; onSalvar: Salvar }) {
  if (dados.profissionais.length === 0) {
    return (
      <Card className="space-y-4 p-8 text-center text-sm text-muted-foreground">
        {dados.bloqueio === null ? (
          <>
            <p>
              Cadastre quem atende para definir a primeira meta. Se é você quem atende, cadastre-se
              também.
            </p>
            <Button asChild variant="outline">
              <Link to="/admin/profissionais">Abrir Profissionais</Link>
            </Button>
          </>
        ) : (
          <p>Nenhuma meta nem atendimento neste mês.</p>
        )}
      </Card>
    );
  }
  const linhas = [...dados.profissionais].sort(
    (a, b) => a.nome.localeCompare(b.nome, "pt-BR") || a.id.localeCompare(b.id),
  );
  return (
    <div className="space-y-3">
      <Card>
        <ul className="divide-y">
          {linhas.map((p) => (
            <Linha
              // outro mês é outra meta: a edição aberta não passa de um para o outro
              key={`${dados.mes}|${p.id}`}
              p={p}
              podeMudar={dados.bloqueio === null && p.ativo}
              onSalvar={onSalvar}
            />
          ))}
        </ul>
      </Card>
      <p className="max-w-prose text-sm text-muted-foreground">
        A meta é só acompanhamento: não muda a comissão nem gera pagamento. O valor é o preço dos
        atendimentos concluídos, como em Relatórios, mais as sessões de pacote. Desconto e devolução
        não diminuem esse valor. O serviço incluído na comanda, fora do agendamento, não conta aqui.
      </p>
    </div>
  );
}

function Linha({
  p,
  podeMudar,
  onSalvar,
}: {
  p: LinhaDaEquipe;
  podeMudar: boolean;
  onSalvar: Salvar;
}) {
  const [editando, setEditando] = useState(false);
  const botao = useRef<HTMLButtonElement>(null);
  const voltarAoBotao = useRef(false);
  useEffect(() => {
    if (editando || !voltarAoBotao.current) return;
    voltarAoBotao.current = false;
    botao.current?.focus();
  }, [editando]);
  const fechar = () => {
    voltarAoBotao.current = true;
    setEditando(false);
  };

  return (
    <li className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 break-words font-semibold">{p.nome}</h2>
          {!p.ativo && <Badge variant="secondary">Inativo</Badge>}
        </div>
        {podeMudar && !editando && (
          <Button ref={botao} size="sm" variant="outline" onClick={() => setEditando(true)}>
            {p.meta ? "Alterar meta" : "Definir meta"} <span className="sr-only">de {p.nome}</span>
          </Button>
        )}
      </div>
      {p.meta ? (
        <AndamentoDaMeta meta={p.meta} realizado={p.realizado} />
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Sem meta neste mês. Até agora: {formatCents(valorRealizado(p.realizado))} em{" "}
            {textoDeAtendimentos(p.realizado.atendimentos)}.
          </p>
          <DeOndeVem realizado={p.realizado} />
        </div>
      )}
      {p.devolvido_centavos > 0 && (
        <p className="text-sm">
          {formatCents(p.devolvido_centavos)} devolvidos neste mês, não descontados.
        </p>
      )}
      {p.ausencias.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Fora da agenda:{" "}
          {p.ausencias
            .map(({ de, ate }) =>
              de === ate ? diaEMes(de) : `de ${diaEMes(de)} a ${diaEMes(ate)}`,
            )
            .join(", ")}
          .
        </p>
      )}
      {podeMudar && editando && <Formulario p={p} onSalvar={onSalvar} onFechar={fechar} />}
    </li>
  );
}

function Formulario({
  p,
  onSalvar,
  onFechar,
}: {
  p: LinhaDaEquipe;
  onSalvar: Salvar;
  onFechar: () => void;
}) {
  const [valor, setValor] = useState(centavosParaTexto(p.meta?.valor_centavos ?? NaN));
  const [atendimentos, setAtendimentos] = useState(String(p.meta?.atendimentos ?? ""));
  const [erros, setErros] = useState<ErrosDaMeta>({});
  const [falha, setFalha] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  // o de formato, o próprio campo já mostra
  const erroDoValor = erros.valor === AVISO_FORMATO_REAIS ? undefined : erros.valor;
  const idValor = `meta-valor-${p.id}`;
  const idAtendimentos = `meta-atendimentos-${p.id}`;

  useEffect(() => {
    document.getElementById(idValor)?.focus();
  }, [idValor]);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (salvando) return;
    const lido = lerCamposDaMeta(valor, atendimentos);
    setErros("erros" in lido ? lido.erros : {});
    setFalha(null);
    if ("erros" in lido) {
      document.getElementById(lido.erros.valor ? idValor : idAtendimentos)?.focus();
      return;
    }
    setSalvando(true);
    try {
      await onSalvar(p.id, lido.meta);
    } catch (erro) {
      setFalha(
        mensagemDeErroParaTela(erro, "Não foi possível confirmar a gravação. Tente de novo."),
      );
      setSalvando(false);
      return;
    }
    onFechar();
  }

  return (
    <form onSubmit={(e) => void enviar(e)} noValidate className="space-y-4 border-t pt-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={idValor}>Valor atendido no mês (R$)</Label>
          <CampoDeReais
            id={idValor}
            value={valor}
            onValueChange={setValor}
            disabled={salvando}
            aria-invalid={!!erroDoValor}
            aria-describedby={erroDoValor && `${idValor}-erro`}
          />
          {erroDoValor && (
            <p id={`${idValor}-erro`} className="mt-1 text-sm text-destructive">
              {erroDoValor}
            </p>
          )}
        </div>
        <div>
          <Label htmlFor={idAtendimentos}>Atendimentos concluídos no mês</Label>
          <Input
            id={idAtendimentos}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={atendimentos}
            onChange={(e) => setAtendimentos(e.target.value)}
            disabled={salvando}
            aria-invalid={!!erros.atendimentos}
            aria-describedby={erros.atendimentos && `${idAtendimentos}-erro`}
          />
          {erros.atendimentos && (
            <p id={`${idAtendimentos}-erro`} className="mt-1 text-sm text-destructive">
              {erros.atendimentos}
            </p>
          )}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        Preencha uma ou as duas. Campo vazio fica sem meta. A mudança vale para o mês inteiro, e{" "}
        {p.nome} vê a meta nova e a anterior.
      </p>
      {falha && (
        <p role="alert" className="text-sm text-destructive">
          {falha}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={salvando}>
          {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Salvar meta
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onFechar} disabled={salvando}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
