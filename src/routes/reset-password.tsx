import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { AcessosDoSuporte } from "@/components/conta/acessos-do-suporte";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { PasswordInput } from "@/components/auth/password-input";
import { CartaoPasskeys } from "@/components/conta/cartao-passkeys";
import { FaixaDeResgate } from "@/components/conta/faixa-de-resgate";
import { LinkParaCriarSenha } from "@/components/conta/link-para-criar-senha";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { conteudoDoToken, entrouPorLinkOuCodigo, loginRecente } from "@/lib/conta/login-recente";
import { avisoDaLiberacao, liberarCredencial } from "@/lib/conta/liberar-credencial";
import { SENHA_CURTA, SENHA_NOVA_MINIMA } from "@/lib/conta/senha-nova";
import { guardarSessaoDoLink, sessaoAbertaPeloLink } from "@/lib/conta/sessao-do-link";
import { MENSAGEM_SENHA_VAZADA, senhaVazada } from "@/lib/conta/senha-vazada";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  // nova: o segundo fator saiu durante a recuperação da conta, e a senha antiga não serve mais
  validateSearch: (busca: Record<string, unknown>): { nova?: true } => ({
    nova: busca.nova ? true : undefined,
  }),
  head: () => privatePageMeta("Redefinir senha — Brizu"),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const navigate = useNavigate();
  const { nova } = Route.useSearch();
  const [ready, setReady] = useState(false);
  const [atual, setAtual] = useState("");
  // quem entrou com senha ou pelo Google prova que sabe a senha atual; quem confere é o Auth
  const [pedeAtual, setPedeAtual] = useState(false);
  const [semAtual, setSemAtual] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [pedeFator, setPedeFator] = useState(false);
  const [pw1, setPw1] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  // o Auth responde a trava do suporte com um erro genérico: depois de falhar, a tela confere se é ela
  const [falhou, setFalhou] = useState(false);
  const [done, setDone] = useState(false);
  // aberta com a sessão antiga (aparelho esquecido, sessão roubada): entrar de novo antes de trocar.
  const [entrarDeNovo, setEntrarDeNovo] = useState(false);
  // a sessão que o link do e-mail abriu (o link é a prova). Só ela dispensa o login recente: se outra
  // conta entrar em outra aba, a dispensa não vale para ela.
  const sessaoDoLink = useRef<unknown>(sessaoAbertaPeloLink());
  const [outrosAparelhos, setOutrosAparelhos] = useState<"sairam" | "falhou">("sairam");
  // link vencido, já usado ou aberto sem o e-mail: sem isto a tela girava para sempre
  const [semLink, setSemLink] = useState(false);

  function podeTrocar(accessToken: string) {
    const claims = conteudoDoToken(accessToken);
    return (
      loginRecente(claims) || (!!claims.session_id && claims.session_id === sessaoDoLink.current)
    );
  }

  useEffect(() => {
    let vivo = true;
    // o aviso de link não confirmado aparece aos 5 s, mas a tela continua ouvindo: numa rede
    // lenta um link válido ainda abre o formulário
    const prazo = setTimeout(() => setSemLink(true), 5000);
    let parar: (() => void) | undefined;
    try {
      // Supabase parses the recovery token from the URL hash automatically; the event may
      // arrive async, so listen before reading the session (and even if reading it fails).
      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === "PASSWORD_RECOVERY") {
          sessaoDoLink.current = conteudoDoToken(session?.access_token ?? "").session_id;
          setEntrarDeNovo(false);
          setPedeAtual(false);
        }
        if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") setReady(true);
      });
      parar = () => sub.subscription.unsubscribe();
      supabase.auth
        .getSession()
        .then(({ data }) => {
          if (!vivo || !data.session) return;
          setEntrarDeNovo(!podeTrocar(data.session.access_token));
          // conta que só tem WhatsApp usa um endereço interno, que não recebe e-mail
          setUserId(data.session.user?.id ?? null);
          const endereco = data.session.user?.email;
          setEmail(endereco && !endereco.endsWith("@dz23.local") ? endereco : null);
          setPedeAtual(!nova && !entrouPorLinkOuCodigo(conteudoDoToken(data.session.access_token)));
          setReady(true);
        })
        // sem conseguir ler a sessão, vale o que o evento disser; senão, o aviso do prazo
        .catch(() => {});
    } catch {
      // cliente sem configuração lança ao ser usado: não há o que esperar, e a tela não pode cair
      clearTimeout(prazo);
      setSemLink(true);
    }
    return () => {
      vivo = false;
      // a dispensa do link vale nesta tela: quem volta a ela depois entra de novo
      guardarSessaoDoLink(undefined);
      clearTimeout(prazo);
      parar?.();
    };
  }, [nova]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pw1.length < SENHA_NOVA_MINIMA) return toast.error(SENHA_CURTA);
    if (pw1 !== pw2) return toast.error("As senhas não coincidem.");
    await trocar();
  }

  async function trocar() {
    setBusy(true);
    try {
      // a tela pode ter ficado aberta: o login recente é conferido de novo na hora de trocar
      const { data } = await supabase.auth.getSession();
      if (!podeTrocar(data.session?.access_token ?? "")) {
        setEntrarDeNovo(true);
        return;
      }
      if (await senhaVazada(pw1)) {
        toast.error(MENSAGEM_SENHA_VAZADA);
        return;
      }
      const liberacao = await liberarCredencial("senha");
      if (liberacao.situacao === "confirmar") {
        setPedeFator(true);
        return;
      }
      if (liberacao.situacao !== "pode") {
        toast.error(avisoDaLiberacao(liberacao.situacao));
        return;
      }
      const { error } = await supabase.auth.updateUser({
        password: pw1,
        ...(pedeAtual && { current_password: atual }),
        ...(liberacao.segredo && { data: { brizu_liberacao: liberacao.segredo } }),
      });
      if (error?.code === "reauthentication_needed") {
        setEntrarDeNovo(true);
        return;
      }
      if (error?.code === "insufficient_aal") {
        setPedeFator(true);
        return;
      }
      if (error?.code === "current_password_required") setPedeAtual(true);
      if (error) {
        setFalhou(true);
        toast.error(
          mensagemDeErroParaTela(error, "Não foi possível trocar a senha. Tente de novo."),
        );
        return;
      }
      setDone(true);
      toast.success("Senha atualizada!");
      // o Auth já encerra as outras sessões ao trocar a senha; aqui é a garantia, e o aviso se falhar.
      // Sem esperar: numa rede ruim, a tela não pode esconder que a senha já mudou
      void sairDosOutrosAparelhos();
    } catch (erro) {
      toast.error(mensagemDeErroParaTela(erro, "Não foi possível trocar a senha. Tente de novo."));
    } finally {
      setBusy(false);
    }
  }

  async function sairDosOutrosAparelhos() {
    const saida = await supabase.auth
      .signOut({ scope: "others" })
      .catch(() => ({ error: true as const }));
    setOutrosAparelhos(saida.error ? "falhou" : "sairam");
  }

  async function sairEEntrar() {
    setBusy(true);
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
      await navigate({
        to: "/login",
        search: { redirect: "/reset-password", cadastro: undefined, motivo: undefined },
      });
    } catch (erro) {
      toast.error(mensagemDeErroParaTela(erro, "Não foi possível sair agora. Tente de novo."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-muted/30 flex items-center justify-center px-4 py-12">
      <ConfirmarSegundoFator
        aberto={pedeFator}
        onDesistir={() => setPedeFator(false)}
        onPronto={() => {
          setPedeFator(false);
          void trocar();
        }}
      />
      <div className="w-full max-w-md space-y-4">
        {userId && <FaixaDeResgate userId={userId} />}
        <Card className="p-8">
          <h1 className="text-2xl font-bold tracking-tight">Redefinir senha</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {nova
              ? "Para terminar, crie uma senha nova. Quem tiver a antiga não entra mais."
              : "Escolha uma senha forte para proteger sua conta."}
          </p>

          {done ? (
            <div className="mt-8 flex flex-col items-center gap-3 text-center">
              <CheckCircle2 className="h-12 w-12 text-status-sucesso-fg" />
              <p className="font-medium">Senha alterada com sucesso!</p>
              <p role="status" className="text-sm text-muted-foreground">
                {outrosAparelhos === "sairam"
                  ? "Sua conta saiu dos outros aparelhos. Confira abaixo as chaves de acesso que ainda entram sem senha e remova as que você não reconhece."
                  : "Não conseguimos sair dos outros aparelhos agora. Tente de novo e confira abaixo as chaves de acesso que ainda entram sem senha."}
              </p>
              {outrosAparelhos === "falhou" && (
                <Button
                  variant="outline"
                  className="min-h-11 w-full"
                  onClick={() => void sairDosOutrosAparelhos()}
                >
                  Tentar de novo
                </Button>
              )}
              <Button className="min-h-11 w-full" onClick={() => navigate({ to: "/login" })}>
                Continuar
              </Button>
            </div>
          ) : ready && entrarDeNovo ? (
            <div role="alert" className="mt-8 flex flex-col items-center gap-4 text-center">
              <p className="text-sm">
                {semAtual
                  ? "Para trocar a senha sem a atual, entre de novo na sua conta com o código do WhatsApp."
                  : "Para trocar a senha, entre de novo na sua conta. Se não lembra a senha atual, ou nunca criou uma, na próxima tela use “Esqueci minha senha”."}
              </p>
              <Button className="min-h-11" disabled={busy} onClick={() => void sairEEntrar()}>
                Entrar de novo
              </Button>
            </div>
          ) : ready && pedeAtual && semAtual && email ? (
            <LinkParaCriarSenha email={email} aoVoltar={() => setSemAtual(false)} />
          ) : !ready && semLink ? (
            <div role="alert" className="mt-8 flex flex-col items-center gap-4 text-center">
              <p className="text-sm">
                Não conseguimos confirmar este link. Ele pode ter vencido ou já ter sido usado.
              </p>
              <Button asChild className="min-h-11">
                <Link to="/login">Pedir um novo link</Link>
              </Button>
            </div>
          ) : !ready ? (
            <div className="mt-8 flex items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <form onSubmit={onSubmit} className="mt-6 grid gap-4">
              {falhou ? <AcessosDoSuporte soAberto /> : null}
              {pedeAtual && (
                <div className="grid gap-2">
                  <Label htmlFor="senha-atual">Senha atual</Label>
                  <PasswordInput
                    id="senha-atual"
                    autoComplete="current-password"
                    required
                    value={atual}
                    onChange={(e) => setAtual(e.target.value)}
                    className="h-11"
                  />
                  <Button
                    type="button"
                    variant="link"
                    className="min-h-11 justify-self-start px-0"
                    onClick={() => {
                      setSemAtual(true);
                      if (!email) setEntrarDeNovo(true);
                    }}
                  >
                    Não tenho ou não lembro a senha atual
                  </Button>
                </div>
              )}
              <div className="grid gap-2">
                <Label htmlFor="pw1">Nova senha</Label>
                <PasswordInput
                  id="pw1"
                  autoComplete="new-password"
                  showStrength
                  value={pw1}
                  onChange={(e) => setPw1(e.target.value)}
                  className="h-11"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="pw2">Confirmar nova senha</Label>
                <PasswordInput
                  id="pw2"
                  autoComplete="new-password"
                  value={pw2}
                  onChange={(e) => setPw2(e.target.value)}
                  className="h-11"
                />
              </div>
              <Button type="submit" disabled={busy} className="h-11">
                {busy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Atualizar senha
              </Button>
            </form>
          )}
        </Card>
        {done && <CartaoPasskeys />}
      </div>
    </div>
  );
}
