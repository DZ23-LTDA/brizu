/** Cria uma chave de acesso: nome, código do e-mail e a confirmação do aparelho (ou do celular, pelo código QR). */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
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
import { usePasskey } from "@/hooks/use-passkey";
import { supabase } from "@/integrations/supabase/client";
import { pedirCodigoDaPasskey } from "@/lib/conta/passkeys.functions";
import {
  mascararEmail,
  mensagemDoErroDoNavegador,
  nomeSugeridoDoAparelho,
} from "@/lib/conta/passkeys-tela";

export function CadastrarChave({
  aberto,
  onAberto,
  email,
  onCadastrada,
}: {
  aberto: boolean;
  onAberto: (aberto: boolean) => void;
  email: string | null;
  onCadastrada: () => void;
}) {
  const pedirCodigo = useServerFn(pedirCodigoDaPasskey);
  const { register } = usePasskey();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [nome, setNome] = useState("");
  const [cadastrando, setCadastrando] = useState(false);
  const [erroCadastro, setErroCadastro] = useState<string | null>(null);
  const [reautenticar, setReautenticar] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [etapa, setEtapa] = useState<"nome" | "codigo">("nome");
  const [codigo, setCodigo] = useState("");
  const campoCodigo = useRef<HTMLInputElement>(null);

  // ao chegar no passo do código, o foco vai para o campo (teclado e leitor de tela)
  useEffect(() => {
    if (etapa === "codigo" && aberto) campoCodigo.current?.focus();
  }, [etapa, aberto]);

  // cada abertura começa do zero
  useEffect(() => {
    if (!aberto) return;
    setNome(nomeSugeridoDoAparelho(typeof navigator === "undefined" ? "" : navigator.userAgent));
    setCodigo("");
    setEtapa("nome");
    setErroCadastro(null);
    setReautenticar(false);
    setConfirmando(false);
  }, [aberto]);

  /** 1º passo: o servidor pede ao GoTrue o código no e-mail da conta. */
  async function enviarCodigo(e?: React.FormEvent) {
    e?.preventDefault();
    if (!nome.trim()) {
      setErroCadastro("Dê um nome para reconhecer este aparelho na lista.");
      return;
    }
    setCadastrando(true);
    setErroCadastro(null);
    try {
      const r = await pedirCodigo();
      if (r.resultado === "reautenticar") {
        setReautenticar(true);
        return;
      }
      if (r.resultado === "confirmar") {
        setConfirmando(true);
        return;
      }
      if (r.resultado !== "enviado") {
        setErroCadastro(r.mensagem);
        return;
      }
      setCodigo("");
      setEtapa("codigo");
    } catch {
      setErroCadastro("Não conseguimos enviar o código agora. Tente de novo.");
    } finally {
      setCadastrando(false);
    }
  }

  /** 2º passo: o código e a cerimônia do aparelho. */
  async function cadastrar(e: React.FormEvent) {
    e.preventDefault();
    const digitado = codigo.replace(/\s/g, "");
    if (!/^\d{6,10}$/.test(digitado)) {
      setErroCadastro("Digite o código de números que chegou no seu e-mail.");
      return;
    }
    setCadastrando(true);
    setErroCadastro(null);
    try {
      const r = await register(nome.trim(), digitado);
      if (r.resultado === "reautenticar") {
        setReautenticar(true);
        return;
      }
      if (r.resultado === "confirmar") {
        // o código do e-mail pode já ter sido gasto: depois de confirmar, vai outro
        setEtapa("nome");
        setConfirmando(true);
        return;
      }
      if (r.resultado === "erro" || r.resultado === "codigo_invalido") {
        setErroCadastro(r.mensagem);
        return;
      }
      toast.success("Chave de acesso criada.");
      onAberto(false);
      onCadastrada();
    } catch (err) {
      // o código já foi gasto na conferência: para tentar de novo, é preciso outro
      setCodigo("");
      setErroCadastro(mensagemDoErroDoNavegador(err));
    } finally {
      setCadastrando(false);
    }
  }

  async function entrarDeNovo() {
    await supabase.auth.signOut({ scope: "local" });
    void navigate({ to: "/login", search: { redirect: pathname } });
  }

  if (confirmando) {
    return (
      <ConfirmarSegundoFator
        aberto={aberto}
        onDesistir={() => setConfirmando(false)}
        onPronto={() => {
          setConfirmando(false);
          void enviarCodigo();
        }}
      />
    );
  }

  return (
    <Dialog
      open={aberto}
      onOpenChange={(abrir) => {
        if (!cadastrando) onAberto(abrir);
      }}
    >
      <DialogContent>
        {reautenticar ? (
          <>
            <DialogHeader>
              <DialogTitle>Confirme que é você</DialogTitle>
              <DialogDescription>
                Por segurança, criar uma chave de acesso pede uma entrada recente. Entre de novo e
                repita.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button className="min-h-11" onClick={() => void entrarDeNovo()}>
                Entrar de novo
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            onSubmit={(e) => void (etapa === "nome" ? enviarCodigo(e) : cadastrar(e))}
            noValidate
          >
            <DialogHeader>
              <DialogTitle>Adicionar nova chave de acesso</DialogTitle>
              <DialogDescription>
                {etapa === "nome"
                  ? "Dê um nome para reconhecer este aparelho na lista. Por segurança, vamos mandar um código para o seu e-mail."
                  : `Enviamos um código para ${email ? mascararEmail(email) : "o seu e-mail"}. Depois dele, o aparelho pede a digital, o rosto ou o PIN. Para criar no celular, escolha a opção do código QR e aponte a câmera.`}
              </DialogDescription>
            </DialogHeader>
            <div className="my-4 grid gap-1.5">
              {etapa === "nome" ? (
                <>
                  <Label htmlFor="passkey-nome">Nome do aparelho</Label>
                  <Input
                    id="passkey-nome"
                    value={nome}
                    maxLength={60}
                    autoComplete="off"
                    onChange={(e) => setNome(e.target.value)}
                    aria-invalid={erroCadastro ? true : undefined}
                    aria-describedby={erroCadastro ? "passkey-erro" : undefined}
                  />
                </>
              ) : (
                <>
                  <Label htmlFor="passkey-codigo">Código do e-mail</Label>
                  <Input
                    id="passkey-codigo"
                    ref={campoCodigo}
                    value={codigo}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={10}
                    onChange={(e) => setCodigo(e.target.value)}
                    aria-invalid={erroCadastro ? true : undefined}
                    aria-describedby={erroCadastro ? "passkey-erro" : undefined}
                  />
                </>
              )}
              {erroCadastro && (
                <p id="passkey-erro" role="alert" className="text-sm text-destructive">
                  {erroCadastro}
                </p>
              )}
            </div>
            <DialogFooter className="gap-2">
              {etapa === "codigo" && (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11"
                  disabled={cadastrando}
                  onClick={() => void enviarCodigo()}
                >
                  Reenviar código
                </Button>
              )}
              <Button type="submit" className="min-h-11" disabled={cadastrando}>
                {cadastrando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                {etapa === "nome" ? "Enviar código" : "Criar chave de acesso"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
