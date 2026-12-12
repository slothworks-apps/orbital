#!/bin/sh
# Regenerates the icons Windows and Linux use, from the same artwork as the
# Mac's (spec 2026-12-12-windows-and-linux-desktop-design § What the shell
# does differently off the Mac):
#
#   icon.png        512 px, the Linux package's icon and its window icon
#   icon.ico        the Windows installer's and the exe's icon
#   tray.png/@2x    the Linux tray icon, coloured
#   tray.ico        the Windows tray icon, coloured
#
# The app icon is taken from icon.icns (make-icon.sh writes that from the
# favicon); the tray from tray.svg, inked in the artwork's cyan instead of a
# template image's black — no system restyles it off the Mac, and black is
# lost on a dark taskbar or panel.
#
# Checked-in source assets, like make-icon.sh's: run by hand after the
# artwork changes, then commit what it wrote. macOS-only (sips, qlmanage).
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The favicon's light cyan (web/public/favicon.svg), legible on light and dark.
TRAY_INK="#6ed3ef"

sips -s format png -z 512 512 "$HERE/icon.icns" --out "$HERE/icon.png" >/dev/null
echo "wrote $HERE/icon.png"

ICO_PNGS=""
for SIZE in 16 24 32 48 64 128 256; do
  sips -s format png -z "$SIZE" "$SIZE" "$HERE/icon.icns" --out "$WORK/icon-$SIZE.png" >/dev/null
  ICO_PNGS="$ICO_PNGS $WORK/icon-$SIZE.png"
done
# shellcheck disable=SC2086
node "$HERE/ico.mjs" "$HERE/icon.ico" $ICO_PNGS

# qlmanage flattens onto white; mask-to-template.mjs turns the black-on-white
# render into the ink colour plus alpha.
qlmanage -t -s 512 -o "$WORK" "$HERE/tray.svg" >/dev/null
node "$HERE/mask-to-template.mjs" "$WORK/tray.svg.png" "$WORK/tray-512.png" "$TRAY_INK" >/dev/null
sips -z 32 32 "$WORK/tray-512.png" --out "$HERE/tray.png" >/dev/null
sips -z 64 64 "$WORK/tray-512.png" --out "$HERE/tray@2x.png" >/dev/null
echo "wrote $HERE/tray.png, tray@2x.png"

TRAY_PNGS=""
for SIZE in 16 20 24 32 40 48; do
  sips -z "$SIZE" "$SIZE" "$WORK/tray-512.png" --out "$WORK/tray-$SIZE.png" >/dev/null
  TRAY_PNGS="$TRAY_PNGS $WORK/tray-$SIZE.png"
done
# shellcheck disable=SC2086
node "$HERE/ico.mjs" "$HERE/tray.ico" $TRAY_PNGS
