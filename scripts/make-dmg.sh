#!/bin/sh
# Builds the .app with electron-builder, then wraps it in a DMG with hdiutil.
#
# 签名/公证分三档，由环境变量决定（本机与 CI 共用这一条路径）：
#   1. 无凭据           → electron-builder 不签名，这里补一次 **ad-hoc 签名**（arm64 上至少得是有效签名）
#   2. SIGN_IDENTITY    → 用该 Developer ID 证书签名
#   3. 三件套齐全        → 签完再 notarytool 公证 + stapler 装订（用户双击直接开，不再警告）
#      NOTARY_APPLE_ID / NOTARY_PASSWORD / NOTARY_TEAM_ID
#
# 文件名一律用 ASCII：中文文件名在 CI（C locale）里会被 hdiutil 吃掉变成 "yyds."。
set -e
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
SLUG=$(node -p "require('./package.json').name")
OUT="release/${SLUG}-${VERSION}-arm64.dmg"

npx electron-vite build

if [ -n "$SIGN_IDENTITY" ]; then
  echo "签名：$SIGN_IDENTITY"
  npx electron-builder --mac dir --arm64 -c.mac.identity="$SIGN_IDENTITY"
else
  echo "签名：无 Developer ID，构建后再做 ad-hoc 签名"
  npx electron-builder --mac dir --arm64 -c.mac.identity=null
fi

APP=$(ls -d release/mac-arm64/*.app | head -1)
[ -n "$APP" ] || { echo "没找到 .app"; exit 1; }

if [ -z "$SIGN_IDENTITY" ]; then
  codesign --force --deep --sign - "$APP"
fi
codesign --verify --deep --strict "$APP" && echo "签名校验通过"

STAGE="release/dmg-stage"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"

rm -f "$OUT"
hdiutil create -volname "yyds-drama-studio" -srcfolder "$STAGE" -ov -format UDZO -fs HFS+ "$OUT" >/dev/null
rm -rf "$STAGE"
echo "built $OUT"

if [ -n "$NOTARY_APPLE_ID" ] && [ -n "$NOTARY_PASSWORD" ] && [ -n "$NOTARY_TEAM_ID" ]; then
  echo "公证：提交给 Apple（通常 1–5 分钟）"
  xcrun notarytool submit "$OUT" \
    --apple-id "$NOTARY_APPLE_ID" \
    --password "$NOTARY_PASSWORD" \
    --team-id "$NOTARY_TEAM_ID" \
    --wait
  xcrun stapler staple "$OUT"
  xcrun stapler validate "$OUT"
  echo "公证完成，票据已装订到 dmg"
else
  echo "跳过公证：未提供 NOTARY_APPLE_ID / NOTARY_PASSWORD / NOTARY_TEAM_ID"
fi
