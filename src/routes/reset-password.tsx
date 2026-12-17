import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { PasswordInput } from "@/components/auth/password-input";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  head: () => privatePageMeta("Redefinir senha — Brizu"),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);
  const [pw1, setPw1] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // link vencido, já usado ou aberto sem o e-mail: sem isto a tela girava para sempre
  const [semLink, setSemLink] = useState(false);

  useEffect(() => {
    let vivo = true;
    // o aviso de link não confirmado aparece aos 5 s, mas a tela continua ouvindo: numa rede
    // lenta um link válido ainda abre o formulário
    const prazo = setTimeout(() => setSemLink(true), 5000);
    let parar: (() => void) | undefined;
    try {
      // Supabase parses the recovery token from the URL hash automatically; the event may
      // arrive async, so listen before reading the session (and even if reading it fails).
      const { data: sub } = supabase.auth.onAuthStateChange((event) => {
        if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") setReady(true);
      });
      parar = () => sub.subscription.unsubscribe();
      supabase.auth
        .getSession()
        .then(({ data }) => {
          if (vivo && data.session) setReady(true);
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
      clearTimeout(prazo);
      parar?.();
    };
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pw1.length < 8) return toast.error("Use pelo menos 8 caracteres.");
    if (pw1 !== pw2) return toast.error("As senhas não coincidem.");
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw1 });
    setBusy(false);
    if (error)
      return toast.error(
        mensagemDeErroParaTela(error, "Não foi possível trocar a senha. Tente de novo."),
      );
    setDone(true);
    toast.success("Senha atualizada!");
    setTimeout(() => navigate({ to: "/login" }), 1500);
  }

  return (
    <div className="min-h-screen bg-muted/30 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <Card className="p-8">
          <h1 className="text-2xl font-bold tracking-tight">Redefinir senha</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Escolha uma senha forte para proteger sua conta.
          </p>

          {done ? (
            <div className="mt-8 flex flex-col items-center gap-3 text-center">
              <CheckCircle2 className="h-12 w-12 text-status-sucesso-fg" />
              <p className="font-medium">Senha alterada com sucesso!</p>
              <p className="text-sm text-muted-foreground">Redirecionando para o login…</p>
            </div>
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
      </div>
    </div>
  );
}
