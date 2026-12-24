#!/bin/bash
# Used by the build: the app opens its window on a virtual screen and tests itself (--check-window). If that
# fails, this says why, also as a note on the run's page.   packaging/test-window.sh <the app>
APP="$1"
LOG="$(mktemp)"
export PAPER_MAP_CACHE="$(mktemp -d)"
timeout -k 5 150 xvfb-run -a "$APP" --check-window > "$LOG" 2>&1 &
RUN=$!
PROCS=""
while kill -0 "$RUN" 2> /dev/null; do
  P="$(ps -eo pid,args | grep 'QtWebEngineProcess' | grep -v grep | sed 's/ [^ ].*QtWebEngineProcess/ QtWebEngineProcess/' | cut -c1-70)"
  [ -n "$P" ] && PROCS="$P"
  sleep 1
done
wait "$RUN"
CODE=$?
if [ "$CODE" = 0 ] && grep -q "window ok" "$LOG"; then
  echo "window ok"
  exit 0
fi
DIR="$(dirname "$(readlink -f "$(command -v "$APP")")")"
{
  echo "The window test failed (code $CODE). Its output:"
  tail -n 45 "$LOG" | cut -c1-200
  echo "Processes of its browser:"
  echo "$PROCS"
  echo "Missing libraries:"
  find "$DIR" \( -name '*.so*' -o -name QtWebEngineProcess \) -type f | while read -r f; do
    LD_LIBRARY_PATH="$DIR/_internal:$DIR/_internal/PySide6/Qt/lib" ldd "$f" 2> /dev/null | grep 'not found'
  done | sort | uniq -c | sort -rn | head -10
} > "$LOG.why" 2>&1
cat "$LOG.why"
W="$(head -c 3500 "$LOG.why")"; W="${W//'%'/%25}"; W="${W//$'\r'/}"
echo "::error title=The window did not open::${W//$'\n'/%0A}"
exit 1
