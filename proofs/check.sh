#!/usr/bin/env bash
# Checks the proofs, then replays the traces of a directory. Needs Lean in the PATH.
# Usage: check.sh <directory of the traces>
set -euo pipefail
traces=$1
cd "$(dirname "$0")"

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

echo "== Source"
# The words that skip a proof, add an axiom, or let the compiled code differ from the proven code.
if grep -nwE 'sorry|admit|native_decide|axiom|unsafe|partial|opaque|extern|implemented_by|csimp|set_option' \
  Handover.lean Handover/*.lean Replay.lean; then
  fail "a word that the proofs must not use"
fi

echo "== Build"
timeout 600 lake build

echo "== Axioms"
audit=$(mktemp -d)
{
  echo 'import Handover'
  while read -r name; do echo "#print axioms $name"; done < theorems.txt
} > "$audit/Audit.lean"
timeout 120 lake env lean -M 2048 "$audit/Audit.lean" | tr '\n' ' ' | sed "s/ '/\n'/g; s/  */ /g" > "$audit/result.txt"
echo >> "$audit/result.txt"
count=0
while read -r name; do
  line=$(grep -F "'$name' " "$audit/result.txt") || fail "no answer for $name"
  case "$line" in
    *"does not depend on any axioms"*) ;;
    *"depends on axioms: ["*)
      list=${line#*[}
      for axiom in $(echo "${list%%]*}" | tr ',' ' '); do
        case "$axiom" in
          propext | Classical.choice | Quot.sound) ;;
          *) fail "$name uses the axiom $axiom" ;;
        esac
      done
      ;;
    *) fail "unknown answer for $name: $line" ;;
  esac
  count=$((count + 1))
done < theorems.txt
[ "$count" -gt 0 ] || fail "no theorem"
echo "$count theorems use only propext, Classical.choice and Quot.sound."

echo "== Replay"
replay() {
  timeout 300 lake env lean -M 2048 --run Replay.lean "$1"
}
replay "$traces/traces.txt"

echo "== Wrong traces: the replay must refuse them"
wrong=0
for file in "$traces"/wrong-*.txt; do
  [ -e "$file" ] || fail "no wrong trace"
  status=0
  output=$(replay "$file" 2>&1) || status=$?
  [ "$status" -eq 1 ] && [[ "$output" == DIFFERENT* ]] || fail "the replay accepts $file: $output"
  wrong=$((wrong + 1))
done
echo "$wrong wrong files refused."
