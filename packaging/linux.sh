#!/bin/sh
# The Ubuntu / Debian package, from the app in "dist/Paper Lib":  sh packaging/linux.sh 0.1.0
set -eu
V="$1"
cd "$(dirname "$0")/.."
P="build/deb"
rm -rf "$P"
mkdir -p "$P/DEBIAN" "$P/opt" "$P/usr/bin" "$P/usr/share/applications" "$P/usr/share/icons/hicolor/512x512/apps"
cp -a "dist/Paper Lib" "$P/opt/paper-lib"
ln -s /opt/paper-lib/paper-lib "$P/usr/bin/paper-lib"
cp packaging/icon-512.png "$P/usr/share/icons/hicolor/512x512/apps/paper-lib.png"
mkdir -p "$P/usr/share/doc/paper-lib"
{ echo "Copyright (C) 2026 Florian Barthel"; echo "Source: https://github.com/Florian-Barthel/paper_lib"; echo; cat LICENSE; } \
  > "$P/usr/share/doc/paper-lib/copyright"
cat > "$P/usr/share/applications/paper-lib.desktop" <<END
[Desktop Entry]
Type=Application
Name=Paper Lib
Comment=Read research papers with their cited works in the margin
Exec=paper-lib
Icon=paper-lib
Categories=Office;Education;Science;
Terminal=false
END
cat > "$P/DEBIAN/control" <<END
Package: paper-lib
Version: $V
Architecture: $(dpkg --print-architecture)
Maintainer: Paper Lib <paper-lib@users.noreply.github.com>
Homepage: https://github.com/Florian-Barthel/paper_lib
Section: science
Priority: optional
Depends: libnss3, libxcomposite1, libxdamage1, libxrandr2, libxkbcommon-x11-0, libxcb-cursor0, libegl1, libgl1
Description: Paper reader and library
 Read research papers with a card for every cited work in the margin,
 take notes, and keep everything in a folder of your own.
END
chmod -R u+rwX,go+rX,go-w "$P"
dpkg-deb --root-owner-group --build "$P" "dist/Paper-Lib-$V-ubuntu.deb"
