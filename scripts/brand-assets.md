# Assets de marca — como regenerar

Todos os ícones e splashes derivam de UM arquivo: a logo oficial da marca.

```bash
python3 tools/gen-icons.py caminho/para/logo-oficial.jpg . <slug>
```

Isso gera:

- `public/brand/` — ícones do PWA (192, 512, maskable 192/512), apple-touch, favicon;
- `mobile-assets/` — mipmaps Android, adaptive icon, AppIcon iOS, splashes.

Depois copie para os projetos nativos:

```bash
for d in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  cp mobile-assets/android/mipmap-$d/*.png android/app/src/main/res/mipmap-$d/
done
cp mobile-assets/ios/AppIcon.appiconset/icon-1024.png \
   ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
```

Os PNGs de ícone/splash dos projetos NATIVOS não são versionados neste PR por peso:
são determinísticos a partir da logo oficial. Os ícones da WEB (`public/brand/`) são
versionados, porque o servidor precisa entregá-los em runtime.
