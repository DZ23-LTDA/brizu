import { useId, type ReactNode } from "react";
import { ComunicadoCartao } from "@/components/comunicados/comunicado-cartao";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  LI_NAO_E_ACEITE,
  ROTULO_DO_TIPO,
  TIPOS_DE_COMUNICADO,
  type TipoDeComunicado,
} from "@/lib/comum/comunicado";
import { RAMOS } from "@/lib/loja/ramos";
import {
  comTipo,
  PLANOS_DO_PUBLICO,
  TEXTO_MAXIMO,
  TITULO_MAXIMO,
  type CamposDoComunicado,
  type EntradaDoComunicado,
  type ErrosDoComunicado,
} from "@/lib/plataforma/comunicado-formulario";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

const CLASSE_DA_LISTA =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm any-pointer-coarse:min-h-11";

/** O que cada tipo faz na tela de quem recebe, dito antes de escrever. */
const COMO_FUNCIONA: Record<TipoDeComunicado, string> = {
  parada: "Toda a equipe vê, e ninguém consegue fechar enquanto estiver no ar.",
  manutencao: "Toda a equipe vê, e ninguém consegue fechar enquanto estiver no ar.",
  contrato: `Só a dona e a sócia veem, até cada uma tocar em “Li”. Vai sempre por e-mail. ${LI_NAO_E_ACEITE}`,
  novidade: "Toda a equipe vê, e cada pessoa pode fechar. Não vai por e-mail.",
};

const ROTULOS_DA_HORA: Record<TipoDeComunicado, { comeca: string; termina: string }> = {
  parada: { comeca: "A parada começa", termina: "A parada termina" },
  manutencao: { comeca: "A manutenção começa", termina: "A manutenção termina" },
  contrato: { comeca: "A mudança vale a partir de", termina: "" },
  novidade: { comeca: "Aparece a partir de", termina: "Sai do painel em" },
};

function Campo({
  rotulo,
  ajuda,
  erro,
  children,
}: {
  rotulo: string;
  ajuda?: string;
  erro?: string;
  children: (atributos: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": boolean;
  }) => ReactNode;
}) {
  const id = useId();
  const descricao = [ajuda && `${id}-ajuda`, erro && `${id}-erro`].filter(Boolean).join(" ");
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{rotulo}</Label>
      {children({ id, "aria-describedby": descricao || undefined, "aria-invalid": !!erro })}
      {ajuda && (
        <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">
          {ajuda}
        </p>
      )}
      {erro && (
        <p id={`${id}-erro`} className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </div>
  );
}

function Marca({
  marcado,
  onMudar,
  children,
}: {
  marcado: boolean;
  onMudar: (v: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center gap-3">
      <Checkbox id={id} checked={marcado} onCheckedChange={(v) => onMudar(v === true)} />
      <Label htmlFor={id} className="flex min-h-11 items-center font-normal leading-snug">
        {children}
      </Label>
    </div>
  );
}

export function FormularioDoComunicado({
  campos: c,
  erros,
  semOferta,
  onMudar,
  onSemOferta,
}: {
  campos: CamposDoComunicado;
  erros: ErrosDoComunicado;
  semOferta: boolean;
  onMudar: (c: CamposDoComunicado) => void;
  onSemOferta: (v: boolean) => void;
}) {
  const mudar = (parte: Partial<CamposDoComunicado>) => onMudar({ ...c, ...parte });
  const horas = ROTULOS_DA_HORA[c.tipo];
  return (
    <div className="space-y-4">
      <Campo rotulo="Tipo" ajuda={COMO_FUNCIONA[c.tipo]}>
        {(a) => (
          <select
            {...a}
            className={CLASSE_DA_LISTA}
            value={c.tipo}
            onChange={(e) => onMudar(comTipo(c, e.target.value as TipoDeComunicado))}
          >
            {TIPOS_DE_COMUNICADO.map((t) => (
              <option key={t} value={t}>
                {ROTULO_DO_TIPO[t]}
              </option>
            ))}
          </select>
        )}
      </Campo>
      <Campo
        rotulo="Título"
        ajuda={`${c.titulo.length} de ${TITULO_MAXIMO} letras`}
        erro={erros.titulo}
      >
        {(a) => (
          <Input
            {...a}
            maxLength={TITULO_MAXIMO}
            value={c.titulo}
            onChange={(e) => mudar({ titulo: e.target.value })}
          />
        )}
      </Campo>
      <Campo
        rotulo="Texto"
        ajuda={`${c.texto.length} de ${TEXTO_MAXIMO} letras. Diga o que muda para quem lê. A hora já aparece embaixo, no relógio de cada um.`}
        erro={erros.texto}
      >
        {(a) => (
          <Textarea
            {...a}
            rows={4}
            maxLength={TEXTO_MAXIMO}
            value={c.texto}
            onChange={(e) => mudar({ texto: e.target.value })}
          />
        )}
      </Campo>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Quando, no horário de Brasília</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Campo rotulo={horas.comeca} erro={erros.comeca}>
            {(a) => (
              <Input
                {...a}
                type="datetime-local"
                value={c.comeca}
                onChange={(e) => mudar({ comeca: e.target.value })}
              />
            )}
          </Campo>
          {c.tipo !== "contrato" && (
            <Campo rotulo={horas.termina} erro={erros.termina}>
              {(a) => (
                <Input
                  {...a}
                  type="datetime-local"
                  value={c.termina}
                  onChange={(e) => mudar({ termina: e.target.value })}
                />
              )}
            </Campo>
          )}
        </div>
        {c.tipo !== "novidade" && (
          <Campo
            rotulo="Avisar a partir de"
            ajuda="Em branco, o aviso aparece assim que você publicar."
            erro={erros.aparece}
          >
            {(a) => (
              <Input
                {...a}
                type="datetime-local"
                className="sm:max-w-xs"
                value={c.aparece}
                onChange={(e) => mudar({ aparece: e.target.value })}
              />
            )}
          </Campo>
        )}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Campo rotulo="Para quem">
          {(a) => (
            <select
              {...a}
              className={CLASSE_DA_LISTA}
              value={c.publico}
              onChange={(e) => mudar({ publico: e.target.value as CamposDoComunicado["publico"] })}
            >
              <option value="todos">Todos os estabelecimentos</option>
              <option value="ramo">Um ramo</option>
              <option value="plano">Um plano</option>
            </select>
          )}
        </Campo>
        {c.publico === "ramo" && (
          <Campo rotulo="Ramo">
            {(a) => (
              <select
                {...a}
                className={CLASSE_DA_LISTA}
                value={c.ramo}
                onChange={(e) => mudar({ ramo: e.target.value as CamposDoComunicado["ramo"] })}
              >
                {RAMOS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nome}
                  </option>
                ))}
              </select>
            )}
          </Campo>
        )}
        {c.publico === "plano" && (
          <Campo rotulo="Plano">
            {(a) => (
              <select
                {...a}
                className={CLASSE_DA_LISTA}
                value={c.plano}
                onChange={(e) => mudar({ plano: e.target.value as CamposDoComunicado["plano"] })}
              >
                {PLANOS_DO_PUBLICO.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nome}
                  </option>
                ))}
              </select>
            )}
          </Campo>
        )}
      </div>

      {(c.tipo === "parada" || c.tipo === "manutencao") && (
        <Marca marcado={c.porEmail} onMudar={(porEmail) => mudar({ porEmail })}>
          Mandar também por e-mail à dona e à sócia, uma vez
        </Marca>
      )}
      {c.tipo === "parada" && (
        <Marca marcado={c.aoCliente} onMudar={(aoCliente) => mudar({ aoCliente })}>
          Mostrar também aos clientes, na página do estabelecimento, no agendamento e no app
        </Marca>
      )}
      {c.tipo === "novidade" && (
        <Marca marcado={semOferta} onMudar={onSemOferta}>
          Este aviso não oferece plano, desconto nem venda
        </Marca>
      )}
    </div>
  );
}

/** Como fica na tela de quem recebe, no computador e num celular de 320 px. */
export function PreviaDoComunicado({ entrada }: { entrada: EntradaDoComunicado }) {
  const comunicado = {
    tipo: entrada.tipo,
    titulo: entrada.titulo,
    texto: entrada.texto,
    comeca_em: entrada.comecaEm,
    termina_em: entrada.terminaEm,
  };
  const observacao = entrada.tipo === "contrato" ? LI_NAO_E_ACEITE : undefined;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Assim aparece para quem está no horário de Brasília. Os outros leem a hora no próprio
        relógio.
      </p>
      {["No computador", "No celular"].map((onde, i) => (
        <div key={onde} className="space-y-1">
          <h3 className="text-sm font-medium">{onde}</h3>
          <div className={i === 1 ? "max-w-72" : undefined}>
            <ComunicadoCartao
              comunicado={comunicado}
              fuso={FUSO_PLATAFORMA}
              observacao={observacao}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
