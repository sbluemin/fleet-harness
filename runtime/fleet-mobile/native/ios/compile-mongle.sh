#!/bin/sh
set -eu

# The simulator uses runtime compilation. Device builds can also run without
# Xcode's optional Metal Toolchain; keep the original MSL in the app.
output="${SCRIPT_OUTPUT_FILE_0:?}"
mkdir -p "$output"
rm -f "$output/variant0.metallib" "$output/variant1.metallib"
[ "$PLATFORM_NAME" = iphoneos ] && [ "$CONFIGURATION" = Release ] || exit 0
if ! xcrun --sdk iphoneos metal --version >/dev/null 2>&1; then
  echo 'note: Metal Toolchain unavailable; using runtime Mongle compilation.'
  exit 0
fi

for variant in 0 1; do
  air="$DERIVED_FILE_DIR/mongle$variant.air"
  xcrun --sdk iphoneos metal -x metal -std=metal3.1 -fno-fast-math \
    -mios-version-min="$IPHONEOS_DEPLOYMENT_TARGET" -DIS_QUAKER="$variant" \
    -c "$SCRIPT_INPUT_FILE_0" -o "$air"
  xcrun --sdk iphoneos metallib "$air" -o "$output/variant$variant.metallib"
done
