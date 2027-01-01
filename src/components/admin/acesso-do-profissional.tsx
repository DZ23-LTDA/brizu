import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  convidarProfissional,
  reenviarConviteDoProfissional,
  revogarAcessoDoProfissional,
  situacaoDoAcessoDoProfissional,
} from "@/lib/loja/acesso-do-profissional.functions";
import {
  MENSAGENS_DO_ACESSO,
  ROTULO_DO_ESTADO,
  type EstadoDoAcesso,
} from "@/lib/loja/acesso-do-profissional";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

const COR: Record<EstadoDoAcesso, string> = {
  "sem-acesso": "w-fit text-muted-foreground",
  "convite-enviado": "w-fit border-status-aviso/60 text-foreground",
  "convite-vencido": "w-fit border-status-aviso/60 text-foreground",
  "com-acesso": "w-fit border-status-sucesso/30 bg-status-sucesso-bg text-status-sucesso-fg",
};

function mensagemDoErro(e: unknown): string {
  const texto = (e as Error)?.message ?? "";
  const espera = /rate_limited:(\d+)/.exec(texto)?.[1];
  if (espera) return `Aguarde ${espera} segundos para reenviar o convite.`;
  if (texto.includes("forbidden")) return "Só o dono ou um administrador gerencia o acesso.";
  // as mensagens do servidor para esta seção já são frases para a tela
  if (MENSAGENS_DO_ACESSO.includes(texto)) return texto;
  return mensagemDeErroParaTela(e, "Não foi possível concluir. Tente de novo.");
}

/**
 * Seção "Acesso" da ficha do profissional: convidar por e-mail, ver o estado (com texto, não só cor), reenviar e
 * revogar. Dono e administrador agem; o gerente vê o estado sem as ações.
 */
export function AcessoDoProfissional({
  shopId,
  professionalId,
  professionalName,
  onMudou,
  onTemConta,
}: {
  shopId: string | null;
  professionalId: string | null;
  professionalName: string;
  /** o vínculo mudou: a lista de profissionais se refaz */
  onMudou: () => void;
  /** a ficha sabe se há conta ligada (a agenda do Google depende disso) */
  onTemConta?: (tem: boolean) => void;
}) {
  const cliente = useQueryClient();
  const ler = useServerFn(situacaoDoAcessoDoProfissional);
  const convidar = useServerFn(convidarProfissional);
  const reenviar = useServerFn(reenviarConviteDoProfissional);
  const revogar = useServerFn(revogarAcessoDoProfissional);
  const [email, setEmail] = useState("");
  const [ocupado, setOcupado] = useState(false);
  // a pergunta aberta (convidar e revogar passam por ConfirmarAcao, não pelo confirm() do navegador)
  const [pedido, setPedido] = useState<"convidar" | "revogar" | null>(null);
  const chave = ["acesso-profissional", shopId, professionalId] as const;

  const consulta = useQuery({
    queryKey: chave,
    enabled: !!shopId && !!professionalId,
    retry: false,
    queryFn: () => ler({ data: { shopId: shopId!, professionalId: professionalId! } }),
  });
  const dados = consulta.data;
  useEffect(() => {
    if (dados) onTemConta?.(dados.estado === "com-acesso");
  }, [dados, onTemConta]);

  /** true quando a ação deu certo (o campo de e-mail só se limpa nesse caso) */
  async function executar<T>(acao: () => Promise<T>, sucesso: (r: T) => string): Promise<boolean> {
    setOcupado(true);
    try {
      const r = await acao();
      toast.success(sucesso(r));
      await cliente.invalidateQueries({ queryKey: chave });
      onMudou();
      return true;
    } catch (e) {
      toast.error(mensagemDoErro(e));
      return false;
    } finally {
      setOcupado(false);
    }
  }

  if (!shopId) {
    return <p className="text-xs text-muted-foreground">Escolha a empresa para ver o acesso.</p>;
  }
  if (!professionalId) {
    return (
      <p className="text-xs text-muted-foreground">
        Salve o profissional primeiro. Depois dá para convidá-lo por e-mail a acessar o painel.
      </p>
    );
  }
  if (consulta.isPending) {
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Conferindo o acesso…
      </div>
    );
  }
  if (consulta.isError || !dados) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir o acesso deste profissional."
        onTentar={() => void consulta.refetch()}
        tentando={consulta.isFetching}
      />
    );
  }

  const convitePendente = dados.estado === "convite-enviado" || dados.estado === "convite-vencido";
  const rotuloRevogar = convitePendente ? "Cancelar convite" : "Revogar acesso";

  return (
    <div className="grid gap-3">
      <Badge variant="outline" className={COR[dados.estado]}>
        {ROTULO_DO_ESTADO[dados.estado]}
      </Badge>
      {dados.email && (
        <p className="text-sm">
          {convitePendente ? "Convite para" : "Conta"}:{" "}
          <span className="font-medium">{dados.email}</span>
        </p>
      )}
      {!dados.podeAgir ? (
        <p className="text-xs text-muted-foreground">
          Só o dono ou um administrador convida, reenvia ou revoga o acesso.
        </p>
      ) : dados.estado === "sem-acesso" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="prof-convite-email">E-mail do profissional</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="prof-convite-email"
              type="email"
              inputMode="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              // Enter aqui não salva a ficha inteira por engano
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault();
              }}
              placeholder="email@exemplo.com"
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              disabled={ocupado || !email.trim()}
              onClick={() => setPedido("convidar")}
            >
              {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Convidar para acessar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            A pessoa recebe um convite. Quando aceitar, com uma conta neste e-mail, passa a ver só a
            agenda dela.
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {convitePendente && (
            <Button
              type="button"
              variant="outline"
              disabled={ocupado}
              onClick={() =>
                void executar(
                  () => reenviar({ data: { shopId: shopId!, professionalId } }),
                  () => "Convite reenviado. Vale o link do e-mail novo.",
                )
              }
            >
              Reenviar convite
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={ocupado}
            onClick={() => setPedido("revogar")}
          >
            {rotuloRevogar}
          </Button>
        </div>
      )}
      <ConfirmarAcao
        aberto={pedido === "convidar"}
        onFechar={() => setPedido(null)}
        titulo={`Convidar ${email.trim()}?`}
        descricao={`Convidar ${email.trim()} para acessar o painel como ${professionalName}. Confira o endereço: quem aceitar o convite com ele passa a ver a agenda deste profissional.`}
        rotuloConfirmar="Convidar"
        destrutiva={false}
        mensagemDoErro={mensagemDoErro}
        onConfirmar={async () => {
          await convidar({ data: { shopId: shopId!, professionalId, email } });
          toast.success("Convite enviado. A pessoa passa a ver a agenda dela quando aceitar.");
          setEmail("");
          await cliente.invalidateQueries({ queryKey: chave });
          onMudou();
        }}
      />
      <ConfirmarAcao
        aberto={pedido === "revogar"}
        onFechar={() => setPedido(null)}
        titulo={
          convitePendente
            ? `Cancelar o convite de ${professionalName}?`
            : `Revogar o acesso de ${professionalName}?`
        }
        descricao={
          convitePendente
            ? "O link que a pessoa recebeu deixa de valer."
            : `${dados.email ? `Conta: ${dados.email}. ` : ""}Ela deixa de ver a agenda deste profissional. Se só tinha acesso por esta ficha, deixa de entrar no painel; se também é da equipe com outro papel, continua com esse papel. O profissional e o histórico continuam.`
        }
        rotuloConfirmar={rotuloRevogar}
        mensagemDoErro={mensagemDoErro}
        onConfirmar={async () => {
          const r = await revogar({ data: { shopId: shopId!, professionalId } });
          toast.success(
            r.eraConvite
              ? "Convite cancelado."
              : r.removeuDaEmpresa
                ? "Acesso revogado. A pessoa deixou de entrar no painel."
                : "Acesso à ficha revogado. A pessoa continua na equipe com o papel que já tinha.",
          );
          await cliente.invalidateQueries({ queryKey: chave });
          onMudou();
        }}
      />
    </div>
  );
}
