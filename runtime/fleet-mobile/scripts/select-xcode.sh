#!/usr/bin/env bash
# iOS 빌드 잡(mobile-release.yml distribute-ios, mobile-ios-verify.yml)이 공유하는 Xcode 선택.
#
# App Store Connect는 2027년 4월부터 iOS 27 SDK(Xcode 27) 미만으로 빌드된 업로드를 거부한다
# (ITMS-90725). 그래서 정식 릴리스 Xcode 중 메이저가 MIN_XCODE_MAJOR 이상인 가장 높은 버전을
# 고르고, 없으면 실패한다. 더 낮은 Xcode로 폴백하면 빌드는 초록불로 끝나고 업로드만
# 거부되거나(4월 이후) 경고 메일만 남는다(그 전) — 둘 다 여기서 막는다.
#
# 베타(Xcode_27.3_beta.app 같은 이름)는 숫자만으로 된 이름이 아니므로 후보에서 빠진다.
# 결과는 xcode-select와 $GITHUB_ENV의 DEVELOPER_DIR로 넘기고, 실제 iOS SDK 버전을 다시 확인한다.
set -euo pipefail

MIN_XCODE_MAJOR="${MIN_XCODE_MAJOR:-27}"

echo "Available Xcodes:"
ls -d /Applications/Xcode_*.app 2>/dev/null || true

target=$(ls -d /Applications/Xcode_*.app 2>/dev/null \
  | grep -E '/Xcode_[0-9]+(\.[0-9]+)*\.app$' \
  | awk -F'[_.]' -v min="$MIN_XCODE_MAJOR" '$2 + 0 >= min' \
  | sort -V | tail -n 1 || true)

if [ -z "$target" ]; then
  echo "::error::No Xcode ${MIN_XCODE_MAJOR}+ on this runner. App Store Connect rejects iOS builds made with an SDK older than iOS ${MIN_XCODE_MAJOR} (ITMS-90725); refusing to fall back." >&2
  exit 1
fi

echo "Selecting $target"
sudo xcode-select -s "$target/Contents/Developer"
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "DEVELOPER_DIR=$target/Contents/Developer" >> "$GITHUB_ENV"
fi
xcodebuild -version

for sdk in iphoneos iphonesimulator; do
  version=$(DEVELOPER_DIR="$target/Contents/Developer" xcrun --sdk "$sdk" --show-sdk-version)
  echo "$sdk SDK: $version"
  if [ "${version%%.*}" -lt "$MIN_XCODE_MAJOR" ]; then
    echo "::error::$target ships the $sdk $version SDK; iOS ${MIN_XCODE_MAJOR}+ is required" >&2
    exit 1
  fi
done
