/**
 * Limpa UMA VEZ as fotos que já estavam guardadas: tira localização, aparelho e miniatura embutida (item 1.178 do roteiro).
 *
 *   node scripts/cutover/limpar-fotos-antigas.mjs           só mostra o que faria
 *   node scripts/cutover/limpar-fotos-antigas.mjs --aplicar regrava as fotos limpas no mesmo caminho
 *
 * Lê SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY do ambiente. Pode rodar de novo: foto limpa não é regravada.
 * Sai com 1 se alguma foto não pôde ser limpa; cada uma aparece com o caminho, para ser enviada de novo ou apagada.
 */
import { createClient } from "@supabase/supabase-js";
import { fotoEmUso } from "../../src/lib/loja/onde-ha-foto.ts";
import { limparMetadados } from "../../src/lib/media/limpar-metadados.ts";

const BALDES = ["shop-assets", "catalog-media", "blog-covers", "before-after"];
const PAGINA = 100;
const UM_DIA = 24 * 60 * 60 * 1000;

const aplicar = process.argv.includes("--aplicar");
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Faltam SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no ambiente.");
  process.exit(2);
}
const banco = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

async function* arquivos(balde, pasta = "") {
  for (let inicio = 0; ; inicio += PAGINA) {
    const { data, error } = await banco.storage
      .from(balde)
      .list(pasta, { limit: PAGINA, offset: inicio, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`${balde}/${pasta}: ${error.message}`);
    for (const item of data) {
      const caminho = pasta ? `${pasta}/${item.name}` : item.name;
      if (item.id) yield { caminho, criado: item.created_at, dados: item.metadata ?? {} };
      else yield* arquivos(balde, caminho);
    }
    if (data.length < PAGINA) return;
  }
}

const total = { vistas: 0, limpas: 0, semUso: 0, falhas: 0 };
const falhou = (balde, caminho, motivo) => {
  total.falhas++;
  console.error(`NÃO LIMPA ${balde}/${caminho}: ${motivo}`);
};

for (const balde of BALDES) {
  for await (const { caminho, criado, dados } of arquivos(balde)) {
    total.vistas++;
    // não apaga: foto sem uso não abre para o público (o balde é privado), e a lista fica para uma pessoa decidir
    if (balde === "shop-assets" && Date.parse(criado) < Date.now() - UM_DIA) {
      try {
        if (!(await fotoEmUso(banco, caminho))) {
          total.semUso++;
          console.log(`SEM USO ${balde}/${caminho}`);
        }
      } catch (e) {
        falhou(balde, caminho, e.message);
      }
    }
    const { data, error } = await banco.storage.from(balde).download(caminho);
    if (error) {
      falhou(balde, caminho, error.message);
      continue;
    }
    const antes = new Uint8Array(await data.arrayBuffer());
    let depois;
    try {
      depois = limparMetadados(antes);
    } catch (e) {
      falhou(balde, caminho, e.message);
      continue;
    }
    if (Buffer.compare(antes, depois) === 0) continue;
    console.log(`COM METADADOS ${balde}/${caminho}`);
    if (aplicar) {
      const { error: erro } = await banco.storage.from(balde).upload(caminho, depois, {
        contentType: dados.mimetype,
        cacheControl: /max-age=(\d+)/.exec(dados.cacheControl ?? "")?.[1] ?? "3600",
        upsert: true,
      });
      if (erro) {
        falhou(balde, caminho, erro.message);
        continue;
      }
    }
    total.limpas++;
  }
}
console.log(
  `${aplicar ? "FEITO" : "SÓ LEITURA"}: ${total.vistas} fotos vistas, ${total.limpas} com metadados, ` +
    `${total.semUso} sem uso, ${total.falhas} não limpas`,
);
process.exitCode = total.falhas ? 1 : 0;
