import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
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

const LIMITE_DO_TEXTO = 300;
/** o mesmo teto da rotina do banco */
const MAXIMO_CENTAVOS = 10_000_000;

const textoDoErro = (e: unknown) =>
  e instanceof ErroComMensagemPronta
    ? e.message
    : mensagemDeErroParaTela(e, "Não foi possível registrar. Tente de novo.");

const emAberto = (c: Comissao) => c.questionamentos.find((q) => q.situacao === "aberto") ?? null;

function resultado(q: Questionamento): string | null {
  if (q.situacao === "retirado") return "Questionamento retirado.";
  if (q.situacao === "encerrado") return "O atendimento foi desfeito antes da resposta.";
  if (!q.respondido_em) return null;
  const decisao =
    q.situacao === "corrigida"
      ? `Corrigida de ${formatCents(q.antes_centavos ?? 0)} para ${formatCents(q.depois_centavos ?? 0)}`
      : "Valor mantido";
  return `${decisao} em ${q.respondido_em}, por ${q.respondido_por}: ${q.resposta}`;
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
              {q.texto ? `. ${q.texto}` : ""}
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

/** Roda a ação uma vez por clique e guarda o erro para o diálogo. */
function useAcao(aoTerminar: () => void) {
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  async function rodar(acao: () => Promise<string>) {
    setOcupado(true);
    setErro(null);
    try {
      toast.success(await acao());
      aoTerminar();
    } catch (e) {
      setErro(textoDoErro(e));
    } finally {
      setOcupado(false);
    }
  }
  return { ocupado, erro, setErro, rodar };
}

function Janela({
  titulo,
  descricao,
  erro,
  ocupado,
  onFechar,
  acoes,
  children,
}: {
  titulo: string;
  descricao: string;
  erro: string | null;
  ocupado: boolean;
  onFechar: () => void;
  acoes: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !ocupado && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descricao}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">{children}</div>
        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        <DialogFooter>
          {ocupado && <Loader2 className="h-4 w-4 animate-spin self-center" />}
          {acoes}
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
              Não escreva dados de clientes.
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
  const soResponde = paga && !!comissao.diferenca_de;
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
            soResponde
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
              O profissional lê este texto. Não escreva dados de clientes.
            </p>
          </div>
        </Janela>
      )}
    </>
  );
}
