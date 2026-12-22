#!/usr/bin/env bash
# [INPUT]: release.sh 的签名应用、架构、归档路径和 Apple 公证配置。
# [OUTPUT]: 单独公证、装订和复验每个架构的应用与镜像。保存已核验的公证缓存。
# [POS]: 由 release.sh 在启动长构建前载入。每个子任务只写所属架构的文件。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
notarize() {
  # 等待公证结束，再检查输出。避免 grep 提前退出打断凭据读取。
  local out sub_id
  out=$(xcrun notarytool submit "$1" --keychain-profile "$NOTARY_PROFILE" --wait 2>&1) || true
  printf '%s\n' "$out" >&2
  if ! grep -q "status: Accepted" <<<"$out"; then
    sub_id=$(printf '%s\n' "$out" | awk '/id:/ {print $2; exit}')
    if [[ -n "$sub_id" ]]; then
      xcrun notarytool log "$sub_id" --keychain-profile "$NOTARY_PROFILE" >&2 || true
    fi
    return 1
  fi
}

# NSH 共用构建目录。签名后，各架构只读写各自的应用和归档。
finish_macos_arch() {
  local arch="$1" TAR_FILE="$2"
  local ARCH_OUT="$ROOT_DIR/.nsh/out-$arch"
  local APP_BUNDLE="$ARCH_OUT/Sip.app"
  local APP_ZIP DMG_STAGE STAGE_KB DMG_MB
  local DMG_VER_FILE="$OUT_DIR/Sip-${NEW_VER}-macos-${arch}.dmg"
  local DMG_LATEST_FILE="$OUT_DIR/Sip-macos-${arch}.dmg"
  local -a cache_args=("$arch" "$APP_BUNDLE" "$TAR_FILE" "$DMG_VER_FILE")
  if [[ "$DO_NOTARIZE" == 1 && "${SIP_REUSE_NOTARIZED:-1}" == 1 ]] &&
     python3 -B scripts/notarized_cache.py restore "${cache_args[@]}"; then
    cp "$DMG_VER_FILE" "$DMG_LATEST_FILE"
    elapsed "[$arch] 复验应用、镜像和公证票据通过，复用已公证产物"
    return
  fi
  if [[ "$DO_NOTARIZE" == "1" ]]; then
    echo "    ↳ [arch=$arch] 提交 Apple 公证 Sip.app 并装订 (profile=$NOTARY_PROFILE)..."
    APP_ZIP="$(mktemp -d)/Sip-${arch}.zip"
    ditto -c -k --keepParent "$APP_BUNDLE" "$APP_ZIP"
    if ! notarize "$APP_ZIP"; then
      rm -f "$APP_ZIP"
      rmdir "$(dirname "$APP_ZIP")"
      return 1
    fi
    rm -rf "$(dirname "$APP_ZIP")"
    xcrun stapler staple "$APP_BUNDLE"
    xcrun stapler validate "$APP_BUNDLE"
    spctl -a -t exec -vv "$APP_BUNDLE" 2>&1
  fi

  local TAR_PID=""
  make_tar_archive() {
    if command -v pigz >/dev/null 2>&1; then
      COPYFILE_DISABLE=1 tar -I pigz -cf "$TAR_FILE.part" -C "$ARCH_OUT" Sip.app
    else
      COPYFILE_DISABLE=1 tar -czf "$TAR_FILE.part" -C "$ARCH_OUT" Sip.app
    fi
    mv "$TAR_FILE.part" "$TAR_FILE"
    elapsed "[$arch] 应用归档就绪"
  }
  wait_tar_archive() {
    if [[ -n "$TAR_PID" ]]; then
      local rc=0
      wait "$TAR_PID" || rc=$?
      TAR_PID=""
      return "$rc"
    fi
  }
  rm -f "$TAR_FILE.part"
  make_tar_archive &
  TAR_PID=$!

  DMG_STAGE="$OUT_DIR/dmg-stage-${arch}"
  rm -rf "$DMG_STAGE"
  mkdir -p "$DMG_STAGE"
  if ! (
    set -euo pipefail
    cp -R "$APP_BUNDLE" "$DMG_STAGE/Sip.app"
    ln -s /Applications "$DMG_STAGE/Applications"
    # APFS 自动估算在大应用上会低估镜像容量。为文件系统和签名预留空间。
    STAGE_KB="$(du -sk "$DMG_STAGE" | awk '{print $1}')"
    DMG_MB="$((STAGE_KB / 1024 + 128))"
    hdiutil create -size "${DMG_MB}m" -fs HFS+ -volname "Sip" -srcfolder "$DMG_STAGE" -ov -format ULFO "$DMG_VER_FILE" >/dev/null
    rm -rf "$DMG_STAGE"
    if [[ -n "$SIGN_ID" ]]; then
      codesign --force --sign "$SIGN_ID" --timestamp "$DMG_VER_FILE"
    fi
    if [[ "$DO_NOTARIZE" == "1" ]]; then
      echo "    ↳ [arch=$arch] 提交 Apple 公证 DMG 并装订..."
      notarize "$DMG_VER_FILE"
      xcrun stapler staple "$DMG_VER_FILE"
      xcrun stapler validate "$DMG_VER_FILE"
      spctl -a -t open --context context:primary-signature -v "$DMG_VER_FILE" 2>&1
    fi
  ); then
    rm -rf "$DMG_STAGE"
    wait_tar_archive || true
    rm -f "$TAR_FILE.part"
    return 1
  fi
  if ! wait_tar_archive; then
    rm -f "$TAR_FILE.part"
    return 1
  fi
  if [[ "$DO_NOTARIZE" == "1" ]]; then
    python3 -B scripts/notarized_cache.py save "${cache_args[@]}"
  fi
  cp "$DMG_VER_FILE" "$DMG_LATEST_FILE"
  elapsed "[$arch] 制镜与验证完成"
}

finish_macos_packages() {
  local i failed=0
  # 所有任务通过后才移交清单。
  for i in "${!MAC_WORKERS[@]}"; do
    if ! wait "${MAC_WORKERS[$i]}"; then
      echo "❌ [arch=${MAC_ARCHES[$i]}] 公证或打包失败" >&2
      failed=1
    fi
  done
  MAC_WORKERS=()
  if [[ "$failed" == 0 && " $SIP_MACOS_ARCHES " == *" arm64 "* ]]; then
    rm -rf "$ROOT_DIR/.nsh/out/Sip.app"
    mkdir -p "$ROOT_DIR/.nsh/out"
    cp -R "$ROOT_DIR/.nsh/out-arm64/Sip.app" "$ROOT_DIR/.nsh/out/Sip.app"
  fi
  return "$failed"
}
