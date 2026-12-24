import Handover.History
import Handover.Invariant

/-!
# The theorems

They hold for every number of workers (at least 1), every choice of the `fork` calls that throw, and
every sequence of events.

The log has the newest entry first. `log = later ++ o :: earlier` means: `earlier` is all that happened
before the entry `o`, and `later` is all that happened after it.
-/

namespace Handover

open State

variable {cfg : Config} {events : List Event} {later earlier : List Obs}

theorem logOk_split {l : List Obs} {o : Obs} (h : LogOk cfg l) (hl : l = later ++ o :: earlier) :
    Allowed cfg o earlier ∧ LogOk cfg earlier := by
  subst hl
  induction later with
  | nil => exact h
  | cons a later ih => exact ih h.2

theorem allowed {o : Obs} (h : (exec cfg events).log = later ++ o :: earlier) :
    Allowed cfg o earlier ∧ LogOk cfg earlier :=
  logOk_split (inv_exec cfg events).core.ok h

/-- `#active` is exactly the set of the processes in service, as the log defines it. -/
theorem active_iff_inService (w : Nat) :
    w ∈ (exec cfg events).active ↔ InService (exec cfg events).log w := by
  have := (inv_exec cfg events).core.active w
  simpa using this.symm

/-! ## a. No gap -/

/-- A reload retires a process in service only when a complete set of new processes is in service:
as many as `workers`, started by this round, all listening and alive, and none of them with a signal
outside a full stop. -/
theorem no_gap {w : Nat} (h : (exec cfg events).log = later ++ .retire w :: earlier)
    (hw : .serve w ∈ earlier) : ∃ fresh, w ∉ fresh ∧ Complete cfg earlier fresh :=
  (allowed h).1.2 hw

/-- `disconnect()` has two places. It is the first act of `#retire`, that `no_gap` is about. Or it comes
at the end of a timer that started after the SIGTERM of this process. -/
theorem disconnect_retires {w : Nat}
    (h : (exec cfg events).log = later ++ .disconnect w :: earlier) :
    (∃ rest, earlier = .retire w :: rest) ∨
      ∃ t since before, earlier = .ev (.fire t) :: (since ++ .armed t (.channel w) :: before) ∧
        .sigterm w ∈ before := by
  obtain ⟨ha | ⟨t, rest, rfl, ha⟩, hl⟩ := allowed h
  · exact Or.inl ha
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem ha
    exact Or.inr ⟨t, a, b, rfl, (logOk_split hl.2 rfl).1.2⟩

/-! ## b. Safe failure -/

theorem sigterm_of_channel {l : List Obs} {w : Nat} (h : LogOk cfg l) {t : Nat}
    (hw : .armed t (.channel w) ∈ l) : .sigterm w ∈ l := by
  obtain ⟨a, b, rfl⟩ := List.append_of_mem hw
  have := (logOk_split h rfl).1.2
  simp only at this
  simp [this]

theorem retired_of_disconnect {l : List Obs} {w : Nat} (h : LogOk cfg l)
    (hw : .disconnect w ∈ l) : .retire w ∈ l ∨ .sigterm w ∈ l := by
  induction l with
  | nil => simp at hw
  | cons o l ih =>
    rcases List.mem_cons.mp hw with rfl | hw
    · obtain ⟨rest, rfl⟩ | ⟨t, rest, rfl, ha⟩ := h.1
      · simp
      · simp [sigterm_of_channel h.2.2 ha]
    · have := ih h.2 hw
      grind

theorem sigterm_of_sigkill {l : List Obs} {w : Nat} (h : LogOk cfg l) {t : Nat}
    (hw : .armed t (.stop w) ∈ l) : .sigterm w ∈ l := by
  obtain ⟨a, b, rfl⟩ := List.append_of_mem hw
  have := (logOk_split h rfl).1.2
  simp only at this
  simp [this]

/-- A process in service gets a signal only in a full stop. -/
theorem stopping_of_signaled {l : List Obs} {w : Nat} (h : LogOk cfg l) (hs : .serve w ∈ l)
    (hr : .retire w ∉ l) (hw : Signaled l w) : .stopping ∈ l := by
  induction l with
  | nil => simp at hs
  | cons o l ih =>
    obtain ⟨ha, hl⟩ := h
    have ih := ih hl
    have hret : ∀ t, .armed t (.drain w) ∈ l → .retire w ∈ l := by
      intro t ht
      obtain ⟨a, b, rfl⟩ := List.append_of_mem ht
      have := (logOk_split hl rfl).1.2.1
      simp [this]
    have hterm : ∀ t, .armed t (.stop w) ∈ l → .sigterm w ∈ l := fun t => sigterm_of_sigkill hl
    cases o <;> simp only [Allowed, Signaled] at * <;> grind

/-- A failed round of a reload changes nothing for the processes in service. `before`: all that
happened before the round. `during`: all that happened during the round. A process in service before,
that did not end by itself, is still in service. It got no `disconnect()` and no signal, except in a full
stop. -/
theorem failed_round_keeps_service {during before : List Obs} {w : Nat}
    (h : (exec cfg events).log = later ++ .roundFailed :: (during ++ .roundStart :: before))
    (hd : .roundStart ∉ during) (hw : InService before w) (ha : ¬ Dead during w) :
    InService (during ++ .roundStart :: before) w ∧
      (.disconnect w ∈ during ∨ Signaled during w →
        .stopping ∈ during ++ .roundStart :: before) := by
  obtain ⟨⟨_, hq⟩, hl⟩ := allowed h
  have hround : round (during ++ .roundStart :: before) = during := by
    rw [Grow.round_append (by grind)]
    simp [round]
  rw [hround] at hq
  obtain ⟨h1, h2, h3⟩ := hw
  have hr : .retire w ∉ during ++ .roundStart :: before := by
    have := hq w
    grind
  refine ⟨⟨by simp [h1], hr, ?_⟩, ?_⟩
  · simp only [Dead] at *
    grind
  · intro hx
    refine stopping_of_signaled hl (by simp [h1]) hr ?_
    rcases hx with hx | hx
    · exact Or.inl ((retired_of_disconnect hl (by simp [hx])).resolve_left hr)
    · simp only [Signaled] at *
      grind

/-- A reload that reports a failure ends with a failed round. An earlier round of the same reload
can have succeeded: see `Examples.failure_after_success`. -/
theorem failure_is_last_round
    (h : (exec cfg events).log = later ++ .onReload false :: earlier) :
    ∃ rest, earlier = .roundFailed :: rest :=
  (allowed h).1.2

/-! ## c. Order -/

/-- Outside a full stop, a process that was in service gets SIGTERM only at the end of its drain
timer. This timer started after `#retire`, and after the process left the distribution of the
connections: by `disconnect()`, or by itself before. -/
theorem sigterm_after_drain {w : Nat}
    (h : (exec cfg events).log = later ++ .sigterm w :: earlier) (hs : .serve w ∈ earlier)
    (hn : .stopping ∉ earlier) :
    ∃ t since before, earlier = .ev (.fire t) :: (since ++ .armed t (.drain w) :: before) ∧
      .retire w ∈ before ∧ Left before w := by
  obtain ⟨ha, hl⟩ := allowed h
  rcases ha with ha | ⟨t, rest, rfl, ha⟩ | ha
  · exact absurd ha hn
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem ha
    exact ⟨t, a, b, rfl, (logOk_split hl.2 rfl).1.2⟩
  · exact absurd hs ha.1

/-- The other SIGTERM outside a full stop: a new process of a failed start. It was never in service
before, and it never is later, except when a full stop starts. -/
theorem sigterm_without_retire {w : Nat}
    (h : (exec cfg events).log = later ++ .sigterm w :: earlier) (hr : .retire w ∉ earlier)
    (hn : .stopping ∉ earlier) :
    .serve w ∉ earlier ∧ (.serve w ∈ later → .stopping ∈ later) := by
  obtain ⟨ha, hl⟩ := allowed h
  have hret : ∀ t, .armed t (.drain w) ∈ earlier → .retire w ∈ earlier := by
    intro t ht
    obtain ⟨a, b, rfl⟩ := List.append_of_mem ht
    have := (logOk_split hl rfl).1.2.1
    simp [this]
  refine ⟨?_, fun hx => ?_⟩
  · rcases ha with ha | ⟨t, rest, rfl, ha⟩ | ha
    · exact absurd ha hn
    · exact absurd (hret t (by simp [ha])) hr
    · exact ha.1
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem hx
    have h' : (exec cfg events).log = a ++ .serve w :: (b ++ .sigterm w :: earlier) := by simp [h]
    have := (allowed h').1.2.2.2.2 (Or.inl (by simp))
    grind

/-- A process that was in service gets SIGKILL only at the end of its stop timer, which started after
its SIGTERM. This is also true in a full stop. -/
theorem sigkill_after_sigterm {w : Nat}
    (h : (exec cfg events).log = later ++ .sigkill w :: earlier) (hs : .serve w ∈ earlier) :
    ∃ t since before, earlier = .ev (.fire t) :: (since ++ .armed t (.stop w) :: before) ∧
      .sigterm w ∈ before := by
  obtain ⟨⟨t, rest, rfl, ha⟩, hl⟩ := allowed h
  rcases ha with ha | ha
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem ha
    exact ⟨t, a, b, rfl, (logOk_split hl.2 rfl).1.2⟩
  · exact absurd hs ha.2.2

/-! ## d. The last code wins -/

theorem round_prefix (l : List Obs) : ∃ rest, l = round l ++ rest := by
  induction l with
  | nil => exact ⟨[], rfl⟩
  | cons o l ih =>
    obtain ⟨rest, h⟩ := ih
    unfold round
    split
    · exact ⟨o :: l, rfl⟩
    · exact ⟨rest, by rw [List.cons_append, ← h]⟩

/-- When a reload reports a success, a complete set of processes is in service, no other process is in
service, and each of them was forked after the last reload request. -/
theorem last_code_wins (h : (exec cfg events).log = later ++ .onReload true :: earlier) :
    ∃ fresh, Complete cfg earlier fresh ∧ (∀ w, InService earlier w → w ∈ fresh) ∧
      ∀ w ∈ fresh, ∃ after before, earlier = after ++ .forked w :: before ∧
        .ev .request ∉ after := by
  obtain ⟨⟨_, hq, fresh, hc, ho⟩, _⟩ := allowed h
  refine ⟨fresh, hc, ho, fun w hw => ?_⟩
  obtain ⟨rest, hr⟩ := round_prefix earlier
  obtain ⟨a, b, hab⟩ := List.append_of_mem (hc.forked w hw)
  refine ⟨a, b ++ rest, ?_, ?_⟩
  · rw [hab] at hr
    simpa using hr
  · rw [hab] at hq
    grind

/-! ## e. Clean stop -/

/-- No process is forked after the start of a full stop. -/
theorem no_fork_while_stopping {w : Nat}
    (h : (exec cfg events).log = later ++ .forked w :: earlier) : .stopping ∉ earlier :=
  (allowed h).1.1

/-- After a stop request, every process was forked before it. -/
theorem no_fork_after_stop {before after : List Event} {w : Nat}
    (h : .forked w ∈ (exec cfg (before ++ .stop :: after)).log) :
    .forked w ∈ (exec cfg before).log := by
  have hstep : exec cfg (before ++ [.stop]) =
      ((exec cfg before).emit (.ev .stop)).stopAll 0 := by
    rw [exec_append]
    rfl
  obtain ⟨_, _, _, hst, g⟩ := stopAll_spec (code := 0)
    ((inv_exec cfg before).core.emit (o := .ev .stop) trivial trivial)
  rw [← hstep] at hst g
  obtain ⟨new, hnew⟩ := exec_log (cfg := cfg) (a := before ++ [.stop]) (b := after)
  simp only [List.append_assoc, List.singleton_append] at hnew
  rw [← hnew] at h
  rcases List.mem_append.mp h with h | h
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem h
    have := no_fork_while_stopping (cfg := cfg) (events := before ++ .stop :: after)
      (later := a) (earlier := b ++ (exec cfg (before ++ [.stop])).log) (w := w)
      (by rw [← hnew]; simp)
    exact absurd (List.mem_append_right _ hst) this
  · rcases g.mem_or h with h | h
    · simpa [State.emit] using h
    · simp [Stops, Ends] at h

/-- `run()` ends only in a full stop, and only when every process that was ever forked has ended. -/
theorem run_ends_empty {code : Nat} {w : Nat}
    (h : (exec cfg events).log = later ++ .ended code :: earlier)
    (hw : .forked w ∈ (exec cfg events).log) : .stopping ∈ earlier ∧ Dead earlier w := by
  obtain ⟨⟨hs, hd⟩, _⟩ := allowed h
  refine ⟨hs, hd w ?_⟩
  rw [h] at hw
  rcases List.mem_append.mp hw with hw | hw
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem hw
    have := no_fork_while_stopping (cfg := cfg) (events := events) (later := a)
      (earlier := b ++ .ended code :: earlier) (w := w) (by rw [h]; simp)
    grind
  · simpa using hw

end Handover
