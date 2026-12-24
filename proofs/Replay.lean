import Handover.Model

/-!
# The replay

Reads the traces that `replay/record.ts` recorded with the real `Supervisor`, gives the same events to
the model, and compares after each event: the effects, in their order, and the timers that run.

A trace is one line `T <seed> <workers> <calls of fork that throw>`, then one line for each event:
`S <event>|<effects>|<timers that run>`. The first event is `run`.
-/

open Handover

def Handover.Purpose.show : Purpose → String
  | .start _ => "start"
  | .drain _ => "drain"
  | .stop _ => "stop"
  | .channel _ => "channel"
  | .retry _ => "retry"

/-- The text of an effect. The events and the marks have none. -/
def Handover.Obs.show : Obs → Option String
  | .forked w => s!"fork {w}"
  | .forkFailed w => s!"throw {w}"
  | .runs w v _ => s!"runs {w} {v}"
  | .located v => s!"locate {v}"
  | .locateFailed => "locate failed"
  | .gone v => s!"gone {v}"
  | .disconnect w => s!"disconnect {w}"
  | .sigterm w => s!"SIGTERM {w}"
  | .sigkill w => s!"SIGKILL {w}"
  | .armed t p => s!"arm {t} {p.show}"
  | .onReady => "ready"
  | .onReload ok replaced =>
    (if ok then "reload ok" else "reload failed") ++ (if replaced then " replaced" else "")
  | .ended code => s!"end {code}"
  | .roundOk => "round ok"
  | .roundFailed replaced => if replaced then "round failed replaced" else "round failed"
  | .crashed w => s!"crashed {w}"
  | .replaceFailed => "replace failed"
  | .startFailed => "start failed"
  | .childLog w => s!"error {w}"
  | .ev _ | .reloadStart | .roundStart | .accepted _ | .serve _ | .standIn _ | .retire _ | .stopping => none

def parseEvent (text : String) : Option Event :=
  match text.splitOn " " with
  | ["request"] => some .request
  | ["stop"] => some .stop
  | ["listening", w] => w.toNat?.map .listening
  | ["exit", w, "early"] => w.toNat?.map (.exit · true)
  | ["exit", w, "late"] => w.toNat?.map (.exit · false)
  | ["spawnError", w] => w.toNat?.map .spawnError
  | ["childError", w] => w.toNat?.map .childError
  | ["disconnected", w] => w.toNat?.map .disconnected
  | ["fire", t] => t.toNat?.map .fire
  | _ => none

/-- The new effects of the log. The end of `run()` is seen last: the recorder waits for a promise. -/
def effects (count : Nat) (s : State) : String :=
  let new := (s.log.take (s.log.length - count)).reverse.filterMap Obs.show
  let (ends, others) := new.partition (·.startsWith "end ")
  ";".intercalate (others ++ ends)

def timers (s : State) : String :=
  ",".intercalate (s.timers.map (toString ·.1))

structure Reader where
  trace : String := ""
  config : Option Config := none
  state : State := {}
  traces : Nat := 0
  steps : Nat := 0

/-- The results of the calls of `locate`, in their order: `3` (it finds the version 3), `x` (it throws) or
`-` (a replacement keeps the version in service). `g3` and `gx`: a replacement whose version is gone. -/
def readLookups (text : String) : (Nat → Option Nat) × (Nat → Bool) :=
  let calls := (text.splitOn ",").toArray
  (fun call => ((calls[call]?.getD "").replace "g" "").toNat?,
    fun call => (calls[call]?.getD "").startsWith "g")

def readTrace (r : Reader) (line : String) : Except String Reader := do
  let ["T", _, workers, throws, lookups] := line.splitOn " " | throw s!"not a trace: {line}"
  let some workers := workers.toNat? | throw s!"not a number of workers: {line}"
  let throws := (throws.splitOn ",").filterMap String.toNat?
  let (lookup, gone) := readLookups lookups
  if h : 0 < workers then
    return { r with
      trace := line, config := some ⟨workers, h, (throws.contains ·), lookup, gone⟩
      traces := r.traces + 1 }
  else throw s!"no worker: {line}"

def readStep (r : Reader) (line : String) : Except String Reader := do
  let some cfg := r.config | throw "a step before the first trace"
  let [event, expected, running] := (line.drop 2).toString.splitOn "|" | throw s!"not a step: {line}"
  let (count, state) ←
    if event == "run" then pure (0, State.init cfg)
    else
      let some e := parseEvent event | throw s!"not an event: {line}"
      unless r.state.isPossible e do throw s!"{r.trace}: not possible in the model: {event}"
      pure (r.state.log.length, r.state.step cfg e)
  let found := effects count state
  unless found == expected && timers state == running do
    throw s!"DIFFERENT\n  {r.trace}\n  event {event}\n  code  {expected} | timers {running}\n  model {found} | timers {timers state}"
  return { r with state, steps := r.steps + 1 }

def main (args : List String) : IO UInt32 := do
  let [path] := args | IO.eprintln "usage: Replay.lean <file>"; return 2
  let mut r : Reader := {}
  for line in ← IO.FS.lines path do
    if line.isEmpty then continue
    match if line.startsWith "T " then readTrace r line else readStep r line with
    | .ok next => r := next
    | .error message => IO.eprintln message; return 1
  if r.steps == 0 then IO.eprintln "no trace"; return 2
  IO.println s!"The model and the code agree: {r.traces} traces, {r.steps} events."
  return 0
