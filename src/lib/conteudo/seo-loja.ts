/**
 * Dados estruturados (schema.org) da página pública de uma empresa.
 *
 * É o que faz o Google (resultados locais, mapa) e as IAs (ChatGPT, Claude,
 * Perplexity, Gemini) entenderem a empresa: tipo de negócio, onde fica,
 * quando abre, o que oferece e por quanto. Só usa dados reais do perfil
 * público — nada inventado (sem nota/avaliação se não houver avaliações).
 */

import { situacaoDoDia } from "@/lib/agenda/expediente/horario-valido";

export type PerfilParaSeo = {
  slug: string;
  dias_especiais?: ReadonlyArray<{ dia: string; abre: string; fecha: string }>;
  name: string;
  description: string | null;
  address: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  services: Array<{
    nome?: string;
    name?: string;
    valor_centavos?: number;
    preco_tipo?: string;
    duracao_min?: number;
  }>;
  opening_hours: Record<string, unknown>;
  image_path: string | null;
  /** Link assinado atual; sem ele a foto permanente daria 404. */
  image_url?: string | null;
  booking_enabled: boolean;
  payment_methods?: string[] | null;
  ramos?: string[] | null;
  latitude?: number | null;
  longitude?: number | null;
  instagram_url?: string | null;
  facebook_url?: string | null;
  tiktok_url?: string | null;
  website_url?: string | null;
  /** UNCLAIMED: ninguém assumiu o perfil; só nome, endereço e ramo (G4). */
  claim_state?: string | null;
};

/** Ramo do Brizu → tipo mais específico do schema.org. */
const TIPO_POR_RAMO: Record<string, string> = {
  barbearia: "HairSalon",
  salao: "HairSalon",
  nails: "NailSalon",
  cilios: "BeautySalon",
  maquiagem: "BeautySalon",
  depilacao: "BeautySalon",
  micro: "BeautySalon",
  bronze: "BeautySalon",
  estetica: "BeautySalon",
  tattoo: "TattooParlor",
  clinica: "HealthAndBeautyBusiness",
  podologia: "HealthAndBeautyBusiness",
  massagem: "DaySpa",
  holistico: "DaySpa",
  academia: "ExerciseGym",
};

export function tiposDaEmpresa(ramos: string[] | null | undefined): string | string[] {
  const tipos = [...new Set((ramos ?? []).map((r) => TIPO_POR_RAMO[r]).filter(Boolean))];
  if (!tipos.length) return "LocalBusiness";
  return tipos.length === 1 ? tipos[0] : tipos;
}

const DIA: Record<string, string> = {
  mon: "Monday",
  monday: "Monday",
  seg: "Monday",
  segunda: "Monday",
  tue: "Tuesday",
  tuesday: "Tuesday",
  ter: "Tuesday",
  terca: "Tuesday",
  wed: "Wednesday",
  wednesday: "Wednesday",
  qua: "Wednesday",
  quarta: "Wednesday",
  thu: "Thursday",
  thursday: "Thursday",
  qui: "Thursday",
  quinta: "Thursday",
  fri: "Friday",
  friday: "Friday",
  sex: "Friday",
  sexta: "Friday",
  sat: "Saturday",
  saturday: "Saturday",
  sab: "Saturday",
  sabado: "Saturday",
  sun: "Sunday",
  sunday: "Sunday",
  dom: "Sunday",
  domingo: "Sunday",
};

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

export function horariosDeFuncionamento(horas: Record<string, unknown>) {
  const out: Array<Record<string, unknown>> = [];
  for (const [chave, valor] of Object.entries(horas ?? {})) {
    const dia =
      DIA[
        chave
          .normalize("NFD")
          .replace(/\p{Diacritic}/gu, "")
          .toLowerCase()
          .replace(/-feira$/, "")
      ];
    if (!dia || !valor || typeof valor !== "object") continue;
    const v = valor as Record<string, unknown>;
    if (v.closed === true) continue;
    const abre = v.open ?? v.opens_at ?? v.abre;
    const fecha = v.close ?? v.closes_at ?? v.fecha;
    if (typeof abre !== "string" || typeof fecha !== "string") continue;
    if (!HORA.test(abre) || !HORA.test(fecha)) continue;
    // a regra única do horário (F20): abertura igual ao fechamento não diz quando fecha e fica de fora. Fechar
    // antes de abrir (18:00–02:00) termina no dia seguinte e o schema.org aceita (closes menor que opens);
    // fechar às 00:00 (meia-noite) sai como 23:59, que é como o Google lê "até o fim do dia".
    const situacao = situacaoDoDia({ closed: false, opens_at: abre, closes_at: fecha });
    if (situacao.tipo === "duracao_zero" || situacao.tipo === "incompleto") continue;
    const fechamento = fecha === "00:00" ? "23:59" : fecha;
    out.push({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: dia,
      opens: abre,
      closes: fechamento,
    });
  }
  return out;
}

const PAGAMENTO: Record<string, string> = {
  dinheiro: "Dinheiro",
  cartao_credito: "Cartão de crédito",
  cartao_debito: "Cartão de débito",
  pix: "PIX",
};

function reais(centavos: number): string {
  return `R$ ${(centavos / 100).toFixed(2).replace(".", ",")}`;
}

function urlSegura(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Endereço da foto que NÃO expira (redireciona para a versão assinada atual). */
export function imagemEstavelDaLoja(origem: string, slug: string): string {
  return `${origem}/api/public/loja-imagem/${encodeURIComponent(slug)}`;
}

type Objeto = Record<string, unknown>;

function enderecoPostal(perfil: PerfilParaSeo): Objeto {
  if (!perfil.address && !perfil.city) return {};
  return {
    address: {
      "@type": "PostalAddress",
      ...(perfil.address ? { streetAddress: perfil.address } : {}),
      ...(perfil.city ? { addressLocality: perfil.city } : {}),
      ...(perfil.state ? { addressRegion: perfil.state } : {}),
      addressCountry: "BR",
    },
  };
}

export function dadosEstruturadosDaLoja(perfil: PerfilParaSeo, origem: string): [Objeto] {
  const url = `${origem}/${perfil.slug}`;
  // G4: estabelecimento não reivindicado só publica nome, endereço comercial e
  // ramo, também nos dados estruturados (mesmo que algo mais chegue aqui).
  if (perfil.claim_state === "UNCLAIMED") {
    return [
      {
        "@context": "https://schema.org",
        "@type": tiposDaEmpresa(perfil.ramos),
        "@id": `${url}#empresa`,
        name: perfil.name,
        url,
        ...enderecoPostal(perfil),
      },
    ];
  }
  const servicos = (Array.isArray(perfil.services) ? perfil.services : [])
    .filter((s): s is PerfilParaSeo["services"][number] => typeof s === "object" && s !== null)
    .map((s) => ({
      nome: (s.nome ?? s.name ?? "").trim(),
      centavos:
        typeof s.valor_centavos === "number" && s.valor_centavos > 0 ? s.valor_centavos : null,
      minimo: s.preco_tipo === "a_partir_de",
    }))
    .filter((s) => s.nome);
  const precos = servicos.map((s) => s.centavos).filter((c): c is number => c !== null);
  const sameAs = [perfil.instagram_url, perfil.facebook_url, perfil.tiktok_url, perfil.website_url]
    .map(urlSegura)
    .filter((u): u is string => !!u);
  const horarios = horariosDeFuncionamento(perfil.opening_hours);
  const pagamentos = (perfil.payment_methods ?? []).map((p) => PAGAMENTO[p]).filter(Boolean);
  const temGeo =
    typeof perfil.latitude === "number" &&
    typeof perfil.longitude === "number" &&
    Math.abs(perfil.latitude) <= 90 &&
    Math.abs(perfil.longitude) <= 180;

  const empresa: Objeto = {
    "@context": "https://schema.org",
    "@type": tiposDaEmpresa(perfil.ramos),
    "@id": `${url}#empresa`,
    name: perfil.name,
    url,
    ...(perfil.description ? { description: perfil.description } : {}),
    ...(perfil.phone ? { telephone: perfil.phone } : {}),
    ...(perfil.image_url ? { image: imagemEstavelDaLoja(origem, perfil.slug) } : {}),
    ...enderecoPostal(perfil),
    ...(temGeo
      ? {
          geo: {
            "@type": "GeoCoordinates",
            latitude: perfil.latitude,
            longitude: perfil.longitude,
          },
        }
      : {}),
    ...(horarios.length ? { openingHoursSpecification: horarios } : {}),
    ...(perfil.dias_especiais?.length
      ? {
          specialOpeningHoursSpecification: perfil.dias_especiais.map((d) => ({
            "@type": "OpeningHoursSpecification",
            validFrom: d.dia,
            validThrough: d.dia,
            opens: d.abre,
            closes: d.fecha,
          })),
        }
      : {}),
    ...(precos.length
      ? {
          priceRange:
            Math.min(...precos) === Math.max(...precos)
              ? reais(Math.min(...precos))
              : `${reais(Math.min(...precos))} – ${reais(Math.max(...precos))}`,
        }
      : {}),
    ...(pagamentos.length
      ? { paymentAccepted: pagamentos.join(", "), currenciesAccepted: "BRL" }
      : {}),
    ...(sameAs.length ? { sameAs } : {}),
    ...(servicos.length
      ? {
          hasOfferCatalog: {
            "@type": "OfferCatalog",
            name: "Serviços",
            itemListElement: servicos.slice(0, 30).map((s) => ({
              "@type": "Offer",
              itemOffered: { "@type": "Service", name: s.nome },
              ...precoDaOferta(s.centavos, s.minimo),
            })),
          },
        }
      : {}),
    ...(perfil.booking_enabled
      ? {
          potentialAction: {
            "@type": "ReserveAction",
            target: {
              "@type": "EntryPoint",
              urlTemplate: `${origem}/agendar/${encodeURIComponent(perfil.slug)}`,
              actionPlatform: [
                "https://schema.org/DesktopWebPlatform",
                "https://schema.org/MobileWebPlatform",
              ],
            },
            name: "Agendar horário",
          },
        }
      : {}),
  };

  // Sem BreadcrumbList: a página da loja é uma vitrine isolada (G1), sem trilha
  // para o diretório de estabelecimentos nem na tela nem nos dados estruturados.
  return [empresa];
}

/** "A partir de" vai como preço mínimo: o buscador não pode anunciá-lo como o preço do serviço. */
function precoDaOferta(centavos: number | null, minimo: boolean): Objeto {
  if (centavos === null) return {};
  const valor = (centavos / 100).toFixed(2);
  if (!minimo) return { price: valor, priceCurrency: "BRL" };
  return {
    priceSpecification: { "@type": "PriceSpecification", minPrice: valor, priceCurrency: "BRL" },
  };
}
