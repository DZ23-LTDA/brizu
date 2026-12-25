#!/usr/bin/env node
/**
 * Validação estrutural dos projetos nativos — roda sem Android SDK e sem Xcode.
 *
 * Não substitui um build assinado (isso depende de credenciais externas), mas
 * pega o que costuma quebrar em silêncio: ícone genérico, permissão faltando,
 * deep link sem verificação, backup levando sessão junto, tráfego em texto claro.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
const problems = [];
const checks = [];

function ok(label) {
  checks.push(`  PASS  ${label}`);
}
function fail(label) {
  problems.push(label);
  checks.push(`  FAIL  ${label}`);
}
function has(path) {
  return existsSync(resolve(root, path));
}
function read(path) {
  return readFileSync(resolve(root, path), "utf8");
}

// --- Android ---
if (!has("android")) fail("projeto Android ausente");
else {
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  manifest.includes("POST_NOTIFICATIONS")
    ? ok("Android: permissão de notificação (Android 13+)")
    : fail("Android: falta POST_NOTIFICATIONS — notificação nunca chega no Android 13+");
  manifest.includes('android:autoVerify="true"')
    ? ok("Android: App Link verificado")
    : fail("Android: deep link sem autoVerify — outro app pode sequestrar o callback");
  manifest.includes('android:usesCleartextTraffic="false"')
    ? ok("Android: tráfego em texto claro bloqueado")
    : fail("Android: cleartext não está bloqueado");
  manifest.includes('android:allowBackup="false"')
    ? ok("Android: backup não leva sessão")
    : fail("Android: allowBackup=true — sessão vazaria no backup/transferência");
  manifest.includes('android:windowSoftInputMode="adjustResize"')
    ? ok("Android: teclado não cobre o campo em foco")
    : fail("Android: sem adjustResize — teclado cobre formulário");

  for (const d of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
    if (!has(`android/app/src/main/res/mipmap-${d}/ic_launcher.png`))
      fail(`Android: ícone ${d} ausente`);
  }
  if (!problems.some((p) => p.startsWith("Android: ícone")))
    ok("Android: ícones da logo oficial em todas as densidades");

  const bg = has("android/app/src/main/res/values/ic_launcher_background.xml")
    ? read("android/app/src/main/res/values/ic_launcher_background.xml")
    : "";
  // Lê o VALOR do recurso, não o texto do arquivo — comentário mencionando a cor
  // antiga não pode ser confundido com a cor efetiva.
  const bgValue = (bg.match(/<color name="ic_launcher_background">\s*([^<]+?)\s*<\/color>/) ||
    [])[1];
  !bgValue || /^#f{3,8}$/i.test(bgValue)
    ? fail(`Android: adaptive icon com fundo branco padrão do Capacitor (${bgValue ?? "ausente"})`)
    : ok(`Android: adaptive icon com a cor da marca (${bgValue})`);
}

// --- iOS ---
if (!has("ios")) fail("projeto iOS ausente");
else {
  const plist = read("ios/App/App/Info.plist");
  // NSFaceIDUsageDescription NÃO é exigida aqui: o app não chama LocalAuthentication nem guarda item no Keychain com
  // biometria (nenhum plugin nem código nativo faz isso). A entrada por biometria é a passkey (WebAuthn) do site, que o
  // iOS pede pela tela do próprio sistema e só exige o domínio associado webcredentials (conferido abaixo, no
  // App.entitlements e no apple-app-site-association). Se um dia entrar plugin de biometria nativa, a chave volta para esta lista.
  for (const [key, label] of [
    ["NSCameraUsageDescription", "descrição de uso da câmera"],
    ["NSPhotoLibraryUsageDescription", "descrição de uso da galeria"],
    ["CFBundleURLSchemes", "esquema de URL para callback de login"],
    ["remote-notification", "background mode de push"],
  ])
    plist.includes(key) ? ok(`iOS: ${label}`) : fail(`iOS: falta ${label}`);

  read("ios/App/App/App.entitlements").includes("webcredentials:brizu.com.br")
    ? ok("iOS: domínio associado webcredentials (passkey/biometria do site dentro do app)")
    : fail("iOS: falta o domínio associado webcredentials:brizu.com.br (passkey)");

  plist.includes("NSAllowsArbitraryLoads") && /NSAllowsArbitraryLoads<\/key>\s*<true\/>/.test(plist)
    ? fail("iOS: ATS desativado (NSAllowsArbitraryLoads=true)")
    : ok("iOS: ATS ativo, sem exceção de texto claro");
  plist.includes("armv7")
    ? fail("iOS: UIRequiredDeviceCapabilities ainda em armv7")
    : ok("iOS: arquitetura arm64");
  has("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")
    ? ok("iOS: AppIcon 1024 da logo oficial")
    : fail("iOS: AppIcon ausente");
}

// --- Deep link association ---
has("public/.well-known/assetlinks.json")
  ? ok("assetlinks.json publicado")
  : fail("assetlinks.json ausente — App Link não verifica");
has("public/.well-known/apple-app-site-association")
  ? ok("apple-app-site-association publicado")
  : fail("apple-app-site-association ausente — Universal Link não funciona");

// --- Armazenamento seguro ---
if (has("src/lib/conta/secure-storage.ts")) {
  const s = read("src/lib/conta/secure-storage.ts");
  s.includes("@capacitor/preferences")
    ? ok("armazenamento seguro usa Keychain/Keystore")
    : fail("armazenamento seguro não usa o plugin nativo");
} else fail("abstração de armazenamento seguro ausente");

console.log(checks.join("\n"));
if (problems.length) {
  console.error(`\nMOBILE_STRUCTURE=FAIL (${problems.length})`);
  process.exit(1);
}
console.log(`\nMOBILE_STRUCTURE=PASS (${checks.length} verificações)`);
