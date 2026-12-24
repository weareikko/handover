import Handover.Invariant

/-!
# The version of each process

A second invariant, about the calls of `locate` and the versions that `fork` gets.
-/

namespace Handover

/-- The version that the last `locate()` of a start found. -/
def located : List Obs → Option Nat
  | [] => none
  | .located v :: _ => some v
  | _ :: l => located l

/-- The version in service: the one of the last start that succeeded. -/
def accepted : List Obs → Option Nat
  | [] => none
  | .accepted v :: _ => some v
  | _ :: l => accepted l

/-- What must be true of the log `l` when the entry `o` comes after it. -/
def VersionOk (cfg : Config) (o : Obs) (l : List Obs) : Prop :=
  match o with
  | .located _ => l = [] ∨ ∃ rest, l = .roundStart :: rest
  | .runs w v .round => (∀ v o, .runs w v o ∉ l) ∧ located (round l) = some v
  | .runs w v .replacement => (∀ v o, .runs w v o ∉ l) ∧ accepted l = some v
  | .runs w v .fallback =>
    (∀ v o, .runs w v o ∉ l) ∧ (∃ v' rest, l = .gone v' :: rest) ∧
      ∃ call, cfg.gone call = true ∧ cfg.lookup call = some v
  | .gone v => accepted l = some v
  | .accepted v => located (round l) = some v
  | .forked w => ∃ v o rest, l = .runs w v o :: rest
  | .serve w =>
    ∃ v, (.runs w v .round ∈ l ∧ accepted l = some v) ∨
      (.runs w v .replacement ∈ l ∧ .accepted v ∈ l ∧ (.standIn w ∈ l ∨ accepted l = some v)) ∨
      .runs w v .fallback ∈ l
  | _ => True

/-- Each entry of the log was right when it came. -/
def VersionsOk (cfg : Config) : List Obs → Prop
  | [] => True
  | o :: l => VersionOk cfg o l ∧ VersionsOk cfg l

/-- An entry that changes neither the last `locate()` nor the version in service. -/
def Plain : Obs → Prop
  | .located _ | .accepted _ | .roundStart => False
  | _ => True

/-- An entry that says nothing about a version. -/
def Silent : Obs → Prop
  | .located _ | .accepted _ | .roundStart | .runs _ _ _ | .gone _ | .forked _ | .serve _ => False
  | _ => True

theorem Silent.plain {o : Obs} (h : Silent o) : Plain o := by
  cases o <;> simp_all [Silent, Plain]

variable {cfg : Config} {s s' s'' : State}

theorem accepted_cons {o : Obs} {l : List Obs} (h : Plain o) : accepted (o :: l) = accepted l := by
  cases o <;> simp_all [Plain, accepted]

theorem located_cons {o : Obs} {l : List Obs} (h : o ≠ .roundStart) (hv : ∀ v, o ≠ .located v) :
    located (round (o :: l)) = located (round l) := by
  cases o <;> simp_all [round, since, located]

theorem accepted_grow {l l' : List Obs} (g : Grow Plain l l') : accepted l' = accepted l := by
  obtain ⟨new, rfl, h⟩ := g
  induction new with
  | nil => rfl
  | cons o new ih =>
    rw [List.cons_append, accepted_cons (h o (by simp)), ih fun x hx => h x (by simp [hx])]

theorem located_grow {l l' : List Obs} (g : Grow Plain l l') :
    located (round l') = located (round l) := by
  obtain ⟨new, rfl, h⟩ := g
  induction new with
  | nil => rfl
  | cons o new ih =>
    have hp := h o (by simp)
    rw [List.cons_append, located_cons (by rintro rfl; exact hp) (by rintro v rfl; exact hp), ih fun x hx => h x (by simp [hx])]

theorem VersionsOk.silent {l l' : List Obs} (h : VersionsOk cfg l) (g : Grow Silent l l') :
    VersionsOk cfg l' := by
  obtain ⟨new, rfl, hn⟩ := g
  induction new with
  | nil => exact h
  | cons o new ih =>
    refine ⟨?_, ih fun x hx => hn x (by simp [hx])⟩
    have := hn o (by simp)
    cases o <;> simp_all [Silent, VersionOk]

/-- With no version in service, the log has no trace of one. -/
theorem nothing_accepted {l : List Obs} (h : VersionsOk cfg l) (ha : accepted l = none) :
    (∀ v, .accepted v ∉ l) ∧ (∀ v, .gone v ∉ l) ∧ (∀ w v, .runs w v .fallback ∉ l) ∧
      ∀ w, .serve w ∉ l := by
  induction l with
  | nil => simp
  | cons o l ih =>
    obtain ⟨ho, hl⟩ := h
    have hp : accepted l = none := by
      cases o <;> simp_all [accepted]
    have ih := ih hl hp
    cases o with
    | accepted v => simp [accepted] at ha
    | gone v => simp [VersionOk, hp] at ho
    | serve w => simp only [VersionOk] at ho; grind
    | runs w v origin => cases origin <;> simp only [VersionOk] at ho <;> grind
    | _ => grind

/-- The parts of the state that have a role here, and entries of the kind `K` in the log. -/
structure Ext (K : Obs → Prop) (s s' : State) : Prop where
  main : s'.main = s.main
  replacing : s'.replacing = s.replacing
  generation : s'.generation = s.generation
  version : s'.version = s.version
  candidate : s'.candidate = s.candidate
  ready : s'.ready = s.ready
  log : Grow K s.log s'.log

/-- Nothing changes for the versions. -/
structure Still (s s' : State) : Prop extends Ext Silent s s' where
  forks : s'.forks = s.forks

theorem Still.trans (h : Still s s') (h' : Still s' s'') : Still s s'' :=
  ⟨⟨h'.main.trans h.main, h'.replacing.trans h.replacing, h'.generation.trans h.generation,
    h'.version.trans h.version, h'.candidate.trans h.candidate, h'.ready.trans h.ready,
    h.log.trans h'.log⟩, h'.forks.trans h.forks⟩

theorem Still.same (hm : s'.main = s.main) (hr : s'.replacing = s.replacing)
    (hg : s'.generation = s.generation) (hv : s'.version = s.version)
    (hc : s'.candidate = s.candidate) (hy : s'.ready = s.ready) (hf : s'.forks = s.forks)
    (hl : s'.log = s.log) : Still s s' :=
  ⟨⟨hm, hr, hg, hv, hc, hy, by rw [hl]; exact Grow.refl⟩, hf⟩

theorem Still.refl : Still s s := .same rfl rfl rfl rfl rfl rfl rfl rfl

theorem Still.emit {o : Obs} (h : Silent o) : Still s (s.emit o) :=
  ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl, Grow.refl.cons h⟩, rfl⟩

theorem Still.arm {p : Purpose} : Still s (s.arm p) :=
  ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl, Grow.refl.cons trivial⟩, rfl⟩

theorem Still.foldl {f : State → Nat → State} (hf : ∀ s w, Still s (f s w)) (ws : List Nat) :
    ∀ s, Still s (ws.foldl f s) := by
  induction ws with
  | nil => exact fun _ => .refl
  | cons w ws ih => exact fun s => (hf s w).trans (ih _)

theorem Still.terminate {w : Nat} : Still s (s.terminate w) := by
  unfold State.terminate
  split
  · exact .refl
  · refine Still.trans (Still.trans (Still.trans ?_ (.emit (o := .sigterm w) trivial)) .arm) .arm
    exact .same rfl rfl rfl rfl rfl rfl rfl rfl

theorem Still.leave {w : Nat} : Still s (s.leave w) := by
  unfold State.leave
  split
  · refine Still.trans ?_ (.emit (by exact trivial))
    exact .same rfl rfl rfl rfl rfl rfl rfl rfl
  · exact .refl

theorem Still.retire {w : Nat} : Still s (s.retire w) := by
  unfold State.retire
  dsimp only
  repeat' split
  · exact .emit (by exact trivial)
  · exact ((Still.emit (by exact trivial)).trans .leave).trans .arm
  · exact .refl

theorem Still.retireAll {ws : List Nat} : Still s (s.retireAll ws) :=
  Still.foldl (fun _ _ => .retire) ws s

theorem Still.finishWhenEmpty : Still s s.finishWhenEmpty := by
  unfold State.finishWhenEmpty
  repeat' split
  · refine Still.trans ?_ (.emit (by exact trivial))
    exact .same rfl rfl rfl rfl rfl rfl rfl rfl
  · exact .refl
  · exact .refl

theorem Still.stopAll {code : Nat} : Still s (s.stopAll code) := by
  unfold State.stopAll
  split
  · exact .refl
  · refine Still.trans ?_ .finishWhenEmpty
    refine Still.trans ?_ (Still.foldl (fun _ _ => .terminate) _ _)
    refine Still.trans ?_ (.emit (by exact trivial))
    exact .same rfl rfl rfl rfl rfl rfl rfl rfl

theorem Still.startFailed : Still s s.startFailed := by
  unfold State.startFailed
  refine Still.trans ?_ .finishWhenEmpty
  refine Still.trans ?_ (.emit (by exact trivial))
  exact .same rfl rfl rfl rfl rfl rfl rfl rfl

theorem Still.finishReload {ok r : Bool} : Still s (s.finishReload ok r) := by
  unfold State.finishReload
  dsimp only
  split
  · exact .same rfl rfl rfl rfl rfl rfl rfl rfl
  · refine Still.trans ?_ (.emit (by exact trivial))
    exact .same rfl rfl rfl rfl rfl rfl rfl rfl

theorem Still.replaceFailed {g : Nat} : Still s (s.replaceFailed g) := by
  unfold State.replaceFailed
  dsimp only
  repeat' split
  · exact .refl
  · exact (Still.emit (by exact trivial)).trans .stopAll
  · exact (Still.emit (by exact trivial)).trans .arm

/-- The log is right, and so is the version of each process that a `#replaceOne` waits for. -/
structure Versions (cfg : Config) (s : State) : Prop where
  ok : VersionsOk cfg s.log
  forks : ∀ w v o, .runs w v o ∈ s.log → w < s.forks
  version : ∀ v, accepted s.log = some v → s.version = v
  replacing : ∀ p ∈ s.replacing, p.2 ≤ s.generation ∧
    ∃ v, (.runs p.1 v .replacement ∈ s.log ∧ .accepted v ∈ s.log) ∨ .runs p.1 v .fallback ∈ s.log

/-- A replacement of the last generation runs the version in service. -/
def Current (s : State) : Prop :=
  ∀ p ∈ s.replacing, p.2 = s.generation → ∀ v, .runs p.1 v .replacement ∈ s.log →
    accepted s.log = some v

/-- The processes `ws` of a start all run the version that its `locate()` found. -/
structure Together (s : State) (ws : List Nat) : Prop where
  located : located (round s.log) = some s.candidate
  runs : ∀ w ∈ ws, .runs w s.candidate .round ∈ s.log
  first : s.ready = false → accepted s.log = none

def MainVersions (s : State) : Prop :=
  match s.main with
  | .idle => True
  | .starting batch current => Together s (batch ++ [current])

structure VersionInv (cfg : Config) (s : State) : Prop where
  versions : Versions cfg s
  current : Current s
  main : MainVersions s

theorem Together.ext {ws : List Nat} (h : Together s ws) (e : Ext Plain s s') : Together s' ws := by
  obtain ⟨a, b, c⟩ := h
  refine ⟨?_, ?_, ?_⟩
  · rw [located_grow e.log, e.candidate, a]
  · rw [e.candidate]
    exact fun w hw => e.log.mem (b w hw)
  · rw [accepted_grow e.log, e.ready]
    exact c

theorem Still.ext (h : Still s s') : Ext Plain s s' :=
  ⟨h.main, h.replacing, h.generation, h.version, h.candidate, h.ready,
    h.log.mono fun _ => Silent.plain⟩

theorem Versions.still (h : Versions cfg s) (e : Still s s') : Versions cfg s' := by
  have h1 := fun o => e.log.mem (o := o)
  have h2 := fun o => e.log.mem_or (o := o)
  obtain ⟨a, b, c, d⟩ := h
  refine ⟨a.silent e.log, ?_, ?_, ?_⟩
  · intro w v o hx
    rw [e.forks]
    exact b w v o ((h2 _ hx).resolve_right (by simp [Silent]))
  · rw [accepted_grow e.ext.log, e.version]
    exact c
  · rw [e.replacing, e.generation]
    grind

theorem Current.still (h : Current s) (e : Still s s') : Current s' := by
  unfold Current at *
  rw [e.replacing, e.generation, accepted_grow e.ext.log]
  intro p hp hg v hv
  exact h p hp hg v ((e.log.mem_or hv).resolve_right (by simp [Silent]))

theorem MainVersions.ext (h : MainVersions s) (e : Ext Plain s s') : MainVersions s' := by
  unfold MainVersions at *
  rw [e.main]
  cases hm : s.main with
  | idle => trivial
  | starting batch current =>
    simp only [hm] at h
    exact h.ext e

theorem MainVersions.replace {l : List (Nat × Nat)} (h : MainVersions s) :
    MainVersions { s with replacing := l } := by
  unfold MainVersions at *
  cases hm : s.main with
  | idle => simp
  | starting batch current =>
    simp only [hm] at h ⊢
    exact ⟨h.1, h.2, h.3⟩

theorem VersionInv.still (h : VersionInv cfg s) (e : Still s s') : VersionInv cfg s' :=
  ⟨h.versions.still e, h.current.still e, h.main.ext e.ext⟩

theorem VersionInv.idle (h : Versions cfg s) (hc : Current s) (hm : s.main = .idle) :
    VersionInv cfg s := ⟨h, hc, by simp [MainVersions, hm]⟩

/-! ## The calls of `fork` -/

/-- What `VersionOk` asks for a new process. -/
def Right (cfg : Config) (s : State) (v : Nat) : Origin → Prop
  | .round => located (round s.log) = some v
  | .replacement => accepted s.log = some v
  | .fallback => (∃ v' rest, s.log = .gone v' :: rest) ∧
      ∃ call, cfg.gone call = true ∧ cfg.lookup call = some v

theorem fork_versions {v : Nat} {o : Origin} (h : Versions cfg s) (hc : Current s)
    (hv : Right cfg s v o) :
    Versions cfg (s.fork cfg v o).1 ∧ Current (s.fork cfg v o).1 ∧ Ext Plain s (s.fork cfg v o).1 ∧
      ∀ w, (s.fork cfg v o).2 = some w → .runs w v o ∈ (s.fork cfg v o).1.log ∧ w = s.forks := by
  have hnew : ∀ v o, .runs s.forks v o ∉ s.log := fun v o hx =>
    Nat.lt_irrefl _ (h.forks _ v o hx)
  have hok : VersionOk cfg (.runs s.forks v o) s.log := by
    cases o
    · exact ⟨hnew, hv⟩
    · exact ⟨hnew, hv⟩
    · exact ⟨hnew, hv.1, hv.2⟩
  have hold : ∀ p ∈ s.replacing, p.1 ≠ s.forks := by
    intro p hp hx
    obtain ⟨_, v, hr | hr⟩ := h.replacing p hp
    · exact hnew _ _ (hx ▸ hr.1)
    · exact hnew _ _ (hx ▸ hr)
  obtain ⟨a, b, c, d⟩ := h
  unfold State.fork
  dsimp only
  split
  · exact ⟨⟨a, b, c, d⟩, hc, ⟨rfl, rfl, rfl, rfl, rfl, rfl, Grow.refl⟩, by simp⟩
  · split
    · refine ⟨⟨⟨trivial, hok, a⟩, ?_, ?_, ?_⟩, ?_, ⟨rfl, rfl, rfl, rfl, rfl, rfl,
        (Grow.refl.cons (o := .runs _ _ _) trivial).cons trivial⟩, by simp⟩
      · simp only [State.emit]
        grind
      · simpa [State.emit, accepted] using c
      · simp only [State.emit]
        grind
      · intro p hp hg v' hx
        have := hold p hp
        exact hc p hp hg v' (by simp only [State.emit] at hx; grind)
    · refine ⟨⟨⟨trivial, ⟨v, o, s.log, rfl⟩, hok, a⟩, ?_, ?_, ?_⟩, ?_, ⟨rfl, rfl, rfl, rfl, rfl, rfl,
        ((Grow.refl.cons (o := .runs _ _ _) trivial).cons (o := .forked _) trivial).cons trivial⟩,
        by simp [State.emit, State.arm]⟩
      · simp only [State.emit, State.arm]
        grind
      · simpa [State.emit, State.arm, accepted] using c
      · simp only [State.emit, State.arm]
        grind
      · intro p hp hg v' hx
        have := hold p hp
        exact hc p hp hg v' (by simp only [State.emit, State.arm] at hx; grind)

theorem startFirst_versions (h : Versions cfg s) (hc : Current s)
    (hl : s.log = [] ∨ ∃ rest, s.log = .roundStart :: rest)
    (hf : s.ready = false → accepted s.log = none) :
    Versions cfg (s.startFirst cfg).1 ∧ Current (s.startFirst cfg).1 ∧
      (s.startFirst cfg).1.main = s.main ∧
      ∀ w, (s.startFirst cfg).2 = some w → Together (s.startFirst cfg).1 [w] := by
  unfold State.startFirst
  dsimp only
  split
  · rename_i v _
    have h1 : Versions cfg
        ({ s with lookups := s.lookups + 1, candidate := v }.emit (.located v)) := by
      obtain ⟨a, b, c, d⟩ := h
      refine ⟨⟨hl, a⟩, ?_, ?_, ?_⟩
      · simpa [State.emit] using b
      · simpa [State.emit, accepted] using c
      · simpa [State.emit] using d
    have hc1 : Current ({ s with lookups := s.lookups + 1, candidate := v }.emit (.located v)) := by
      simpa [Current, State.emit, accepted] using hc
    have hv : located (round (.located v :: s.log)) = some v := by
      simp [round, since, located]
    obtain ⟨a, b, e, d⟩ := fork_versions (o := .round) h1 hc1 hv
    refine ⟨a, b, e.main, fun w hw => ?_⟩
    have t : Together ({ s with lookups := s.lookups + 1, candidate := v }.emit (.located v)) [] :=
      ⟨hv, by simp, by simpa [State.emit, accepted] using hf⟩
    have t := t.ext e
    refine ⟨t.located, ?_, t.first⟩
    simp only [List.mem_singleton, forall_eq]
    rw [e.candidate]
    exact (d w hw).1
  · have e : Still s ({ s with lookups := s.lookups + 1 }.emit .locateFailed) :=
      Still.trans (s' := { s with lookups := s.lookups + 1 })
        (.same rfl rfl rfl rfl rfl rfl rfl rfl) (.emit (o := .locateFailed) (by exact trivial))
    exact ⟨h.still e, hc.still e, rfl, by simp⟩

theorem startReplacement_versions (h : Versions cfg s) (hc : Current s)
    (hs : ∃ w, .serve w ∈ s.log) :
    Versions cfg (s.startReplacement cfg).1 ∧ Current (s.startReplacement cfg).1 ∧
      Ext Plain s (s.startReplacement cfg).1 ∧
      ∀ w, (s.startReplacement cfg).2 = some w →
        (.runs w s.version .replacement ∈ (s.startReplacement cfg).1.log ∨
          ∃ v, .runs w v .fallback ∈ (s.startReplacement cfg).1.log) ∧
        accepted s.log = some s.version ∧ ∀ v o, .runs w v o ∉ s.log := by
  have hacc : accepted s.log = some s.version := by
    cases ha : accepted s.log with
    | none =>
      obtain ⟨w, hw⟩ := hs
      exact absurd hw ((nothing_accepted h.ok ha).2.2.2 w)
    | some v => rw [h.version v ha]
  have hnew : ∀ v o, .runs s.forks v o ∉ s.log := fun v o hx =>
    Nat.lt_irrefl _ (h.forks _ v o hx)
  have e0 : Still s { s with lookups := s.lookups + 1 } := .same rfl rfl rfl rfl rfl rfl rfl rfl
  have h0 := h.still e0
  have hc0 := hc.still e0
  unfold State.startReplacement
  dsimp only
  split
  · rename_i hgone
    have h1 : Versions cfg ({ s with lookups := s.lookups + 1 }.emit (.gone s.version)) := by
      obtain ⟨a, b, c, d⟩ := h
      refine ⟨⟨hacc, a⟩, ?_, ?_, ?_⟩
      · simpa [State.emit] using b
      · simpa [State.emit, accepted] using c
      · simpa [State.emit] using d
    have hc1 : Current ({ s with lookups := s.lookups + 1 }.emit (.gone s.version)) := by
      simpa [Current, State.emit, accepted] using hc
    have g1 : Grow Plain s.log (.gone s.version :: s.log) := Grow.refl.cons trivial
    split
    · rename_i v hv
      obtain ⟨a, b, e, d⟩ := fork_versions (o := .fallback) (v := v) h1 hc1
        ⟨⟨_, _, rfl⟩, _, hgone, hv⟩
      refine ⟨a, b, ⟨e.main, e.replacing, e.generation, e.version, e.candidate, e.ready,
        g1.trans e.log⟩, fun w hw => ⟨Or.inr ⟨v, (d w hw).1⟩, hacc, ?_⟩⟩
      rw [(d w hw).2]
      exact hnew
    · refine ⟨h1.still (.emit (by exact trivial)), hc1.still (.emit (by exact trivial)),
        ⟨rfl, rfl, rfl, rfl, rfl, rfl, g1.cons trivial⟩, by simp⟩
  · obtain ⟨a, b, e, d⟩ := fork_versions (o := .replacement) (v := s.version) h0 hc0 hacc
    refine ⟨a, b, ⟨e.main, e.replacing, e.generation, e.version, e.candidate, e.ready, e.log⟩,
      fun w hw => ⟨Or.inl (d w hw).1, hacc, ?_⟩⟩
    rw [(d w hw).2]
    exact hnew

/-! ## The loop of `reload` -/

theorem VersionInv.beginRound (h : Versions cfg s) (hc : Current s) (hm : s.main = .idle)
    (hr : s.ready = true) : VersionInv cfg (s.beginRound cfg) := by
  have h1 : Versions cfg ({ s with pending := false, reloading := true }.emit .roundStart) := by
    obtain ⟨a, b, c, d⟩ := h
    refine ⟨⟨trivial, a⟩, ?_, ?_, ?_⟩
    · simpa [State.emit] using b
    · simpa [State.emit, accepted] using c
    · simpa [State.emit] using d
  have hc1 : Current ({ s with pending := false, reloading := true }.emit .roundStart) := by
    simpa [Current, State.emit, accepted] using hc
  obtain ⟨a, b, m, t⟩ := startFirst_versions h1 hc1 (Or.inr ⟨_, rfl⟩) (by simp [State.emit, hr])
  unfold State.beginRound
  split <;> rename_i heq <;> rw [heq] at a b m t
  · rename_i w
    have t := t w rfl
    exact ⟨⟨a.1, a.2, a.3, a.4⟩, b, ⟨t.1, by simpa using t.2, t.3⟩⟩
  · rename_i s'
    have e : Still s' ((s'.emit (.roundFailed s'.replaced)).finishReload false s'.replaced) :=
      Still.trans (.emit (by exact trivial)) .finishReload
    exact .idle (a.still e) (b.still e) (e.main.trans (m.trans hm))

theorem VersionInv.beginReload (h : Versions cfg s) (hc : Current s) (hm : s.main = .idle)
    (hr : s.ready = true) : VersionInv cfg (s.beginReload cfg) := by
  have e : Still s ({ s with before := s.active }.emit .reloadStart) :=
    Still.trans (s' := { s with before := s.active })
      (.same rfl rfl rfl rfl rfl rfl rfl rfl) (.emit (o := .reloadStart) (by exact trivial))
  exact .beginRound (h.still e) (hc.still e) hm hr

theorem VersionInv.nextRound {ok r : Bool} (h : Versions cfg s) (hc : Current s)
    (hm : s.main = .idle) (hr : s.ready = true) : VersionInv cfg (s.nextRound cfg ok r) := by
  unfold State.nextRound
  split
  · exact .beginRound h hc hm hr
  · exact .idle (h.still .finishReload) (hc.still .finishReload) (Still.finishReload.main.trans hm)

theorem VersionInv.startAllFailed {batch : List Nat} (h : Versions cfg s) (hc : Current s)
    (hm : s.main = .idle) : VersionInv cfg (s.startAllFailed cfg batch) := by
  have e := Still.retireAll (s := s) (ws := batch)
  have h := h.still e
  have hc := hc.still e
  have hm := e.main.trans hm
  unfold State.startAllFailed
  dsimp only
  generalize s.retireAll batch = s at *
  split
  · rename_i hr
    exact .nextRound (h.still (.emit (by exact trivial))) (hc.still (.emit (by exact trivial))) hm hr
  · split
    · exact .idle h hc hm
    · exact .idle (h.still .startFailed) (hc.still .startFailed) (Still.startFailed.main.trans hm)

theorem VersionsOk.serveAll {v : Nat} (ws : List Nat) : ∀ l, VersionsOk cfg l →
    (∀ w ∈ ws, .runs w v .round ∈ l) → accepted l = some v →
    VersionsOk cfg ((ws.map Obs.serve).reverse ++ l) := by
  induction ws with
  | nil => exact fun _ h _ _ => h
  | cons w ws ih =>
    intro l h hr ha
    have := ih (.serve w :: l) ⟨⟨v, Or.inl ⟨hr w (by simp), ha⟩⟩, h⟩
      (fun x hx => by simp [hr x (by simp [hx])]) (by simpa [accepted] using ha)
    simpa using this

theorem VersionInv.startAllDone {batch : List Nat} (h : Versions cfg s) (hm : s.main = .idle)
    (ht : Together s batch) : VersionInv cfg (s.accept.startAllDone cfg batch) := by
  have hacc : accepted s.accept.log = some s.candidate := rfl
  have g : Grow Plain s.accept.log (s.accept.putInService batch).log :=
    serveAll_grow.mono (by rintro o ⟨w, _, rfl⟩; trivial)
  have hmem := fun o => g.mem (o := o)
  have hor := fun o => (serveAll_grow (s := s.accept) (ws := batch)).mem_or (o := o)
  have hv : Versions cfg (s.accept.putInService batch) := by
    obtain ⟨a, b, c, d⟩ := h
    refine ⟨VersionsOk.serveAll (v := s.candidate) batch _ ⟨ht.located, a⟩
      (fun w hw => List.mem_cons_of_mem _ (ht.runs w hw)) hacc, ?_, ?_, ?_⟩
    · intro w v o hx
      have := (hor _ hx).resolve_right (by simp)
      exact b w v o (by simpa [State.accept, State.emit] using this)
    · rw [accepted_grow g, hacc]
      rintro v ⟨⟩
      rfl
    · intro p hp
      obtain ⟨hg, v, hr⟩ := d p hp
      refine ⟨hg, v, hr.imp (fun hr => ⟨?_, ?_⟩) fun hr => ?_⟩
      · exact hmem _ (List.mem_cons_of_mem _ hr.1)
      · exact hmem _ (List.mem_cons_of_mem _ hr.2)
      · exact hmem _ (List.mem_cons_of_mem _ hr)
  unfold State.startAllDone
  dsimp only
  split
  · rename_i hr
    have h2 : Versions cfg
        { s.accept.putInService batch with generation := s.accept.generation + 1 } :=
      ⟨hv.1, hv.2, hv.3, fun p hp => ⟨Nat.le_succ_of_le (hv.4 p hp).1, (hv.4 p hp).2⟩⟩
    have hc2 : Current
        { s.accept.putInService batch with generation := s.accept.generation + 1 } := by
      intro p hp hg
      have : p.2 ≤ s.accept.generation := (hv.4 p hp).1
      have hg : p.2 = s.accept.generation + 1 := hg
      omega
    have e := Still.trans (Still.retireAll (s := { s.accept.putInService batch with
      generation := s.accept.generation + 1 }) (ws := s.accept.active)) (.emit (o := .roundOk) trivial)
    exact .nextRound (h2.still e) (hc2.still e) (e.main.trans hm) (e.ready.trans hr)
  · rename_i hr
    have hnone : s.replacing = [] := by
      have hr : s.ready = false := by simpa [State.accept, State.emit] using hr
      have hn := nothing_accepted h.ok (ht.first hr)
      apply List.eq_nil_iff_forall_not_mem.mpr
      intro p hp
      obtain ⟨_, v, hx | hx⟩ := h.replacing p hp
      · exact hn.1 v hx.2
      · exact hn.2.2.1 _ _ hx
    have hc : Current (s.accept.putInService batch) := by
      intro p hp
      have hp : p ∈ s.replacing := hp
      simp [hnone] at hp
    split
    · exact .idle hv hc hm
    · have h2 : Versions cfg ({ s.accept.putInService batch with ready := true }.emit .onReady) := by
        obtain ⟨a, b, c, d⟩ := hv
        refine ⟨⟨trivial, a⟩, ?_, ?_, ?_⟩
        · simpa [State.emit] using b
        · simpa [State.emit, accepted] using c
        · simpa [State.emit] using d
      have hc2 : Current ({ s.accept.putInService batch with ready := true }.emit .onReady) := by
        intro p hp
        have hp : p ∈ s.replacing := hp
        simp [hnone] at hp
      split
      · exact .beginReload h2 hc2 hm rfl
      · exact .idle h2 hc2 hm

theorem VersionInv.mainSettled {batch : List Nat} {w : Nat} {ok : Bool} (h : VersionInv cfg s)
    (hm : s.main = .starting batch w) : VersionInv cfg (s.mainSettled cfg batch w ok) := by
  have ht : Together s (batch ++ [w]) := by
    have := h.main
    unfold MainVersions at this
    simpa only [hm] using this
  have h1 : Versions cfg { s with main := .idle } :=
    ⟨h.versions.1, h.versions.2, h.versions.3, h.versions.4⟩
  have hc1 : Current { s with main := .idle } := h.current
  have ht : Together { s with main := .idle } (batch ++ [w]) := ⟨ht.1, ht.2, ht.3⟩
  unfold State.mainSettled
  dsimp only
  split
  · split
    · obtain ⟨a, b, e, d⟩ := fork_versions (o := .round) (v := s.candidate) h1 hc1 ht.located
      split <;> rename_i heq <;> rw [heq] at a b e d
      · rename_i s' next
        have ht := ht.ext e
        have hn := (d next rfl).1
        refine ⟨⟨a.1, a.2, a.3, a.4⟩, b, ⟨ht.1, ?_, ht.3⟩⟩
        have hr := ht.runs
        have hcand : s'.candidate = s.candidate := e.candidate
        intro x hx
        rcases List.mem_append.mp hx with hx | hx
        · exact hr x hx
        · obtain rfl : x = next := by simpa using hx
          show Obs.runs x s'.candidate .round ∈ s'.log
          rw [hcand]
          exact hn
      · exact .startAllFailed a b e.main
    · split
      · exact .startAllDone h1 rfl ht
      · exact .startAllFailed h1 hc1 rfl
  · exact .startAllFailed h1 hc1 rfl

/-! ## The loop of `#replaceOne` -/

/-- A process has one version, and one reason for it. -/
theorem VersionsOk.unique {l : List Obs} {w v v' : Nat} {o o' : Origin} (h : VersionsOk cfg l)
    (h1 : .runs w v o ∈ l) (h2 : .runs w v' o' ∈ l) : v' = v ∧ o' = o := by
  induction l with
  | nil => simp at h1
  | cons x l ih =>
    obtain ⟨hx, hl⟩ := h
    have ih := ih hl
    have hn : ∀ v o, x = .runs w v o → ∀ v o, .runs w v o ∉ l := by
      rintro v o rfl
      cases o <;> exact hx.1
    grind

theorem accepted_mem {l : List Obs} {v : Nat} (h : accepted l = some v) : .accepted v ∈ l := by
  induction l with
  | nil => simp [accepted] at h
  | cons o l ih => cases o <;> simp_all [accepted]

theorem VersionInv.replaceOne {g : Nat} (h : VersionInv cfg s) (hs : ∃ w, .serve w ∈ s.log) :
    VersionInv cfg (s.replaceOne cfg g) := by
  unfold State.replaceOne
  split
  · rename_i hg
    obtain ⟨a, b, e, d⟩ := startReplacement_versions h.versions h.current hs
    split <;> rename_i heq <;> rw [heq] at a b e d
    · rename_i s' w
      obtain ⟨hr, hacc, hnew⟩ := d w rfl
      dsimp only at a b e hr
      have hacc' : accepted s'.log = some s.version := (accepted_grow e.log).trans hacc
      have hg' : g = s'.generation := hg.2.trans e.generation.symm
      have hin := accepted_mem hacc'
      refine ⟨⟨a.1, a.2, a.3, ?_⟩, ?_, (h.main.ext e).replace⟩
      · intro p hp
        rcases List.mem_append.mp hp with hp | hp
        · exact a.4 p hp
        · obtain rfl : p = (w, g) := by simpa using hp
          refine ⟨Nat.le_of_eq hg', ?_⟩
          rcases hr with hr | ⟨v, hr⟩
          · exact ⟨_, Or.inl ⟨hr, hin⟩⟩
          · exact ⟨v, Or.inr hr⟩
      · intro p hp hpg v hv
        rcases List.mem_append.mp hp with hp | hp
        · exact b p hp hpg v hv
        · obtain rfl : p = (w, g) := by simpa using hp
          rcases hr with hr | ⟨v', hr⟩
          · rw [(a.ok.unique hr hv).1]
            exact hacc'
          · simpa using (a.ok.unique hr hv).2
    · exact (VersionInv.mk a b (h.main.ext e)).still .replaceFailed
  · exact h

theorem VersionInv.serveOne {w : Nat} (h : VersionInv cfg s) (hw : VersionOk cfg (.serve w) s.log) :
    VersionInv cfg (s.serveOne w) := by
  obtain ⟨⟨a, b, c, d⟩, e, f⟩ := h
  refine ⟨⟨⟨hw, a⟩, ?_, ?_, ?_⟩, ?_, ?_⟩
  · simpa [State.serveOne, State.emit] using b
  · simpa [State.serveOne, State.emit, accepted] using c
  · simpa [State.serveOne, State.emit] using d
  · simpa [Current, State.serveOne, State.emit, accepted] using e
  · exact f.ext ⟨rfl, rfl, rfl, rfl, rfl, rfl, Grow.refl.cons trivial⟩

theorem VersionInv.relieve (h : VersionInv cfg s) : VersionInv cfg (s.relieve cfg) := by
  unfold State.relieve
  repeat' split
  · exact h
  · exact h
  · refine h.still (Still.trans ?_ .retire)
    exact .same rfl rfl rfl rfl rfl rfl rfl rfl

theorem VersionInv.replacerSettled {w g : Nat} {ok : Bool} (h : VersionInv cfg s)
    (hp : (w, g) ∈ s.replacing) : VersionInv cfg (s.replacerSettled cfg w g ok) := by
  obtain ⟨_, v, hv⟩ := h.versions.replacing _ hp
  have hcur := h.current _ hp
  have h0 : VersionInv cfg { s with replacing := s.replacing.filter (·.1 ≠ w) } := by
    obtain ⟨⟨a, b, c, d⟩, e, f⟩ := h
    exact ⟨⟨a, b, c, fun p hp => d p (List.mem_filter.mp hp).1⟩,
      fun p hp => e p (List.mem_filter.mp hp).1, f.replace⟩
  unfold State.replacerSettled
  dsimp only
  repeat' split
  · rename_i hg
    refine (h0.serveOne ⟨v, Or.inr ?_⟩).relieve
    rcases hv with hv | hv
    · exact Or.inl ⟨hv.1, hv.2, Or.inr (hcur hg v hv.1)⟩
    · exact Or.inr hv
  · refine VersionInv.serveOne (h0.still (Still.trans (.emit (o := .standIn w) (by exact trivial))
      (.same rfl rfl rfl rfl rfl rfl rfl rfl))) ⟨v, Or.inr ?_⟩
    simp only [State.emit]
    rcases hv with hv | hv
    · exact Or.inl ⟨by simp [hv.1], by simp [hv.2], Or.inl (by simp)⟩
    · exact Or.inr (by simp [hv])
  · exact h0.still .retire
  · exact h0.still .replaceFailed

theorem mem_of_lookup {l : List (Nat × Nat)} {w g : Nat} (h : l.lookup w = some g) :
    (w, g) ∈ l := by
  induction l with
  | nil => simp at h
  | cons p l ih =>
    obtain ⟨a, b⟩ := p
    simp only [List.lookup_cons] at h
    split at h <;> simp_all

theorem VersionInv.settle {w : Nat} {ok : Bool} (h : VersionInv cfg s) :
    VersionInv cfg (s.settle cfg w ok) := by
  unfold State.settle
  repeat' split
  · rename_i batch current hm hc
    subst hc
    exact h.mainSettled hm
  · rename_i hl
    exact h.replacerSettled (mem_of_lookup hl)
  · exact h
  · rename_i hl
    exact h.replacerSettled (mem_of_lookup hl)
  · exact h

theorem VersionInv.step {e : Event} (h : VersionInv cfg s) (hi : Inv cfg none s) :
    VersionInv cfg (s.step cfg e) := by
  have hret := hi.core.retryTimer
  have htim := hi.core.timers
  have hact := hi.core.active
  have hmain := hi.main
  unfold State.step
  split
  · have e1 : Still s (s.emit (.ev e)) := .emit (by exact trivial)
    have h1 := h.still e1
    cases e with
    | request =>
      simp only [State.handle, State.reload]
      repeat' split
      · exact h1
      · exact h1.still (.same rfl rfl rfl rfl rfl rfl rfl rfl)
      · rename_i hr
        have h2 := h1.still (s' := { s.emit (.ev .request) with pending := true })
          (.same rfl rfl rfl rfl rfl rfl rfl rfl)
        simp only [not_or] at hr
        have hready : s.ready = true := by simpa [State.emit] using hr.2
        have hidle : s.main = .idle := by
          unfold MainOk at hmain
          cases hm : s.main with
          | idle => rfl
          | starting batch current =>
            simp only [hm] at hmain
            exact absurd (hmain.1.reloading.trans hready) (by simpa [State.emit] using hr.1)
        exact .beginReload h2.versions h2.current hidle hready
    | stop => exact h1.still .stopAll
    | listening w =>
      exact (h1.still (s' := (s.emit (.ev (.listening w))).hears w)
        (.same rfl rfl rfl rfl rfl rfl rfl rfl)).settle
    | exit w early =>
      have h2 := h1.still (Still.trans (s' := (s.emit (.ev (.exit w early))).remove w)
        (.same rfl rfl rfl rfl rfl rfl rfl rfl) .finishWhenEmpty)
      simp only [State.handle, State.exited]
      split
      · rename_i ha
        have hs : .serve w ∈ s.log := ((hact w).mpr (Or.inl ha.1)).1
        have g := (Still.finishWhenEmpty (s := (s.emit (.ev (.exit w early))).remove w)).log
        have hs : .serve w ∈ ((s.emit (.ev (.exit w early))).remove w).finishWhenEmpty.log :=
          g.mem (List.mem_cons_of_mem _ hs)
        have h3 := h2.still (.emit (o := .crashed w) (by exact trivial))
        repeat' split
        · exact h3
        · exact h3.still .arm
        · exact h3.replaceOne ⟨w, List.mem_cons_of_mem _ hs⟩
      · exact h2.settle
    | spawnError w =>
      exact (h1.still (Still.trans (s' := (s.emit (.ev (.spawnError w))).removeUnborn w)
        (.same rfl rfl rfl rfl rfl rfl rfl rfl) .finishWhenEmpty)).settle
    | childError w => exact h1.still (.emit (by exact trivial))
    | disconnected w => exact h1.still (.same rfl rfl rfl rfl rfl rfl rfl rfl)
    | fire t =>
      simp only [State.handle]
      split
      · rename_i x hx
        have hx := List.mem_of_find?_eq_some hx
        obtain ⟨t', p⟩ := x
        have h2 : VersionInv cfg { s.emit (.ev (.fire t)) with
            timers := (s.emit (.ev (.fire t))).timers.filter (·.1 ≠ t) } :=
          h1.still (.same rfl rfl rfl rfl rfl rfl rfl rfl)
        cases p with
        | start w =>
          refine VersionInv.settle (h2.still (Still.trans ?_ (.emit (o := .sigkill w) (by exact trivial))))
          exact .same rfl rfl rfl rfl rfl rfl rfl rfl
        | drain w => exact h2.still .terminate
        | stop w => exact h2.still (.emit (by exact trivial))
        | channel w => exact h2.still .leave
        | retry g =>
          obtain ⟨w, hw⟩ := hret t' g (htim _ _ hx)
          exact h2.replaceOne ⟨w, List.mem_cons_of_mem _ hw⟩
      · exact h1
  · exact h

theorem VersionInv.init : VersionInv cfg (State.init cfg) := by
  have h : Versions cfg ({} : State) := ⟨trivial, by simp, by simp [accepted], by simp⟩
  have hc : Current ({} : State) := by simp [Current]
  obtain ⟨a, b, m, t⟩ := startFirst_versions h hc (Or.inl rfl) (fun _ => rfl)
  unfold State.init
  split <;> rename_i heq <;> rw [heq] at a b m t
  · rename_i w
    have t := t w rfl
    exact ⟨⟨a.1, a.2, a.3, a.4⟩, b, ⟨t.1, by simpa using t.2, t.3⟩⟩
  · exact .startAllFailed a b m

theorem versions_exec (cfg : Config) (events : List Event) :
    VersionInv cfg (State.exec cfg events) := by
  unfold State.exec
  suffices ∀ s, Inv cfg none s → VersionInv cfg s →
      VersionInv cfg (events.foldl (State.step cfg) s) from this _ .init .init
  induction events with
  | nil => exact fun _ _ h => h
  | cons e events ih => exact fun s hi h => ih _ hi.step (h.step hi)

end Handover
