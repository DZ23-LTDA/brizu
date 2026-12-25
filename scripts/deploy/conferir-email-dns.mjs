#!/usr/bin/env node
/**
 * Pré-checagem do deploy (SOMENTE LEITURA): o domínio do remetente tem SPF, DKIM e DMARC no DNS, para
 * ninguém mandar e-mail se passando pelo Brizu. Só consulta o DNS, e só quando alguém roda
 * (docs/deploy/roteiro-de-deploy.md, 0.6d):
 *   EMAIL_FROM="Brizu <nao-responda@dominio>" node scripts/deploy/conferir-email-dns.mjs
 * DMARC com p=none (a fase de observação do roteiro) bloqueia de propósito.
 * Os nomes são os do Resend: SPF em send.<domínio>, DKIM em resend._domainkey.<domínio>. Se o registro é o
 * da NOSSA conta, quem diz é o painel do Resend (domínio "Verified").
 * Saída 0 = ok; 1 = BLOQUEADOR; 2 = não conseguiu ler.
 */
import { resolveTxt } from "node:dns/promises";
import { pathToFileURL } from "node:url";

/** O domínio de "Nome <a@dominio>" ou "a@dominio"; null se não der para saber. */
export function dominioDoRemetente(remetente) {
  return /@([a-z0-9-]+(?:\.[a-z0-9-]+)+)>?\s*$/i.exec(remetente ?? "")?.[1]?.toLowerCase() ?? null;
}

/** As marcas de um registro "a=b; c=d", com os nomes em minúsculas. Marca repetida invalida: vira {}. */
function marcas(registro) {
  const pares = registro
    .split(";")
    .map((par) => par.split("="))
    .filter((par) => par.length > 1)
    .map(([nome, ...valor]) => [nome.trim().toLowerCase(), valor.join("=").trim()]);
  const unicas = Object.fromEntries(pares);
  return Object.keys(unicas).length === pares.length ? unicas : {};
}

/** O SPF autoriza o Resend (que envia pela Amazon SES) e recusa o resto: um só "all", no fim, com ~ ou -. */
function spfForte(registro) {
  const partes = registro.trim().toLowerCase().split(/\s+/);
  const todos = partes.filter((parte) => /^[+~?-]?all$/.test(parte));
  return (
    todos.length === 1 &&
    /^[~-]all$/.test(partes.at(-1)) &&
    partes.some((parte) => /^\+?include:amazonses\.com$/.test(parte))
  );
}

/** Os problemas do DNS (lista vazia = ok). `ler(nome)` devolve os textos TXT do nome ([] se não há). */
export async function problemasDoDns(dominio, ler) {
  const problemas = [];

  const spf = (await ler(`send.${dominio}`)).filter((t) => /^v=spf1(\s|$)/i.test(t));
  if (spf.length !== 1) {
    problemas.push(`SPF: esperado 1 registro v=spf1 em send.${dominio}; achei ${spf.length}`);
  } else if (!spfForte(spf[0])) {
    problemas.push(
      `SPF: o registro de send.${dominio} precisa autorizar o Resend e terminar em ~all ou -all`,
    );
  }

  const dkim = (await ler(`resend._domainkey.${dominio}`)).filter((t) =>
    // chave pública de verdade: DER em base64, com o tamanho de uma RSA de 1024 bits ou mais
    /^MI[A-Za-z0-9+/]{150,}={0,2}$/.test(marcas(t).p ?? ""),
  );
  if (dkim.length !== 1) {
    problemas.push(`DKIM: esperada 1 chave em resend._domainkey.${dominio}; achei ${dkim.length}`);
  }

  const dmarc = (await ler(`_dmarc.${dominio}`)).filter((t) => /^v=DMARC1\s*(;|$)/i.test(t));
  if (dmarc.length !== 1) {
    problemas.push(`DMARC: esperado 1 registro em _dmarc.${dominio}; achei ${dmarc.length}`);
  } else {
    const m = marcas(dmarc[0]);
    const barra = (politica) => /^(quarantine|reject)$/i.test(politica ?? "");
    if (!barra(m.p)) problemas.push("DMARC: p precisa ser quarantine ou reject (none só observa)");
    if (m.sp !== undefined && !barra(m.sp)) {
      problemas.push("DMARC: sp deixa os subdomínios sem proteção");
    }
    if (m.pct !== undefined && m.pct !== "100") problemas.push("DMARC: pct precisa ser 100");
  }
  return problemas;
}

/** TXT de um nome; "não existe" é lista vazia, e qualquer outra falha sobe (não prova nada). */
async function lerTxt(nome) {
  try {
    return (await resolveTxt(nome)).map((partes) => partes.join(""));
  } catch (erro) {
    if (erro.code === "ENOTFOUND" || erro.code === "ENODATA") return [];
    throw erro;
  }
}

async function principal() {
  const dominio = dominioDoRemetente(process.env.EMAIL_FROM);
  if (!dominio) {
    console.error("defina EMAIL_FROM com o remetente de produção");
    return 2;
  }
  let problemas;
  try {
    problemas = await problemasDoDns(dominio, lerTxt);
  } catch (erro) {
    console.error(`não consegui ler o DNS: ${erro.message}`);
    return 2;
  }
  if (problemas.length) {
    console.error("BLOQUEADOR:\n- " + problemas.join("\n- "));
    return 1;
  }
  console.log(`ok: SPF, DKIM e DMARC publicados para ${dominio}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await principal());
}
