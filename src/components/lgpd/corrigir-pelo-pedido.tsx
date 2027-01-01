import { useServerFn } from "@tanstack/react-start";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { ComoConferiu } from "@/components/lgpd/como-conferiu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ERRO_EMAIL_INVALIDO,
  ERRO_NOME_VAZIO,
  LIMITE_DO_EMAIL,
  LIMITE_DO_NOME,
  emailValido,
  lerAniversario,
  montarAniversario,
} from "@/lib/clientes/ficha-do-cliente";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";
import type { Conferencia } from "@/lib/lgpd/conferencia";
import { camposEmTexto, FICHA_COM_CONTA } from "@/lib/lgpd/correcao";
import {
  abrirCorrecaoLgpd,
  atenderCorrecaoLgpd,
  FALHA_PEDIDO,
  type PedidoDaLoja,
  type ValoresDaCorrecao,
} from "@/lib/lgpd/pedidos.functions";

type Form = {
  nome: string;
  telefone: string;
  email: string;
  dia: string;
  mes: string;
  ano: string;
};
type Lido = { form: Form; temConta: boolean };
type Campo = "nome" | "telefone" | "email" | "aniversario";

/** A gestão corrige só o que a pessoa marcou, e o pedido é respondido junto. */
export function CorrigirPeloPedido({
  pedido,
  anoAtual,
  onFechar,
  onRespondido,
}: {
  pedido: PedidoDaLoja;
  anoAtual: number;
  onFechar: () => void;
  onRespondido: (situacao: "atendido" | "ja_respondido") => void;
}) {
  const id = useId();
  const abrir = useServerFn(abrirCorrecaoLgpd);
  const atender = useServerFn(atenderCorrecaoLgpd);
  const [lido, setLido] = useState<Lido | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [conferencia, setConferencia] = useState<Conferencia | null>(null);
  const [erros, setErros] = useState<Partial<Record<Campo, string>>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const pedidoId = pedido.id;

  useEffect(() => {
    let vivo = true;
    setFalhou(false);
    abrir({ data: { pedidoId } })
      .then((r) => {
        if (!vivo) return;
        if (r.situacao === "ja_respondido") return onRespondido("ja_respondido");
        const f: Form = {
          nome: r.valores.nome ?? "",
          telefone: r.valores.telefone ?? "",
          email: r.valores.email ?? "",
          ...lerAniversario(r.valores.aniversario ?? null),
        };
        setLido({ form: f, temConta: r.tem_conta });
        setForm(f);
      })
      .catch(() => vivo && setFalhou(true));
    return () => {
      vivo = false;
    };
  }, [abrir, pedidoId, tentativa, onRespondido]);

  const pede = (c: Campo) => pedido.campos?.includes(c) === true;
  const travado = (c: Campo) => lido?.temConta === true && (c === "telefone" || c === "email");
  const precisaConferir = pedido.origem === "telefone" && pedido.conferencia === null;

  function mudar(campo: keyof Form, valor: string) {
    setForm((f) => f && { ...f, [campo]: valor });
    setErros({});
  }

  async function gravar(e: FormEvent) {
    e.preventDefault();
    if (!lido || !form || enviando || (precisaConferir && !conferencia)) return;
    const valores: ValoresDaCorrecao = {};
    const novos: typeof erros = {};
    const mudou = (c: keyof Form) => form[c].trim() !== lido.form[c].trim();
    if (pede("nome") && mudou("nome")) {
      valores.nome = form.nome.trim().replace(/\s+/g, " ");
      if (!valores.nome) novos.nome = ERRO_NOME_VAZIO;
    }
    if (pede("telefone") && !travado("telefone") && mudou("telefone")) {
      valores.telefone = form.telefone.trim();
      if (!telefoneNacional(form.telefone)) novos.telefone = MENSAGEM_TELEFONE_INVALIDO;
    }
    if (pede("email") && !travado("email") && mudou("email")) {
      valores.email = form.email.trim().toLowerCase();
      if (valores.email && !emailValido(valores.email)) novos.email = ERRO_EMAIL_INVALIDO;
    }
    if (pede("aniversario") && (mudou("dia") || mudou("mes") || mudou("ano"))) {
      const data = montarAniversario(form, anoAtual);
      if (data.ok) valores.aniversario = data.valor;
      else novos.aniversario = data.erro;
    }
    setErros(novos);
    setErro(null);
    if (Object.keys(novos).length > 0) return;
    setEnviando(true);
    try {
      onRespondido(
        await atender({
          data: {
            pedidoId,
            valores,
            ...(precisaConferir && conferencia && conferencia !== "pelo_telefone"
              ? { conferencia }
              : {}),
          },
        }),
      );
    } catch (ex) {
      setErro(mensagemDeErroParaTela(ex, FALHA_PEDIDO));
    } finally {
      setEnviando(false);
    }
  }

  const texto = (
    campo: "nome" | "telefone" | "email",
    rotulo: string,
    extra: React.ComponentProps<typeof Input>,
  ) =>
    pede(campo) && (
      <div className="space-y-2">
        <Label htmlFor={`${id}-${campo}`}>{rotulo}</Label>
        <Input
          id={`${id}-${campo}`}
          className="h-11"
          value={form?.[campo] ?? ""}
          disabled={enviando || travado(campo)}
          onChange={(e) => mudar(campo, e.target.value)}
          aria-invalid={erros[campo] ? true : undefined}
          aria-describedby={erros[campo] ? `${id}-${campo}-erro` : undefined}
          {...extra}
        />
        {erros[campo] && (
          <p id={`${id}-${campo}-erro`} role="alert" className="text-destructive">
            {erros[campo]}
          </p>
        )}
      </div>
    );

  return (
    <Dialog open onOpenChange={(v) => !v && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Corrigir os dados de {pedido.cliente ?? "cliente"}</DialogTitle>
          <DialogDescription>
            A pessoa marcou: {camposEmTexto(pedido.campos ?? [])}.
          </DialogDescription>
        </DialogHeader>
        {falhou ? (
          <div role="alert" className="space-y-2 text-sm">
            <p className="text-destructive">Não conseguimos abrir o pedido agora.</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setTentativa((n) => n + 1)}
            >
              Tentar de novo
            </Button>
          </div>
        ) : !form ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
          </p>
        ) : (
          <form onSubmit={(e) => void gravar(e)} noValidate className="space-y-4 text-sm">
            {texto("nome", "Nome", { maxLength: LIMITE_DO_NOME, autoComplete: "off" })}
            {texto("telefone", "Telefone", { type: "tel", maxLength: 20, autoComplete: "off" })}
            {texto("email", "E-mail", {
              type: "email",
              maxLength: LIMITE_DO_EMAIL,
              autoComplete: "off",
            })}
            {pede("aniversario") && (
              <fieldset
                disabled={enviando}
                aria-describedby={erros.aniversario ? `${id}-aniversario-erro` : undefined}
                className="min-w-0 space-y-2"
              >
                <legend className="font-medium">Aniversário</legend>
                <div className="grid grid-cols-3 gap-2">
                  {(["dia", "mes", "ano"] as const).map((parte) => (
                    <div key={parte} className="space-y-1">
                      <Label htmlFor={`${id}-${parte}`}>
                        {{ dia: "Dia", mes: "Mês", ano: "Ano" }[parte]}
                      </Label>
                      <Input
                        id={`${id}-${parte}`}
                        className="h-11"
                        inputMode="numeric"
                        maxLength={parte === "ano" ? 4 : 2}
                        value={form[parte]}
                        onChange={(e) => mudar(parte, e.target.value)}
                        aria-invalid={erros.aniversario ? true : undefined}
                      />
                    </div>
                  ))}
                </div>
                {erros.aniversario && (
                  <p id={`${id}-aniversario-erro`} role="alert" className="text-destructive">
                    {erros.aniversario}
                  </p>
                )}
              </fieldset>
            )}
            {lido?.temConta && (pede("telefone") || pede("email")) && <p>{FICHA_COM_CONTA}</p>}
            {pedido.campos?.includes("outro") && (
              <p>Pergunte à pessoa o que mais está errado e corrija na ficha dela antes.</p>
            )}
            {precisaConferir && (
              <ComoConferiu
                valor={conferencia}
                onMudar={setConferencia}
                exigePresenca
                disabled={enviando}
              />
            )}
            {erro && (
              <p role="alert" className="text-destructive">
                {erro}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={enviando}
                onClick={onFechar}
              >
                Voltar
              </Button>
              <Button
                type="submit"
                className="min-h-11"
                disabled={enviando || (precisaConferir && !conferencia)}
                aria-busy={enviando}
              >
                Marcar como corrigido
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
