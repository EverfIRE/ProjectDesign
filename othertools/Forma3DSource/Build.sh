#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [[ "${1:-}" == "--restore" || ! -d node_modules ]]; then
  npm ci --no-audit --no-fund
fi
node tools/build.mjs

RID="${FORMA_RID:-osx-arm64}"
SELF_CONTAINED="${FORMA_SELF_CONTAINED:-true}"
rm -rf out/package
dotnet publish app -f net9.0 -c Release -r "$RID" --self-contained "$SELF_CONTAINED" \
  -p:PublishReadyToRun=false -o out/package/App
cp README.md out/package/README.md
if [[ "$SELF_CONTAINED" == true ]]; then
  node --input-type=module - "$RID" <<'NODE'
import {copyFileSync,existsSync,mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
const read = file => JSON.parse(readFileSync(file,'utf8'))
const roots = Object.keys(read('app/obj/project.assets.json').packageFolders)
for(const {name,version} of read('out/package/App/Forma3D.runtimeconfig.json').runtimeOptions.includedFrameworks) {
  const pkg = name.toLowerCase()+'.runtime.'+process.argv[2]
  const source = roots.map(root=>join(root,pkg,version)).find(existsSync)
  const target = join('out/package/App/Notices',name)
  mkdirSync(target,{recursive:true})
  for(const file of ['LICENSE.TXT','THIRD-PARTY-NOTICES.TXT']) {
    if(existsSync(join(source,file))) copyFileSync(join(source,file),join(target,file))
  }
}
NODE
fi

if [[ "$RID" == osx-* ]]; then
  APP="out/package/Forma3D.app"
  SWIFTC="${SWIFTC:-$(command -v swiftc || true)}"
  if [[ -z "$SWIFTC" ]] && command -v xcrun >/dev/null 2>&1; then
    SWIFTC="$(xcrun --find swiftc)"
  fi
  if [[ -z "$SWIFTC" ]]; then
    echo 'macOS 构建需要 swiftc（安装 Xcode Command Line Tools）。' >&2
    exit 2
  fi
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cp -R out/package/App/. "$APP/Contents/Resources/"
  ARCH=arm64
  if [[ "$RID" == osx-x64 ]]; then ARCH=x86_64; fi
  "$SWIFTC" -target "$ARCH-apple-macos12.0" mac/Forma3DApp.swift -framework Cocoa -framework WebKit -o "$APP/Contents/MacOS/Forma3D"
  "$SWIFTC" -target "$ARCH-apple-macos12.0" mac/SetDefaultFormats.swift -framework CoreServices -o "$APP/Contents/MacOS/SetDefaultFormats"
  cp Install-mac.sh out/package/
  chmod +x "$APP/Contents/MacOS/Forma3D"
  cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>Forma 3D</string>
  <key>CFBundleName</key><string>Forma 3D</string>
  <key>CFBundleIdentifier</key><string>com.forma3d.preview</string>
  <key>CFBundleVersion</key><string>1.9.1</string>
  <key>CFBundleShortVersionString</key><string>1.9.1</string>
  <key>CFBundleExecutable</key><string>Forma3D</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMultipleInstancesProhibited</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key><string>3D model</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>CFBundleTypeExtensions</key>
      <array><string>glb</string><string>gltf</string><string>vrm</string><string>fbx</string><string>obj</string><string>dae</string><string>3ds</string><string>usd</string><string>usda</string><string>usdc</string><string>usdz</string><string>wrl</string><string>vrml</string><string>kmz</string><string>step</string><string>stp</string><string>iges</string><string>igs</string><string>brep</string><string>ifc</string><string>3dm</string><string>stl</string><string>3mf</string><string>amf</string><string>dxf</string><string>ply</string><string>pcd</string><string>xyz</string><string>vtk</string><string>vtp</string><string>drc</string><string>vox</string><string>bvh</string><string>md2</string><string>md3</string><string>md5mesh</string><string>mdc</string><string>mdl</string><string>smd</string><string>iqm</string><string>ms3d</string><string>x</string><string>b3d</string><string>pmx</string><string>mesh</string><string>off</string><string>lwo</string><string>lws</string><string>lxo</string><string>ase</string><string>ac</string><string>ac3d</string><string>assbin</string><string>cob</string><string>scn</string><string>nff</string><string>ndo</string><string>ogex</string><string>q3o</string><string>q3s</string><string>sib</string><string>xgl</string><string>zgl</string><string>hmp</string></array>
    </dict>
    <dict>
      <key>CFBundleTypeName</key><string>Unreal Engine Asset</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>CFBundleTypeExtensions</key><array><string>uasset</string></array>
    </dict>
  </array>
</dict>
</plist>
PLIST
  plutil -lint "$APP/Contents/Info.plist"
  # Keep only the native application in the release archive. Its Resources
  # directory already includes the complete self-contained runtime.
  (cd out/package && zip -q -r -FS "../Forma3D-macOS-$ARCH.zip" Forma3D.app Install-mac.sh README.md -x '*/.DS_Store')
fi

printf 'Built Forma 3D for %s\n' "$RID"
printf 'Run: %s\n' "out/package/App/Forma3D <model-file>"
