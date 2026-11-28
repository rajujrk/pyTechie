#!/bin/sh
# One packaged build, always at dist/mac-arm64/PyTechie.app. A copy still running from there (with its
# Python kernels and workers, whose script paths are inside the bundle) is stopped so the build can
# overwrite it; earlier build folders are cleared so only that one package exists.
pattern='dist/mac-arm64/PyTechie.app/Contents/'
if pgrep -f "$pattern" >/dev/null; then
  echo "Stopping the running packaged PyTechie..."
  pkill -TERM -f "$pattern"
  i=0
  while pgrep -f "$pattern" >/dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i + 1)); done
  pkill -KILL -f "$pattern" 2>/dev/null
fi
rm -rf dist dist-phase2
exit 0
