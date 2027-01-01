/**
 * Plataforma (super_admin): apagar um e-mail da newsletter quando a pessoa pede.
 * Procurar mostra quantas inscrições existem; só então dá para confirmar. Apagar
 * nenhuma linha nunca aparece como sucesso.
 */
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  apagarDaNewsletter,
  contarNaNewsletter,
  NEWSLETTER_FALHOU,
  NEWSLETTER_SEM_PERMISSAO,
} from "@/lib/lgpd/newsletter.functions";
import { PRAZO_PEDE_SEGUNDO_FATOR } from "@/lib/lgpd/textos-dos-prazos";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const inscricoes = (n: number) => (n === 1 ? "1 inscrição" : `${n} inscrições`);

/** Só mensagens conhecidas chegam à tela. */
function mensagemDoErro(e: unknown): string {
  const mensagem = e instanceof Error ? e.message : "";
  if (mensagem === "mfa_required") return PRAZO_PEDE_SEGUNDO_FATOR;
  return mensagem === NEWSLETTER_SEM_PERMISSAO ? mensagem : NEWSLETTER_FALHOU;
}

export function ApagarDaNewsletter() {
  const contar = useServerFn(contarNaNewsletter);
  const apagar = useServerFn(apagarDaNewsletter);
  const [email, setEmail] = useState("");
  const [ocupado, setOcupado] = useState<"procurando" | "apagando" | null>(null);
  // o e-mail procurado vai junto: o que se apaga é o que a confirmação mostrou
  const [confirmando, setConfirmando] = useState<{ email: string; linhas: number } | null>(null);
  const [aviso, setAviso] = useState<{ erro: boolean; texto: string } | null>(null);
  const valido = EMAIL.test(email.trim());

  async function procurar(e: FormEvent) {
    e.preventDefault();
    if (!valido || ocupado) return;
    const procurado = email.trim().toLowerCase();
    setAviso(null);
    setOcupado("procurando");
    try {
      const { linhas } = await contar({ data: { email: procurado } });
      if (linhas > 0) setConfirmando({ email: procurado, linhas });
      else setAviso({ erro: false, texto: `${procurado} não está na newsletter.` });
    } catch (erro) {
      setAviso({ erro: true, texto: mensagemDoErro(erro) });
    } finally {
      setOcupado(null);
    }
  }

  async function confirmar(alvo: string) {
    setConfirmando(null);
    setOcupado("apagando");
    try {
      const { linhas } = await apagar({ data: { email: alvo } });
      if (linhas > 0) {
        setEmail("");
        setAviso({ erro: false, texto: `Apagamos de vez ${inscricoes(linhas)} de ${alvo}.` });
      } else {
        setAviso({ erro: true, texto: `Nada foi apagado: ${alvo} já não estava na newsletter.` });
      }
    } catch (erro) {
      setAviso({ erro: true, texto: mensagemDoErro(erro) });
    } finally {
      setOcupado(null);
    }
  }

  return (
    <section aria-labelledby="titulo-newsletter" className="space-y-3 border-t pt-6">
      <div>
        <h2 id="titulo-newsletter" className="text-xl font-semibold">
          Apagar da newsletter
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Use quando a pessoa pedir para sair da lista de e-mails do blog. As inscrições não têm
          prazo para sair sozinhas.
        </p>
      </div>
      <Card className="space-y-3 p-4">
        <form className="space-y-3" onSubmit={(e) => void procurar(e)}>
          <div className="space-y-1">
            <Label htmlFor="newsletter-email">E-mail de quem pediu</Label>
            <Input
              id="newsletter-email"
              type="email"
              autoComplete="off"
              className="max-w-md"
              value={email}
              disabled={ocupado !== null}
              onChange={(e) => {
                setEmail(e.target.value);
                setAviso(null);
              }}
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            className="min-h-11"
            disabled={!valido || ocupado !== null}
            aria-busy={ocupado !== null}
          >
            {ocupado && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {ocupado === "apagando" ? "Apagando…" : "Procurar"}
          </Button>
        </form>
        <p
          role="status"
          className={aviso?.erro ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
        >
          {aviso?.texto}
        </p>
      </Card>
      <AlertDialog open={confirmando !== null} onOpenChange={(o) => !o && setConfirmando(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Apagar {inscricoes(confirmando?.linhas ?? 0)} da newsletter?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmando?.email} sai da lista de vez. Isso não volta: para receber de novo, a
              pessoa precisa se inscrever outra vez.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Voltar</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11"
              onClick={() => confirmando && void confirmar(confirmando.email)}
            >
              Apagar de vez
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
