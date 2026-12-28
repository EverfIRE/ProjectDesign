#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SOURCE="${1:-$ROOT/out/package/Forma3D.app}"
if [[ $# -eq 0 && -d "$ROOT/Forma3D.app" ]]; then SOURCE="$ROOT/Forma3D.app"; fi
DESTINATION="${HOME}/Applications/Forma3D.app"

if [[ ! -x "$SOURCE/Contents/MacOS/SetDefaultFormats" || ! -f "$SOURCE/Contents/Info.plist" ]]; then
  printf '找不到 macOS 应用包：%s\n' "$SOURCE" >&2
  printf '请先运行 ./Build.sh --restore，或把 .app 路径作为第一个参数传入。\n' >&2
  exit 2
fi

mkdir -p "${HOME}/Applications"
if [[ ! "$SOURCE" -ef "$DESTINATION" ]]; then
  STAGE="$(mktemp -d "$HOME/Applications/.forma-install-XXXXXX")"
  trap 'rm -rf "$STAGE"' EXIT
  ditto --rsrc "$SOURCE" "$STAGE/Forma3D.app"
  if [[ -e "$DESTINATION" ]]; then mv "$DESTINATION" "$STAGE/old.app"; fi
  if ! mv "$STAGE/Forma3D.app" "$DESTINATION"; then
    if [[ -d "$STAGE/old.app" ]]; then mv "$STAGE/old.app" "$DESTINATION"; fi
    exit 1
  fi
fi

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "$LSREGISTER" ]]; then
  "$LSREGISTER" -f "$DESTINATION" >/dev/null
fi

"$DESTINATION/Contents/MacOS/SetDefaultFormats" com.forma3d.preview "${@:2}"

printf '已安装：%s\n' "$DESTINATION"
printf '已更新所选模型格式的默认打开方式。\n'
