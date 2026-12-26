/**
 * Um grupo de lojas da lista de /sou-cliente: o que veio num pedido só (R58 F0.3). "Tem horário" e o
 * "com horário primeiro" (R57) valem dentro do grupo, para a loja que a pessoa já viu não mudar de
 * lugar quando chegam mais.
 */
import { CalendarDays, MapPin, Sparkles } from "lucide-react";
import { useEffect, useMemo } from "react";
import { EtiquetaDeHorario } from "@/components/catalog/etiqueta-de-horario";
import { useTemHorarioDaPagina } from "@/components/catalog/use-tem-horario";
import { Button } from "@/components/ui/button";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { enderecoDeAgendarComDia } from "@/lib/link-de-agendamento";
import type { BarberCatalogProfile } from "@/lib/loja/barber-catalog.server";
import { nomesDosRamos } from "@/lib/loja/ramos";
import { hojeDaPlataforma, idDaLoja, ordenarPelaPagina } from "@/lib/loja/tem-horario-pagina";

/** O que o grupo conta para o aviso único da lista (só existe quando ele consulta horários). */
export type ResumoDoLote = {
  consultando: boolean;
  falhou: boolean;
  lojas: number;
  comHorario: number;
};

export function formatarDistancia(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km)) return null;
  if (km < 1) return `a ${Math.max(100, Math.round((km * 1000) / 100) * 100)} m`;
  return `a ${km.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km`;
}

export function LoteDaLista({
  indice,
  perfis,
  servico,
  dia,
  aoResumir,
  aoVerAmanha,
}: {
  indice: number;
  perfis: BarberCatalogProfile[];
  /** serviço aplicado na busca */
  servico: string;
  /** dia aplicado na busca (AAAA-MM-DD) ou "" */
  dia: string;
  aoResumir: (indice: number, resumo: ResumoDoLote | null) => void;
  aoVerAmanha: () => void;
}) {
  const consultaveis = useMemo(
    () => perfis.filter((p) => !!p.shop_id && p.booking_enabled && p.claim_state !== "UNCLAIMED"),
    [perfis],
  );
  const shopIds = useMemo(() => consultaveis.map((p) => p.shop_id as string), [consultaveis]);
  const temHorario = useTemHorarioDaPagina({ shopIds, servico, dia });
  const { ativo, consultando, estados } = temHorario;
  const ordenados = useMemo(
    () =>
      ativo && !consultando
        ? ordenarPelaPagina(
            perfis,
            (p) => (consultaveis.includes(p) ? (p.shop_id as string) : null),
            estados,
          )
        : perfis,
    [ativo, consultando, estados, perfis, consultaveis],
  );
  useEffect(() => {
    if (!ativo) return;
    const respostas = [...estados.values()];
    aoResumir(indice, {
      consultando,
      falhou: respostas.some((e) => e.fase === "falha"),
      lojas: respostas.length,
      comHorario: respostas.filter((e) => e.fase === "pronto" && e.tem).length,
    });
    return () => aoResumir(indice, null);
  }, [ativo, consultando, estados, indice, aoResumir]);

  return ordenados.map((profile) => {
    const distancia = formatarDistancia((profile as { distance_km?: number | null }).distance_km);
    const unclaimed = profile.claim_state === "UNCLAIMED";
    const services = (profile.services ?? [])
      .slice(0, 4)
      .map((item) => item.nome ?? item.name)
      .filter(Boolean)
      .join(", ");
    return (
      <li
        key={profile.profile_id}
        data-perfil={profile.profile_id}
        tabIndex={-1}
        className="outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <article className="grid items-center gap-5 py-5 md:grid-cols-[150px_minmax(0,1fr)_280px]">
          <ResponsiveImage
            src={profile.image_url ?? "/brand/brizu-icon.svg"}
            alt={profile.image_url ? `Foto de ${profile.name}` : "Identidade padrão Brizu"}
            width={300}
            height={192}
            className={
              profile.image_url
                ? "h-24 w-full border border-border object-cover"
                : "h-24 w-full border border-border bg-muted object-contain p-5"
            }
          />
          <div className="min-w-0">
            <h2 className="font-display text-2xl font-black tracking-tight">
              {/* o corte do nome fica no link; em tela de toque ele
                          ganha respiro vertical até 44 px (o ::after de
                          ALVO_TOQUE seria cortado pelo truncate) */}
              {/* a página /<slug> só existe depois da publicação (o
                          loader dá 404 com published falso): antes disso, o
                          nome do não reivindicado fica sem link (G4) */}
              {unclaimed && profile.published !== true ? (
                <span className="block max-w-full truncate">{profile.name}</span>
              ) : (
                <a
                  href={`/${profile.slug}`}
                  className="block w-fit max-w-full truncate hover:text-gold-ink any-pointer-coarse:min-w-11 any-pointer-coarse:py-2"
                >
                  {profile.name}
                </a>
              )}
            </h2>
            {nomesDosRamos(profile.ramos) ? (
              <p className="mt-1 text-sm font-medium text-gold-ink">
                {nomesDosRamos(profile.ramos)}
              </p>
            ) : null}
            {[profile.neighborhood, profile.city, profile.state].filter(Boolean).length ? (
              <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
                {[profile.neighborhood, profile.city, profile.state].filter(Boolean).join(" — ")}
                {distancia ? (
                  <span className="font-semibold text-foreground">· {distancia}</span>
                ) : null}
              </p>
            ) : null}
            {services ? (
              <p className="mt-2 flex items-center gap-2 truncate text-sm text-muted-foreground">
                <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" /> {services}
              </p>
            ) : null}
            {temHorario.ativo && profile.shop_id && consultaveis.includes(profile) ? (
              <EtiquetaDeHorario
                estado={temHorario.estados.get(idDaLoja(profile.shop_id))}
                dia={dia}
                hoje={dia === hojeDaPlataforma()}
                agendarHref={enderecoDeAgendarComDia(profile.slug, dia, hojeDaPlataforma())}
                onTentarDeNovo={temHorario.tentarDeNovo}
                onVerAmanha={aoVerAmanha}
              />
            ) : null}
          </div>
          <div className="border-l-0 border-border md:border-l md:pl-6">
            {unclaimed ? (
              <>
                <p className="text-sm font-semibold text-gold-ink">Perfil ainda não reivindicado</p>
                <Button asChild variant="outline" className="mt-3 w-full">
                  <a href={`/reivindicar/${profile.slug}`}>
                    Este negócio é seu? Reivindicar perfil
                  </a>
                </Button>
                <a
                  href={`/remover/${profile.slug}`}
                  className="mt-2 inline-block text-sm text-muted-foreground underline hover:text-foreground any-pointer-coarse:py-3"
                >
                  Remover este estabelecimento
                </a>
              </>
            ) : profile.booking_enabled ? (
              <Button asChild className="w-full bg-gold text-gold-foreground hover:bg-gold/90">
                <a href={`/agendar/${profile.slug}`}>
                  <CalendarDays className="mr-2 h-4 w-4" aria-hidden="true" /> Agendar agora
                </a>
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                Perfil reivindicado; agenda ainda não habilitada.
              </p>
            )}
          </div>
        </article>
      </li>
    );
  });
}
