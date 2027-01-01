/**
 * Seções da página pública da loja (/<slug>). Cada uma só aparece quando a
 * loja tem o dado; nenhuma promete o que o sistema não faz (assinar clube e
 * acumular pontos são combinados com o estabelecimento, não por esta página).
 */
import { useId, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Crown,
  Gift,
  Package,
  Phone,
  Scissors,
  Search,
  Sparkles,
  Tag,
  Users,
} from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type OrdemDosServicos,
  type PacotePublico,
  type PlanoPublico,
  type PromocaoPublica,
  type RecompensaPublica,
  type RedeSocial,
  type ServicoDaLoja,
  SERVICOS_PARA_BUSCA,
  ROTULO_DO_CICLO,
  comodidadesDaLoja,
  custoDaRecompensa,
  descontoDaPromocao,
  detalhesDoPacote,
  diasDaPromocao,
  nivelDaRecompensa,
  filtrarEOrdenarServicos,
  formatarDuracao,
  formatarReais,
  servicosDaPromocao,
} from "@/lib/loja/vitrine-loja";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";
import { fotoDaGestao } from "@/lib/conteudo/default-images";

/** Título de seção da página da loja: um tamanho só, com o ícone da seção. */
export function TituloDaSecao({
  icone: Icone,
  id,
  children,
}: {
  icone: typeof Scissors;
  id?: string;
  children: string;
}) {
  return (
    <h2 id={id} className="titulo-bloco revela-titulo flex items-center gap-2">
      <Icone className="h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" /> {children}
    </h2>
  );
}

const ORDENS: Array<{ valor: OrdemDosServicos; rotulo: string }> = [
  { valor: "nome", rotulo: "Nome (A–Z)" },
  { valor: "menor-preco", rotulo: "Menor preço" },
  { valor: "maior-preco", rotulo: "Maior preço" },
  { valor: "duracao", rotulo: "Menor duração" },
];

export function ServicosDaLoja({ servicos }: { servicos: ServicoDaLoja[] }) {
  const [busca, setBusca] = useState("");
  const [ordem, setOrdem] = useState<OrdemDosServicos>("nome");
  const idBusca = useId();
  const idOrdem = useId();
  const comBusca = servicos.length >= SERVICOS_PARA_BUSCA;
  const visiveis = useMemo(
    () => (comBusca ? filtrarEOrdenarServicos(servicos, busca, ordem) : servicos),
    [comBusca, servicos, busca, ordem],
  );

  return (
    <div>
      <TituloDaSecao icone={Scissors}>Serviços</TituloDaSecao>
      {!servicos.length ? (
        <p className="mt-4 text-sm text-muted-foreground">Serviços não informados.</p>
      ) : (
        <>
          {comBusca ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <div>
                <Label htmlFor={idBusca} className="sr-only">
                  Buscar serviço
                </Label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    id={idBusca}
                    type="search"
                    value={busca}
                    onChange={(e) => setBusca(e.target.value)}
                    placeholder="Buscar serviço"
                    className="pl-9"
                  />
                </div>
              </div>
              <div>
                <Label htmlFor={idOrdem} className="sr-only">
                  Ordenar serviços
                </Label>
                <select
                  id={idOrdem}
                  value={ordem}
                  onChange={(e) => setOrdem(e.target.value as OrdemDosServicos)}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground any-pointer-coarse:h-11"
                >
                  {ORDENS.map((o) => (
                    <option key={o.valor} value={o.valor}>
                      {o.rotulo}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : null}
          {comBusca ? (
            <p className="sr-only" aria-live="polite">
              {visiveis.length === 1 ? "1 serviço" : `${visiveis.length} serviços`}
            </p>
          ) : null}
          {visiveis.length ? (
            <ul className="mt-4 divide-y divide-border border-y border-border">
              {visiveis.map((s, i) => (
                <li
                  key={`${s.nome}-${i}`}
                  className="flex items-start justify-between gap-4 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium break-words">{s.nome}</p>
                    {s.minutos ? (
                      <p className="mt-0.5 text-muted-foreground">{formatarDuracao(s.minutos)}</p>
                    ) : null}
                  </div>
                  {s.preco ? (
                    <p className="max-w-[45%] text-right font-semibold tabular-nums [overflow-wrap:anywhere]">
                      {s.preco}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">
              Nenhum serviço encontrado para “{busca.trim()}”.
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function ContatoDaLoja({
  telefone,
  redes,
}: {
  telefone: string | null;
  redes: RedeSocial[];
}) {
  const [copiado, setCopiado] = useState<"sim" | "erro" | null>(null);
  if (!telefone && !redes.length) return null;

  async function copiar() {
    if (!telefone) return;
    try {
      await navigator.clipboard.writeText(telefone);
      setCopiado("sim");
    } catch {
      setCopiado("erro");
    }
  }

  return (
    <div>
      <TituloDaSecao icone={Phone}>Contato</TituloDaSecao>
      {telefone ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <span className="font-medium tabular-nums">{telefone}</span>
          <button
            type="button"
            onClick={copiar}
            className="inline-flex min-h-10 any-pointer-coarse:min-h-11 items-center gap-1.5 rounded-md border border-border px-3 py-2 font-medium hover:bg-muted"
          >
            {copiado === "sim" ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {copiado === "sim" ? "Copiado" : "Copiar telefone"}
          </button>
          <span className="sr-only" aria-live="polite">
            {copiado === "sim"
              ? "Telefone copiado"
              : copiado === "erro"
                ? "Não foi possível copiar; selecione o número"
                : ""}
          </span>
          {copiado === "erro" ? (
            <span className="text-muted-foreground">Não deu para copiar; selecione o número.</span>
          ) : null}
        </div>
      ) : null}
      {redes.length ? (
        <ul className="mt-4 flex flex-wrap gap-2 text-sm">
          {redes.map((r) => (
            <li key={r.url}>
              <a
                href={r.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex min-h-10 any-pointer-coarse:min-h-11 items-center rounded-full border border-border px-3 py-1.5 font-medium text-gold-ink hover:underline"
              >
                {r.rotulo}
                <span className="sr-only"> (abre em nova aba)</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type ProfissionalPublico = {
  name?: string | null;
  specialty?: string | null;
  photo_url?: string | null;
  /** foto que o próprio profissional pôs; vale antes da da gerência */
  foto_propria?: string | null;
};

function iniciais(nome: string): string {
  return nome
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

export function ProfissionaisDaLoja({ profissionais }: { profissionais: unknown }) {
  const lista = (Array.isArray(profissionais) ? profissionais : []).flatMap((p) => {
    if (!p || typeof p !== "object") return [];
    const o = p as ProfissionalPublico;
    const nome = typeof o.name === "string" ? o.name.trim() : "";
    if (!nome) return [];
    return [
      {
        nome,
        especialidade:
          typeof o.specialty === "string" && o.specialty.trim() ? o.specialty.trim() : null,
        foto: urlDaFotoPropria(o.foto_propria) ?? fotoDaGestao(o.photo_url),
      },
    ];
  });
  if (!lista.length) return null;
  return (
    <section aria-labelledby="secao-profissionais" className="mt-10 border-t border-border pt-8">
      <TituloDaSecao icone={Users} id="secao-profissionais">
        Profissionais
      </TituloDaSecao>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {lista.map((p, i) => (
          <li key={`${p.nome}-${i}`} className="flex items-center gap-3 border border-border p-3">
            {p.foto ? (
              <img
                src={p.foto}
                // decorativa: o nome já está escrito ao lado
                alt=""
                width={48}
                height={48}
                loading="lazy"
                className="h-12 w-12 shrink-0 rounded-full object-cover"
              />
            ) : (
              <span
                aria-hidden="true"
                className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-muted font-bold text-foreground"
              >
                {iniciais(p.nome)}
              </span>
            )}
            <div className="min-w-0">
              <p className="font-medium break-words">{p.nome}</p>
              {p.especialidade ? (
                <p className="text-sm text-muted-foreground break-words">{p.especialidade}</p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ComodidadesDaLoja({ comodidades }: { comodidades: unknown }) {
  const lista = comodidadesDaLoja(comodidades);
  if (!lista.length) return null;
  return (
    <div>
      <TituloDaSecao icone={Sparkles}>Comodidades</TituloDaSecao>
      <ul className="mt-4 flex flex-wrap gap-2 text-sm">
        {lista.map((a) => {
          const Icone = a.icon;
          return (
            <li
              key={a.key}
              className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5"
            >
              <Icone className="h-4 w-4 text-gold-ink" aria-hidden="true" />
              {a.label}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function FidelidadeDaLoja({ recompensas }: { recompensas: RecompensaPublica[] }) {
  if (!recompensas.length) return null;
  return (
    <section aria-labelledby="secao-fidelidade" className="mt-10 border-t border-border pt-8">
      <TituloDaSecao icone={Gift} id="secao-fidelidade">
        Fidelidade
      </TituloDaSecao>
      <p className="mt-2 text-sm text-muted-foreground">
        Recompensas do programa de fidelidade deste estabelecimento. Pergunte no atendimento como
        acumular pontos e quais condições valem para você.
      </p>
      <ul className="mt-4 divide-y divide-border border-y border-border">
        {recompensas.map((r, i) => {
          const custo = custoDaRecompensa(r);
          const nivel = nivelDaRecompensa(r);
          return (
            <li
              key={`${r.nome}-${i}`}
              className="flex items-start justify-between gap-4 py-3 text-sm"
            >
              <div className="min-w-0">
                <p className="font-medium break-words">{r.nome}</p>
                {r.descricao ? (
                  <p className="mt-0.5 text-muted-foreground break-words">{r.descricao}</p>
                ) : null}
                {nivel ? <p className="mt-0.5 text-muted-foreground">{nivel}</p> : null}
              </div>
              {custo ? (
                <p className="max-w-[45%] text-right font-semibold [overflow-wrap:anywhere]">
                  {custo}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ClubesDaLoja({ planos }: { planos: PlanoPublico[] }) {
  if (!planos.length) return null;
  return (
    <section aria-labelledby="secao-clubes" className="mt-10 border-t border-border pt-8">
      <TituloDaSecao icone={Crown} id="secao-clubes">
        Clubes de assinatura
      </TituloDaSecao>
      <p className="mt-2 text-sm text-muted-foreground">
        Para assinar, fale com o estabelecimento.
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {planos.map((p, i) => (
          <li key={`${p.nome}-${i}`} className="border border-border p-4">
            <p className="font-bold break-words">{p.nome}</p>
            <p className="mt-1 text-lg font-bold tabular-nums">
              {formatarReais(p.precoCentavos)}
              {p.ciclo ? (
                <span className="ml-1 text-sm font-medium text-muted-foreground">
                  {ROTULO_DO_CICLO[p.ciclo]}
                </span>
              ) : null}
            </p>
            {p.descricao ? (
              <p className="mt-2 text-sm text-muted-foreground break-words">{p.descricao}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PacotesDaLoja({ pacotes }: { pacotes: PacotePublico[] }) {
  if (!pacotes.length) return null;
  return (
    <section aria-labelledby="secao-pacotes" className="mt-10 border-t border-border pt-8">
      <TituloDaSecao icone={Package} id="secao-pacotes">
        Pacotes
      </TituloDaSecao>
      <p className="mt-2 text-sm text-muted-foreground">
        Para comprar um pacote, fale com o estabelecimento.
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {pacotes.map((p, i) => {
          const detalhes = detalhesDoPacote(p);
          return (
            <li key={`${p.nome}-${i}`} className="border border-border p-4">
              <p className="font-bold break-words">{p.nome}</p>
              <p className="mt-1 text-lg font-bold tabular-nums">
                {formatarReais(p.precoCentavos)}
              </p>
              {detalhes ? <p className="mt-1 text-sm text-muted-foreground">{detalhes}</p> : null}
              {p.servicos ? (
                <p className="mt-2 text-sm break-words">
                  <span className="font-medium">Inclui:</span> {p.servicos.join(", ")}
                </p>
              ) : null}
              {p.descricao ? (
                <p className="mt-2 text-sm text-muted-foreground break-words">{p.descricao}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Promoções ativas da loja. O desconto é aplicado no agendamento; aqui a página só MOSTRA a oferta.
 * Só dado público (nomes de serviços públicos); o banco (brizu_vitrine_da_loja) já filtra ativas e dentro da janela.
 */
export function PromocoesDaLoja({ promocoes }: { promocoes: PromocaoPublica[] }) {
  if (!promocoes.length) return null;
  return (
    <section aria-labelledby="secao-promocoes" className="mt-10 border-t border-border pt-8">
      <TituloDaSecao icone={Tag} id="secao-promocoes">
        Promoções
      </TituloDaSecao>
      <p className="mt-2 text-sm text-muted-foreground">
        O desconto entra ao agendar. Para aproveitar, agende acima.
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {promocoes.map((p, i) => {
          const dias = diasDaPromocao(p);
          return (
            <li key={`${p.nome}-${i}`} className="border border-border p-4">
              <p className="font-bold break-words">{p.nome}</p>
              <p className="mt-1 text-lg font-bold">{descontoDaPromocao(p)}</p>
              <p className="mt-1 text-sm text-muted-foreground break-words">
                {servicosDaPromocao(p)}
              </p>
              {dias ? <p className="mt-1 text-sm text-muted-foreground">{dias}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
