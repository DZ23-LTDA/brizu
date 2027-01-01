import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { consumePackageSession, listSessionOptions } from "@/lib/financeiro/packages.functions";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const NINGUEM = "ninguem";

export type PacoteDaBaixa = {
  id: string;
  nome: string;
  cliente: string;
  /** vazio = o pacote vale para todos os serviços */
  servicos: string[];
  semValor: boolean;
};
type Opcoes = Awaited<ReturnType<typeof listSessionOptions>>;

/** Usa uma sessão sem agendamento e pergunta quem atendeu. Quem usa troca a `key` a cada pacote. */
export function UsarSessao({
  loja,
  pacote,
  onFechar,
  onUsada,
}: {
  loja: string;
  pacote: PacoteDaBaixa;
  onFechar: () => void;
  onUsada: () => void;
}) {
  const listar = useServerFn(listSessionOptions);
  const usar = useServerFn(consumePackageSession);
  const [opcoes, setOpcoes] = useState<Opcoes | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [quem, setQuem] = useState("");
  const [escolhido, setEscolhido] = useState("");
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let saiu = false;
    listar({ data: { shopId: loja } }).then(
      (lidas) => {
        if (!saiu) setOpcoes(lidas);
      },
      (e) => {
        logger.error("[pacotes] opções da baixa de sessão não carregaram", resumoDoErro(e));
        if (!saiu) setFalhou(true);
      },
    );
    return () => {
      saiu = true;
    };
  }, [listar, loja, tentativa]);

  const cobertos = (opcoes?.servicos ?? []).filter(
    (s) => pacote.servicos.length === 0 || pacote.servicos.includes(s.id),
  );
  // um serviço só: não há o que perguntar
  const servico = cobertos.length === 1 ? cobertos[0]!.id : escolhido;
  const comProfissional = quem !== "" && quem !== NINGUEM;
  const pronto = quem === NINGUEM || (comProfissional && servico !== "");

  async function confirmar() {
    if (!pronto || salvando) return;
    // a mesma chave até o servidor confirmar: tentar de novo depois de uma resposta perdida não gasta outra
    const nomeDaChave = `brizu:usar-sessao:${pacote.id}`;
    setSalvando(true);
    try {
      const r = await usar({
        data: {
          clientPackageId: pacote.id,
          pedidoId: chaveDoEnvioGuardada(nomeDaChave, "baixa"),
          atendimento: comProfissional ? { professionalId: quem, serviceId: servico } : null,
        },
      });
      esquecerChaveDoEnvio(nomeDaChave);
      toast.success(
        r.jaUsada
          ? "A tentativa anterior já tinha entrado, e nada mudou agora. Para outro atendimento, use de novo."
          : `Sessão usada. Restam ${r.sessionsLeft}.`,
      );
      onUsada();
      onFechar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      setSalvando(false);
    }
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !salvando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Usar uma sessão</DialogTitle>
          <DialogDescription>
            {pacote.nome}, de {pacote.cliente}. Use para um atendimento que não foi agendado com o
            pacote.
          </DialogDescription>
        </DialogHeader>
        {falhou ? (
          <AvisoDeErro
            mensagem="Não foi possível carregar a equipe e os serviços."
            onTentar={() => {
              setFalhou(false);
              setTentativa((n) => n + 1);
            }}
          />
        ) : !opcoes ? (
          <div className="flex justify-center py-6" role="status" aria-label="Carregando">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <Label htmlFor="sessao-quem">Quem atendeu?</Label>
              <Select value={quem} onValueChange={setQuem}>
                <SelectTrigger id="sessao-quem">
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  {opcoes.profissionais.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={NINGUEM}>Ninguém da equipe (não gerar comissão)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {comProfissional && cobertos.length !== 1 && (
              <div>
                <Label htmlFor="sessao-servico">Qual serviço?</Label>
                <Select value={escolhido} onValueChange={setEscolhido}>
                  <SelectTrigger id="sessao-servico">
                    <SelectValue placeholder="Selecione" />
                  </SelectTrigger>
                  <SelectContent>
                    {cobertos.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {cobertos.length === 0 && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    Nenhum serviço deste pacote está ativo. Ative um em Serviços ou use sem
                    comissão.
                  </p>
                )}
              </div>
            )}
            {pacote.semValor && (
              <p className="text-sm text-muted-foreground">
                Sem valor registrado: não gera comissão.
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>
            Voltar
          </Button>
          <Button onClick={() => void confirmar()} disabled={!pronto || salvando}>
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Usar sessão
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
