/**
 * "Lembretes dos seus horários" (R62, F5 da 3275): por onde a pessoa quer ser lembrada. A escolha é da conta
 * e vale em todos os estabelecimentos. "Padrão" é o que acontece sem escolher nada: WhatsApp, e aviso no
 * celular ou e-mail só quando o WhatsApp não puder entregar. Nada aqui muda o aceite de ofertas (cartão ao
 * lado) nem as confirmações do próprio agendamento.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  CANAIS_DE_AVISO,
  definirCanalDeAviso,
  lerCanaisDeAviso,
  semNenhumLembrete,
  type CanaisDeAviso,
  type CanalDeAviso,
  type EscolhaDoCanal,
} from "@/lib/cliente/canais-de-aviso";

const NOME_DO_CANAL: Record<CanalDeAviso, string> = {
  whatsapp: "WhatsApp",
  push: "Aviso no celular ou computador",
  email: "E-mail",
};

/** O que "Padrão" faz em cada canal. */
const PADRAO_DO_CANAL: Record<CanalDeAviso, string> = {
  whatsapp: "Padrão: o lembrete vai por aqui.",
  push: "Padrão: só quando o WhatsApp não puder entregar. Exige o aviso ligado neste aparelho.",
  email: "Padrão: só quando o WhatsApp e o aviso no celular não puderem entregar.",
};

const OPCOES: ReadonlyArray<{ valor: EscolhaDoCanal; rotulo: string }> = [
  { valor: "padrao", rotulo: "Padrão" },
  { valor: "sempre", rotulo: "Sempre" },
  { valor: "nunca", rotulo: "Nunca" },
];

type Estado = { tipo: "carregando" } | { tipo: "erro" } | { tipo: "pronto"; canais: CanaisDeAviso };

export function CartaoLembretes() {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [salvando, setSalvando] = useState<CanalDeAviso | null>(null);
  // uma gravação por vez: o segundo toque antes da resposta não gera outra chamada
  const gravando = useRef(false);

  const carregar = useCallback(async () => {
    setEstado({ tipo: "carregando" });
    const r = await lerCanaisDeAviso();
    setEstado(r.ok ? { tipo: "pronto", canais: r.canais } : { tipo: "erro" });
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function escolher(canal: CanalDeAviso, escolha: EscolhaDoCanal) {
    if (gravando.current) return;
    gravando.current = true;
    setSalvando(canal);
    const r = await definirCanalDeAviso(canal, escolha);
    gravando.current = false;
    setSalvando(null);
    if (r.ok) {
      setEstado({ tipo: "pronto", canais: r.canais });
      toast.success("Escolha salva.");
    } else {
      // sem confirmação do banco, a tela continua mostrando o que estava salvo
      toast.error("Não foi possível salvar agora. Tente de novo.");
    }
  }

  return (
    <Card className="p-5 space-y-4" aria-label="Lembretes dos seus horários">
      <div className="space-y-1">
        <h2 className="font-semibold">Lembretes dos seus horários</h2>
        <p className="text-sm text-muted-foreground">
          Por onde você quer ser lembrado, em todos os estabelecimentos.
        </p>
        <p className="sr-only" role="status">
          {salvando ? `Salvando a escolha de ${NOME_DO_CANAL[salvando]}…` : ""}
        </p>
      </div>

      {estado.tipo === "carregando" ? (
        <div className="flex justify-center p-2" role="status">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          <span className="sr-only">Carregando as suas escolhas</span>
        </div>
      ) : estado.tipo === "erro" ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm text-destructive">Não foi possível carregar as suas escolhas.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {CANAIS_DE_AVISO.map((canal) => (
            <fieldset key={canal} className="space-y-1.5" disabled={salvando !== null}>
              <legend className="text-sm font-medium">{NOME_DO_CANAL[canal]}</legend>
              <p id={`dica-${canal}`} className="text-xs text-muted-foreground">
                {PADRAO_DO_CANAL[canal]}
              </p>
              <div className="flex flex-wrap gap-2">
                {OPCOES.map((opcao) => (
                  <label
                    key={opcao.valor}
                    className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring"
                  >
                    <input
                      type="radio"
                      name={`lembrete-${canal}`}
                      value={opcao.valor}
                      checked={estado.canais[canal] === opcao.valor}
                      onChange={() => void escolher(canal, opcao.valor)}
                      aria-describedby={`dica-${canal}`}
                      className="accent-primary"
                    />
                    {opcao.rotulo}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          {semNenhumLembrete(estado.canais) && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm" role="alert">
              Com os três em "Nunca", você não vai receber lembrete nenhum dos seus horários.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
