/**
 * Plataforma (super_admin): o que já foi apagado no Brizu e ainda não saiu da Stripe ou do Google (R64-G). Só mostra: ligar as
 * rotinas é decisão de quem opera, pelo roteiro de deploy.
 */
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  lerFaltaApagarFora,
  type FalhaDeFora,
  type FaltaApagarFora,
} from "@/lib/lgpd/apagar-fora.functions";

const O_QUE_E: Record<string, string> = {
  stripe_ficha: "Cadastro na Stripe",
  stripe_conta: "Cadastro na Stripe",
  google_contato: "Contato no Google",
  google_evento: "Evento na agenda do Google",
  google_equipe: "Google de quem saiu da equipe",
};
/** O que houve e o que fazer. O código do erro fica só no registro técnico. */
function porQue({ tipo, motivo }: FalhaDeFora) {
  if (motivo === "resource_missing") return "a Stripe não encontra este cadastro.";
  if (motivo === "stripe_acesso_recusado")
    return "a Stripe recusou o acesso: a conexão precisa ser refeita. O Brizu tenta de novo.";
  if (motivo === "cadastro_nao_confere")
    return "o cadastro na Stripe está ligado a outra ficha de cliente.";
  if (motivo === "cobrancas_demais")
    return "há cobranças demais para conferir sozinho. Entre na Stripe: se não houver nada em aberto, apague o cadastro por lá.";
  if (motivo?.endsWith("_403"))
    return tipo === "google_equipe"
      ? "o Google recusou o acesso. O Brizu tenta de novo."
      : "o Google recusou o acesso. O Brizu tenta de novo; se continuar, peça à pessoa para conectar o Google outra vez.";
  return "o serviço não confirmou.";
}

function Falhas({ falhas, total }: { falhas: FalhaDeFora[]; total: number }) {
  return (
    <div className="space-y-2 border-t pt-3">
      <h3 className="font-medium">Casos com falha</h3>
      <ul className="space-y-2">
        {falhas.map((f, i) => (
          <li key={f.cadastro ?? i} className="break-words">
            {O_QUE_E[f.tipo] ?? "Outro serviço"}
            {f.estabelecimento && `, de ${f.estabelecimento}`}: {porQue(f)} {!f.link && f.cadastro}
            {f.link && (
              <a
                href={f.link}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center font-medium underline"
              >
                Abrir {f.cadastro} na Stripe
              </a>
            )}
          </li>
        ))}
      </ul>
      {total > falhas.length && (
        <p className="text-muted-foreground">Aparecem os {falhas.length} mais antigos.</p>
      )}
    </div>
  );
}

function linhas({ clientes: c, equipe: e }: FaltaApagarFora) {
  return [
    { quantos: c.na_fila + e.pendentes - e.presas, texto: "na fila para apagar" },
    {
      quantos: c.esperando,
      texto: "esperando uma cobrança, um estorno, uma contestação ou uma assinatura terminar",
    },
    {
      quantos: c.com_falha + e.presas,
      texto: "com falha. O Brizu continua tentando. Confira os casos abaixo.",
    },
    {
      quantos: c.sem_acesso + e.sem_acesso,
      texto: "sem acesso ao Google: só a pessoa pode apagar na conta dela",
    },
  ].filter((l) => l.quantos > 0);
}

export function FaltaApagarFora() {
  const ler = useServerFn(lerFaltaApagarFora);
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["platform", "falta-apagar-fora"],
    queryFn: () => ler(),
  });
  const desligadas = data && [
    ...(data.clientes.stripe_ligada ? [] : ["Stripe"]),
    ...(data.clientes.google_ligada ? [] : ["Google"]),
    ...(data.equipe.ligada ? [] : ["Google de quem saiu da equipe"]),
  ];
  const faltam = data ? linhas(data) : [];

  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="text-lg font-semibold">Apagar na Stripe e no Google</h2>
        <p className="text-sm text-muted-foreground">
          O que foi apagado no Brizu também tem de sair desses serviços. Só conta como apagado
          quando eles confirmam. No Google, o contato apagado ainda fica na lixeira da conta da
          pessoa até ser esvaziada.
        </p>
      </div>
      <div aria-live="polite" className="space-y-2 text-sm">
        {isPending && <p className="text-muted-foreground">Carregando…</p>}
        {isError && (
          <>
            <p className="text-destructive">
              Não foi possível conferir o que falta apagar na Stripe e no Google.
            </p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void refetch()}
            >
              Tentar de novo
            </Button>
          </>
        )}
        {data && faltam.length === 0 && <p className="text-muted-foreground">Nada pendente.</p>}
        {faltam.length > 0 && (
          <ul className="space-y-1">
            {faltam.map((l) => (
              <li key={l.texto}>
                <strong>{l.quantos}</strong> {l.texto}
              </li>
            ))}
          </ul>
        )}
        {data && data.falhas.length > 0 && (
          <Falhas falhas={data.falhas} total={data.clientes.com_falha + data.equipe.presas} />
        )}
        {desligadas && desligadas.length > 0 && (
          <p className="text-muted-foreground">
            Desligado: {desligadas.join(", ")}. O que entrar na fila espera até ser ligado.
          </p>
        )}
      </div>
    </Card>
  );
}
