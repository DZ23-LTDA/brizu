/**
 * Excluir minha conta — dentro do app (Apple 5.1.1(v), Google Play, LGPD).
 * Regras no servidor: src/lib/plataforma/exclusao-de-conta.functions.ts.
 */
import { MARCA } from "@/lib/infra/marca";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  excluirMinhaConta,
  type ResultadoExclusao,
} from "@/lib/plataforma/exclusao-de-conta.functions";
import { AcessosDoSuporte } from "@/components/conta/acessos-do-suporte";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { ApagarDesteAparelho } from "@/components/conta/apagar-deste-aparelho";
import { COMO_CONFIRMAR, SEM_APARELHO } from "@/lib/conta/pedido-do-numero";
import { segredoSePuder } from "@/lib/conta/reconhecer-aparelho";

export const Route = createFileRoute("/_authenticated/conta/excluir")({
  head: () => ({
    meta: [{ title: "Excluir minha conta — Brizu" }, { name: "robots", content: "noindex" }],
  }),
  component: ExcluirContaPage,
});

const PALAVRA = "EXCLUIR";

function ExcluirContaPage() {
  const navigate = useNavigate();
  const excluir = useServerFn(excluirMinhaConta);
  const [confirmacao, setConfirmacao] = useState("");
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [pendente, setPendente] = useState<{ prazo: number; porque: "vinculo" | "falha" } | null>(
    null,
  );
  const [reautenticar, setReautenticar] = useState(false);
  const [aConfirmar, setAConfirmar] = useState(false);
  const [comSuporte, setComSuporte] = useState(false);

  const pode = confirmacao.trim() === PALAVRA && !enviando;

  async function enviar() {
    if (!pode) return;
    setEnviando(true);
    try {
      const r: ResultadoExclusao = await excluir({
        data: {
          confirmacao: PALAVRA,
          motivo: motivo.trim() || undefined,
          aparelho: segredoSePuder(),
        },
      });
      if (r.resultado === "excluida") {
        await supabase.auth.signOut({ scope: "local" });
        toast.success("Sua conta foi excluída.");
        void navigate({ to: "/" });
        return;
      }
      if (r.resultado === "reautenticar") {
        setReautenticar(true);
        return;
      }
      if (r.resultado === "a_confirmar") {
        setAConfirmar(true);
        return;
      }
      if (r.resultado === "aparelho_desconhecido") {
        toast.error(SEM_APARELHO);
        return;
      }
      if (r.resultado === "suporte_aberto") {
        setComSuporte(true);
        return;
      }
      setPendente({ prazo: r.prazoDias, porque: r.porque });
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não conseguimos excluir agora. Tente de novo."));
    } finally {
      setEnviando(false);
    }
  }

  async function entrarDeNovo() {
    await supabase.auth.signOut({ scope: "local" });
    void navigate({ to: "/login", search: { redirect: "/conta/excluir" } });
  }

  if (reautenticar) {
    return (
      <div className="mx-auto max-w-md p-4">
        <Card className="space-y-3 p-6" role="status">
          <h1 className="text-xl font-bold">Confirme que é você</h1>
          <p className="text-sm text-muted-foreground">
            Por segurança, a exclusão da conta pede um login recente. Entre de novo e repita o
            pedido.
          </p>
          <Button className="w-full" onClick={entrarDeNovo}>
            Entrar de novo
          </Button>
        </Card>
      </div>
    );
  }

  if (aConfirmar) {
    return (
      <div className="mx-auto max-w-md p-4">
        <Card className="space-y-3 p-6">
          <div role="status" className="space-y-3">
            <h1 className="text-xl font-bold">A conta não foi excluída</h1>
            <p className="text-sm text-muted-foreground">
              Para excluir a conta inteira, este aparelho precisa ser confirmado. {COMO_CONFIRMAR}
            </p>
            <p className="text-sm text-muted-foreground">
              Se preferir, apague só o que você fez neste aparelho. O que o estabelecimento guarda
              sobre os seus atendimentos você pede a ele, no Perfil.
            </p>
          </div>
          <ApagarDesteAparelho />
        </Card>
      </div>
    );
  }

  if (pendente !== null) {
    return (
      <div className="mx-auto max-w-md p-4">
        <Card className="space-y-3 p-6" role="status">
          <h1 className="text-xl font-bold">Pedido de exclusão recebido</h1>
          <p className="text-sm text-muted-foreground">
            {pendente.porque === "vinculo"
              ? "Registramos o pedido. Como sua conta está ligada a um estabelecimento, a uma equipe ou a uma assinatura, a exclusão é concluída pela nossa equipe"
              : "Registramos o pedido, mas não conseguimos concluir a exclusão agora. Nossa equipe a conclui"}{" "}
            em até {pendente.prazo} dias, com contato pelo e-mail da conta. Até lá a conta segue
            ativa.
          </p>
          <p className="text-sm text-muted-foreground">
            Mudou de ideia? Escreva para{" "}
            <a className="underline" href={`mailto:${MARCA.emailContato}`}>
              {MARCA.emailContato}
            </a>{" "}
            antes da conclusão: o pedido é cancelado.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md p-4">
      <Card className="space-y-5 p-6">
        <div className="space-y-2">
          <h1 className="text-xl font-bold">Excluir minha conta</h1>
          <p className="text-sm text-muted-foreground">
            A exclusão apaga sua conta, seu perfil, suas preferências e suas notificações. Os
            estabelecimentos onde você foi atendido podem manter o registro do atendimento (data,
            serviço e valor), sem o vínculo com a sua conta, como exigem as regras fiscais.
          </p>
          <p className="text-sm text-muted-foreground">
            Vamos pedir a cada estabelecimento onde você tem cadastro que apague os seus dados. Cada
            um tem 15 dias para atender; alguns guardam o que a lei obriga, sem identificar você.
          </p>
          <p className="text-sm text-muted-foreground">
            Isso não pode ser desfeito. Se a conta é dona de um estabelecimento, faz parte de uma
            equipe ou tem assinatura, a exclusão é concluída pela nossa equipe em até 15 dias (a
            conta segue ativa até lá). Para desistir nesse prazo, escreva para {MARCA.emailContato}.
          </p>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="motivo">Motivo (opcional)</Label>
          <Textarea
            id="motivo"
            maxLength={500}
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="confirmacao">
            Para confirmar, digite <strong>{PALAVRA}</strong>
          </Label>
          <Input
            id="confirmacao"
            autoComplete="off"
            autoCapitalize="characters"
            value={confirmacao}
            onChange={(e) => setConfirmacao(e.target.value)}
          />
        </div>

        {comSuporte ? (
          <div className="space-y-3">
            <p role="alert" className="text-sm font-medium">
              A equipe do Brizu está na sua conta agora, e por isso a conta não foi excluída.
              Encerre o acesso e toque em Excluir minha conta de novo.
            </p>
            <AcessosDoSuporte soAberto />
          </div>
        ) : null}

        <Button variant="destructive" className="w-full" disabled={!pode} onClick={enviar}>
          {enviando ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Trash2 className="mr-2 h-4 w-4" />
          )}
          Excluir minha conta
        </Button>
      </Card>
    </div>
  );
}
