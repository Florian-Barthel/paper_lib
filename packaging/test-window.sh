#!/bin/bash
# Used by the build: opens the app's window on a virtual screen and checks that it is up and that its built-in
# browser runs. If not, it says why, also as a note on the run's page.   packaging/test-window.sh <the app>
APP="$1"
LOG="$(mktemp)"
export PAPER_MAP_CACHE="$(mktemp -d)"
xvfb-run -a "$APP" > "$LOG" 2>&1 &
ok() {
  curl -s -m 5 http://127.0.0.1:8766/api/settings | grep version > /dev/null &&
    pgrep -f "QtWebEngineProcess.*--type=renderer" > /dev/null
}
for _ in $(seq 60); do
  if ok; then
    sleep 5                                  # still there a moment later, and it can be brought to the front
    if ok && curl -s -m 10 -X POST http://127.0.0.1:8766/api/app/show | grep ok > /dev/null; then
      echo "window ok"
      exit 0
    fi
    break
  fi
  sleep 1
done
DIR="$(dirname "$(readlink -f "$(command -v "$APP")")")"
{
  echo "The window did not open. Processes: $(pgrep -af 'paper-lib|QtWebEngine' | cut -c1-120 | head -5)"
  echo "Missing libraries:"
  find "$DIR" -name '*.so*' -type f -o -name QtWebEngineProcess -type f | while read -r f; do
    LD_LIBRARY_PATH="$DIR/_internal:$DIR/_internal/PySide6/Qt/lib" ldd "$f" 2> /dev/null | grep 'not found'
  done | sort | uniq -c | sort -rn | head -15
  echo "Last lines of its output:"
  tail -n 25 "$LOG"
} > "$LOG.why" 2>&1
cat "$LOG.why"
W="$(head -c 3500 "$LOG.why")"; W="${W//'%'/%25}"; W="${W//$'\r'/}"
echo "::error title=The window did not open::${W//$'\n'/%0A}"
exit 1
