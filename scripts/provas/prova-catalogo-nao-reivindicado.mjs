// Prova HTTP (PostgREST local) do catálogo NÃO reivindicado, migração
// 20261124002200: o que o visitante (anon) recebe de fato pela API, não pelo
// SQL. A prova SQL (tests/sql/catalogo-comportamento.sql e
// tests/sql/remocao-do-catalogo.sql) não passa pelo PostgREST.
//   1. a visão escopada e a busca devolvem, do perfil não reivindicado, só
//      nome, endereço comercial (endereço, bairro, cidade, UF) e ramo: sem
//      foto, descrição, serviços, horários, profissionais, pagamento,
//      comodidades, redes, telefone nem coordenadas;
//   2. o anon não lê o pré-cadastro, não lê os pedidos de remoção e não chama
//      a função de remoção;
//   3. a remoção (pelo service_role, como o servidor) tira o perfil da API na
//      hora.
// Só fala com o Supabase LOCAL (recusa outro host); lê as chaves do .env.local
// da raiz do projeto e nunca imprime chave nem token. Cria um pré-cadastro de
// teste e apaga tudo no fim. Saída 0 = todas passaram.
//   node scripts/provas/prova-catalogo-nao-reivindicado.mjs
import fs from "node:fs";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const lerEnv = (f) =>
  Object.fromEntries(
    fs
      .readFileSync(f, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => {
        const i = l.indexOf("=");
        return [
          l.slice(0, i),
          l
            .slice(i + 1)
            .trim()
            .replace(/^"|"$/g, ""),
        ];
      }),
  );
const app = lerEnv(`${RAIZ}.env.local`);
const URL_ = app.SUPABASE_URL;
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(URL_))
  throw new Error("não é o Supabase local");
const ANON = app.SUPABASE_PUBLISHABLE_KEY;
const SR = app.SUPABASE_SERVICE_ROLE_KEY;
if (!ANON || !SR) throw new Error("faltam as chaves locais no .env.local");

let falhas = 0;
const confere = (ok, msg) => {
  console.log(`${ok ? "OK  " : "FALHA"} ${msg}`);
  if (!ok) falhas += 1;
};

async function rest(chave, caminho, { method = "GET", body, prefer } = {}) {
  const r = await fetch(`${URL_}/rest/v1/${caminho}`, {
    method,
    headers: {
      apikey: chave,
      authorization: `Bearer ${chave}`,
      "content-type": "application/json",
      ...(prefer ? { prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const texto = await r.text();
  let dados = null;
  try {
    dados = texto ? JSON.parse(texto) : null;
  } catch {
    dados = texto;
  }
  return { status: r.status, dados };
}

const sufixo = crypto.randomBytes(4).toString("hex");
const slug = `teste-anon-postgrest-${sufixo}`;
const nome = `Teste Anon Postgrest ${sufixo}`;
let importacao = null;
let perfil = null;

/** Só nome, endereço comercial e ramo; todo o resto vazio. */
function soDadosComerciais(item) {
  const vazio = (v) => v === null || v === undefined;
  const lista = (v) => Array.isArray(v) && v.length === 0;
  const objeto = (v) => v && typeof v === "object" && Object.keys(v).length === 0;
  return (
    item.name === nome &&
    item.address === "Rua Comercial Teste, 10" &&
    item.neighborhood === "Centro Teste" &&
    item.city === "Cidade Teste Anon" &&
    item.state === "ZZ" &&
    Array.isArray(item.ramos) &&
    item.ramos.join() === "barbearia" &&
    item.claim_state === "UNCLAIMED" &&
    vazio(item.description) &&
    vazio(item.image_path) &&
    vazio(item.phone) &&
    vazio(item.latitude) &&
    vazio(item.longitude) &&
    vazio(item.instagram_url) &&
    vazio(item.facebook_url) &&
    vazio(item.tiktok_url) &&
    vazio(item.website_url) &&
    lista(item.services) &&
    lista(item.professionals) &&
    lista(item.payment_methods) &&
    lista(item.amenities) &&
    lista(item.social_links) &&
    objeto(item.opening_hours)
  );
}

try {
  // semente (service_role, como o importador)
  const usuario = await rest(SR, "profiles?select=id&limit=1");
  const dono = usuario.dados?.[0]?.id;
  if (!dono) throw new Error("pré-condição: é preciso um usuário no banco local");
  const imp = await rest(SR, "marketplace_imports", {
    method: "POST",
    prefer: "return=representation",
    body: {
      created_by: dono,
      filename: `teste-${sufixo}.csv`,
      vertical: "BARBER",
      source: "manual",
    },
  });
  importacao = imp.dados?.[0]?.id;
  if (!importacao) throw new Error(`não criou a importação de teste (${imp.status})`);
  const pre = await rest(SR, "pre_registered_businesses", {
    method: "POST",
    prefer: "return=representation",
    body: {
      import_id: importacao,
      source: "teste",
      source_url: `https://teste.invalid/anon/${sufixo}`,
      slug,
      status: "INVITED",
      readiness: "READY",
      identity_classification: "UNIQUE",
      record_hash: crypto.createHash("sha256").update(slug).digest("hex"),
      name: nome,
      normalized_name: nome.toLowerCase(),
      description: "Descrição importada que não pode aparecer",
      address: "Rua Comercial Teste, 10",
      neighborhood: "Centro Teste",
      city: "Cidade Teste Anon",
      state: "ZZ",
      latitude: -23.5,
      longitude: -46.6,
      services: [{ nome: "Navalhadoexclusivo", valor_centavos: 4000 }],
      professionals: [{ nome: "Pessoa Profissional Teste" }],
      opening_hours: { seg: "09:00-18:00" },
      media: [
        {
          storage_path: "catalog-media/x/capa-anon.jpg",
          storage_status: "READY",
          license_status: "APPROVED",
          brand_review_status: "APPROVED_NO_THIRD_PARTY_BRAND",
        },
      ],
      catalog_classification: "READY_FOR_CATALOG",
      provenance_status: "APPROVED",
      catalog_visible: true,
      vertical: "BARBER",
    },
  });
  perfil = pre.dados?.[0]?.id;
  if (!perfil) throw new Error(`não criou o pré-cadastro de teste (${pre.status})`);

  // 1. a visão escopada, como anon
  const visao = await rest(ANON, `barber_catalog_profiles_scoped?slug=eq.${slug}&select=*`);
  confere(
    visao.status === 200 && Array.isArray(visao.dados) && visao.dados.length === 1,
    `anon lê o perfil não reivindicado pela visão (${visao.status})`,
  );
  confere(
    visao.dados?.length === 1 && soDadosComerciais(visao.dados[0]),
    "a visão entrega só nome, endereço comercial e ramo",
  );

  // 1b. a busca, como anon
  const busca = await rest(ANON, "rpc/search_barber_catalog", {
    method: "POST",
    body: {
      _query: nome,
      _state: "ZZ",
      _city: null,
      _neighborhood: null,
      _service: null,
      _availability: null,
      _page: 0,
      _page_size: 24,
    },
  });
  const item = busca.dados?.items?.find((i) => i.pre_registration_id === perfil);
  confere(busca.status === 200 && Boolean(item), `anon acha o perfil pela busca (${busca.status})`);
  confere(
    Boolean(item) && soDadosComerciais(item),
    "a busca entrega só nome, endereço comercial e ramo",
  );
  const porServico = await rest(ANON, "rpc/search_barber_catalog", {
    method: "POST",
    body: {
      _query: "Navalhadoexclusivo",
      _state: null,
      _city: null,
      _neighborhood: null,
      _service: null,
      _availability: null,
      _page: 0,
      _page_size: 48,
    },
  });
  confere(
    porServico.status === 200 &&
      !porServico.dados?.items?.some((i) => i.pre_registration_id === perfil),
    "o serviço importado não aparece nem pela busca de texto",
  );

  // 2. o que o anon NÃO alcança
  const tabela = await rest(
    ANON,
    `pre_registered_businesses?slug=eq.${slug}&select=id,description`,
  );
  confere(
    tabela.status >= 400 || (Array.isArray(tabela.dados) && tabela.dados.length === 0),
    `anon não lê o pré-cadastro (${tabela.status})`,
  );
  const pedidos = await rest(ANON, "catalog_removal_requests?select=id&limit=1");
  confere(pedidos.status >= 400, `anon não lê os pedidos de remoção (${pedidos.status})`);
  const direto = await rest(ANON, "rpc/brizu_pedir_remocao_do_catalogo", {
    method: "POST",
    body: { _slug: slug, _motivo: null, _contato: null, _consentimento: false },
  });
  confere(direto.status >= 400, `anon não chama a remoção direto (${direto.status})`);
  const aindaVisivel = await rest(
    ANON,
    `barber_catalog_profiles_scoped?slug=eq.${slug}&select=slug`,
  );
  confere(aindaVisivel.dados?.length === 1, "a chamada recusada do anon não tirou o perfil");

  // 3. a remoção (como o servidor) tira da API na hora
  const remocao = await rest(SR, "rpc/brizu_pedir_remocao_do_catalogo", {
    method: "POST",
    body: { _slug: slug, _motivo: "prova", _contato: null, _consentimento: false },
  });
  confere(
    remocao.status === 200 &&
      typeof remocao.dados?.id === "string" &&
      remocao.dados?.efeito === "removido",
    `o servidor pede a remoção (${remocao.status})`,
  );
  const depois = await rest(ANON, `barber_catalog_profiles_scoped?slug=eq.${slug}&select=slug`);
  confere(
    depois.status === 200 && Array.isArray(depois.dados) && depois.dados.length === 0,
    "depois do pedido o perfil some da API",
  );
} finally {
  if (perfil) {
    // 4. o servidor não apaga pedidos pela API (só lê a tabela)
    const apagar = await rest(SR, `catalog_removal_requests?slug=eq.${slug}`, {
      method: "DELETE",
    });
    confere(apagar.status >= 400, `o servidor não apaga pedidos pela API (${apagar.status})`);
    await rest(SR, `pre_registered_businesses?id=eq.${perfil}`, { method: "DELETE" });
    // o pedido de prova (que sobrevive ao pré-cadastro) sai direto no banco
    // LOCAL; se o docker falhar, só avisa (o resultado das provas não muda)
    try {
      execFileSync("docker", [
        "exec",
        "brizu-supabase-db",
        "psql",
        "-X",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-qAt",
        "-c",
        `DELETE FROM public.catalog_removal_requests WHERE slug = '${slug}'`,
      ]);
    } catch (e) {
      console.warn(`AVISO: pedido de prova ${slug} não apagado: ${e.message}`);
    }
  }
  if (importacao) await rest(SR, `marketplace_imports?id=eq.${importacao}`, { method: "DELETE" });
}

console.log(falhas === 0 ? "TODAS PASSARAM" : `${falhas} FALHA(S)`);
process.exit(falhas === 0 ? 0 : 1);
