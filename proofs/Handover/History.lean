import Handover.Model

/-! # The log is a history: each transition only adds entries -/

namespace Handover.State

variable {cfg : Config} {s : State}

theorem emit_log {o : Obs} : s.log <:+ (s.emit o).log :=
  List.suffix_cons _ _

theorem terminate_log {w : Nat} : s.log <:+ (s.terminate w).log := by
  unfold terminate
  split <;> simp [emit, arm, List.suffix_cons_iff]

theorem foldl_log {f : State → Nat → State} (hf : ∀ s w, s.log <:+ (f s w).log) (ws : List Nat) :
    s.log <:+ (ws.foldl f s).log := by
  induction ws generalizing s with
  | nil => exact List.suffix_rfl
  | cons w ws ih => exact (hf s w).trans ih

theorem terminateAll_log {ws : List Nat} : s.log <:+ (s.terminateAll ws).log :=
  foldl_log (fun _ _ => terminate_log) ws

theorem leave_log {w : Nat} : s.log <:+ (s.leave w).log := by
  unfold leave
  split <;> simp [emit]

theorem retire_log {w : Nat} : s.log <:+ (s.retire w).log := by
  unfold retire
  dsimp only
  repeat' split
  · exact emit_log
  · exact (emit_log.trans leave_log).trans (List.suffix_cons _ _)
  · exact List.suffix_rfl

theorem retireAll_log {ws : List Nat} : s.log <:+ (s.retireAll ws).log :=
  foldl_log (fun _ _ => retire_log) ws

theorem finishWhenEmpty_log : s.log <:+ s.finishWhenEmpty.log := by
  unfold finishWhenEmpty
  repeat' split
  all_goals simp [emit]

theorem stopAll_log {code : Nat} : s.log <:+ (s.stopAll code).log := by
  unfold stopAll
  split
  · exact List.suffix_rfl
  · exact (emit_log (s := { s with stopping := true, exitCode := some (s.exitCode.getD code) })).trans
      (terminateAll_log.trans finishWhenEmpty_log)

theorem startFailed_log : s.log <:+ s.startFailed.log :=
  (emit_log (s := { s with exitCode := some 1 })).trans finishWhenEmpty_log

theorem fork_log {v : Nat} {o : Origin} : s.log <:+ (s.fork cfg v o).1.log := by
  unfold fork
  dsimp only
  split
  · exact List.suffix_rfl
  · split <;> simp [emit, arm, List.suffix_cons_iff]

theorem startFirst_log : s.log <:+ (s.startFirst cfg).1.log := by
  unfold startFirst
  dsimp only
  split
  · refine List.IsSuffix.trans ?_ fork_log
    exact List.suffix_cons _ _
  · exact List.suffix_cons _ _

theorem startReplacement_log : s.log <:+ (s.startReplacement cfg).1.log := by
  unfold startReplacement
  dsimp only
  split
  · split
    · refine List.IsSuffix.trans ?_ fork_log
      exact List.suffix_cons _ _
    · exact (List.suffix_cons _ _).trans (List.suffix_cons _ _)
  · exact fork_log (s := { s with lookups := s.lookups + 1 })

theorem finishReload_log {ok r : Bool} : s.log <:+ (s.finishReload ok r).log := by
  unfold finishReload
  dsimp only
  split <;> simp [emit]

theorem beginRound_log : s.log <:+ (s.beginRound cfg).log := by
  have h := startFirst_log (cfg := cfg)
    (s := { s with pending := false, reloading := true }.emit .roundStart)
  have h := emit_log.trans h
  unfold beginRound
  split <;> rename_i heq <;> rw [heq] at h
  · exact h
  · exact (h.trans emit_log).trans finishReload_log

theorem beginReload_log : s.log <:+ (s.beginReload cfg).log :=
  (emit_log (s := { s with before := s.active })).trans beginRound_log

theorem nextRound_log {ok r : Bool} : s.log <:+ (s.nextRound cfg ok r).log := by
  unfold nextRound
  split
  · exact beginRound_log
  · exact finishReload_log

theorem putInService_log {ws : List Nat} : s.log <:+ (s.putInService ws).log :=
  List.suffix_append _ _

theorem startAllFailed_log {batch : List Nat} : s.log <:+ (s.startAllFailed cfg batch).log := by
  unfold startAllFailed
  dsimp only
  refine (retireAll_log (ws := batch)).trans ?_
  generalize s.retireAll batch = s
  split
  · exact emit_log.trans nextRound_log
  · split
    · exact List.suffix_rfl
    · exact startFailed_log

theorem startAllDone_log {batch : List Nat} : s.log <:+ (s.startAllDone cfg batch).log := by
  unfold startAllDone
  dsimp only
  refine putInService_log.trans (?_ : (s.putInService batch).log <:+ _)
  split
  · exact (retireAll_log
      (s := { s.putInService batch with generation := s.generation + 1 })).trans
      (emit_log.trans nextRound_log)
  · split
    · exact List.suffix_rfl
    · split
      · exact (emit_log (s := { s.putInService batch with ready := true })).trans beginReload_log
      · exact List.suffix_cons _ _

theorem mainSettled_log {batch : List Nat} {w : Nat} {ok : Bool} :
    s.log <:+ (s.mainSettled cfg batch w ok).log := by
  unfold mainSettled
  dsimp only
  split
  · split
    · have h := fork_log (cfg := cfg) (v := s.candidate) (o := .round) (s := { s with main := .idle })
      split <;> rename_i heq <;> rw [heq] at h
      · exact h
      · exact h.trans startAllFailed_log
    · split
      · refine List.IsSuffix.trans ?_ startAllDone_log
        exact List.suffix_cons _ _
      · exact startAllFailed_log (s := { s with main := .idle })
  · exact startAllFailed_log (s := { s with main := .idle })

theorem replaceFailed_log {g : Nat} : s.log <:+ (s.replaceFailed g).log := by
  unfold replaceFailed
  dsimp only
  split
  · exact List.suffix_rfl
  · split
    · exact emit_log.trans stopAll_log
    · exact emit_log.trans (List.suffix_cons _ _)

theorem replaceOne_log {g : Nat} : s.log <:+ (s.replaceOne cfg g).log := by
  unfold replaceOne
  split
  · have h := startReplacement_log (cfg := cfg) (s := s)
    split <;> rename_i heq <;> rw [heq] at h
    · exact h
    · exact h.trans replaceFailed_log
  · exact List.suffix_rfl

theorem relieve_log : s.log <:+ (s.relieve cfg).log := by
  unfold relieve
  repeat' split
  · exact List.suffix_rfl
  · exact List.suffix_rfl
  · rename_i w _ _ _
    exact retire_log (s := { s with
      active := s.active.filter (· ≠ w), standIns := s.standIns.filter (· ≠ w) })

theorem replacerSettled_log {w g : Nat} {ok : Bool} :
    s.log <:+ (s.replacerSettled cfg w g ok).log := by
  unfold replacerSettled serveOne
  dsimp only
  repeat' split
  · refine List.IsSuffix.trans ?_ relieve_log
    exact List.suffix_cons _ _
  · refine List.IsSuffix.trans (l₂ := .standIn w :: s.log) ?_ ?_ <;> exact List.suffix_cons _ _
  · exact retire_log (s := { s with replacing := s.replacing.filter (·.1 ≠ w) })
  · exact replaceFailed_log (s := { s with replacing := s.replacing.filter (·.1 ≠ w) })

theorem settle_log {w : Nat} {ok : Bool} : s.log <:+ (s.settle cfg w ok).log := by
  unfold settle
  repeat' split
  all_goals first
    | exact mainSettled_log
    | exact replacerSettled_log
    | exact List.suffix_rfl

theorem step_log {e : Event} : s.log <:+ (s.step cfg e).log := by
  unfold step
  split
  · refine (emit_log (o := .ev e)).trans (?_ : (s.emit (.ev e)).log <:+ _)
    generalize s.emit (.ev e) = s
    cases e with
    | request =>
      simp only [handle, reload]
      repeat' split
      · exact List.suffix_rfl
      · exact List.suffix_rfl
      · exact beginReload_log (s := { s with pending := true })
    | stop => exact stopAll_log
    | listening w => exact settle_log (s := s.hears w)
    | exit w early =>
      simp only [handle, exited]
      refine (finishWhenEmpty_log (s := s.remove w)).trans ?_
      generalize (s.remove w).finishWhenEmpty = s
      split
      · refine (emit_log (o := .crashed w)).trans (?_ : (s.emit (.crashed w)).log <:+ _)
        repeat' split
        · exact List.suffix_rfl
        · exact List.suffix_cons _ _
        · exact replaceOne_log
      · exact settle_log
    | spawnError w => exact (finishWhenEmpty_log (s := s.removeUnborn w)).trans settle_log
    | childError w => exact List.suffix_cons _ _
    | disconnected w => exact List.suffix_rfl
    | fire t =>
      simp only [handle]
      split
      · rename_i x _
        generalize hs' : ({ s with timers := s.timers.filter (·.1 ≠ t) } : State) = s'
        have : s.log = s'.log := by rw [← hs']
        rw [this]
        unfold fire
        split
        · rename_i w _
          exact (emit_log (s := { s' with starting := s'.starting.filter (· ≠ w) })).trans settle_log
        · exact terminate_log
        · exact List.suffix_cons _ _
        · exact leave_log
        · exact replaceOne_log
      · exact List.suffix_rfl
  · exact List.suffix_rfl

theorem exec_append {a b : List Event} : exec cfg (a ++ b) = b.foldl (step cfg) (exec cfg a) := by
  simp [exec]

/-- More events only add entries to the log. -/
theorem exec_log {a b : List Event} : (exec cfg a).log <:+ (exec cfg (a ++ b)).log := by
  rw [exec_append]
  generalize exec cfg a = s
  induction b generalizing s with
  | nil => exact List.suffix_rfl
  | cons e b ih => exact step_log.trans (ih _)

end Handover.State
