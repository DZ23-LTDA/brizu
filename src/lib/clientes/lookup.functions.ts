// CEP e CNPJ na BrasilAPI, pelo servidor (CORS). Só para quem entrou: o cadastro e as configurações
// são as únicas telas que usam, e aberto virava consulta de graça em nosso nome.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CNPJ_INVALIDO, cnpjValido, normalizarCnpj } from "@/lib/comum/cnpj";

const onlyDigits = (s: string) => (s || "").replace(/\D+/g, "");

/** 60 por hora por pessoa: cadastro com muito erro de digitação cabe; varredura não. */
async function consultar(caminho: string, userId: string): Promise<Response> {
  const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
  if (!(await checkRateLimit(`consulta-cadastral:${userId}`, 60, 3600)).allowed)
    throw new Error("Muitas consultas. Aguarde um pouco e tente de novo.");
  return fetch(`https://brasilapi.com.br/api/${caminho}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
}

interface CepResult {
  cep: string;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  lat?: number | null;
  lng?: number | null;
}

interface CnpjResult {
  cnpj: string;
  razao_social: string;
  nome_fantasia: string | null;
  email: string | null;
  telefone: string | null;
  cep: string | null;
  logradouro: string | null;
  numero: string | null;
  bairro: string | null;
  municipio: string | null;
  uf: string | null;
  cnae_principal: string | null;
  situacao: string | null;
}

export const lookupCep = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: { cep: string }) => {
    const cep = onlyDigits(input?.cep || "");
    if (cep.length !== 8) throw new Error("CEP inválido (8 dígitos).");
    return { cep };
  })
  .handler(async ({ data, context }): Promise<CepResult> => {
    const res = await consultar(`cep/v2/${data.cep}`, context.userId);
    if (!res.ok) throw new Error(`CEP não encontrado (${res.status})`);
    const j = (await res.json()) as {
      cep?: string;
      street?: string;
      neighborhood?: string;
      city?: string;
      state?: string;
      location?: { coordinates?: { latitude?: string | number; longitude?: string | number } };
    };
    return {
      cep: j.cep ?? data.cep,
      street: j.street ?? "",
      neighborhood: j.neighborhood ?? "",
      city: j.city ?? "",
      state: j.state ?? "",
      lat: j.location?.coordinates?.latitude ? Number(j.location.coordinates.latitude) : null,
      lng: j.location?.coordinates?.longitude ? Number(j.location.coordinates.longitude) : null,
    };
  });

export const lookupCnpj = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: { cnpj: string }) => {
    // texto, não só dígitos: o CNPJ alfanumérico tem letras (TEC-09)
    // valida o texto DIGITADO (caractere fora da máscara é erro) e só então normaliza
    const digitado = input?.cnpj || "";
    if (!cnpjValido(digitado)) throw new Error(CNPJ_INVALIDO);
    return { cnpj: normalizarCnpj(digitado) };
  })
  .handler(async ({ data, context }): Promise<CnpjResult> => {
    const res = await consultar(`cnpj/v1/${data.cnpj}`, context.userId);
    if (!res.ok) throw new Error(`CNPJ não encontrado (${res.status})`);
    const j = (await res.json()) as Record<string, string | null | undefined>;
    return {
      // o identificador canônico é o que a pessoa digitou (normalizado), não a
      // formatação do provedor
      cnpj: data.cnpj,
      razao_social: j.razao_social ?? "",
      nome_fantasia: j.nome_fantasia ?? null,
      email: j.email ?? null,
      telefone: j.ddd_telefone_1 ?? null,
      cep: j.cep ?? null,
      logradouro: j.logradouro ?? null,
      numero: j.numero ?? null,
      bairro: j.bairro ?? null,
      municipio: j.municipio ?? null,
      uf: j.uf ?? null,
      cnae_principal: j.cnae_fiscal_descricao ?? null,
      situacao: j.descricao_situacao_cadastral ?? null,
    };
  });
