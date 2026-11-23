// Public lookups: CEP (ViaCEP/BrasilAPI) + CNPJ (BrasilAPI). Sem chave, server-side para evitar CORS.
import { createServerFn } from "@tanstack/react-start";

const onlyDigits = (s: string) => (s || "").replace(/\D+/g, "");

export interface CepResult {
  cep: string;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  lat?: number | null;
  lng?: number | null;
}

export interface CnpjResult {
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
  .inputValidator((input: { cep: string }) => {
    const cep = onlyDigits(input?.cep || "");
    if (cep.length !== 8) throw new Error("CEP inválido (8 dígitos).");
    return { cep };
  })
  .handler(async ({ data }): Promise<CepResult> => {
    const res = await fetch(`https://brasilapi.com.br/api/cep/v2/${data.cep}`, {
      headers: { Accept: "application/json" },
    });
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
  .inputValidator((input: { cnpj: string }) => {
    const cnpj = onlyDigits(input?.cnpj || "");
    if (cnpj.length !== 14) throw new Error("CNPJ inválido (14 dígitos).");
    return { cnpj };
  })
  .handler(async ({ data }): Promise<CnpjResult> => {
    const res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${data.cnpj}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`CNPJ não encontrado (${res.status})`);
    const j = (await res.json()) as Record<string, string | null | undefined>;
    return {
      cnpj: j.cnpj ?? data.cnpj,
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
