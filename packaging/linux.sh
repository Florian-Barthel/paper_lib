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
Depends: libasound2t64 | libasound2, libdbus-1-3, libdrm2, libegl1, libfontconfig1, libgbm1, libgcc-s1, libgl1, libnss3, libstdc++6, libwayland-client0, libwayland-cursor0, libwayland-egl1, libwayland-server0, libxcb-cursor0, libxcb-dri3-0, libxcb-icccm4, libxcb-image0, libxcb-keysyms1, libxcb-randr0, libxcb-render-util0, libxcb-shape0, libxcb-xkb1, libxcb1, libxcomposite1, libxdamage1, libxkbcommon-x11-0, libxkbfile1, libxrandr2, libxtst6
Description: Paper reader and library
 Read research papers with a card for every cited work in the margin,
 take notes, and keep everything in a folder of your own.
END
# Ubuntu 24.04 and later let only programs with an AppArmor profile use the sandbox that Qt's browser runs
# web pages in; older ones do not know such profiles
cat > "$P/opt/paper-lib/apparmor-profile" <<END
abi <abi/4.0>,
include <tunables/global>
profile paper-lib /opt/paper-lib/{paper-lib,_internal/PySide6/Qt/libexec/QtWebEngineProcess} flags=(unconfined) {
  userns,
  include if exists <local/paper-lib>
}
END
cat > "$P/DEBIAN/postinst" <<'END'
#!/bin/sh
set -e
if [ "$1" = configure ] && [ -e /etc/apparmor.d/abi/4.0 ]; then
  cp /opt/paper-lib/apparmor-profile /etc/apparmor.d/paper-lib
  if [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser > /dev/null; then
    apparmor_parser -r -T -W /etc/apparmor.d/paper-lib || true
  fi
fi
END
cat > "$P/DEBIAN/prerm" <<'END'
#!/bin/sh
set -e
if [ "$1" = remove ] && [ -e /etc/apparmor.d/paper-lib ]; then
  if command -v apparmor_parser > /dev/null; then apparmor_parser -R /etc/apparmor.d/paper-lib 2> /dev/null || true; fi
  rm -f /etc/apparmor.d/paper-lib
fi
END
chmod -R u+rwX,go+rX,go-w "$P"
chmod 755 "$P/DEBIAN/postinst" "$P/DEBIAN/prerm"
dpkg-deb --root-owner-group --build "$P" "dist/Paper-Lib-$V-ubuntu.deb"
