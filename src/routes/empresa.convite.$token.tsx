import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ROLE_LABEL } from "@/hooks/use-contexts";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { privatePageMeta } from "@/lib/conteudo/seo";
import {
  abrirConviteDeEquipe,
  aceitarConviteDeEquipe,
} from "@/lib/loja/convite-de-equipe.functions";
import {
  CONTINUAR_CONVITE,
  esquecerConvite,
  guardarConvite,
  tokenDoConvite,
} from "@/lib/loja/convite-guardado";
import { normalizarPessoa } from "@/lib/loja/membros-de-acesso";

export const Route = createFileRoute("/empresa/convite/$token")({
  head: () => privatePageMeta("Convite de equipe · Brizu"),
  component: ConviteDeEquipe,
});

const MENSAGENS: Record<string, string> = {
  abrir_de_novo:
    "Para continuar, abra de novo o link do convite que você recebeu por e-mail. Ele continua valendo, neste ou em outro aparelho.",
  convite_invalido:
    "Este convite não vale mais. Ele pode já ter sido aceito, cancelado ou trocado por outro mais novo.",
  convite_vencido: "Este convite venceu. Peça à empresa que envie outro.",
  ficha_indisponivel: "Este convite não pode ser aceito agora. Peça à empresa que envie outro.",
  indisponivel_agora:
    "Este convite não pode ser aceito agora. Fale com o estabelecimento que convidou você.",
  email_nao_confirmado:
    "Esta conta não tem e-mail confirmado. Abra a mensagem que enviamos e volte a este convite. Ele continua valendo.",
  outra_conta: "O convite foi enviado para outro e-mail. Use a conta desse endereço para aceitar.",
};

type Convite = { empresa: string; papel: string; emailMascarado: string };
type Estado =
  | { fase: "lendo" }
  | { fase: "sem-convite"; erro: string }
  | { fase: "aberto"; convite: Convite; conta: string | null; comSessao: boolean };

function ConviteDeEquipe() {
  const { token: daUrl } = Route.useParams();
  const navigate = useNavigate();
  const abrir = useServerFn(abrirConviteDeEquipe);
  const aceitar = useServerFn(aceitarConviteDeEquipe);
  const [estado, setEstado] = useState<Estado>({ fase: "lendo" });
  const [token, setToken] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let cancelado = false;
    const lido = tokenDoConvite("equipe", daUrl);
    setToken(lido);
    // e-mail confirmado em outro navegador: aqui não há convite guardado, e o link original resolve
    if (!lido) {
      setEstado({ fase: "sem-convite", erro: MENSAGENS.abrir_de_novo! });
      return;
    }
    // sessão ilegível vale como sem sessão: a pessoa entra pelo login
    const lerSessao = () =>
      supabase.auth.getSession().then(
        (r) => r.data.session,
        () => null,
      );
    Promise.all([abrir({ data: { token: lido } }), lerSessao()])
      .then(([r, sessao]) => {
        if (cancelado) return;
        if (r.ok) {
          setEstado({
            fase: "aberto",
            convite: r,
            // a conta do WhatsApp tem um endereço interno, que não é e-mail de ninguém
            conta: normalizarPessoa({
              nome: null,
              email: sessao?.user.email ?? null,
              telefone: null,
            }).email,
            comSessao: Boolean(sessao),
          });
          return;
        }
        esquecerConvite("equipe");
        setEstado({
          fase: "sem-convite",
          erro: MENSAGENS[r.erro] ?? MENSAGENS.convite_invalido!,
        });
      })
      .catch((e: unknown) => {
        if (cancelado) return;
        setEstado({
          fase: "sem-convite",
          erro: mensagemDeErroParaTela(e, "Não foi possível abrir o convite. Tente de novo."),
        });
      });
    return () => {
      cancelado = true;
    };
  }, [abrir, daUrl]);

  /** O token fica no navegador: a URL do login segue para o Auth e para o e-mail. */
  function irParaLogin(cadastro: boolean) {
    if (token) guardarConvite("equipe", token);
    navigate({
      to: "/login",
      search: {
        redirect: `/empresa/convite/${CONTINUAR_CONVITE}`,
        cadastro: cadastro || undefined,
        motivo: undefined,
      },
    });
  }

  async function executar(acao: () => Promise<void>, falha: string) {
    setEnviando(true);
    setErro(null);
    try {
      await acao();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, falha));
    } finally {
      setEnviando(false);
    }
  }

  const usarOutraConta = () =>
    executar(async () => {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
      irParaLogin(false);
    }, "Não foi possível sair desta conta. Tente de novo.");

  const confirmar = (empresa: string) =>
    executar(async () => {
      const r = await aceitar({ data: { token: token! } });
      if (!r.ok) {
        setErro(MENSAGENS[r.erro] ?? MENSAGENS.convite_invalido!);
        return;
      }
      esquecerConvite("equipe");
      toast.success(`Você agora faz parte da equipe de ${empresa}.`);
      navigate({ to: "/escolher-contexto" });
    }, "Não foi possível aceitar o convite. Tente de novo.");

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
      <Card className="w-full max-w-md space-y-4 p-6">
        {estado.fase === "lendo" ? (
          <p role="status" className="text-center text-muted-foreground">
            Abrindo o convite…
          </p>
        ) : estado.fase === "sem-convite" ? (
          <>
            <h1 className="text-xl font-bold">Convite indisponível</h1>
            <p className="text-sm text-muted-foreground">{estado.erro}</p>
          </>
        ) : (
          <>
            <h1 className="break-words text-xl font-bold">
              Convite para a equipe de {estado.convite.empresa}
            </h1>
            <p className="text-sm text-muted-foreground">
              Função: {ROLE_LABEL[estado.convite.papel] ?? estado.convite.papel}. O convite foi
              enviado para {estado.convite.emailMascarado}.
            </p>
            {estado.comSessao ? (
              <>
                <p className="text-sm">
                  Você está na conta{" "}
                  <strong className="break-all">{estado.conta ?? "sem e-mail"}</strong>. Ao aceitar,
                  quem administra a empresa passa a ver seu nome e seu contato.
                </p>
                {erro && (
                  <p role="alert" className="text-sm text-destructive">
                    {erro}
                  </p>
                )}
                <Button
                  className="w-full"
                  disabled={enviando}
                  onClick={() => void confirmar(estado.convite.empresa)}
                >
                  {enviando ? "Um instante…" : "Aceitar convite"}
                </Button>
                <Button
                  variant="ghost"
                  className="w-full"
                  disabled={enviando}
                  onClick={() => void usarOutraConta()}
                >
                  Usar outra conta
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  Para aceitar, entre com a conta desse e-mail ou crie uma com ele. Se criar agora,
                  o link de confirmação traz você de volta para este convite.
                </p>
                <Button className="w-full" onClick={() => irParaLogin(false)}>
                  Já tenho conta
                </Button>
                <Button variant="outline" className="w-full" onClick={() => irParaLogin(true)}>
                  Criar conta
                </Button>
              </>
            )}
          </>
        )}
      </Card>
    </main>
  );
}
