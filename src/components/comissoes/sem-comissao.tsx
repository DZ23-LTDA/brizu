import { useEffect, useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Janela, LIMITE_DO_TEXTO, MAXIMO_CENTAVOS } from "@/components/comissoes/janela";
import { useAcao } from "@/components/comissoes/use-acao";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/comum/format";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import {
  lerMeusSemComissao,
  lerSemComissaoDaLoja,
  MOTIVOS_SEM_COMISSAO,
  pedirComissao,
  responderPedidoDeComissao,
  retirarPedidoDeComissao,
  type AtendimentoSemComissao,
  type PedidoDeComissao,
  type PedidoParaResponder,
} from "@/lib/financeiro/sem-comissao";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Lê ao abrir e a cada `reler`. Quem usa troca a `key` quando a loja muda. */
function useLeitura<T>(ler: (loja: string) => Promise<T>, loja: string) {
  const [dados, setDados] = useState<T | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [vez, setVez] = useState(0);
  useEffect(() => {
    let saiu = false;
    setFalhou(false);
    ler(loja).then(
      (lido) => {
        if (!saiu) setDados(lido);
      },
      (e) => {
        logger.error("Comissões: falha ao ler os atendimentos sem comissão", resumoDoErro(e));
        if (!saiu) setFalhou(true);
      },
    );
    return () => {
      saiu = true;
    };
  }, [ler, loja, vez]);
  return { dados, falhou, reler: () => setVez((n) => n + 1) };
}

const FALHA = "Não foi possível ver os atendimentos sem comissão.";

/** Em Minhas comissões: os próprios atendimentos sem comissão, com o motivo e o pedido. */
export function MeusAtendimentosSemComissao({ loja }: { loja: string }) {
  const { dados, falhou, reler } = useLeitura(lerMeusSemComissao, loja);
  if (falhou) return <AvisoDeErro mensagem={FALHA} onTentar={reler} />;
  if (!dados || dados.total === 0) return null;
  return (
    <Card className="overflow-hidden p-0">
      <div className="border-b px-5 py-3">
        <h2 className="text-sm font-medium">Atendimentos sem comissão</h2>
        <p className="text-xs text-muted-foreground">
          Concluídos nos últimos 90 dias.
          {dados.total > dados.itens.length &&
            ` Mostrando os ${dados.itens.length} mais novos de ${dados.total}.`}
        </p>
      </div>
      <ul className="divide-y">
        {dados.itens.map((a) => (
          <li
            key={a.atendimento}
            className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
          >
            <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
              <p>
                {a.dia}
                {a.servico && `, ${a.servico}`}
                {a.base_centavos > 0 && `, ${formatCents(a.base_centavos)}`}
              </p>
              <p className="text-xs text-muted-foreground">{MOTIVOS_SEM_COMISSAO[a.motivo]}</p>
              {a.pedidos.map((p) => (
                <SituacaoDoPedido key={p.id} pedido={p} />
              ))}
            </div>
            <PedirComissao atendimento={a} onMudou={reler} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function SituacaoDoPedido({ pedido }: { pedido: PedidoDeComissao }) {
  const { situacao, texto, aberto_em, resposta, respondido_em, respondido_por } = pedido;
  if (situacao === "retirado") return null;
  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <p className={situacao === "aberto" ? "text-status-aviso-fg" : undefined}>
        Pedida em {aberto_em}
        {texto ? `: ${texto}` : ""}
      </p>
      {situacao === "encerrado" && <p>O atendimento foi desfeito antes da resposta.</p>}
      {situacao === "mantido" && (
        <p>
          Mantido sem comissão em {respondido_em}, por {respondido_por}: {resposta}
        </p>
      )}
    </div>
  );
}

function PedirComissao({
  atendimento,
  onMudou,
}: {
  atendimento: AtendimentoSemComissao;
  onMudou: () => void;
}) {
  const [aberta, setAberta] = useState(false);
  const [texto, setTexto] = useState("");
  const envio = useAcao(() => {
    setAberta(false);
    setTexto("");
    onMudou();
  });
  const aberto = atendimento.pedidos.find((p) => p.situacao === "aberto");
  if (aberto) {
    return (
      <div>
        <Button
          size="sm"
          variant="ghost"
          disabled={envio.ocupado}
          onClick={() =>
            void envio.rodar(async () => {
              await retirarPedidoDeComissao(aberto.id);
              return "Pedido retirado.";
            })
          }
        >
          Retirar pedido
        </Button>
        {envio.erro && (
          <p role="alert" className="text-xs text-destructive">
            {envio.erro}
          </p>
        )}
      </div>
    );
  }
  if (!atendimento.pode_pedir) return null;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setAberta(true)}>
        Deveria ter comissão
      </Button>
      {aberta && (
        <Janela
          titulo="Pedir a comissão deste atendimento"
          descricao={`Atendimento de ${atendimento.dia}. A dona ou a sócia responde por aqui.`}
          erro={envio.erro}
          ocupado={envio.ocupado}
          onFechar={() => {
            setAberta(false);
            envio.setErro(null);
          }}
          acoes={
            <Button
              disabled={envio.ocupado}
              onClick={() =>
                void envio.rodar(async () => {
                  await pedirComissao(atendimento.atendimento, texto);
                  return "Pedido enviado.";
                })
              }
            >
              Enviar
            </Button>
          }
        >
          <div>
            <Label htmlFor="texto-do-pedido">Explique (se quiser)</Label>
            <Textarea
              id="texto-do-pedido"
              aria-describedby="texto-do-pedido-ajuda"
              maxLength={LIMITE_DO_TEXTO}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
            />
            <p id="texto-do-pedido-ajuda" className="mt-1 text-xs text-muted-foreground">
              Não escreva dados de clientes.
            </p>
          </div>
        </Janela>
      )}
    </>
  );
}

/** Em Comissões, para a dona e a sócia: quantos por motivo. Os nomes só aparecem ao abrir os pedidos. */
export function SemComissaoDoEstabelecimento({
  loja,
  onMudou,
}: {
  loja: string;
  onMudou: () => void;
}) {
  const { dados, falhou, reler } = useLeitura(lerSemComissaoDaLoja, loja);
  const [aberto, setAberto] = useState(false);
  if (falhou) return <AvisoDeErro mensagem={FALHA} onTentar={reler} />;
  if (!dados || (dados.por_motivo.length === 0 && dados.pedidos.length === 0)) return null;
  const { por_motivo, pedidos } = dados;
  return (
    <Card className="space-y-3 p-4 text-sm">
      <div>
        <h2 className="font-semibold">Atendimentos sem comissão</h2>
        <p className="text-xs text-muted-foreground">Concluídos nos últimos 90 dias.</p>
      </div>
      {por_motivo.length > 0 && (
        <ul className="space-y-1">
          {por_motivo.map(({ motivo, quantos }) => (
            <li key={motivo} className="flex justify-between gap-3">
              <span>{MOTIVOS_SEM_COMISSAO[motivo]}</span>
              <span className="font-medium tabular-nums">{quantos}</span>
            </li>
          ))}
        </ul>
      )}
      {pedidos.length > 0 && (
        <>
          <Button
            size="sm"
            variant="outline"
            aria-expanded={aberto}
            onClick={() => setAberto((v) => !v)}
          >
            {aberto
              ? "Fechar pedidos"
              : pedidos.length === 1
                ? "Ver 1 pedido à espera de resposta"
                : `Ver ${pedidos.length} pedidos à espera de resposta`}
          </Button>
          {aberto && (
            <ul className="divide-y">
              {pedidos.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <p>
                      <span className="font-medium">{p.profissional}</span>, {p.dia}
                      {p.servico && `, ${p.servico}`}
                      {!!p.base_centavos && `, ${formatCents(p.base_centavos)}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {p.motivo ? MOTIVOS_SEM_COMISSAO[p.motivo] : "Já tem comissão"}
                    </p>
                    <p className="text-xs text-status-aviso-fg">
                      Pedida em {p.aberto_em}
                      {p.texto ? `: ${p.texto}` : ""}
                    </p>
                  </div>
                  <ResponderPedido
                    pedido={p}
                    onRespondeu={() => {
                      reler();
                      onMudou();
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function ResponderPedido({
  pedido,
  onRespondeu,
}: {
  pedido: PedidoParaResponder;
  onRespondeu: () => void;
}) {
  const [aberta, setAberta] = useState(false);
  const [valor, setValor] = useState(
    pedido.sugestao_centavos ? centavosParaTexto(pedido.sugestao_centavos) : "",
  );
  const [resposta, setResposta] = useState("");
  const envio = useAcao(() => {
    setAberta(false);
    onRespondeu();
  });
  const centavos = centavosDoCampo(valor);
  const valido =
    centavos !== null && !Number.isNaN(centavos) && centavos > 0 && centavos <= MAXIMO_CENTAVOS;
  const podeCriar = !!pedido.base_centavos;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setAberta(true)}>
        Responder
      </Button>
      {aberta && (
        <Janela
          titulo="Responder o pedido de comissão"
          descricao={
            !podeCriar
              ? "Este atendimento já não pode ganhar comissão por aqui. Responda para encerrar o pedido."
              : pedido.sugestao_centavos
                ? "O valor sugerido usa o percentual cadastrado hoje. Mude se precisar. A comissão nasce pendente."
                : "Não há percentual cadastrado: ponha o valor. A comissão nasce pendente."
          }
          erro={envio.erro}
          ocupado={envio.ocupado}
          onFechar={() => {
            setAberta(false);
            envio.setErro(null);
          }}
          acoes={
            <>
              <Button
                variant="outline"
                disabled={envio.ocupado || !resposta.trim()}
                onClick={() => {
                  void envio.rodar(async () => {
                    await responderPedidoDeComissao(pedido.id, resposta);
                    return "Resposta enviada. O atendimento segue sem comissão.";
                  });
                }}
              >
                Manter sem comissão
              </Button>
              {podeCriar && (
                <Button
                  disabled={envio.ocupado || !valido || !resposta.trim()}
                  onClick={() => {
                    void envio.rodar(async () => {
                      await responderPedidoDeComissao(pedido.id, resposta, centavos!);
                      return `Comissão de ${formatCents(centavos!)} criada, a pagar.`;
                    });
                  }}
                >
                  Criar comissão
                </Button>
              )}
            </>
          }
        >
          {podeCriar && (
            <div>
              <Label htmlFor="valor-da-comissao-pedida">Valor da comissão (R$)</Label>
              <CampoDeReais
                id="valor-da-comissao-pedida"
                value={valor}
                onValueChange={setValor}
                maxCentavos={MAXIMO_CENTAVOS}
                placeholder="Ex: 45,00"
              />
            </div>
          )}
          <div>
            <Label htmlFor="resposta-do-pedido">Explique a decisão</Label>
            <Textarea
              id="resposta-do-pedido"
              maxLength={LIMITE_DO_TEXTO}
              value={resposta}
              onChange={(e) => setResposta(e.target.value)}
            />
          </div>
        </Janela>
      )}
    </>
  );
}
