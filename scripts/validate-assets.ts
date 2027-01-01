import { MARKETING_IMAGES } from "../src/data/marketing-assets.ts";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, extname } from "path";

function validateAssets() {
  console.log("🔍 Iniciando validação de ativos de marketing...");

  const urls = Object.values(MARKETING_IMAGES);
  const duplicates = urls.filter((url, index) => urls.indexOf(url) !== index);

  if (duplicates.length > 0) {
    console.error("❌ ERRO: URLs duplicadas detectadas em marketing-assets.ts:");
    duplicates.forEach((url) => console.error(`   - ${url}`));
    process.exit(1);
  }

  console.log("✅ Nenhuma URL duplicada encontrada.");

  // Detecção de uso nos componentes
  console.log("📊 Gerando relatório de uso de imagens...");
  const srcDir = join(process.cwd(), "src");
  const imageUsage: Record<string, string[]> = {};

  Object.keys(MARKETING_IMAGES).forEach((key) => {
    imageUsage[key] = [];
  });

  function scanDir(dir: string) {
    const files = readdirSync(dir);
    for (const file of files) {
      const fullPath = join(dir, file);
      if (statSync(fullPath).isDirectory()) {
        scanDir(fullPath);
      } else if ([".tsx", ".ts"].includes(extname(fullPath))) {
        const content = readFileSync(fullPath, "utf8");
        Object.keys(MARKETING_IMAGES).forEach((key) => {
          if (content.includes(`MARKETING_IMAGES.${key}`)) {
            imageUsage[key].push(fullPath.replace(process.cwd(), ""));
          }
        });
      }
    }
  }

  scanDir(srcDir);

  console.log("\n--- Relatório de Componentes vs Imagens ---");
  Object.entries(imageUsage).forEach(([key, components]) => {
    const url = MARKETING_IMAGES[key as keyof typeof MARKETING_IMAGES];
    console.log(`${key}:`);
    console.log(`  URL: ${url}`);
    if (components.length > 0) {
      console.log(`  Usada em: ${components.join(", ")}`);
    } else {
      console.log(`  ⚠️  NÃO UTILIZADA`);
    }
    console.log("");
  });

  // Validação visual de categoria (Check simples por nome de chave vs contexto na Home)
  // O usuário pediu Hero, Fade e Barbear clássico
  const expectedKeys = ["HERO_BG", "FADE_HAIRCUT", "RAZOR_SHAVE"];
  expectedKeys.forEach((key) => {
    if (!MARKETING_IMAGES[key as keyof typeof MARKETING_IMAGES]) {
      console.error(`❌ ERRO: Chave essencial ${key} ausente.`);
      process.exit(1);
    }
  });

  process.exit(0);
}

validateAssets();
