import { useState } from "react";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Janela, LIMITE_DO_TEXTO, MAXIMO_CENTAVOS } from "@/components/comissoes/janela";
import { useAcao } from "@/components/comissoes/use-acao";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatCents } from "@/lib/comum/format";
import {
  corrigirComissao,
  manterComissao,
  MOTIVOS_DO_QUESTIONAMENTO,
  questionarComissao,
  retirarQuestionamento,
  type Comissao,
  type MotivoDoQuestionamento,
  type Questionamento,
} from "@/lib/financeiro/comissoes";
import { centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { textoOuApagado } from "@/lib/lgpd/texto-apagado";

const emAberto = (c: Comissao) => c.questionamentos.find((q) => q.situacao === "aberto") ?? null;

function resultado(q: Questionamento): string | null {
  if (q.situacao === "retirado") return "Questionamento retirado.";
  if (q.situacao === "encerrado") return "O atendimento foi desfeito antes da resposta.";
  if (!q.respondido_em) return null;
  const decisao =
    q.situacao === "corrigida"
      ? `Corrigida de ${formatCents(q.antes_centavos ?? 0)} para ${formatCents(q.depois_centavos ?? 0)}`
      : "Valor mantido";
  return `${decisao} em ${q.respondido_em}, por ${q.respondido_por}: ${textoOuApagado(q.resposta ?? "")}`;
}

/** O que foi perguntado e respondido. O profissional e a dona veem o mesmo. */
export function HistoricoDaComissao({ comissao }: { comissao: Comissao }) {
  if (comissao.questionamentos.length === 0) return null;
  return (
    <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
      {comissao.questionamentos.map((q) => (
        <li key={q.id} className="break-words">
          {q.motivo && (
            <p className={q.situacao === "aberto" ? "text-status-aviso-fg" : undefined}>
              Questionada em {q.aberto_em}: {MOTIVOS_DO_QUESTIONAMENTO[q.motivo]}
              {q.texto ? `. ${textoOuApagado(q.texto)}` : ""}
            </p>
          )}
          {resultado(q) && <p>{resultado(q)}</p>}
          {q.situacao === "corrigida" && q.desfeito && (
            <p>O atendimento foi desfeito depois: esta correção não vale mais.</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Na lista do profissional: "Não concordo", ou "Retirar" enquanto não há resposta. */
export function QuestionarComissao({
  comissao,
  onMudou,
}: {
  comissao: Comissao;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [aberta, setAberta] = useState(false);
  const [motivo, setMotivo] = useState<MotivoDoQuestionamento>("valor");
  const [texto, setTexto] = useState("");
  const envio = useAcao(() => {
    setAberta(false);
    onMudou();
  });
  const aberto = emAberto(comissao);

  if (aberto) {
    return (
      <div>
        <Button
          size="sm"
          variant="ghost"
          disabled={envio.ocupado}
          onClick={() =>
            void envio.rodar(async () => {
              await retirarQuestionamento(aberto.id);
              return "Questionamento retirado.";
            })
          }
        >
          Retirar questionamento
        </Button>
        {envio.erro && (
          <p role="alert" className="text-xs text-destructive">
            {envio.erro}
          </p>
        )}
      </div>
    );
  }
  if (!comissao.pode_questionar) return null;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setAberta(true)}>
        Não concordo
      </Button>
      {aberta && (
        <Janela
          titulo="Questionar esta comissão"
          descricao={`Comissão de ${formatCents(comissao.centavos)}. A dona do estabelecimento responde por aqui. O pagamento não fica parado.`}
          erro={envio.erro}
          ocupado={envio.ocupado}
          onFechar={() => setAberta(false)}
          acoes={
            <Button
              disabled={envio.ocupado || (motivo === "outro" && !texto.trim())}
              onClick={() =>
                void envio.rodar(async () => {
                  await questionarComissao(comissao.id, motivo, texto);
                  return "Questionamento enviado.";
                })
              }
            >
              Enviar
            </Button>
          }
        >
          <div>
            <Label htmlFor="motivo-do-questionamento">O que está errado?</Label>
            <select
              id="motivo-do-questionamento"
              className="mt-1 h-11 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={motivo}
              onChange={(e) => setMotivo(e.target.value as MotivoDoQuestionamento)}
            >
              {Object.entries(MOTIVOS_DO_QUESTIONAMENTO).map(([valor, rotulo]) => (
                <option key={valor} value={valor}>
                  {rotulo}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="texto-do-questionamento">
              Explique {motivo === "outro" ? "" : "(se quiser)"}
            </Label>
            <Textarea
              id="texto-do-questionamento"
              aria-describedby="texto-do-questionamento-ajuda"
              maxLength={LIMITE_DO_TEXTO}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
            />
            <p id="texto-do-questionamento-ajuda" className="mt-1 text-xs text-muted-foreground">
              {doRamo("Não escreva dados de clientes.")}
            </p>
          </div>
        </Janela>
      )}
    </>
  );
}

/** Na lista da dona e da sócia: corrige qualquer comissão, e responde a que foi questionada. */
export function ResponderComissao({
  comissao,
  onMudou,
}: {
  comissao: Comissao;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [aberta, setAberta] = useState(false);
  const [valor, setValor] = useState("");
  const [resposta, setResposta] = useState("");
  const envio = useAcao(() => {
    setAberta(false);
    onMudou();
  });
  const aberto = emAberto(comissao);
  const paga = comissao.situacao === "paid";
  // a diferença já paga faz parte da conta da original: só se corrige por lá
  // e a do serviço devolvido já foi acertada: corrigir pagaria o mesmo valor de novo
  const soResponde = !!comissao.devolvida || (paga && !!comissao.diferenca_de);
  const centavos = centavosDoCampo(valor);
  const valido =
    centavos !== null && !Number.isNaN(centavos) && centavos > 0 && centavos <= MAXIMO_CENTAVOS;

  if (soResponde && !aberto) return null;
  return (
    <>
      <Button size="sm" variant={aberto ? "outline" : "ghost"} onClick={() => setAberta(true)}>
        {aberto ? "Responder" : "Corrigir"}
      </Button>
      {aberta && (
        <Janela
          titulo={aberto ? "Responder o questionamento" : "Corrigir a comissão"}
          descricao={
            comissao.devolvida
              ? "Este serviço foi devolvido, e a comissão já foi acertada. Responda aqui; o valor não muda."
              : soResponde
                ? `Esta diferença de ${formatCents(comissao.centavos)} já foi paga. Responda aqui; para mudar o valor, corrija a comissão original.`
                : paga
                  ? `Esta comissão foi paga por ${formatCents(comissao.centavos)}. Ponha o total certo, somando as diferenças que ela já teve. O que faltar vira uma comissão nova, a pagar. Se passou, acerte por fora.`
                  : `Hoje a comissão vale ${formatCents(comissao.centavos)}. O profissional vê o valor novo e a sua resposta.`
          }
          erro={envio.erro}
          ocupado={envio.ocupado}
          onFechar={() => setAberta(false)}
          acoes={
            <>
              {aberto && (
                <Button
                  variant="outline"
                  disabled={envio.ocupado || !resposta.trim()}
                  onClick={() =>
                    void envio.rodar(async () => {
                      await manterComissao(aberto.id, resposta);
                      return "Resposta enviada. O valor foi mantido.";
                    })
                  }
                >
                  Manter o valor
                </Button>
              )}
              {!soResponde && (
                <Button
                  disabled={envio.ocupado || !valido || !resposta.trim()}
                  onClick={() =>
                    void envio.rodar(async () => {
                      const diferenca = await corrigirComissao(comissao.id, centavos!, resposta);
                      return diferenca === null
                        ? "Comissão corrigida."
                        : `Diferença de ${formatCents(diferenca)} criada, a pagar.`;
                    })
                  }
                >
                  Corrigir
                </Button>
              )}
            </>
          }
        >
          <HistoricoDaComissao comissao={comissao} />
          {!soResponde && (
            <div>
              <Label htmlFor="valor-certo-da-comissao">Valor certo da comissão (R$)</Label>
              <CampoDeReais
                id="valor-certo-da-comissao"
                value={valor}
                onValueChange={setValor}
                maxCentavos={MAXIMO_CENTAVOS}
                placeholder="Ex: 45,00"
              />
            </div>
          )}
          <div>
            <Label htmlFor="resposta-da-comissao">Explique a decisão</Label>
            <Textarea
              id="resposta-da-comissao"
              aria-describedby="resposta-da-comissao-ajuda"
              maxLength={LIMITE_DO_TEXTO}
              value={resposta}
              onChange={(e) => setResposta(e.target.value)}
            />
            <p id="resposta-da-comissao-ajuda" className="mt-1 text-xs text-muted-foreground">
              {doRamo("O profissional lê este texto. Não escreva dados de clientes.")}
            </p>
          </div>
        </Janela>
      )}
    </>
  );
}
