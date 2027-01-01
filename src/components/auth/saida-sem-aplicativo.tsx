/**
 * Quem perdeu o aplicativo autenticador e os códigos de recuperação (20261124003538): confirma o e-mail, espera 7 dias e confirma de
 * novo. Quem tem papel em estabelecimento vai para a recuperação de conta.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Moldura } from "@/components/auth/moldura";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { quandoLibera } from "@/lib/conta/pedido-do-numero";
import {
  minhaSaidaDoFator,
  pedirCodigoDaSaida,
  sairSemOAplicativo,
  type SaidaDoFator,
} from "@/lib/conta/segundo-fator.functions";

const TENTE = "Não foi possível agora. Tente de novo.";

function explicar(s: SaidaDoFator): { titulo: string; texto: string } {
  if (s.pedido?.pronta) {
    return {
      titulo: "A espera acabou",
      texto:
        "Confirme o e-mail mais uma vez para entrar e crie uma senha nova. O aplicativo antigo, a senha antiga e os outros aparelhos saem da conta.",
    };
  }
  if (s.pedido) {
    return {
      titulo: "O pedido está em espera",
      texto: `Volte a partir de ${quandoLibera(s.pedido.libera_em)}. A partir desse dia, você tem 7 dias para concluir. Se achar o aplicativo ou um código antes, entre com ele.`,
    };
  }
  return {
    titulo: "Entrar sem o aplicativo",
    texto:
      "Mandamos um código ao e-mail da conta. Depois dele, a conta espera 7 dias, para dar tempo de cancelar se não for você. No fim, você confirma o e-mail de novo, entra e cria uma senha nova.",
  };
}

export function SaidaSemAplicativo({
  onEntrou,
  onVoltar,
}: {
  onEntrou: () => void;
  onVoltar: () => void;
}) {
  const ver = useServerFn(minhaSaidaDoFator);
  const pedir = useServerFn(pedirCodigoDaSaida);
  const confirmar = useServerFn(sairSemOAplicativo);
  const [saida, setSaida] = useState<SaidaDoFator | null>(null);
  const [digitando, setDigitando] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const campo = useRef<HTMLInputElement>(null);

  const fazer = useCallback(async (acao: () => Promise<string | void>) => {
    setOcupado(true);
    setErro(null);
    try {
      const recusa = await acao();
      if (recusa) setErro(recusa);
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, TENTE));
    } finally {
      setOcupado(false);
    }
  }, []);

  const carregar = useCallback(() => fazer(async () => setSaida(await ver())), [fazer, ver]);
  useEffect(() => {
    void carregar();
  }, [carregar]);
  useEffect(() => {
    if (digitando) campo.current?.focus();
  }, [digitando]);

  const mandarCodigo = () =>
    fazer(async () => {
      const r = await pedir();
      if (!r.ok) return r.mensagem;
      setCodigo("");
      setDigitando(true);
    });

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (ocupado) return;
    void fazer(async () => {
      const r = await confirmar({ data: { codigo } });
      if (!r.ok) return r.mensagem;
      if (r.entrou) {
        toast.success("Você entrou, e o aplicativo antigo saiu. Ligue um novo no seu perfil.");
        onEntrou();
        return;
      }
      setDigitando(false);
      setSaida(await ver());
    });
  };

  const voltar = (
    <Button variant="ghost" className="min-h-11 w-full" disabled={ocupado} onClick={onVoltar}>
      Voltar
    </Button>
  );
  const alerta = erro && (
    <p id="saida-erro" role="alert" className="text-sm text-destructive">
      {erro}
    </p>
  );

  if (!saida) {
    return (
      <Moldura titulo="Entrar sem o aplicativo">
        {erro ? (
          <>
            {alerta}
            <Button className="min-h-11 w-full" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          </>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Carregando…
          </p>
        )}
        {voltar}
      </Moldura>
    );
  }

  if (!saida.serve) {
    return (
      <Moldura
        titulo="Peça a recuperação da conta"
        texto="Conta que trabalha num estabelecimento só volta com a conferência da equipe do Brizu."
      >
        <Button asChild className="min-h-11 w-full">
          <a href="/auth/recuperar-conta">Recuperar a conta</a>
        </Button>
        {voltar}
      </Moldura>
    );
  }

  const { titulo, texto } = explicar(saida);
  if (digitando) {
    return (
      <Moldura titulo={titulo} texto="Mandamos um código ao e-mail da conta. Digite-o aqui.">
        <form className="space-y-4" onSubmit={enviar} noValidate>
          <div className="grid gap-1.5">
            <Label htmlFor="saida-codigo">Código do e-mail</Label>
            <Input
              id="saida-codigo"
              ref={campo}
              value={codigo}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={10}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
              aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? "saida-erro" : undefined}
            />
            {alerta}
          </div>
          <Button type="submit" className="min-h-11 w-full" disabled={ocupado || codigo.length < 6}>
            {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {saida.pedido?.pronta ? "Entrar" : "Fazer o pedido"}
          </Button>
        </form>
        <Button
          variant="ghost"
          className="min-h-11 w-full"
          disabled={ocupado}
          onClick={() => void mandarCodigo()}
        >
          Mandar outro código
        </Button>
        {voltar}
      </Moldura>
    );
  }

  return (
    <Moldura titulo={titulo} texto={texto}>
      {(!saida.pedido || saida.pedido.pronta) && (
        <Button className="min-h-11 w-full" disabled={ocupado} onClick={() => void mandarCodigo()}>
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          Mandar o código ao meu e-mail
        </Button>
      )}
      {alerta}
      {voltar}
    </Moldura>
  );
}
