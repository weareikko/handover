import Handover.History
import Handover.Versions

/-!
# The theorems

They hold for every number of workers (at least 1), every choice of the `fork` calls that throw,
every result of the `locate` calls, and every sequence of events.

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

/-- A process in service is retired only when at least `workers` other processes are in service. They
all listen and are alive, and none of them has a signal outside a full stop. -/
theorem no_gap {w : Nat} (h : (exec cfg events).log = later ++ .retire w :: earlier)
    (hw : .serve w ∈ earlier) : ∃ others, w ∉ others ∧ Full cfg earlier others := by
  obtain ⟨others, hn, hc | hf⟩ := (allowed h).1.2 hw
  · exact ⟨others, hn, by have := hc.length; omega, hc.nodup, hc.listening, hc.inService, hc.signal⟩
  · exact ⟨others, hn, hf.2⟩

/-- Except for a stand-in, these processes are exactly `workers`, and the last round of the reload started
them all. -/
theorem no_gap_in_reload {w : Nat} (h : (exec cfg events).log = later ++ .retire w :: earlier)
    (hw : .serve w ∈ earlier) (hs : .standIn w ∉ earlier) :
    ∃ fresh, w ∉ fresh ∧ Complete cfg earlier fresh := by
  obtain ⟨others, hn, hc | hf⟩ := (allowed h).1.2 hw
  · exact ⟨others, hn, hc⟩
  · exact absurd hf.1 hs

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
    have := (logOk_split hl.2 rfl).1.2
    simp only at this
    exact Or.inr ⟨t, a, b, rfl, by grind⟩

/-! ## b. Safe failure -/

theorem first_split {o : Obs} {l : List Obs} (h : o ∈ l) :
    ∃ a b, l = a ++ o :: b ∧ o ∉ a := by
  induction l with
  | nil => simp at h
  | cons x l ih =>
    by_cases hx : x = o
    · exact ⟨[], l, by simp [hx], by simp⟩
    · obtain ⟨a, b, rfl, ha⟩ := ih (by grind)
      exact ⟨x :: a, b, rfl, by grind⟩

theorem sigterm_of_channel {l : List Obs} {w : Nat} (h : LogOk cfg l) {t : Nat}
    (hw : .armed t (.channel w) ∈ l) : .sigterm w ∈ l := by
  obtain ⟨a, b, rfl⟩ := List.append_of_mem hw
  have := (logOk_split h rfl).1.2
  simp only at this
  grind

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
  grind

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
stop. A stand-in is the exception: it can leave during the round, as `no_gap` says. -/
theorem failed_round_keeps_service {during before : List Obs} {w : Nat} {r : Bool}
    (h : (exec cfg events).log = later ++ .roundFailed r :: (during ++ .roundStart :: before))
    (hd : .roundStart ∉ during) (hw : InService before w) (ha : ¬ Dead during w)
    (hst : .standIn w ∉ during ++ .roundStart :: before) :
    InService (during ++ .roundStart :: before) w ∧
      (.disconnect w ∈ during ∨ Signaled during w →
        .stopping ∈ during ++ .roundStart :: before) := by
  obtain ⟨⟨_, hq, _⟩, hl⟩ := allowed h
  have hround : since .roundStart (during ++ .roundStart :: before) = during := by
    rw [Grow.round_append (by grind)]
    simp [since]
  unfold round at hq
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
theorem failure_is_last_round {r : Bool}
    (h : (exec cfg events).log = later ++ .onReload false r :: earlier) :
    ∃ rest, earlier = .roundFailed r :: rest :=
  (allowed h).1.2

/-- A reload that fails tells the truth about the service. `before`: all that happened before the
reload. Without `replaced`, each process in service was already in service before the reload. With
`replaced`, one of them was not. -/
theorem failed_reload_tells_truth {r : Bool}
    (h : (exec cfg events).log = later ++ .onReload false r :: earlier) :
    ∃ during before, earlier = during ++ .reloadStart :: before ∧ .reloadStart ∉ during ∧
      (r = false → ∀ w, InService earlier w → InService before w) ∧
      (r = true → ∃ w, InService earlier w ∧ ¬ InService before w) := by
  obtain ⟨⟨_, rest, rfl⟩, hl⟩ := allowed h
  obtain ⟨⟨_, _, hs, hr⟩, hl⟩ := hl
  obtain ⟨during, before, rfl, hd⟩ := first_split hs
  have hsince : since .reloadStart (during ++ .reloadStart :: before) = during := by
    rw [Grow.round_append (by grind)]
    simp [since]
  rw [hsince] at hr
  refine ⟨.roundFailed r :: during, before, rfl, by simp [hd], ?_, ?_⟩
  · intro hf w hw
    have hn : .serve w ∉ during := fun hx => by
      have := hr.mpr ⟨w, by simpa [InService, Dead] using hw, hx⟩
      simp [hf] at this
    simp only [InService, Dead] at *
    grind
  · intro ht
    obtain ⟨w, hw, hx⟩ := hr.mp ht
    refine ⟨w, by simpa [InService, Dead] using hw, fun hb => ?_⟩
    obtain ⟨a, b, rfl⟩ := List.append_of_mem hx
    have : .serve w ∉ b ++ .reloadStart :: before :=
      (logOk_split hl (by simp : _ = a ++ .serve w :: (b ++ .reloadStart :: before))).1.1
    simp [hb.1] at this

/-! ## c. Order -/

/-- Outside a full stop, a process gets SIGTERM only at the end of its drain timer. This timer started
after `#retire`, and after the process left the distribution of the connections: by `disconnect()`, or
by itself before. It is true for each process that can have a request, also the ones that listened in a
start that failed. -/
theorem sigterm_after_drain {w : Nat}
    (h : (exec cfg events).log = later ++ .sigterm w :: earlier) (hn : .stopping ∉ earlier) :
    ∃ t since before, earlier = .ev (.fire t) :: (since ++ .armed t (.drain w) :: before) ∧
      .retire w ∈ before ∧ Left before w := by
  obtain ⟨⟨_, ha | ⟨t, rest, rfl, ha⟩⟩, hl⟩ := allowed h
  · exact absurd ha hn
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem ha
    exact ⟨t, a, b, rfl, (logOk_split hl.2 rfl).1.2⟩

/-- A stand-in does not stay when enough other processes are in service: with a stand-in, at most
`workers` processes are in service. -/
theorem stand_ins_leave (cfg : Config) (events : List Event) :
    (exec cfg events).standIns = [] ∨ (exec cfg events).active.length ≤ cfg.workers :=
  (few_exec cfg events).few

/-- Without a request to stop, the supervisor stops only after a replacement failed, when no process is in
service and no process is starting. -/
theorem gives_up_only_when_empty (h : (exec cfg events).log = later ++ .stopping :: earlier)
    (hn : ∀ rest, earlier ≠ .ev .stop :: rest) :
    (∃ rest, earlier = .replaceFailed :: rest) ∧ (∀ w, ¬ InService earlier w) ∧
      ∀ w, .forked w ∈ earlier → Settled earlier w :=
  (allowed h).1.resolve_left fun ⟨rest, hr⟩ => hn rest hr

/-- A process gets SIGTERM once, also in a full stop. -/
theorem one_sigterm {w : Nat} (h : (exec cfg events).log = later ++ .sigterm w :: earlier) :
    .sigterm w ∉ earlier :=
  (allowed h).1.1

/-- The stop timer, that gives SIGKILL, starts just after the only SIGTERM: a process has one at most,
and its time counts from this SIGTERM. The same is true for the timer of `disconnect()`. -/
theorem one_stop_timer {w t : Nat}
    (h : (exec cfg events).log = later ++ .armed t (.stop w) :: earlier) :
    ∃ t' rest, earlier = .armed t' (.channel w) :: .sigterm w :: rest ∧
      ∀ t, .armed t (.stop w) ∉ rest ∧ .armed t (.channel w) ∉ rest := by
  obtain ⟨⟨_, t', rest, rfl⟩, _, ⟨hs, _⟩, hl⟩ := allowed h
  exact ⟨t', rest, rfl, fun t =>
    ⟨fun hx => hs (sigterm_of_sigkill hl hx), fun hx => hs (sigterm_of_channel hl hx)⟩⟩

/-- A process that was in service gets SIGKILL only at the end of its stop timer, which started after
its SIGTERM. This is also true in a full stop. -/
theorem sigkill_after_sigterm {w : Nat}
    (h : (exec cfg events).log = later ++ .sigkill w :: earlier) (hs : .serve w ∈ earlier) :
    ∃ t since before, earlier = .ev (.fire t) :: (since ++ .armed t (.stop w) :: before) ∧
      .sigterm w ∈ before := by
  obtain ⟨⟨t, rest, rfl, ha⟩, hl⟩ := allowed h
  rcases ha with ha | ha
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem ha
    have := (logOk_split hl.2 rfl).1.2
    simp only at this
    exact ⟨t, a, b, rfl, by grind⟩
  · exact absurd hs ha.2.2

/-! ## d. The last code wins -/

theorem round_prefix (l : List Obs) : ∃ rest, l = round l ++ rest := by
  induction l with
  | nil => exact ⟨[], rfl⟩
  | cons o l ih =>
    obtain ⟨rest, h⟩ := ih
    unfold round since
    split
    · exact ⟨o :: l, rfl⟩
    · exact ⟨rest, by rw [List.cons_append, ← h]⟩

/-- When a reload reports a success, a complete set of processes is in service, no other process is in
service, and each of them was forked after the last reload request. -/
theorem last_code_wins {r : Bool}
    (h : (exec cfg events).log = later ++ .onReload true r :: earlier) :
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

/-- No process is forked after a first start that failed. -/
theorem no_fork_after_failed_start {w : Nat}
    (h : (exec cfg events).log = later ++ .forked w :: earlier) : .startFailed ∉ earlier :=
  (allowed h).1.2.1

/-- After a stop request, every process was forked before it. -/
theorem no_fork_after_stop {before after : List Event} {w : Nat}
    (h : .forked w ∈ (exec cfg (before ++ .stop :: after)).log) :
    .forked w ∈ (exec cfg before).log := by
  have hstep : exec cfg (before ++ [.stop]) =
      ((exec cfg before).emit (.ev .stop)).stopAll 0 := by
    rw [exec_append]
    rfl
  obtain ⟨_, _, _, hst, g⟩ := stopAll_spec (code := 0)
    ((inv_exec cfg before).core.emit (o := .ev .stop) trivial trivial) (Or.inl ⟨_, rfl⟩)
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

/-- `run()` ends only in a full stop or after a first start that failed, and only when every process that
was ever forked has ended. -/
theorem run_ends_empty {code : Nat} {w : Nat}
    (h : (exec cfg events).log = later ++ .ended code :: earlier)
    (hw : .forked w ∈ (exec cfg events).log) :
    (.stopping ∈ earlier ∨ .startFailed ∈ earlier) ∧ Dead earlier w := by
  obtain ⟨⟨hs, hd⟩, _⟩ := allowed h
  refine ⟨hs, hd w ?_⟩
  rw [h] at hw
  rcases List.mem_append.mp hw with hw | hw
  · obtain ⟨a, b, rfl⟩ := List.append_of_mem hw
    have h' : (exec cfg events).log = a ++ .forked w :: (b ++ .ended code :: earlier) := by simp [h]
    have := no_fork_while_stopping h'
    have := no_fork_after_failed_start h'
    grind
  · simpa using hw

/-! ## f. The version of each process -/

theorem versionsOk_split {l : List Obs} {o : Obs} (h : VersionsOk cfg l)
    (hl : l = later ++ o :: earlier) : VersionOk cfg o earlier ∧ VersionsOk cfg earlier := by
  subst hl
  induction later with
  | nil => exact h
  | cons a later ih => exact ih h.2

theorem version_allowed {o : Obs} (h : (exec cfg events).log = later ++ o :: earlier) :
    VersionOk cfg o earlier ∧ VersionsOk cfg earlier :=
  versionsOk_split (versions_exec cfg events).versions.ok h

theorem accepted_split {l : List Obs} {v : Nat} (h : accepted l = some v) :
    ∃ since before, l = since ++ .accepted v :: before ∧ ∀ v', .accepted v' ∉ since := by
  induction l with
  | nil => simp [accepted] at h
  | cons o l ih =>
    by_cases ho : ∃ v', o = .accepted v'
    · obtain ⟨v', rfl⟩ := ho
      obtain rfl : v' = v := by simpa [accepted] using h
      exact ⟨[], l, rfl, by simp⟩
    · have : accepted l = some v := by
        cases o <;> simp_all [accepted]
      obtain ⟨a, b, rfl, ha⟩ := ih this
      exact ⟨o :: a, b, rfl, by grind⟩

/-- Each process that was forked has one version. -/
theorem one_version {w : Nat} (h : .forked w ∈ (exec cfg events).log) :
    ∃ v o, .runs w v o ∈ (exec cfg events).log ∧
      ∀ v' o', .runs w v' o' ∈ (exec cfg events).log → v' = v ∧ o' = o := by
  obtain ⟨a, b, hab⟩ := List.append_of_mem h
  obtain ⟨⟨v, o, rest, rfl⟩, _⟩ := version_allowed hab
  have hr : .runs w v o ∈ (exec cfg events).log := by simp [hab]
  exact ⟨v, o, hr, fun _ _ h' => (versions_exec cfg events).versions.ok.unique hr h'⟩

/-- A process of the first start, or of a round of a reload, runs the version that the `locate()` of this
start found. This call is the first act of the start: nothing comes between `roundStart` and it. So each
round follows the link again. -/
theorem round_version {w v : Nat}
    (h : (exec cfg events).log = later ++ .runs w v .round :: earlier) :
    ∃ since before, earlier = since ++ .located v :: before ∧ .roundStart ∉ since ∧
      (before = [] ∨ ∃ rest, before = .roundStart :: rest) := by
  obtain ⟨⟨_, hv⟩, hl⟩ := version_allowed h
  clear h
  have key : ∀ l, located (round l) = some v →
      ∃ since before, l = since ++ .located v :: before ∧ .roundStart ∉ since := by
    intro l
    induction l with
    | nil => simp [round, since, located]
    | cons o l ih =>
      intro hv
      by_cases hs : o = .roundStart
      · subst hs
        simp [round, since, located] at hv
      · by_cases ho : ∃ v', o = .located v'
        · obtain ⟨v', rfl⟩ := ho
          obtain rfl : v' = v := by simpa [round, since, located] using hv
          exact ⟨[], l, rfl, by simp⟩
        · rw [located_cons hs (by simpa using ho)] at hv
          obtain ⟨a, b, rfl, ha⟩ := ih hv
          exact ⟨o :: a, b, rfl, by grind⟩
  obtain ⟨a, b, rfl, ha⟩ := key _ hv
  exact ⟨a, b, rfl, ha, (versionsOk_split hl rfl).1⟩

/-- All the processes of one round have the same version. -/
theorem round_has_one_version {w w' v v' : Nat} {during before : List Obs}
    (h : (exec cfg events).log =
      later ++ .runs w v .round :: (during ++ .runs w' v' .round :: before))
    (hd : .roundStart ∉ during) : v = v' := by
  obtain ⟨⟨_, hv⟩, hl⟩ := version_allowed h
  obtain ⟨⟨_, hv'⟩, _⟩ := versionsOk_split hl rfl
  have hn : ∀ x, .located x ∉ during := by
    intro x hx
    obtain ⟨a, b, rfl⟩ := List.append_of_mem hx
    have := (versionsOk_split hl (by simp : _ = a ++ .located x ::
      (b ++ .runs w' v' .round :: before))).1
    rcases this with this | ⟨rest, this⟩
    · simp at this
    · cases b <;> simp_all
  have hsince : located (round (during ++ .runs w' v' .round :: before)) =
      located (round (.runs w' v' .round :: before)) := by
    clear h hl hv
    induction during with
    | nil => rfl
    | cons o during ih =>
      rw [List.cons_append, located_cons (by grind) (by rintro x rfl; exact hn x (by simp))]
      exact ih (by grind) (by grind) (fun x hx => hn x (by simp [hx]))
  rw [hsince, located_cons (by simp) (by simp), hv'] at hv
  simpa using hv.symm

/-- A replacement runs the version of the last start that succeeded (the first start, or a round of a
reload), whatever the link is now. The only exception has its own origin: see `fallback_version`. -/
theorem replacement_version {w v : Nat}
    (h : (exec cfg events).log = later ++ .runs w v .replacement :: earlier) :
    ∃ since before, earlier = since ++ .accepted v :: before ∧ ∀ v', .accepted v' ∉ since :=
  accepted_split (version_allowed h).1.2

/-- A replacement follows the link only when the version in service, `v'`, does not exist any more. -/
theorem fallback_version {w v : Nat}
    (h : (exec cfg events).log = later ++ .runs w v .fallback :: earlier) :
    (∃ call, cfg.gone call = true ∧ cfg.lookup call = some v) ∧
      ∃ v' since before, earlier = .gone v' :: (since ++ .accepted v' :: before) ∧
        ∀ x, .accepted x ∉ since := by
  obtain ⟨⟨_, ⟨v', rest, rfl⟩, hc⟩, hl⟩ := version_allowed h
  obtain ⟨a, b, rfl, ha⟩ := accepted_split hl.1
  exact ⟨hc, v', a, b, rfl, ha⟩

/-- `accepted v`: a start found `v`, and all its processes listened. The version of a round that fails gets
no such entry. -/
theorem accepted_version {v : Nat} (h : (exec cfg events).log = later ++ .accepted v :: earlier) :
    located (round earlier) = some v :=
  (version_allowed h).1

/-- No process of a refused version enters service: a process in service runs a version that a start
accepted before. The exception is a replacement of a version that does not exist any more. -/
theorem service_runs_accepted {w : Nat}
    (h : (exec cfg events).log = later ++ .serve w :: earlier) :
    ∃ v o, .runs w v o ∈ earlier ∧ (.accepted v ∈ earlier ∨ o = .fallback) := by
  obtain ⟨v, ⟨h1, h2⟩ | ⟨h1, h2, _⟩ | h1⟩ := (version_allowed h).1
  · exact ⟨v, _, h1, Or.inl (accepted_mem h2)⟩
  · exact ⟨v, _, h1, Or.inl h2⟩
  · exact ⟨v, _, h1, Or.inr rfl⟩

/-- The version accepted last enters service, except for a stand-in, that can run an earlier accepted
version. -/
theorem service_runs_last_accepted {w : Nat}
    (h : (exec cfg events).log = later ++ .serve w :: earlier) (hs : .standIn w ∉ earlier) :
    ∃ v o, .runs w v o ∈ earlier ∧ (o = .fallback ∨
      ∃ since before, earlier = since ++ .accepted v :: before ∧ ∀ v', .accepted v' ∉ since) := by
  obtain ⟨v, ⟨h1, h2⟩ | ⟨h1, _, h2⟩ | h1⟩ := (version_allowed h).1
  · exact ⟨v, _, h1, Or.inr (accepted_split h2)⟩
  · exact ⟨v, _, h1, Or.inr (accepted_split (h2.resolve_left hs))⟩
  · exact ⟨v, _, h1, Or.inl rfl⟩

end Handover
