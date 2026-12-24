/-!
# Model of `src/supervisor.ts`

An executable model of the class `Supervisor`. Each function has the name of the code that it follows. The
JavaScript code waits for promises: here, the state keeps who waits for which process, and one event
runs everything up to the next wait.

## What the model assumes

- One event runs alone: all its microtasks end before the next event. The code never waits inside an
  event, except for a process or for a timer.
- `node:cluster`, `child_process` and the kernel give the events of the type `Event`, and only when
  `State.isPossible` is true. For example, a process that listened never gives a spawn error, and a
  dead process gives no event.
- A version is a number. `Config.lookup` and `Config.gone` give the result of each call of `locate`, and can
  be anything: a new version at each call, an error, or a version in service that does not exist any more.
  The model does not see `start.ts`, which makes a directory of this version, nor a change of the files in
  this directory.
- A signal has no effect by itself: the exit is a separate event, that can come later or never.
- The timers can end in any order. The model has no clock, so it proves nothing about durations.
- "Listening" and "alive" are what the supervisor was told. The model does not see the connections, the
  requests, `preload.ts`, the PID file or the signals of `start.ts`.
- The theorems say what never happens. They do not say that a start, a reload or a stop ends.
- The messages of a process are not in the model. They only change the text of an error: "no good answer
  on the health check" in place of "it does not listen". With `--health`, `node:cluster` gives
  `listening` later, after a good answer: for the supervisor, it is the same event.

## The log

The state has a log of all the events and effects, newest first. The transitions never read it: the
theorems use it, and the replay compares it with the effects of the real code.
-/

namespace Handover

/-- What can happen to the supervisor. A process has the number of its call to `fork`, from 0. -/
inductive Event where
  /-- `reload()`, from SIGHUP. -/
  | request
  /-- `stop()`, from SIGTERM or SIGINT. -/
  | stop
  | listening (w : Nat)
  /-- `early`: less than `RETRY_DELAY` after the process listens. -/
  | exit (w : Nat) (early : Bool)
  /-- The system could not run the binary: `error`, and there is no process ID. -/
  | spawnError (w : Nat)
  /-- Another `error` of a process that has an ID. -/
  | childError (w : Nat)
  /-- The process leaves the cluster by itself: `isConnected()` becomes false. -/
  | disconnected (w : Nat)
  /-- The timer `t` ends. -/
  | fire (t : Nat)
  deriving DecidableEq, Repr

/-- The role of a timer. -/
inductive Purpose where
  | start (w : Nat)
  | drain (w : Nat)
  | stop (w : Nat)
  /-- The wait between SIGTERM and `disconnect()`, for a process that is still in the cluster. -/
  | channel (w : Nat)
  /-- The wait of a `#replaceOne`, with the generation that it read. -/
  | retry (generation : Nat)
  deriving DecidableEq, Repr

/-- Why a process runs its version. -/
inductive Origin where
  /-- The first start, or a round of a reload: the version that its `locate()` found. -/
  | round
  /-- A replacement: the version in service. -/
  | replacement
  /-- A replacement, when the version in service does not exist any more: what `locate()` found then. -/
  | fallback
  deriving DecidableEq, Repr

/-- One entry of the log. -/
inductive Obs where
  | ev (e : Event)
  -- Effects that the replay compares with the real code.
  | forked (w : Nat)
  /-- `fork()` throws. -/
  | forkFailed (w : Nat)
  /-- The call number `w` of `fork` gets the version `v`. -/
  | runs (w v : Nat) (origin : Origin)
  /-- `locate()` gives the version `v` to a start of all the processes. -/
  | located (v : Nat)
  /-- `locate()` throws. -/
  | locateFailed
  /-- For a replacement, `locate()` finds that the version in service, `v`, does not exist any more. -/
  | gone (v : Nat)
  | disconnect (w : Nat)
  | sigterm (w : Nat)
  | sigkill (w : Nat)
  | armed (t : Nat) (p : Purpose)
  | onReady
  /-- The result of a reload. `replaced`: after a failure, a process in service started during the reload. -/
  | onReload (ok replaced : Bool)
  /-- `run()` resolves. -/
  | ended (code : Nat)
  -- Messages of the log of the real code. The replay compares them too.
  | roundOk
  | roundFailed (replaced : Bool)
  | crashed (w : Nat)
  | replaceFailed
  | startFailed
  | childLog (w : Nat)
  -- Marks for the theorems. The real code shows nothing at these points.
  /-- A reload starts, with its first round. -/
  | reloadStart
  /-- One round of a reload starts. -/
  | roundStart
  /-- `v` enters `#version`: a start of all the processes succeeded. -/
  | accepted (v : Nat)
  /-- The process enters `#active`: it is in service. -/
  | serve (w : Nat)
  /-- The process enters `#standIns`: it serves the app until the last code starts again. -/
  | standIn (w : Nat)
  /-- `#retire` starts for this process. -/
  | retire (w : Nat)
  /-- `#stopping` becomes true: a full stop starts. -/
  | stopping
  deriving DecidableEq, Repr

structure Config where
  workers : Nat
  pos : 0 < workers
  /-- `throws k`: the call number `k` of `fork` throws. The theorems hold for every function. -/
  throws : Nat → Bool
  /-- `lookup k`: the version that the call number `k` of `locate` finds when it follows the link, or
  `none` when it throws. The link can change at any time: the theorems hold for every function. -/
  lookup : Nat → Option Nat
  /-- `gone k`: at the call number `k` of `locate`, the version in service does not exist any more. -/
  gone : Nat → Bool

/-- What `run()` and `reload()` wait for. -/
inductive Main where
  | idle
  /-- In `#startAll`: the processes of `batch` listened, and it waits for `current`. -/
  | starting (batch : List Nat) (current : Nat)
  deriving DecidableEq, Repr

structure State where
  /-- Number of calls to `fork`. -/
  forks : Nat := 0
  /-- Number of calls to `locate`. -/
  lookups : Nat := 0
  /-- `version` in `run` and `#replaceAll`: the version of the last start of all the processes. -/
  candidate : Nat := 0
  /-- `#version`. The code sets it before the first replacement. -/
  version : Nat := 0
  nextTimer : Nat := 0
  alive : List Nat := []
  active : List Nat := []
  /-- `#standIns`: the processes in service that started before the last reload. -/
  standIns : List Nat := []
  /-- `#starting`: the processes that do not listen yet. -/
  starting : List Nat := []
  connected : List Nat := []
  listened : List Nat := []
  /-- `#terminated`. -/
  terminated : List Nat := []
  timers : List (Nat × Purpose) := []
  main : Main := .idle
  /-- The `#replaceOne` calls that wait for a process, with the generation that they read. -/
  replacing : List (Nat × Nat) := []
  generation : Nat := 0
  ready : Bool := false
  reloading : Bool := false
  pending : Bool := false
  stopping : Bool := false
  /-- `before` in `reload`: the processes in service at its start. -/
  before : List Nat := []
  /-- Set when no process starts any more: `run()` ends with the last process. -/
  exitCode : Option Nat := none
  ended : Bool := false
  log : List Obs := []
  deriving Repr

namespace State

def emit (o : Obs) (s : State) : State := { s with log := o :: s.log }

/-- `setTimeout`. -/
def arm (p : Purpose) (s : State) : State :=
  { s with
    nextTimer := s.nextTimer + 1
    timers := s.timers ++ [(s.nextTimer, p)]
    log := .armed s.nextTimer p :: s.log }

/-- `#terminate`. -/
def terminate (s : State) (w : Nat) : State :=
  if w ∈ s.terminated then s
  else
    ((({ s with terminated := s.terminated ++ [w] }.emit (.sigterm w)).arm (.channel w)).arm (.stop w))

def terminateAll (ws : List Nat) (s : State) : State := ws.foldl terminate s

/-- `if (worker.isConnected()) worker.disconnect()`. -/
def leave (w : Nat) (s : State) : State :=
  if w ∈ s.connected then
    { s with connected := s.connected.filter (· ≠ w) }.emit (.disconnect w)
  else s

/-- `#retire`. -/
def retire (s : State) (w : Nat) : State :=
  if w ∈ s.alive then
    let s := s.emit (.retire w)
    if w ∈ s.terminated then s else (s.leave w).arm (.drain w)
  else s

def retireAll (ws : List Nat) (s : State) : State := ws.foldl retire s

/-- `#finishWhenEmpty`. A promise resolves only once. -/
def finishWhenEmpty (s : State) : State :=
  match s.exitCode with
  | some code =>
    if s.alive = [] ∧ s.ended = false then { s with ended := true }.emit (.ended code) else s
  | none => s

/-- `stop`. -/
def stopAll (code : Nat) (s : State) : State :=
  if s.stopping then s
  else
    let s := { s with stopping := true, exitCode := some (s.exitCode.getD code) }.emit .stopping
    (s.terminateAll s.alive).finishWhenEmpty

/-- The `catch` of `run`. -/
def startFailed (s : State) : State :=
  ({ s with exitCode := some 1 }.emit .startFailed).finishWhenEmpty

/-- The synchronous part of `#start`. No process when the supervisor stops or when `fork` throws. -/
def fork (cfg : Config) (v : Nat) (origin : Origin) (s : State) : State × Option Nat :=
  if s.stopping then (s, none)
  else
    let w := s.forks
    let s := { s with forks := w + 1 }.emit (.runs w v origin)
    if cfg.throws w then (s.emit (.forkFailed w), none)
    else
      let s := { s with
        alive := s.alive ++ [w], connected := s.connected ++ [w], starting := s.starting ++ [w] }
      ((s.emit (.forked w)).arm (.start w), some w)

/-- `locate()`, then the first `#start` of `#startAll`. -/
def startFirst (cfg : Config) (s : State) : State × Option Nat :=
  let found := cfg.lookup s.lookups
  let s := { s with lookups := s.lookups + 1 }
  match found with
  | some v => ({ s with candidate := v }.emit (.located v)).fork cfg v .round
  | none => (s.emit .locateFailed, none)

/-- `locate(#version)`, then `#start`, in `#replaceOne`. -/
def startReplacement (cfg : Config) (s : State) : State × Option Nat :=
  let call := s.lookups
  let s := { s with lookups := call + 1 }
  if cfg.gone call then
    let s := s.emit (.gone s.version)
    match cfg.lookup call with
    | some v => s.fork cfg v .fallback
    | none => (s.emit .locateFailed, none)
  else s.fork cfg s.version .replacement

/-- The end of the loop of `reload`. -/
def finishReload (ok replaced : Bool) (s : State) : State :=
  let s := { s with reloading := false }
  if s.stopping then s else s.emit (.onReload ok replaced)

/-- `replaced` in `#replaceAll`. -/
def replaced (s : State) : Bool := s.active.any (· ∉ s.before)

/-- One turn of the loop of `reload`: `#replaceAll`, up to its first wait. When `locate` or the first `fork`
throws, `#pending` is false: the loop ends. -/
def beginRound (cfg : Config) (s : State) : State :=
  match startFirst cfg ({ s with pending := false, reloading := true }.emit .roundStart) with
  | (s, some w) => { s with main := .starting [] w }
  | (s, none) => (s.emit (.roundFailed s.replaced)).finishReload false s.replaced

/-- The start of `reload`, up to its first wait. -/
def beginReload (cfg : Config) (s : State) : State :=
  ({ s with before := s.active }.emit .reloadStart).beginRound cfg

/-- The condition of the loop of `reload`, after a round. -/
def nextRound (cfg : Config) (ok replaced : Bool) (s : State) : State :=
  if s.pending ∧ s.stopping = false then s.beginRound cfg else s.finishReload ok replaced

/-- `#active = ...`, for the processes of a start. -/
def putInService (ws : List Nat) (s : State) : State :=
  { s with active := ws, standIns := [], log := (ws.map Obs.serve).reverse ++ s.log }

/-- `#startAll` throws: its `catch`, then the `catch` of `#replaceAll` or of `run`. -/
def startAllFailed (cfg : Config) (batch : List Nat) (s : State) : State :=
  let s := s.retireAll batch
  if s.ready then (s.emit (.roundFailed s.replaced)).nextRound cfg false s.replaced
  else if s.stopping then s
  else s.startFailed

/-- `#version = version`. -/
def accept (s : State) : State := { s with version := s.candidate }.emit (.accepted s.candidate)

/-- `#startAll` returns: the rest of `#replaceAll` or of `run`. -/
def startAllDone (cfg : Config) (batch : List Nat) (s : State) : State :=
  if s.ready then
    let previous := s.active
    let s := { s.putInService batch with generation := s.generation + 1 }
    ((s.retireAll previous).emit .roundOk).nextRound cfg true false
  else
    let s := s.putInService batch
    if s.stopping then s
    else
      let s := { s with ready := true }.emit .onReady
      if s.pending then s.beginReload cfg else s

/-- `#startAll` continues after the wait for `w`. -/
def mainSettled (cfg : Config) (batch : List Nat) (w : Nat) (ok : Bool) (s : State) : State :=
  let s := { s with main := .idle }
  if ok then
    let batch := batch ++ [w]
    if batch.length < cfg.workers then
      match s.fork cfg s.candidate .round with
      | (s, some next) => { s with main := .starting batch next }
      | (s, none) => s.startAllFailed cfg batch
    else if batch.all (· ∈ s.alive) then s.accept.startAllDone cfg batch
    else s.startAllFailed cfg batch
  else s.startAllFailed cfg batch

/-- The `catch` of `#replaceOne`. -/
def replaceFailed (generation : Nat) (s : State) : State :=
  if s.stopping then s
  else
    let s := s.emit .replaceFailed
    if s.active = [] ∧ s.starting = [] then s.stopAll 1 else s.arm (.retry generation)

/-- One turn of the loop of `#replaceOne`, up to its next wait. -/
def replaceOne (cfg : Config) (generation : Nat) (s : State) : State :=
  if s.stopping = false ∧ generation = s.generation then
    match s.startReplacement cfg with
    | (s, some w) => { s with replacing := s.replacing ++ [(w, generation)] }
    | (s, none) => s.replaceFailed generation
  else s

/-- `#active.add`. -/
def serveOne (w : Nat) (s : State) : State := { s with active := s.active ++ [w] }.emit (.serve w)

/-- The end of `#putInService`: a stand-in leaves when enough other processes are in service. -/
def relieve (cfg : Config) (s : State) : State :=
  match s.standIns with
  | [] => s
  | w :: _ =>
    if s.active.length ≤ cfg.workers then s
    else
      { s with
        active := s.active.filter (· ≠ w), standIns := s.standIns.filter (· ≠ w) }.retire w

/-- `#replaceOne` continues after the wait for `w`. -/
def replacerSettled (cfg : Config) (w generation : Nat) (ok : Bool) (s : State) : State :=
  let s := { s with replacing := s.replacing.filter (·.1 ≠ w) }
  if ok then
    if generation = s.generation then (s.serveOne w).relieve cfg
    else if s.active.length < cfg.workers then
      { s.emit (.standIn w) with standIns := s.standIns ++ [w] }.serveOne w
    else s.retire w
  else s.replaceFailed generation

/-- The promise of `#start` settles: the code that waits for it continues. -/
def settle (cfg : Config) (w : Nat) (ok : Bool) (s : State) : State :=
  match s.main with
  | .starting batch current =>
    if current = w then s.mainSettled cfg batch w ok
    else
      match s.replacing.lookup w with
      | some generation => s.replacerSettled cfg w generation ok
      | none => s
  | .idle =>
    match s.replacing.lookup w with
    | some generation => s.replacerSettled cfg w generation ok
    | none => s

/-- `reload`. -/
def reload (cfg : Config) (s : State) : State :=
  if s.stopping then s
  else
    let s := { s with pending := true }
    if s.reloading ∨ s.ready = false then s else s.beginReload cfg

def isPossible (s : State) : Event → Bool
  | .request | .stop => true
  | .listening w | .exit w _ | .childError w => w ∈ s.alive
  | .spawnError w => w ∈ s.alive ∧ w ∉ s.listened
  | .disconnected w => w ∈ s.alive ∧ w ∈ s.connected
  | .fire t => s.timers.any (·.1 = t)

/-- The end of a timer. -/
def fire (cfg : Config) (p : Purpose) (s : State) : State :=
  match p with
  | .start w =>
    ({ s with starting := s.starting.filter (· ≠ w) }.emit (.sigkill w)).settle cfg w false
  | .drain w => s.terminate w
  | .stop w => s.emit (.sigkill w)
  | .channel w => s.leave w
  | .retry generation => s.replaceOne cfg generation

/-- The process `w` listens: the end of its start timer. -/
def hears (w : Nat) (s : State) : State :=
  { s with
    listened := s.listened ++ [w]
    starting := s.starting.filter (· ≠ w)
    timers := s.timers.filter (·.2 ≠ .start w) }

/-- The process `w` is gone: the end of its timers, and of its places in the sets. -/
def remove (w : Nat) (s : State) : State :=
  { s with
    alive := s.alive.filter (· ≠ w)
    connected := s.connected.filter (· ≠ w)
    active := s.active.filter (· ≠ w)
    standIns := s.standIns.filter (· ≠ w)
    starting := s.starting.filter (· ≠ w)
    timers := s.timers.filter fun x =>
      x.2 ≠ Purpose.start w ∧ x.2 ≠ Purpose.drain w ∧ x.2 ≠ Purpose.stop w ∧ x.2 ≠ Purpose.channel w }

/-- The process `w` never existed. After a SIGTERM, its two timers stay, and its channel is open. -/
def removeUnborn (w : Nat) (s : State) : State :=
  { s with
    alive := s.alive.filter (· ≠ w)
    starting := s.starting.filter (· ≠ w)
    timers := s.timers.filter (·.2 ≠ .start w) }

/-- The listener of `exit`. -/
def exited (cfg : Config) (w : Nat) (early : Bool) (s : State) : State :=
  let wasActive := w ∈ s.active
  let stoodIn := w ∈ s.standIns
  let s := (s.remove w).finishWhenEmpty
  if wasActive ∧ s.stopping = false then
    let s := s.emit (.crashed w)
    if stoodIn then s
    else if early then s.arm (.retry s.generation) else s.replaceOne cfg s.generation
  else s.settle cfg w false

def handle (cfg : Config) (s : State) : Event → State
  | .request => s.reload cfg
  | .stop => s.stopAll 0
  | .listening w => (s.hears w).settle cfg w true
  | .exit w early => s.exited cfg w early
  | .spawnError w => (s.removeUnborn w).finishWhenEmpty.settle cfg w false
  | .childError w => s.emit (.childLog w)
  | .disconnected w => { s with connected := s.connected.filter (· ≠ w) }
  | .fire t =>
    match s.timers.find? (·.1 = t) with
    | some x => { s with timers := s.timers.filter (·.1 ≠ t) }.fire cfg x.2
    | none => s

/-- One event, and everything that it causes up to the next wait. An event that is not possible in
this state (for example, the exit of a process that does not live) changes nothing. -/
def step (cfg : Config) (s : State) (e : Event) : State :=
  if s.isPossible e then (s.emit (.ev e)).handle cfg e else s

/-- The call of `run()`, up to its first wait. -/
def init (cfg : Config) : State :=
  match startFirst cfg {} with
  | (s, some w) => { s with main := .starting [] w }
  | (s, none) => s.startAllFailed cfg []

/-- The state after a sequence of events. -/
def exec (cfg : Config) (events : List Event) : State := events.foldl (step cfg) (init cfg)

end State
end Handover
