import Handover.Model

/-!
# Examples

They reach each case of the theorems: no theorem is true only because its case never happens. Lean
runs the model for each one.
-/

namespace Handover.Examples

open State

/-- Two processes, and `fork` never throws. The link changes before each call of `locate`. -/
def two : Config where
  workers := 2
  pos := by decide
  throws _ := false
  lookup call := some call
  gone _ := false

/-- The processes 0 and 1 start and listen. -/
def started : List Event := [.listening 0, .listening 1]

theorem start_is_ready :
    .onReady ∈ (exec two started).log ∧ (exec two started).active = [0, 1] := by
  decide

/-- A reload that succeeds, then the drain timer (4) of the process 0, and the stop timer (7) that comes after its
SIGTERM. -/
def reloaded : List Event :=
  started ++ [.request, .listening 2, .listening 3, .fire 4, .fire 7, .exit 0 false]

theorem reload_succeeds :
    .onReload true false ∈ (exec two reloaded).log ∧ .disconnect 0 ∈ (exec two reloaded).log ∧
      .sigterm 0 ∈ (exec two reloaded).log ∧ .sigkill 0 ∈ (exec two reloaded).log ∧
      (exec two reloaded).active = [2, 3] := by
  decide

/-- The first new process stops before it listens. -/
def failed : List Event := started ++ [.request, .exit 2 false]

theorem reload_fails :
    .onReload false false ∈ (exec two failed).log ∧ .roundFailed false ∈ (exec two failed).log ∧
      (exec two failed).active = [0, 1] := by
  decide

/-- The second new process stops: the first one, that listened, leaves as an old process does. -/
def halfFailed : List Event := started ++ [.request, .listening 2, .exit 3 false]

theorem failed_start_drains :
    .disconnect 2 ∈ (exec two halfFailed).log ∧ .sigterm 2 ∉ (exec two halfFailed).log ∧
      .sigterm 2 ∈ (exec two (halfFailed ++ [.fire 4])).log ∧
      .stopping ∉ (exec two (halfFailed ++ [.fire 4])).log := by
  decide

/-- The same in the first start: `run()` ends when the last process has left, with no stop and no
signal. -/
theorem failed_first_start_drains :
    .disconnect 0 ∈ (exec two [.listening 0, .exit 1 false]).log ∧
      .sigterm 0 ∉ (exec two [.listening 0, .exit 1 false]).log ∧
      .ended 1 ∈ (exec two [.listening 0, .exit 1 false, .exit 0 false]).log := by
  decide

/-- Both processes stop, and one replacement too. The other replacement (3) still starts: no stop. When it stops,
nothing is left. -/
theorem gives_up_last :
    .stopping ∉ (exec two (started ++ [.exit 0 false, .exit 1 false, .exit 2 false])).log ∧
      .ended 1 ∈ (exec two (started ++ [.exit 0 false, .exit 1 false, .exit 2 false,
        .exit 3 false])).log := by
  decide

/-- The process 0 stops and the process 2 replaces it, but a reload succeeds first (3, 4). -/
def late : List Event :=
  started ++ [.exit 0 false, .request, .listening 3, .listening 4, .exit 3 false, .listening 2]

/-- The process 3 then stops: the process 2 serves until the process 5, with the last code, listens. -/
theorem stand_in_serves_then_leaves :
    (exec two late).active = [4, 2] ∧ (exec two late).standIns = [2] ∧
      (exec two (late ++ [.listening 5])).active = [4, 5] ∧
      .disconnect 2 ∈ (exec two (late ++ [.listening 5])).log := by
  decide

/-- The process 0 stops during a reload that looks at the link again and finds the version 1. The process 3
takes its place with the version 0. The reload fails, then the process 3 enters service. -/
theorem replacement_keeps_version :
    let log := (exec two (started ++ [.request, .exit 0 false, .exit 2 false, .listening 3])).log
    .runs 2 1 .round ∈ log ∧ .runs 3 0 .replacement ∈ log ∧ .roundFailed false ∈ log ∧
      .serve 3 ∈ log ∧ .accepted 1 ∉ log := by
  decide

/-- The same crash, but the version 0 does not exist any more: the process 3 runs what the link gives. -/
theorem gone_version_follows_link :
    let log := (exec { two with gone := fun _ => true } (started ++ [.exit 0 false])).log
    .gone 0 ∈ log ∧ .runs 2 1 .fallback ∈ log := by
  decide

/-- The link is broken: the reload fails, and starts no process. -/
theorem broken_link :
    let log := (exec { two with lookup := fun call => if call = 0 then some 0 else none }
      (started ++ [.request])).log
    .locateFailed ∈ log ∧ .onReload false false ∈ log ∧ .forked 2 ∉ log := by
  decide

theorem stop_ends :
    .ended 0 ∈ (exec two (started ++ [.stop, .exit 0 false, .exit 1 false])).log := by
  decide

/-- A stop after the end of the drain timer (4) of the process 0: no second SIGTERM for it. -/
theorem stop_after_drain :
    ((exec two (started ++ [.request, .listening 2, .listening 3, .fire 4, .stop])).log.filter
      (· = .sigterm 0)).length = 1 := by
  decide

/-- In a stop, `disconnect()` comes after SIGTERM, at the end of a timer (2). -/
theorem stop_disconnects :
    ∃ earlier, (exec two (started ++ [.stop, .fire 2])).log = .disconnect 0 :: earlier ∧
      .sigterm 0 ∈ earlier :=
  ⟨_, rfl, by decide⟩

/-- A second request comes during the first round. The first round succeeds, the second one fails. -/
def coalesced : List Event :=
  started ++ [.request, .request, .listening 2, .listening 3, .exit 4 false]

/-- The reload reports a failure, with `replaced`: the first round replaced the processes 0 and 1. So "a reload that reports a failure retires no process" is false. The true property is about
each round: `failed_round_keeps_service`. -/
theorem failure_after_success :
    .onReload false true ∈ (exec two coalesced).log ∧ .onReload true false ∉ (exec two coalesced).log ∧
      .retire 0 ∈ (exec two coalesced).log ∧ .retire 1 ∈ (exec two coalesced).log ∧
      (exec two coalesced).active = [2, 3] := by
  decide

end Handover.Examples
