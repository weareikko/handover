import Handover.Model

/-! # The invariant of the model, and its proof -/

namespace Handover

/-- The process ended: it exited, or the system could not run it. -/
def Dead (l : List Obs) (w : Nat) : Prop :=
  (∃ early, Obs.ev (.exit w early) ∈ l) ∨ Obs.ev (.spawnError w) ∈ l

/-- The process is out of the cluster: `disconnect()` was called, or it left by itself. -/
def Left (l : List Obs) (w : Nat) : Prop :=
  Obs.disconnect w ∈ l ∨ Obs.ev (.disconnected w) ∈ l

def Signaled (l : List Obs) (w : Nat) : Prop :=
  Obs.sigterm w ∈ l ∨ Obs.sigkill w ∈ l

/-- What happened since the last entry `m`. -/
def since (m : Obs) : List Obs → List Obs
  | [] => []
  | o :: l => if o = m then [] else o :: since m l

/-- What happened since the start of the last round of a reload. -/
abbrev round : List Obs → List Obs := since .roundStart

/-- In service: it entered service, and it is neither retired nor dead. -/
def InService (l : List Obs) (w : Nat) : Prop :=
  .serve w ∈ l ∧ .retire w ∉ l ∧ ¬ Dead l w

/-- `fresh` is a complete set of processes of the last round: they listen, they are alive and in service,
and they got no signal, except in a full stop. -/
structure Complete (cfg : Config) (l : List Obs) (fresh : List Nat) : Prop where
  length : fresh.length = cfg.workers
  nodup : fresh.Nodup
  started : Obs.roundStart ∈ l
  forked : ∀ v ∈ fresh, .forked v ∈ round l
  listening : ∀ v ∈ fresh, .ev (.listening v) ∈ l
  inService : ∀ v ∈ fresh, InService l v
  signal : ∀ v ∈ fresh, Signaled l v → .stopping ∈ l

/-- Enough processes to serve the app: at least `workers`. They listen, they are alive and in service, and
they got no signal, except in a full stop. -/
structure Full (cfg : Config) (l : List Obs) (ws : List Nat) : Prop where
  length : cfg.workers ≤ ws.length
  nodup : ws.Nodup
  listening : ∀ v ∈ ws, .ev (.listening v) ∈ l
  inService : ∀ v ∈ ws, InService l v
  signal : ∀ v ∈ ws, Signaled l v → .stopping ∈ l

/-- Not starting any more: it listens, or it is dead, or it got SIGKILL. -/
def Settled (l : List Obs) (w : Nat) : Prop :=
  .ev (.listening w) ∈ l ∨ Dead l w ∨ .sigkill w ∈ l

/-- What must be true of the log `l` when the entry `o` comes after it. -/
def Allowed (cfg : Config) (o : Obs) (l : List Obs) : Prop :=
  match o with
  | .ev (.fire t) => ∃ p, .armed t p ∈ l
  | .forked w => .stopping ∉ l ∧ .startFailed ∉ l ∧ .forked w ∉ l
  | .serve w =>
    .serve w ∉ l ∧ .forked w ∈ l ∧ .ev (.listening w) ∈ l ∧ ¬ Dead l w ∧ .retire w ∉ l ∧
      (Signaled l w → .stopping ∈ l)
  | .retire w =>
    .retire w ∉ l ∧ (.serve w ∈ l → ∃ others, w ∉ others ∧
      (Complete cfg l others ∨ (.standIn w ∈ l ∧ Full cfg l others)))
  | .stopping =>
    (∃ rest, l = .ev .stop :: rest) ∨
      ((∃ rest, l = .replaceFailed :: rest) ∧ (∀ w, ¬ InService l w) ∧
        ∀ w, .forked w ∈ l → Settled l w)
  | .disconnect w =>
    (∃ rest, l = .retire w :: rest) ∨
      ∃ t rest, l = .ev (.fire t) :: rest ∧ .armed t (.channel w) ∈ rest
  | .armed t p =>
    (∀ q, .armed t q ∉ l) ∧
      match p with
      | .start w => .forked w ∈ l
      | .drain w => .retire w ∈ l ∧ Left l w
      | .channel w => ∃ rest, l = .sigterm w :: rest
      | .stop w => ∃ t' rest, l = .armed t' (.channel w) :: .sigterm w :: rest
      | .retry _ => ∃ w, .serve w ∈ l
  | .sigterm w =>
    .sigterm w ∉ l ∧
      (.stopping ∈ l ∨ ∃ t rest, l = .ev (.fire t) :: rest ∧ .armed t (.drain w) ∈ rest)
  | .sigkill w =>
    ∃ t rest, l = .ev (.fire t) :: rest ∧
      (.armed t (.stop w) ∈ rest ∨
        (.armed t (.start w) ∈ rest ∧ .ev (.listening w) ∉ l ∧ .serve w ∉ l))
  | .roundFailed replaced =>
    .roundStart ∈ l ∧ (∀ w, .retire w ∈ round l → .serve w ∉ l ∨ .standIn w ∈ l) ∧
      .reloadStart ∈ l ∧
      (replaced = true ↔ ∃ w, InService l w ∧ .serve w ∈ since .reloadStart l)
  | .onReload true _ =>
    .stopping ∉ l ∧ .ev .request ∉ round l ∧
      ∃ fresh, Complete cfg l fresh ∧ ∀ w, InService l w → w ∈ fresh
  | .onReload false replaced => .stopping ∉ l ∧ ∃ rest, l = .roundFailed replaced :: rest
  | .startFailed => ∀ w, .serve w ∉ l
  | .ended _ => (.stopping ∈ l ∨ .startFailed ∈ l) ∧ ∀ w, .forked w ∈ l → Dead l w
  | _ => True

/-- Each entry of the log was allowed when it came. -/
def LogOk (cfg : Config) : List Obs → Prop
  | [] => True
  | o :: l => Allowed cfg o l ∧ LogOk cfg l

/-- The part of the invariant about processes and timers. `old`: the processes that a reload has
replaced and not retired yet. It is empty between two events. -/
structure Core (cfg : Config) (old : List Nat) (s : State) : Prop where
  ok : LogOk cfg s.log
  alive : ∀ w, w ∈ s.alive ↔ .forked w ∈ s.log ∧ ¬ Dead s.log w
  forks : ∀ w, .forked w ∈ s.log → w < s.forks
  served : ∀ w, .serve w ∈ s.log → .forked w ∈ s.log ∧ .ev (.listening w) ∈ s.log
  retired : ∀ w, .retire w ∈ s.log → .forked w ∈ s.log ∧ (Left s.log w ∨ .sigterm w ∈ s.log)
  terminated : ∀ w, w ∈ s.terminated ↔ .sigterm w ∈ s.log
  signaled : ∀ w, Signaled s.log w → .forked w ∈ s.log
  seen : ∀ w, .ev (.listening w) ∈ s.log ∨ Dead s.log w → .forked w ∈ s.log
  active : ∀ w, InService s.log w ↔ w ∈ s.active ∨ w ∈ old
  nodup : s.active.Nodup
  connected : ∀ w, w ∈ s.alive → w ∈ s.connected ∨ Left s.log w
  listened : ∀ w, w ∈ s.listened ↔ .ev (.listening w) ∈ s.log
  timers : ∀ t p, (t, p) ∈ s.timers → .armed t p ∈ s.log
  nextTimer : ∀ t p, .armed t p ∈ s.log → t < s.nextTimer
  startTimer : ∀ t w, (t, .start w) ∈ s.timers →
    .ev (.listening w) ∉ s.log ∧ .forked w ∈ s.log
  drainTimer : ∀ t w, .armed t (.drain w) ∈ s.log → .retire w ∈ s.log
  stopTimer : ∀ t w, .armed t (.stop w) ∈ s.log → .sigterm w ∈ s.log
  channelTimer : ∀ t w, .armed t (.channel w) ∈ s.log → .sigterm w ∈ s.log
  retryTimer : ∀ t g, .armed t (.retry g) ∈ s.log → ∃ w, .serve w ∈ s.log
  stopping : s.stopping = true ↔ .stopping ∈ s.log
  signal : ∀ w, .serve w ∈ s.log → .retire w ∉ s.log → Signaled s.log w → .stopping ∈ s.log
  exitCode : s.exitCode ≠ none → .stopping ∈ s.log ∨ .startFailed ∈ s.log
  failed : .startFailed ∈ s.log → ∀ w, .serve w ∉ s.log
  starting : ∀ w, .forked w ∈ s.log → Settled s.log w ∨ w ∈ s.starting
  standIns : ∀ w ∈ s.standIns, w ∈ s.active ∧ .standIn w ∈ s.log

theorem mem_round_cons {m x o : Obs} {l : List Obs} :
    x ∈ since m (o :: l) ↔ o ≠ m ∧ (x = o ∨ x ∈ since m l) := by
  grind [since]

theorem mem_of_mem_round {m x : Obs} {l : List Obs} (h : x ∈ since m l) : x ∈ l := by
  induction l with
  | nil => simp [since] at h
  | cons o l ih => grind [since]

/-- A log that grows by entries of the kind `K`. -/
def Grow (K : Obs → Prop) (l l' : List Obs) : Prop :=
  ∃ new, l' = new ++ l ∧ ∀ o ∈ new, K o

namespace Grow

variable {K : Obs → Prop} {l l' l'' : List Obs}

theorem refl : Grow K l l := ⟨[], by simp⟩

theorem cons {o : Obs} (h : Grow K l l') (ho : K o) : Grow K l (o :: l') := by
  obtain ⟨new, rfl, h⟩ := h
  exact ⟨o :: new, by simp, by grind⟩

theorem trans (h : Grow K l l') (h' : Grow K l' l'') : Grow K l l'' := by
  obtain ⟨a, rfl, ha⟩ := h
  obtain ⟨b, rfl, hb⟩ := h'
  exact ⟨b ++ a, by simp, by grind⟩

theorem mono {K' : Obs → Prop} (h : Grow K l l') (hK : ∀ o, K o → K' o) : Grow K' l l' := by
  obtain ⟨a, rfl, ha⟩ := h
  exact ⟨a, rfl, fun o ho => hK o (ha o ho)⟩

theorem mem (h : Grow K l l') {o : Obs} (ho : o ∈ l) : o ∈ l' := by
  obtain ⟨a, rfl, _⟩ := h
  simp [ho]

theorem mem_or (h : Grow K l l') {o : Obs} (ho : o ∈ l') : o ∈ l ∨ K o := by
  obtain ⟨a, rfl, _⟩ := h
  grind

theorem round_append {m : Obs} {new l : List Obs} (h : ∀ o ∈ new, o ≠ m) :
    since m (new ++ l) = new ++ since m l := by
  induction new with
  | nil => rfl
  | cons o new ih => grind [since]

theorem mem_round {m : Obs} (h : Grow K l l') (hK : ¬ K m) {o : Obs} (ho : o ∈ since m l) :
    o ∈ since m l' := by
  obtain ⟨a, rfl, ha⟩ := h
  rw [round_append (by grind)]
  simp [ho]

theorem mem_round_or {m : Obs} (h : Grow K l l') (hK : ¬ K m) {o : Obs} (ho : o ∈ since m l') :
    o ∈ since m l ∨ K o := by
  obtain ⟨a, rfl, ha⟩ := h
  rw [round_append (by grind)] at ho
  grind

end Grow

variable {cfg : Config} {old : List Nat} {s : State}

namespace Core

/-- An entry that says nothing about a process or a timer. -/
def Neutral : Obs → Prop
  | .ev .request | .ev .stop | .ev (.childError _) | .ev (.fire _) => True
  | .forkFailed _ | .onReady | .onReload _ _ | .ended _ => True
  | .roundOk | .roundFailed _ | .crashed _ | .replaceFailed | .childLog _ => True
  | .roundStart | .reloadStart | .standIn _ => True
  | .runs _ _ _ | .located _ | .locateFailed | .gone _ | .accepted _ => True
  | _ => False

theorem emit {o : Obs} (h : Core cfg old s) (hn : Neutral o) (ha : Allowed cfg o s.log) :
    Core cfg old (s.emit o) := by
  cases h
  constructor <;> simp only [State.emit, LogOk, Dead, Left, Signaled, InService, Settled] at * <;>
    grind [Neutral]

theorem arm {p : Purpose} (h : Core cfg old s)
    (hp : match p with
      | .start w => .forked w ∈ s.log ∧ .ev (.listening w) ∉ s.log
      | .drain w => .retire w ∈ s.log ∧ Left s.log w
      | .channel w => ∃ rest, s.log = .sigterm w :: rest
      | .stop w => ∃ t' rest, s.log = .armed t' (.channel w) :: .sigterm w :: rest
      | .retry _ => ∃ w, .serve w ∈ s.log) :
    Core cfg old (s.arm p) := by
  have hr := h.retired
  have hn := h.nextTimer
  cases h
  constructor <;> simp only [State.arm, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;>
    cases p <;> grind

theorem sigterm {w : Nat} (h : Core cfg old s) (hw : .forked w ∈ s.log)
    (ha : Allowed cfg (.sigterm w) s.log)
    (hs : .serve w ∈ s.log → .retire w ∉ s.log → .stopping ∈ s.log) :
    Core cfg old ({ s with terminated := s.terminated ++ [w] }.emit (.sigterm w)) := by
  cases h
  constructor <;> simp only [State.emit, LogOk, Dead, Left, Signaled, InService, Settled] at * <;> grind

theorem sigkill {w : Nat} (h : Core cfg old s) (hf : .forked w ∈ s.log)
    (ha : Allowed cfg (.sigkill w) s.log)
    (hs : .serve w ∈ s.log → .retire w ∉ s.log → .stopping ∈ s.log) :
    Core cfg old (s.emit (.sigkill w)) := by
  cases h
  constructor <;> simp only [State.emit, LogOk, Dead, Left, Signaled, InService, Settled] at * <;> grind

theorem terminate {w : Nat} (h : Core cfg old s) (hw : .forked w ∈ s.log)
    (ha : .stopping ∈ s.log ∨
      ∃ t rest, s.log = .ev (.fire t) :: rest ∧ .armed t (.drain w) ∈ rest)
    (hs : .serve w ∈ s.log → .retire w ∉ s.log → .stopping ∈ s.log) :
    Core cfg old (s.terminate w) := by
  unfold State.terminate
  split
  · exact h
  · rename_i hn
    exact ((h.sigterm hw ⟨fun hx => hn ((h.terminated w).mpr hx), ha⟩ hs).arm
      (p := .channel w) ⟨_, rfl⟩).arm (p := .stop w) ⟨_, _, rfl⟩

theorem congr {s' : State} (h : Core cfg old s) (hlog : s'.log = s.log) (halive : s'.alive = s.alive)
    (hactive : s'.active = s.active) (hconnected : s'.connected = s.connected)
    (hlistened : s'.listened = s.listened) (htimers : s'.timers = s.timers)
    (hnext : s'.nextTimer = s.nextTimer) (hforks : s'.forks = s.forks)
    (hstopping : s'.stopping = s.stopping) (hcode : s'.exitCode = s.exitCode)
    (hterm : s'.terminated = s.terminated) (hstarting : s'.starting = s.starting)
    (hstand : s'.standIns = s.standIns) :
    Core cfg old s' := by
  cases h
  constructor <;>
    simp only [hlog, halive, hactive, hconnected, hlistened, htimers, hnext, hforks, hstopping,
      hcode, hterm, hstarting, hstand] <;>
    assumption

/-- `#retire` of a process that a reload replaces, or of a late replacement. -/
theorem retire {w : Nat} (h : Core cfg old s) (hf : .forked w ∈ s.log) (ha : w ∈ s.alive)
    (hw : w ∉ s.active) (hr : .retire w ∉ s.log)
    (hc : .serve w ∈ s.log → ∃ others, w ∉ others ∧
      (Complete cfg s.log others ∨ (.standIn w ∈ s.log ∧ Full cfg s.log others))) :
    Core cfg (old.filter (· ≠ w)) (s.retire w) := by
  have hcon := h.connected w ha
  unfold State.retire State.leave
  rw [ite_eq_left ha]
  dsimp only
  split
  · rename_i ht
    have ht := (h.terminated w).mp ht
    cases h
    constructor <;>
      simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind
  refine arm ?_ (by simp only [State.emit, Left] at *; grind)
  cases h
  split <;>
  constructor <;>
    simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind

/-- SIGKILL at the end of the start timer: the process does not start any more. -/
theorem sigkillStart {w : Nat} (h : Core cfg old s) (hf : .forked w ∈ s.log)
    (ha : Allowed cfg (.sigkill w) s.log)
    (hs : .serve w ∈ s.log → .retire w ∉ s.log → .stopping ∈ s.log) :
    Core cfg old ({ s with starting := s.starting.filter (· ≠ w) }.emit (.sigkill w)) := by
  cases h
  constructor <;> simp only [State.emit, LogOk, Dead, Left, Signaled, InService, Settled] at * <;>
    grind

/-- `ws`: the stand-ins, perhaps with this process. -/
theorem serve {w : Nat} {ws : List Nat} (h : Core cfg old s)
    (hws : ∀ v ∈ ws, v ∈ s.standIns ∨ (v = w ∧ .standIn w ∈ s.log)) (hf : .forked w ∈ s.log) (ha : w ∈ s.alive)
    (hl : .ev (.listening w) ∈ s.log) (hs : .serve w ∉ s.log) (hr : .retire w ∉ s.log)
    (ho : .startFailed ∉ s.log)
    (hsig : Signaled s.log w → .stopping ∈ s.log) :
    Core cfg old ({ s with standIns := ws }.serveOne w) := by
  unfold State.serveOne
  cases h
  constructor <;>
    simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind

end Core

/-- The parts of the state that a stop or a signal does not change. -/
structure Same (s s' : State) : Prop where
  main : s'.main = s.main
  replacing : s'.replacing = s.replacing
  alive : s'.alive = s.alive
  active : s'.active = s.active
  generation : s'.generation = s.generation
  ready : s'.ready = s.ready
  reloading : s'.reloading = s.reloading
  pending : s'.pending = s.pending
  before : s'.before = s.before

theorem Same.refl : Same s s := by constructor <;> rfl

theorem Same.trans {a b c : State} (h : Same a b) (h' : Same b c) : Same a c := by
  cases h; cases h'; constructor <;> simp only [*]

/-- The entries that `#terminate` adds for the processes `ws`. -/
def Signals (ws : List Nat) (o : Obs) : Prop :=
  (∃ w ∈ ws, o = .sigterm w) ∨ ∃ t p, o = .armed t p

theorem terminate_same {w : Nat} : Same s (s.terminate w) ∧ (s.terminate w).stopping = s.stopping := by
  unfold State.terminate
  split <;> exact ⟨by constructor <;> rfl, rfl⟩

theorem terminate_grow {w : Nat} : Grow (Signals [w]) s.log (s.terminate w).log := by
  unfold State.terminate
  split
  · exact Grow.refl
  · exact ((Grow.refl.cons (o := .sigterm w) (by simp [Signals])).cons (by simp [Signals])).cons
      (by simp [Signals])

theorem terminateAll_spec {ws : List Nat} (h : Core cfg old s)
    (hw : .stopping ∈ s.log) (hf : ∀ w ∈ ws, .forked w ∈ s.log) :
    Core cfg old (s.terminateAll ws) ∧ Same s (s.terminateAll ws) ∧
      (s.terminateAll ws).stopping = s.stopping ∧
      Grow (Signals ws) s.log (s.terminateAll ws).log := by
  induction ws generalizing s with
  | nil => exact ⟨h, Same.refl, rfl, Grow.refl⟩
  | cons w ws ih =>
    have hg := terminate_grow (s := s) (w := w)
    have hc : Core cfg old (s.terminate w) :=
      h.terminate (hf w (by simp)) (Or.inl hw) fun _ _ => hw
    obtain ⟨a, b, c, d⟩ := ih hc (hg.mem hw) fun v hv => hg.mem (hf v (by simp [hv]))
    refine ⟨a, terminate_same.1.trans b, c.trans terminate_same.2, ?_⟩
    exact (hg.mono (by grind [Signals])).trans (d.mono (by grind [Signals]))

/-- The end of `run()`. -/
def Ends (o : Obs) : Prop := ∃ code, o = .ended code

theorem finishWhenEmpty_spec (h : Core cfg old s) :
    Core cfg old s.finishWhenEmpty ∧ Same s s.finishWhenEmpty ∧
      s.finishWhenEmpty.stopping = s.stopping ∧ Grow Ends s.log s.finishWhenEmpty.log := by
  unfold State.finishWhenEmpty
  split
  · rename_i code hcode
    have hs := h.exitCode (by simp [hcode])
    split
    · refine ⟨?_, by constructor <;> rfl, rfl, Grow.refl.cons ⟨_, rfl⟩⟩
      have ha := h.alive
      exact (h.congr (s' := { s with ended := true }) rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl).emit
        trivial (by simp only [Allowed]; grind)
    · exact ⟨h, Same.refl, rfl, Grow.refl⟩
  · exact ⟨h, Same.refl, rfl, Grow.refl⟩

def Stops (o : Obs) : Prop :=
  o = .stopping ∨ Ends o ∨ (∃ w, o = .sigterm w) ∨ ∃ t p, o = .armed t p

theorem Core.beginStop {code : Nat} (h : Core cfg old s) (ha : Allowed cfg .stopping s.log) :
    Core cfg old
      ({ s with stopping := true, exitCode := some (s.exitCode.getD code) }.emit .stopping) := by
  cases h
  constructor <;>
    simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind

theorem stopAll_spec {code : Nat} (h : Core cfg old s) (ha : Allowed cfg .stopping s.log) :
    Core cfg old (s.stopAll code) ∧ Same s (s.stopAll code) ∧ (s.stopAll code).stopping = true ∧
      .stopping ∈ (s.stopAll code).log ∧ Grow Stops s.log (s.stopAll code).log := by
  unfold State.stopAll
  split
  · rename_i hs
    exact ⟨h, Same.refl, hs, h.stopping.mp hs, Grow.refl⟩
  · have h0 := h.beginStop (code := code) ha
    obtain ⟨h1, s1, t1, g1⟩ := terminateAll_spec (ws := s.alive) h0
      (by simp [State.emit]) fun w hw => ((h0.alive w).mp hw).1
    have hst : Obs.stopping ∈ _ := g1.mem (o := .stopping) (by simp [State.emit])
    obtain ⟨h2, s2, t2, g2⟩ := finishWhenEmpty_spec h1
    refine ⟨h2, Same.trans (by constructor <;> rfl) (s1.trans s2), ?_, g2.mem hst, ?_⟩
    · exact t2.trans t1
    · refine Grow.trans (Grow.refl.cons (o := .stopping) (Or.inl rfl)) (Grow.trans (g1.mono ?_) (g2.mono ?_))
      · grind [Signals, Stops]
      · grind [Stops]

/-- A process that a start waits for, or that waits for the others of its start: it never entered
service. -/
structure New (l : List Obs) (w : Nat) : Prop where
  forked : .forked w ∈ l
  serve : .serve w ∉ l
  retire : .retire w ∉ l
  signal : Signaled l w → .stopping ∈ l

theorem Core.emitForked {w : Nat} (h : Core cfg old s) (hw : w = s.forks)
    (hs : s.stopping = false) (ho : .startFailed ∉ s.log) :
    Core cfg old
      ({ s with
        forks := w + 1
        alive := s.alive ++ [w]
        connected := s.connected ++ [w]
        starting := s.starting ++ [w] }.emit (.forked w)) := by
  have hf := h.forks w
  have h1 := h.seen w
  have h2 := h.served w
  have h3 := h.retired w
  have h4 := h.signaled w
  cases h
  constructor <;>
    simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind

/-- What `#start` adds to the log. -/
def Forks (o : Obs) : Prop :=
  match o with
  | .forked _ | .forkFailed _ | .armed _ _ => True
  | .runs _ _ _ | .located _ | .locateFailed | .gone _ => True
  | _ => False

/-- The parts of the state that `fork` does not change. -/
structure Kept (s s' : State) : Prop where
  main : s'.main = s.main
  replacing : s'.replacing = s.replacing
  active : s'.active = s.active
  generation : s'.generation = s.generation
  ready : s'.ready = s.ready
  reloading : s'.reloading = s.reloading
  pending : s'.pending = s.pending
  before : s'.before = s.before
  stopping : s'.stopping = s.stopping

theorem fork_some {s' : State} {w v : Nat} {o : Origin} (h : Core cfg old s)
    (ho : .startFailed ∉ s.log) (hf : s.fork cfg v o = (s', some w)) :
    Core cfg old s' ∧ Kept s s' ∧ Grow Forks s.log s'.log ∧ .forked w ∉ s.log ∧ New s'.log w ∧
      .forked w ∈ round s'.log := by
  unfold State.fork at hf
  dsimp only at hf
  split at hf
  · simp at hf
  · split at hf
    · simp at hf
    · have hs : s.stopping = false := by simp_all
      have hr : Core cfg old (s.emit (.runs s.forks v o)) := h.emit trivial trivial
      have hc := hr.emitForked rfl hs (by simpa [State.emit] using ho)
      have hf0 := h.forks s.forks
      have h1 := h.seen s.forks
      have h2 := h.served s.forks
      have h3 := h.retired s.forks
      have h4 := h.signaled s.forks
      simp only [Prod.mk.injEq, Option.some.injEq] at hf
      obtain ⟨rfl, rfl⟩ := hf
      refine ⟨hc.arm ?_, by constructor <;> rfl, ?_, by grind, ?_, ?_⟩
      · simp only [State.emit]; grind
      · exact ((Grow.refl.cons (o := .runs _ _ _) (by simp [Forks])).cons (o := .forked _)
          (by simp [Forks])).cons (by simp [Forks])
      · constructor <;> simp only [State.emit, State.arm, Signaled] at * <;> grind
      · simp [State.emit, State.arm, mem_round_cons]

theorem fork_none {s' : State} {v : Nat} {o : Origin} (h : Core cfg old s)
    (hf : s.fork cfg v o = (s', none)) :
    Core cfg old s' ∧ Kept s s' ∧ Grow Forks s.log s'.log := by
  unfold State.fork at hf
  dsimp only at hf
  split at hf
  · simp only [Prod.mk.injEq] at hf
    obtain ⟨rfl, _⟩ := hf
    exact ⟨h, by constructor <;> rfl, Grow.refl⟩
  · split at hf
    · simp only [Prod.mk.injEq] at hf
      obtain ⟨rfl, _⟩ := hf
      refine ⟨Core.emit (o := .forkFailed _) (Core.emit (o := .runs _ _ _) ?_ trivial trivial)
        trivial trivial, by constructor <;> rfl,
        (Grow.refl.cons (o := .runs _ _ _) (by simp [Forks])).cons (by simp [Forks])⟩
      cases h
      constructor <;> simp only at * <;> grind
    · simp at hf

theorem startFirst_some {s' : State} {w : Nat} (h : Core cfg old s) (ho : .startFailed ∉ s.log)
    (hf : s.startFirst cfg = (s', some w)) :
    Core cfg old s' ∧ Kept s s' ∧ Grow Forks s.log s'.log ∧ .forked w ∉ s.log ∧ New s'.log w ∧
      .forked w ∈ round s'.log := by
  unfold State.startFirst at hf
  dsimp only at hf
  split at hf
  · rename_i v _
    have h1 : Core cfg old
        ({ s with lookups := s.lookups + 1, candidate := v }.emit (.located v)) :=
      Core.emit (h.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial
    obtain ⟨a, k, g, n, m, r⟩ := fork_some h1 (by simpa [State.emit] using ho) hf
    exact ⟨a, ⟨k.1, k.2, k.3, k.4, k.5, k.6, k.7, k.8, k.9⟩,
      (Grow.refl.cons (o := .located _) (by simp [Forks])).trans g,
      fun hx => n (by simp [State.emit, hx]), m, r⟩
  · simp at hf

theorem startFirst_none {s' : State} (h : Core cfg old s) (hf : s.startFirst cfg = (s', none)) :
    Core cfg old s' ∧ Kept s s' ∧ Grow Forks s.log s'.log := by
  unfold State.startFirst at hf
  dsimp only at hf
  split at hf
  · rename_i v _
    have h1 : Core cfg old
        ({ s with lookups := s.lookups + 1, candidate := v }.emit (.located v)) :=
      Core.emit (h.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial
    obtain ⟨a, k, g⟩ := fork_none h1 hf
    exact ⟨a, ⟨k.1, k.2, k.3, k.4, k.5, k.6, k.7, k.8, k.9⟩,
      (Grow.refl.cons (o := .located _) (by simp [Forks])).trans g⟩
  · simp only [Prod.mk.injEq] at hf
    obtain ⟨rfl, _⟩ := hf
    exact ⟨Core.emit (h.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial,
      by constructor <;> rfl, Grow.refl.cons (by simp [Forks])⟩

theorem startReplacement_some {s' : State} {w : Nat} (h : Core cfg old s)
    (ho : .startFailed ∉ s.log) (hf : s.startReplacement cfg = (s', some w)) :
    Core cfg old s' ∧ Kept s s' ∧ Grow Forks s.log s'.log ∧ .forked w ∉ s.log ∧ New s'.log w ∧
      .forked w ∈ round s'.log := by
  unfold State.startReplacement at hf
  dsimp only at hf
  have h0 : Core cfg old { s with lookups := s.lookups + 1 } :=
    h.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
  split at hf
  · split at hf
    · have h1 : Core cfg old ({ s with lookups := s.lookups + 1 }.emit (.gone s.version)) :=
        h0.emit trivial trivial
      obtain ⟨a, k, g, n, m, r⟩ := fork_some h1 (by simpa [State.emit] using ho) hf
      exact ⟨a, ⟨k.1, k.2, k.3, k.4, k.5, k.6, k.7, k.8, k.9⟩,
        (Grow.refl.cons (o := .gone _) (by simp [Forks])).trans g,
        fun hx => n (by simp [State.emit, hx]), m, r⟩
    · simp at hf
  · obtain ⟨a, k, g, n, m, r⟩ := fork_some h0 ho hf
    exact ⟨a, ⟨k.1, k.2, k.3, k.4, k.5, k.6, k.7, k.8, k.9⟩, g, n, m, r⟩

theorem startReplacement_none {s' : State} (h : Core cfg old s)
    (hf : s.startReplacement cfg = (s', none)) :
    Core cfg old s' ∧ Kept s s' ∧ Grow Forks s.log s'.log := by
  unfold State.startReplacement at hf
  dsimp only at hf
  have h0 : Core cfg old { s with lookups := s.lookups + 1 } :=
    h.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
  split at hf
  · have h1 : Core cfg old ({ s with lookups := s.lookups + 1 }.emit (.gone s.version)) :=
      h0.emit trivial trivial
    split at hf
    · obtain ⟨a, k, g⟩ := fork_none h1 hf
      exact ⟨a, ⟨k.1, k.2, k.3, k.4, k.5, k.6, k.7, k.8, k.9⟩,
        (Grow.refl.cons (o := .gone _) (by simp [Forks])).trans g⟩
    · simp only [Prod.mk.injEq] at hf
      obtain ⟨rfl, _⟩ := hf
      exact ⟨h1.emit trivial trivial, by constructor <;> rfl,
        (Grow.refl.cons (o := .gone _) (by simp [Forks])).cons (by simp [Forks])⟩
  · obtain ⟨a, k, g⟩ := fork_none h0 hf
    exact ⟨a, ⟨k.1, k.2, k.3, k.4, k.5, k.6, k.7, k.8, k.9⟩, g⟩

/-- What `before` is, during a reload: the processes in service that did not start to serve since. -/
structure Before (s : State) : Prop where
  started : .reloadStart ∈ s.log
  old : ∀ w ∈ s.before, .serve w ∈ s.log ∧ .serve w ∉ since .reloadStart s.log
  rest : ∀ w, InService s.log w → .serve w ∈ since .reloadStart s.log ∨ w ∈ s.before

theorem Before.congr {s' : State} (h : Before s) (hl : s'.log = s.log)
    (hb : s'.before = s.before) : Before s' := by
  obtain ⟨a, b, c⟩ := h
  constructor <;> simpa only [hl, hb]

theorem Before.grow {K : Obs → Prop} {s' : State} (h : Before s) (g : Grow K s.log s'.log)
    (hK : ¬ K .reloadStart) (hs : ∀ w, K (.serve w) → .serve w ∉ s.log)
    (hb : s'.before = s.before) : Before s' := by
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  have h3 := fun o => g.mem_round hK (o := o)
  have h4 := fun o => g.mem_round_or hK (o := o)
  have h5 : ∀ w, .serve w ∈ s'.log → .serve w ∈ s.log ∨ .serve w ∈ since .reloadStart s'.log := by
    obtain ⟨new, hn, hk⟩ := g
    rw [hn, Grow.round_append (by grind)]
    simp only [List.mem_append]
    grind
  cases h
  constructor
  · grind
  · rw [hb]; grind
  · rw [hb]
    intro w hw
    simp only [InService, Dead] at *
    grind

/-- The result of a round that fails says if a process in service started during the reload. -/
theorem Before.replaced (h : Before s) (hc : Core cfg [] s) :
    s.replaced = true ↔ ∃ w, InService s.log w ∧ .serve w ∈ since .reloadStart s.log := by
  have ha := hc.active
  have := h.old
  have := h.rest
  simp only [State.replaced, List.any_eq_true, decide_eq_true_eq]
  grind

/-- What a start needs while it runs: the first start, or a round of a reload. -/
structure Phase (s : State) : Prop where
  reloading : s.reloading = s.ready
  first : s.ready = false → ∀ w, .serve w ∉ s.log
  started : s.ready = true → .roundStart ∈ s.log
  quiet : s.ready = true → ∀ w, .retire w ∈ round s.log → .serve w ∉ s.log ∨ .standIn w ∈ s.log
  request : s.ready = true → s.stopping = false → s.pending = false →
    .ev .request ∉ round s.log
  failed : .startFailed ∉ s.log
  before : s.ready = true → Before s

/-- The processes of a start that listened. -/
structure Batch (s : State) (batch : List Nat) : Prop where
  nodup : batch.Nodup
  new : ∀ v ∈ batch, New s.log v
  listening : ∀ v ∈ batch, .ev (.listening v) ∈ s.log
  other : ∀ v ∈ batch, ∀ p ∈ s.replacing, p.1 ≠ v
  round : s.ready = true → ∀ v ∈ batch, .forked v ∈ round s.log

/-- The state of `run()` and `reload()`. -/
def MainOk (cfg : Config) (skip : Option Nat) (s : State) : Prop :=
  match s.main with
  | .idle => s.reloading = false ∧ (s.ready = true → .startFailed ∉ s.log)
  | .starting batch current =>
    Phase s ∧ Batch s batch ∧ batch.length < cfg.workers ∧ current ∉ batch ∧
      (∀ p ∈ s.replacing, p.1 ≠ current) ∧ (skip ≠ some current → New s.log current) ∧
      (s.ready = true → .forked current ∈ round s.log)

/-- The late replacements. `skip`: a process that has just got SIGKILL, before the code that waits for it
continues. -/
def Waits (skip : Option Nat) (s : State) : Prop :=
  ∀ p ∈ s.replacing, (skip ≠ some p.1 → New s.log p.1) ∧ ∃ w, .serve w ∈ s.log

/-- The invariant of the reachable states. -/
structure Inv (cfg : Config) (skip : Option Nat) (s : State) : Prop where
  core : Core cfg [] s
  waits : Waits skip s
  main : MainOk cfg skip s

/-- An entry that keeps `New`, `Phase` and `Batch`. `P`: the processes that can get a signal. -/
def Harmless (P : Nat → Prop) : Obs → Prop
  | .serve _ | .retire _ | .roundStart | .reloadStart | .ev .request | .startFailed => False
  | .sigterm w | .sigkill w => P w
  | _ => True

section Harmless

variable {s' : State} {P : Nat → Prop}

theorem not_harmless_roundStart : ¬ Harmless P .roundStart := by simp [Harmless]

theorem New.grow {l l' : List Obs} {w : Nat} (h : New l w) (g : Grow (Harmless P) l l')
    (hst : P w → .stopping ∈ l') : New l' w := by
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  cases h
  constructor <;> simp only [Signaled] at * <;> grind [Harmless]

theorem Phase.grow (h : Phase s) (g : Grow (Harmless P) s.log s'.log)
    (hr : s'.ready = s.ready) (hl : s'.reloading = s.reloading) (hp : s'.pending = s.pending)
    (hb : s'.before = s.before) (hs : s'.stopping = false → s.stopping = false) : Phase s' := by
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  have h3 := fun o => g.mem_round not_harmless_roundStart (o := o)
  have h4 := fun o => g.mem_round_or not_harmless_roundStart (o := o)
  have h5 : s.ready = true → Before s' := fun h' =>
    (h.before h').grow g (by simp [Harmless]) (by simp [Harmless]) hb
  cases h
  constructor <;> grind [Harmless]

theorem Batch.grow {batch : List Nat} (h : Batch s batch) (g : Grow (Harmless P) s.log s'.log)
    (hst : ∀ v ∈ batch, P v → .stopping ∈ s'.log) (hr : s'.ready = s.ready)
    (hq : s'.replacing = s.replacing) : Batch s' batch where
  nodup := h.nodup
  new := fun v hv => (h.new v hv).grow g (hst v hv)
  listening := fun v hv => g.mem (h.listening v hv)
  other := by rw [hq]; exact h.other
  round := fun hr' v hv =>
    g.mem_round not_harmless_roundStart (h.round (by rw [← hr]; exact hr') v hv)

theorem Inv.grow {skip : Option Nat} (h : Inv cfg none s) (hc : Core cfg [] s')
    (g : Grow (Harmless P) s.log s'.log)
    (hst : ∀ v, P v → New s.log v →
      .stopping ∈ s'.log ∨ (skip = some v ∧ .ev (.listening v) ∉ s.log))
    (hm : s'.main = s.main) (hq : s'.replacing = s.replacing) (hr : s'.ready = s.ready)
    (hl : s'.reloading = s.reloading) (hp : s'.pending = s.pending) (hbe : s'.before = s.before)
    (hs : s'.stopping = false → s.stopping = false) : Inv cfg skip s' := by
  refine ⟨hc, ?_, ?_⟩
  · intro p hp'
    rw [hq] at hp'
    obtain ⟨hn, w, hw⟩ := h.waits p hp'
    have hn := hn (by simp)
    exact ⟨fun hk => hn.grow g fun hP => by have := hst _ hP hn; grind, w, g.mem hw⟩
  · have h := h.main
    unfold MainOk at *
    rw [hm]
    cases hmm : s.main with
    | idle =>
      have := g.mem_or (o := .startFailed)
      simp only [hmm, Harmless] at h this ⊢
      grind
    | starting batch current =>
      simp only [hmm] at h ⊢
      obtain ⟨a, b, c, d, e, f, k⟩ := h
      have hn := f (by simp)
      refine ⟨a.grow g hr hl hp hbe hs, b.grow g ?_ hr hq, c, d, by rw [hq]; exact e, ?_, ?_⟩
      · intro v hv hP
        have := hst v hP (b.new v hv)
        have := b.listening v hv
        grind
      · intro hk
        exact hn.grow g fun hP => by have := hst _ hP hn; grind
      · exact fun hr' => g.mem_round not_harmless_roundStart (k (by rw [← hr]; exact hr'))

end Harmless

theorem Inv.stopAll {code : Nat} (h : Inv cfg none s) (ha : Allowed cfg .stopping s.log) :
    Inv cfg none (s.stopAll code) := by
  obtain ⟨a, b, c, d, g⟩ := stopAll_spec (code := code) h.core ha
  exact h.grow (P := fun _ => True) a (g.mono (by grind [Stops, Ends, Harmless]))
    (fun _ _ _ => Or.inl d) b.main b.replacing b.ready b.reloading b.pending b.before (by simp [c])

theorem Inv.emit {o : Obs} (h : Inv cfg none s) (hn : Core.Neutral o)
    (ha : Allowed cfg o s.log) (hh : Harmless (fun _ => False) o) : Inv cfg none (s.emit o) :=
  h.grow (h.core.emit hn ha) (Grow.refl.cons hh) (by simp) rfl rfl rfl rfl rfl rfl id

theorem Inv.arm {p : Purpose} (h : Inv cfg none s) (hc : Core cfg [] (s.arm p)) :
    Inv cfg none (s.arm p) :=
  h.grow (P := fun _ => False) hc (Grow.refl.cons trivial) (by simp) rfl rfl rfl rfl rfl rfl id

/-! ## The loop of `#replaceOne` -/

theorem Inv.replaceFailed {generation : Nat} (h : Inv cfg none s) (hs : ∃ w, .serve w ∈ s.log) :
    Inv cfg none (s.replaceFailed generation) := by
  unfold State.replaceFailed
  split
  · exact h
  · have h1 := h.emit (o := .replaceFailed) trivial trivial trivial
    dsimp only
    split
    · rename_i he
      have hs1 := h1.core.starting
      have ha1 := h1.core.active
      refine h1.stopAll (Or.inr ⟨⟨_, rfl⟩, fun w hw => ?_, fun w hw => ?_⟩)
      · have := (ha1 w).mp hw
        simp [he.1] at this
      · exact (hs1 w hw).resolve_right (by simp [he.2])
    · exact h1.arm (h1.core.arm (by simpa [State.emit] using hs))

theorem Forks.harmless {o : Obs} (h : Forks o) : Harmless (fun _ => False) o := by
  cases o <;> simp_all [Forks, Harmless]

theorem Inv.replaceOne {generation : Nat} (h : Inv cfg none s) (hs : ∃ w, .serve w ∈ s.log) :
    Inv cfg none (s.replaceOne cfg generation) := by
  unfold State.replaceOne
  split
  · split
    · rename_i s' w hf
      have ho : .startFailed ∉ s.log := fun hx => hs.elim fun v => h.core.failed hx v
      obtain ⟨a, k, g, n, m, _⟩ := startReplacement_some h.core ho hf
      have hi : Inv cfg none s' := h.grow a (g.mono fun _ => Forks.harmless) (by simp) k.main
        k.replacing k.ready k.reloading k.pending k.before (by simp [k.stopping])
      have hm := h.main
      refine ⟨a.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl, ?_, ?_⟩
      · intro p hp
        simp only [List.mem_append, List.mem_singleton] at hp
        rcases hp with hp | rfl
        · exact hi.waits p hp
        · obtain ⟨v, hv⟩ := hs
          exact ⟨fun _ => m, v, g.mem hv⟩
      · have hm' := hi.main
        unfold MainOk at *
        rw [k.main] at hm'
        simp only [k.main]
        cases hmm : s.main with
        | idle => simpa only [hmm] using hm'
        | starting batch current =>
          simp only [hmm] at hm hm' ⊢
          obtain ⟨a1, b1, c1, d1, e1, f1, k1⟩ := hm'
          have hb := hm.2.1.new
          have hc := hm.2.2.2.2.2.1 (by simp)
          refine ⟨⟨a1.1, a1.2, a1.3, a1.4, a1.5, a1.6, fun h => (a1.7 h).congr rfl rfl⟩, ⟨b1.1, b1.2, b1.3, ?_, b1.5⟩, c1, d1, ?_, f1, k1⟩
          · intro v hv p hp
            have := (hb v hv).forked
            have := b1.other v hv p
            grind
          · intro p hp
            have := hc.forked
            have := e1 p
            grind
    · rename_i s' hf
      obtain ⟨a, k, g⟩ := startReplacement_none h.core hf
      obtain ⟨v, hv⟩ := hs
      exact (h.grow a (g.mono fun _ => Forks.harmless) (by simp) k.main k.replacing k.ready
        k.reloading k.pending k.before (by simp [k.stopping])).replaceFailed ⟨v, g.mem hv⟩
  · exact h

/-- What `#retire` adds to the log. -/
def Retires (ws : List Nat) (o : Obs) : Prop :=
  (∃ w ∈ ws, o = .retire w ∨ o = .disconnect w) ∨ ∃ t p, o = .armed t p

/-- The parts of the state that `#retire` does not change. -/
theorem retire_kept {w : Nat} : Kept s (s.retire w) ∧ (s.retire w).alive = s.alive := by
  unfold State.retire State.leave
  dsimp only
  repeat' split
  all_goals exact ⟨by constructor <;> rfl, rfl⟩

theorem retire_grow {w : Nat} : Grow (Retires [w]) s.log (s.retire w).log := by
  unfold State.retire State.leave
  dsimp only
  repeat' split
  · exact Grow.refl.cons (o := .retire w) (by simp [Retires])
  · exact ((Grow.refl.cons (o := .retire w) (by simp [Retires])).cons (o := .disconnect w)
      (by simp [Retires])).cons (by simp [Retires])
  · exact (Grow.refl.cons (o := .retire w) (by simp [Retires])).cons (by simp [Retires])
  · exact Grow.refl

theorem New.retires {l l' : List Obs} {v : Nat} {ws : List Nat} (h : New l v)
    (g : Grow (Retires ws) l l') (hv : v ∉ ws) : New l' v := by
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  cases h
  constructor <;> simp only [Signaled] at * <;> grind [Retires]

theorem not_retires_roundStart {ws : List Nat} : ¬ Retires ws .roundStart := by simp [Retires]

/-- Nothing waits for the process `w` any more. -/
structure Free (s : State) (w : Nat) : Prop where
  replacing : ∀ p ∈ s.replacing, p.1 ≠ w
  main : ∀ batch current, s.main = .starting batch current → w ∉ batch ∧ w ≠ current

/-- A process in service is free. -/
theorem Inv.free {w : Nat} (h : Inv cfg none s) (hw : .serve w ∈ s.log) : Free s w := by
  constructor
  · rintro p hp rfl
    exact ((h.waits p hp).1 (by simp)).serve hw
  · intro batch current hm
    have hmain := h.main
    unfold MainOk at hmain
    simp only [hm] at hmain
    have hb := hmain.2.1.new w
    have hc := hmain.2.2.2.2.2.1 (by simp)
    exact ⟨fun hx => (hb hx).serve hw, fun hx => hc.serve (hx ▸ hw)⟩

/-- `#retire` of a late replacement, or of a stand-in. -/
theorem Inv.retired {w : Nat} {active standIns : List Nat} (h : Inv cfg none s)
    (hc : Core cfg [] ({ s with active := active, standIns := standIns }.retire w))
    (hs : .serve w ∉ s.log ∨ .standIn w ∈ s.log) (hf : Free s w) :
    Inv cfg none ({ s with active := active, standIns := standIns }.retire w) := by
  have g : Grow (Retires [w]) s.log
      ({ s with active := active, standIns := standIns }.retire w).log := retire_grow
  obtain ⟨⟨k1, k2, k3, k4, k5, k6, k7, k8, k9⟩, _⟩ :=
    retire_kept (s := { s with active := active, standIns := standIns }) (w := w)
  generalize { s with active := active, standIns := standIns }.retire w = s' at *
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  have h3 := fun o => g.mem_round not_retires_roundStart (o := o)
  have h4 := fun o => g.mem_round_or not_retires_roundStart (o := o)
  obtain ⟨hr, hm⟩ := hf
  dsimp only at k1 k2 k3 k4 k5 k6 k7 k8 k9
  refine ⟨hc, ?_, ?_⟩
  · intro p hp
    rw [k2] at hp
    obtain ⟨hp', v, hv⟩ := h.waits p hp
    exact ⟨fun _ => (hp' (by simp)).retires g (by simpa using hr p hp), v, h1 _ hv⟩
  · have hmain := h.main
    unfold MainOk at *
    rw [k1]
    cases hmm : s.main with
    | idle =>
      simp only [hmm] at hmain ⊢
      rw [k6, k5]
      exact ⟨hmain.1, fun hr hx => hmain.2 hr (by simpa [Retires] using h2 _ hx)⟩
    | starting batch current =>
      simp only [hmm] at hmain ⊢
      obtain ⟨a, b, c, d, e, f, m⟩ := hmain
      obtain ⟨hb, hc⟩ := hm _ _ hmm
      refine ⟨?_, ⟨b.1, ?_, ?_, ?_, ?_⟩, c, d, ?_, ?_, ?_⟩
      · have hbe : s.ready = true → Before s' := fun h' =>
          (a.before h').grow g (by simp [Retires]) (by simp [Retires]) k8
        cases a
        constructor <;> grind [Retires]
      · exact fun v hv => (b.new v hv).retires g (by grind)
      · exact fun v hv => h1 _ (b.listening v hv)
      · rw [k2]; exact b.other
      · rw [k5]; exact fun hr v hv => h3 _ (b.round hr v hv)
      · rw [k2]; exact e
      · exact fun _ => (f (by simp)).retires g (by grind)
      · rw [k5]; exact fun hr => h3 _ (m hr)

/-- A late replacement enters service, or one of the last code. -/
theorem Inv.serveOne {w : Nat} {ws : List Nat} (h : Inv cfg none s) (hn : New s.log w)
    (ha : w ∈ s.alive) (hl : .ev (.listening w) ∈ s.log) (ho : .startFailed ∉ s.log)
    (hex : ∃ v, .serve v ∈ s.log)
    (hws : ∀ v ∈ ws, v ∈ s.standIns ∨ (v = w ∧ .standIn w ∈ s.log)) (hf : Free s w) :
    Inv cfg none ({ s with standIns := ws }.serveOne w) := by
  obtain ⟨hr, hmf⟩ := hf
  refine ⟨h.core.serve hws hn.forked ha hl hn.serve hn.retire ho hn.signal, ?_, ?_⟩
  · intro q hq
    obtain ⟨hq', v, hv⟩ := h.waits q hq
    have hq' := hq' (by simp)
    have := hr q hq
    refine ⟨fun _ => ?_, v, by simp [State.serveOne, State.emit, hv]⟩
    cases hq'
    constructor <;> simp only [State.serveOne, State.emit, Signaled] at * <;> grind
  · have hm := h.main
    have hr := hn.retire
    unfold MainOk at *
    cases hmm : s.main with
    | idle =>
      simp only [State.serveOne, State.emit, hmm] at hm ⊢
      exact ⟨hm.1, fun hr => by simp [hm.2 hr]⟩
    | starting batch current =>
      simp only [State.serveOne, State.emit, hmm] at hm ⊢
      obtain ⟨a, b, c, d, e, f, k⟩ := hm
      obtain ⟨hwb, hwc⟩ := hmf _ _ hmm
      refine ⟨?_, ⟨b.1, ?_, ?_, b.4, ?_⟩, c, d, e, ?_, ?_⟩
      · have hr' := fun (h : _ ∈ _) => hr (mem_of_mem_round (m := .roundStart) h)
        have hbe : s.ready = true → Before ({ s with standIns := ws }.serveOne w) := fun h' =>
          (a.before h').grow (K := (· = .serve w)) (Grow.refl.cons rfl) (by simp)
            (by simp [hn.serve]) rfl
        cases a
        refine ⟨?_, ?_, ?_, ?_, ?_, ?_, fun h' => (hbe h').congr rfl rfl⟩ <;>
          simp only [mem_round_cons] at * <;> grind
      · intro v hv
        have hn := b.new v hv
        cases hn
        constructor <;> simp only [Signaled] at * <;> grind
      · have := b.listening
        grind
      · have := b.round
        simp only [mem_round_cons]
        grind
      · intro _
        have hn := f (by simp)
        cases hn
        constructor <;> simp only [Signaled] at * <;> grind
      · simp only [mem_round_cons]
        grind

theorem length_filter_ne {w : Nat} {ws : List Nat} (hn : ws.Nodup) (hw : w ∈ ws) :
    (ws.filter (· ≠ w)).length + 1 = ws.length := by
  induction ws with
  | nil => simp at hw
  | cons v ws ih =>
    simp only [List.nodup_cons] at hn
    by_cases hv : v = w
    · subst hv
      have : ws.filter (· ≠ v) = ws := by
        rw [List.filter_eq_self]
        grind
      rw [List.filter_cons_of_neg (by simp), this]
      simp
    · have := ih hn.2 (by grind)
      rw [List.filter_cons_of_pos (by simp [hv])]
      simp only [List.length_cons]
      omega

/-- A stand-in leaves: at least `workers` other processes are in service. -/
theorem Inv.relieve (h : Inv cfg none s) : Inv cfg none (s.relieve cfg) := by
  unfold State.relieve
  split
  · exact h
  · rename_i w rest hst
    split
    · exact h
    · rename_i hlen
      obtain ⟨hact, hmark⟩ := h.core.standIns w (by simp [hst])
      have hserv := (h.core.active w).mpr (Or.inl hact)
      have hforked := (h.core.served w hserv.1).1
      have halive := (h.core.alive w).mpr ⟨hforked, hserv.2.2⟩
      have hl := length_filter_ne h.core.nodup hact
      have hfull : Full cfg s.log (s.active.filter (· ≠ w)) := by
        have ha := fun v (hv : v ∈ s.active) => (h.core.active v).mpr (Or.inl hv)
        have hs := h.core.served
        have hg := h.core.signal
        constructor
        · omega
        · exact h.core.nodup.filter _
        all_goals
          intro v hv
          have hv : v ∈ s.active := (List.mem_filter.mp hv).1
          have := ha v hv
        · exact (hs v this.1).2
        · exact this
        · exact hg v this.1 this.2.1
      have hd : Core cfg [w] { s with
          active := s.active.filter (· ≠ w), standIns := s.standIns.filter (· ≠ w) } := by
        have hc := h.core
        clear hfull hl hlen hst h
        cases hc
        constructor <;> simp only at * <;> grind
      refine h.retired ?_ (Or.inr hmark) (h.free hserv.1)
      simpa using hd.retire hforked halive (by simp) hserv.2.1 fun _ =>
        ⟨_, by simp, Or.inr ⟨hmark, hfull⟩⟩

theorem Inv.replacerSettled {skip : Option Nat} {w generation : Nat} {ok : Bool}
    (h : Inv cfg skip s) (hw : ∃ p ∈ s.replacing, p.1 = w)
    (hskip : ∀ v, skip = some v → v = w ∧ ok = false)
    (hok : ok = true → .ev (.listening w) ∈ s.log ∧ w ∈ s.alive) :
    Inv cfg none (s.replacerSettled cfg w generation ok) := by
  obtain ⟨p, hp, rfl⟩ := hw
  obtain ⟨hnew, hserve⟩ := h.waits p hp
  have hmain := h.main
  -- Without this replacement, the others keep the invariant.
  have h0 : Inv cfg none { s with replacing := s.replacing.filter (·.1 ≠ p.1) } := by
    refine ⟨h.core.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl, ?_, ?_⟩
    · intro q hq
      have := h.waits q (by grind)
      grind
    · unfold MainOk at *
      cases hmm : s.main with
      | idle => simpa only [hmm] using hmain
      | starting batch current =>
        simp only [hmm] at hmain ⊢
        obtain ⟨a, b, c, d, e, f, k⟩ := hmain
        refine ⟨⟨a.1, a.2, a.3, a.4, a.5, a.6, fun h => (a.7 h).congr rfl rfl⟩, ⟨b.1, b.2, b.3, ?_, b.5⟩, c, d, ?_, ?_, k⟩
        · intro v hv q hq
          exact b.other v hv q (by grind)
        · intro q hq
          exact e q (by grind)
        · have := e p hp
          grind
  unfold State.replacerSettled
  dsimp only
  split
  · rename_i hk
    obtain ⟨hl, ha⟩ := hok hk
    have hnew := hnew (by grind)
    have ho : .startFailed ∉ s.log := fun hx => hserve.elim fun v => h.core.failed hx v
    have hfree : Free { s with replacing := s.replacing.filter (·.1 ≠ p.1) } p.1 := by
      constructor
      · intro q (hq : q ∈ s.replacing.filter (·.1 ≠ p.1))
        grind
      · intro batch current (hm : s.main = _)
        unfold MainOk at hmain
        simp only [hm] at hmain
        have := hmain.2.2.2.2.1 p hp
        have := fun hv => hmain.2.1.other p.1 hv p hp
        grind
    split
    · exact (h0.serveOne (ws := s.standIns) hnew ha hl ho hserve (fun v hv => Or.inl hv) hfree).relieve
    · split
      · have h1 := h0.emit (o := .standIn p.1) trivial trivial trivial
        have hn1 : New (.standIn p.1 :: s.log) p.1 := by
          cases hnew
          constructor <;> simp only [Signaled] at * <;> grind
        exact h1.serveOne hn1 ha (List.mem_cons_of_mem _ hl) (by simpa [State.emit] using ho)
          (by simpa [State.emit] using hserve) (by simp [State.emit]) ⟨hfree.replacing, hfree.main⟩
      · have hact : p.1 ∉ s.active := fun hx => hnew.serve ((h.core.active _).mpr (Or.inl hx)).1
        refine h0.retired ?_ (Or.inl hnew.serve) hfree
        simpa using h0.core.retire hnew.forked ha hact hnew.retire (by simp [hnew.serve])
  · exact h0.replaceFailed hserve

/-! ## The loop of `reload` -/

theorem Waits.of (h : Waits none s) {s' : State} (hq : s'.replacing = s.replacing)
    (hmem : ∀ o ∈ s.log, o ∈ s'.log) (hn : ∀ p ∈ s.replacing, New s.log p.1 → New s'.log p.1) :
    Waits none s' := by
  intro p hp
  rw [hq] at hp
  obtain ⟨a, v, hv⟩ := h p hp
  exact ⟨fun _ => hn p hp (a (by simp)), v, hmem _ hv⟩

theorem Waits.harmless {s' : State} {P : Nat → Prop} (h : Waits none s)
    (g : Grow (Harmless P) s.log s'.log) (hq : s'.replacing = s.replacing)
    (hst : ∀ p ∈ s.replacing, P p.1 → .stopping ∈ s'.log) : Waits none s' :=
  h.of hq (fun _ => g.mem) fun p hp hn => hn.grow g (hst p hp)

theorem MainOk.idle {skip : Option Nat} (hm : s.main = .idle) (hl : s.reloading = false)
    (h : s.ready = true → .startFailed ∉ s.log) : MainOk cfg skip s := by
  unfold MainOk
  rw [hm]
  exact ⟨hl, h⟩

theorem Inv.finishReload {ok r : Bool} (hc : Core cfg [] s) (hw : Waits none s)
    (hm : s.main = .idle)
    (ho : .startFailed ∉ s.log) (ha : s.stopping = false → Allowed cfg (.onReload ok r) s.log) :
    Inv cfg none (s.finishReload ok r) := by
  have hc' : Core cfg [] { s with reloading := false } :=
    hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
  unfold State.finishReload
  dsimp only
  split
  · exact ⟨hc', hw, by simp [MainOk, hm, ho]⟩
  · refine ⟨hc'.emit trivial (ha (by simp_all)), ?_, by simp [MainOk, State.emit, hm, ho]⟩
    exact hw.harmless (P := fun _ => False) (Grow.refl.cons trivial) rfl (by simp)

theorem Inv.beginRound (hc : Core cfg [] s) (hw : Waits none s) (hm : s.main = .idle)
    (hr : s.ready = true) (ho : .startFailed ∉ s.log) (hbe : Before s) :
    Inv cfg none (s.beginRound cfg) := by
  have hc' : Core cfg [] ({ s with pending := false, reloading := true }.emit .roundStart) :=
    Core.emit (hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial
  have hw' : Waits none ({ s with pending := false, reloading := true }.emit .roundStart) := by
    refine hw.of rfl (fun o ho => by simp [State.emit, ho]) fun p _ hn => ?_
    cases hn
    constructor <;> simp only [State.emit, Signaled] at * <;> grind
  have hbe' : Before ({ s with pending := false, reloading := true }.emit .roundStart) :=
    hbe.grow (K := (· = .roundStart)) (Grow.refl.cons rfl) (by simp) (by simp) rfl
  unfold State.beginRound
  split
  · rename_i s' w hf
    obtain ⟨a, k, g, n, m, r⟩ := startFirst_some hc' (by simpa [State.emit] using ho) hf
    have hw2 := hw'.harmless (g.mono fun _ => Forks.harmless) k.replacing (by simp)
    have h1 := fun o => g.mem (o := o)
    have h2 := fun o => g.mem_or (o := o)
    have h4 := fun o => g.mem_round_or (m := .roundStart) (by simp [Forks]) (o := o)
    simp only [State.emit, since, ite_true] at h1 h2 h4 n
    refine ⟨a.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl, hw2, ?_⟩
    simp only [MainOk]
    refine ⟨⟨?_, ?_, ?_, ?_, ?_, ?_, fun _ => (hbe'.grow g (by simp [Forks]) (by simp [Forks])
      k.before).congr rfl rfl⟩, ⟨by simp, by simp, by simp, by simp, by simp⟩, cfg.pos, by simp,
      ?_, fun _ => m, fun _ => r⟩
    · rw [k.reloading, k.ready]; simp [State.emit, hr]
    · rw [k.ready]; simp [State.emit, hr]
    · exact fun _ => h1 _ (by simp)
    · intro _ v hv
      have := h4 _ hv
      simp [Forks] at this
    · intro _ _ _ hv
      have := h4 _ hv
      simp [Forks] at this
    · have := h2 .startFailed
      simp only [Forks] at this
      grind
    · intro p hp hpw
      rw [k.replacing] at hp
      have := ((hw p hp).1 (by simp)).forked
      grind
  · rename_i s' hf
    obtain ⟨a, k, g⟩ := startFirst_none hc' hf
    have hw2 := hw'.harmless (g.mono fun _ => Forks.harmless) k.replacing (by simp)
    have h1 := fun o => g.mem (o := o)
    have h4 := fun o => g.mem_round_or (m := .roundStart) (by simp [Forks]) (o := o)
    have hb2 := hbe'.grow g (by simp [Forks]) (by simp [Forks]) k.before
    simp only [State.emit, since, ite_true] at h1 h4
    refine Inv.finishReload (a.emit trivial ?_) ?_ ?_ ?_ ?_
    · refine ⟨h1 _ (by simp), fun w hw => ?_, hb2.started, hb2.replaced a⟩
      have := h4 _ hw
      simp [Forks] at this
    · exact hw2.harmless (P := fun _ => False) (Grow.refl.cons trivial) rfl (by simp)
    · simp [State.emit, k.main, hm]
    · have := g.mem_or (o := .startFailed)
      simp only [State.emit, Forks] at *
      grind
    · intro hs
      have hs : s'.stopping = false := hs
      have := a.stopping
      refine ⟨?_, s'.log, rfl⟩
      simp only [State.emit]
      grind

/-- The start of a reload: `before` is what is in service. -/
theorem Inv.beginReload (hc : Core cfg [] s) (hw : Waits none s) (hm : s.main = .idle)
    (hr : s.ready = true) (ho : .startFailed ∉ s.log) : Inv cfg none (s.beginReload cfg) := by
  have hc' : Core cfg [] ({ s with before := s.active }.emit .reloadStart) :=
    Core.emit (hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial
  refine Inv.beginRound hc' (hw.of rfl (fun o ho => by simp [State.emit, ho]) fun p _ hn => ?_) hm hr (by simpa [State.emit] using ho) ?_
  · cases hn
    constructor <;> simp only [State.emit, Signaled] at * <;> grind
  · have ha := hc.active
    constructor
    · simp [State.emit]
    · intro w hw
      have := (ha w).mpr (Or.inl hw)
      simp [State.emit, since, this.1]
    · intro w hw
      have := (ha w).mp (by simp only [State.emit, InService, Dead] at *; grind)
      exact Or.inr (this.resolve_right (by simp))

theorem Inv.nextRound {ok r : Bool} (hc : Core cfg [] s) (hw : Waits none s) (hm : s.main = .idle)
    (hr : s.ready = true) (ho : .startFailed ∉ s.log) (hbe : Before s)
    (ha : s.stopping = false → s.pending = false → Allowed cfg (.onReload ok r) s.log) :
    Inv cfg none (s.nextRound cfg ok r) := by
  unfold State.nextRound
  split
  · exact Inv.beginRound hc hw hm hr ho hbe
  · exact Inv.finishReload hc hw hm ho (by grind)

theorem Kept.trans {a b c : State} (h : Kept a b) (h' : Kept b c) : Kept a c := by
  cases h; cases h'; constructor <;> simp only [*]

/-- `#retire` of the processes that listened, in a start that fails. -/
theorem retireBatch_spec {ws : List Nat} (h : Core cfg [] s) (hn : ws.Nodup)
    (hw : ∀ w ∈ ws, New s.log w) :
    Core cfg [] (s.retireAll ws) ∧ Kept s (s.retireAll ws) ∧
      Grow (Retires ws) s.log (s.retireAll ws).log := by
  induction ws generalizing s with
  | nil => exact ⟨h, by constructor <;> rfl, Grow.refl⟩
  | cons w ws ih =>
    have hw1 := hw w (by simp)
    have h1 : Core cfg [] (s.retire w) := by
      by_cases ha : w ∈ s.alive
      · have hact : w ∉ s.active := fun hx => hw1.serve ((h.active w).mpr (Or.inl hx)).1
        simpa using h.retire hw1.forked ha hact hw1.retire (by simp [hw1.serve])
      · simpa [State.retire, ha] using h
    have g := retire_grow (s := s) (w := w)
    obtain ⟨k, _⟩ := retire_kept (s := s) (w := w)
    simp only [List.nodup_cons] at hn
    obtain ⟨a, k', g'⟩ := ih h1 hn.2 fun v hv =>
      (hw v (by simp [hv])).retires g (by grind)
    exact ⟨a, k.trans k', (g.mono (by grind [Retires])).trans (g'.mono (by grind [Retires]))⟩

theorem Phase.retires {s' : State} {ws : List Nat} (h : Phase s) (k : Kept s s')
    (g : Grow (Retires ws) s.log s'.log) (hw : ∀ w ∈ ws, .serve w ∉ s.log) : Phase s' := by
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  have h3 := fun o => g.mem_round not_retires_roundStart (o := o)
  have h4 := fun o => g.mem_round_or not_retires_roundStart (o := o)
  have h5 : s.ready = true → Before s' := fun h' =>
    (h.before h').grow g (by simp [Retires]) (by simp [Retires]) k.before
  cases h
  cases k
  constructor <;> grind [Retires]

/-- The `catch` of `run`: no process ever entered service, and no other start waits. -/
theorem Inv.startFailed (hc : Core cfg [] s) (hw : Waits none s) (hm : s.main = .idle)
    (hp : Phase s) (hr : s.ready = false) : Inv cfg none s.startFailed := by
  have hs := hp.first hr
  have hq : s.replacing = [] := by
    apply List.eq_nil_iff_forall_not_mem.mpr
    intro p hx
    obtain ⟨_, v, hv⟩ := hw p hx
    exact hs v hv
  have h1 : Core cfg [] ({ s with exitCode := some 1 }.emit .startFailed) := by
    clear hw hp hq hm
    cases hc
    constructor <;>
      simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind
  obtain ⟨a, k, t, g⟩ := finishWhenEmpty_spec h1
  refine ⟨a, ?_, .idle (k.main.trans hm) (k.reloading.trans (hp.reloading.trans hr)) ?_⟩
  · intro p hx
    have : p ∈ s.replacing := by simpa [State.emit] using k.replacing ▸ hx
    simp [hq] at this
  · intro hx
    have : s.ready = true := k.ready.symm.trans hx
    simp [hr] at this

theorem Inv.startAllFailed {batch : List Nat} (hc : Core cfg [] s) (hw : Waits none s)
    (hm : s.main = .idle) (hp : Phase s) (hb : Batch s batch) :
    Inv cfg none (s.startAllFailed cfg batch) := by
  obtain ⟨a, k, g⟩ := retireBatch_spec hc hb.nodup hb.new
  have hp' := hp.retires k g fun w hx => (hb.new w hx).serve
  have hw' : Waits none (s.retireAll batch) := hw.of k.replacing (fun _ => g.mem) fun p hx hn =>
    hn.retires g fun hv => hb.other _ hv p hx rfl
  unfold State.startAllFailed
  dsimp only
  generalize s.retireAll batch = s' at *
  have hm' : s'.main = .idle := k.main.trans hm
  split
  · rename_i hr
    have hbe := hp'.before hr
    refine Inv.nextRound (a.emit trivial ⟨hp'.started hr, hp'.quiet hr, hbe.started, hbe.replaced a⟩)
      ?_ hm' hr ?_ (hbe.grow (K := (· = .roundFailed s'.replaced)) (Grow.refl.cons rfl) (by simp) (by simp) rfl) ?_
    · exact hw'.harmless (P := fun _ => False) (Grow.refl.cons trivial) rfl (by simp)
    · simpa [State.emit] using hp'.failed
    · intro hs _
      have hs : s'.stopping = false := hs
      have := a.stopping
      refine ⟨?_, _, rfl⟩
      simp only [State.emit]
      grind
  · rename_i hr
    have hr : s'.ready = false := by simpa using hr
    split
    · exact ⟨a, hw', .idle hm' (hp'.reloading.trans hr) (by simp [hr])⟩
    · exact Inv.startFailed a hw' hm' hp' hr

theorem mem_serveAll {ws : List Nat} {l : List Obs} {o : Obs} :
    o ∈ (ws.map Obs.serve).reverse ++ l ↔ (∃ w ∈ ws, o = .serve w) ∨ o ∈ l := by
  grind

theorem logOk_serveAll {ws : List Nat} {l : List Obs} (h : LogOk cfg l) (hn : ws.Nodup)
    (hw : ∀ w ∈ ws, .serve w ∉ l ∧ .forked w ∈ l ∧ .ev (.listening w) ∈ l ∧ ¬ Dead l w ∧ .retire w ∉ l ∧
      (Signaled l w → .stopping ∈ l)) :
    LogOk cfg ((ws.map Obs.serve).reverse ++ l) := by
  induction ws generalizing l with
  | nil => exact h
  | cons w ws ih =>
    simp only [List.map_cons, List.reverse_cons, List.append_assoc, List.singleton_append]
    simp only [List.nodup_cons] at hn
    refine ih ⟨hw w (by simp), h⟩ hn.2 fun v hv => ?_
    have := hw v (by simp [hv])
    simp only [Dead, Signaled] at *
    grind

theorem serveAll_grow {ws : List Nat} :
    Grow (fun o => ∃ w ∈ ws, o = .serve w) s.log (s.putInService ws).log :=
  ⟨(ws.map Obs.serve).reverse, rfl, by grind⟩

theorem Core.putInService {batch : List Nat} (h : Core cfg [] s) (hb : Batch s batch)
    (ho : .startFailed ∉ s.log)
    (ha : ∀ w ∈ batch, w ∈ s.alive) : Core cfg s.active (s.putInService batch) := by
  have hf := fun w hw => (hb.new w hw).forked
  have hr := fun w hw => (hb.new w hw).retire
  have hg := fun w hw => (hb.new w hw).signal
  have hl := hb.listening
  have hn := hb.nodup
  have hok := logOk_serveAll h.ok hn fun w hw => ⟨(hb.new w hw).serve, hf w hw, hl w hw,
    ((h.alive w).mp (ha w hw)).2, hr w hw, hg w hw⟩
  clear hb
  cases h
  constructor
  · exact hok
  all_goals
    simp only [State.putInService, mem_serveAll, Dead, Left, Signaled, InService, Settled] at *
    grind

theorem Complete.retires {l l' : List Obs} {fresh ws : List Nat} (h : Complete cfg l fresh)
    (g : Grow (Retires ws) l l') (hv : ∀ v ∈ fresh, v ∉ ws) : Complete cfg l' fresh := by
  have h1 := fun o => g.mem (o := o)
  have h2 := fun o => g.mem_or (o := o)
  have h3 := fun o => g.mem_round not_retires_roundStart (o := o)
  cases h
  constructor <;> simp only [InService, Dead, Signaled] at * <;> grind [Retires]

theorem retireAll_spec {ws : List Nat} (h : Core cfg ws s) (hn : ws.Nodup)
    (hd : ∀ w ∈ ws, w ∉ s.active) (hc : Complete cfg s.log s.active) :
    Core cfg [] (s.retireAll ws) ∧ Kept s (s.retireAll ws) ∧
      Grow (Retires ws) s.log (s.retireAll ws).log := by
  induction ws generalizing s with
  | nil => exact ⟨h, by constructor <;> rfl, Grow.refl⟩
  | cons w ws ih =>
    have hi := (h.active w).mpr (Or.inr (by simp))
    have hf := (h.served w hi.1).1
    have hw := hd w (by simp)
    have h1 := h.retire hf ((h.alive w).mpr ⟨hf, hi.2.2⟩) hw hi.2.1 (fun _ => ⟨_, hw, Or.inl hc⟩)
    have he : (w :: ws).filter (· ≠ w) = ws := by
      simp only [List.nodup_cons] at hn
      rw [List.filter_cons_of_neg (by simp), List.filter_eq_self]
      grind
    rw [he] at h1
    have g := retire_grow (s := s) (w := w)
    obtain ⟨k, _⟩ := retire_kept (s := s) (w := w)
    obtain ⟨a, k', g'⟩ := ih h1 (by simp_all) (by rw [k.active]; grind)
      (by rw [k.active]; exact hc.retires g (by grind))
    exact ⟨a, k.trans k', (g.mono (by grind [Retires])).trans (g'.mono (by grind [Retires]))⟩

theorem Inv.startAllDone {batch : List Nat} (hc : Core cfg [] s) (hw : Waits none s)
    (hm : s.main = .idle) (hp : Phase s) (hb : Batch s batch)
    (hlen : batch.length = cfg.workers) (ha : ∀ w ∈ batch, w ∈ s.alive) :
    Inv cfg none (s.startAllDone cfg batch) := by
  have h1 := hc.putInService hb hp.failed ha
  have g1 := serveAll_grow (s := s) (ws := batch)
  have hm1 := fun o => g1.mem (o := o)
  have hm2 := fun o => g1.mem_or (o := o)
  have hm3 := fun o => g1.mem_round (m := .roundStart) (by simp) (o := o)
  have hm4 := fun o => g1.mem_round_or (m := .roundStart) (by simp) (o := o)
  have hw1 : Waits none (s.putInService batch) := by
    refine hw.of rfl hm1 fun p hp hn => ?_
    have := hb.other p.1
    cases hn
    constructor <;> simp only [Signaled] at * <;> grind
  unfold State.startAllDone
  dsimp only
  split
  · rename_i hr
    have hcomp : Complete cfg (s.putInService batch).log batch := by
      refine ⟨hlen, hb.nodup, hm1 _ (hp.started hr), fun v hv => hm3 _ (hb.round hr v hv),
        fun v hv => hm1 _ (hb.listening v hv), fun v hv => (h1.active v).mpr (Or.inl hv), ?_⟩
      intro v hv hs
      have hn := hb.new v hv
      exact h1.signal v (mem_serveAll.mpr (Or.inl ⟨v, hv, rfl⟩))
        ((h1.active v).mpr (Or.inl hv)).2.1 hs
    have h1' : Core cfg s.active
        { s.putInService batch with generation := s.generation + 1 } :=
      h1.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
    have hnew : ∀ v ∈ s.active, v ∉ batch := fun v hv hv' =>
      (hb.new v hv').serve ((hc.active v).mpr (Or.inl hv)).1
    obtain ⟨a, k, g⟩ := retireAll_spec h1' hc.nodup hnew hcomp
    have hcomp2 := hcomp.retires g (fun v hv hv' => hnew v hv' hv)
    have hw2 := hw1.of (s' := { s.putInService batch with
      generation := s.generation + 1 }.retireAll s.active) k.replacing (fun _ => g.mem)
      (fun p hp hn => hn.retires g fun hv =>
        hn.serve (hm1 _ ((hc.active p.1).mpr (Or.inl hv)).1))
    have hbe1 : Before { s.putInService batch with generation := s.generation + 1 } :=
      (hp.before hr).grow g1 (by simp) (by
        rintro w ⟨v, hv, hx⟩
        cases hx
        exact (hb.new w hv).serve) rfl
    have hbe2 := hbe1.grow g (by simp [Retires]) (by simp [Retires]) k.before
    refine Inv.nextRound (a.emit trivial trivial)
      (hw2.harmless (P := fun _ => False) (Grow.refl.cons trivial) rfl (by simp))
      (k.main.trans hm) (k.ready.trans hr) ?_
      (hbe2.grow (K := (· = .roundOk)) (Grow.refl.cons rfl) (by simp) (by simp) rfl) ?_
    · have := fun hx => g.mem_or (o := .startFailed) hx
      have := fun hx => hm2 .startFailed hx
      have := hp.failed
      simp only [State.emit, Retires] at *
      grind
    intro hs hpe
    have hs : s.stopping = false := k.stopping.symm.trans hs
    have hpe : s.pending = false := k.pending.symm.trans hpe
    have hq := hp.request hr hs hpe
    have hns := a.stopping
    have hst := k.stopping
    have hact := a.active
    rw [k.active] at hact
    have hr1 := fun o => g.mem_round_or not_retires_roundStart (o := o)
    refine ⟨?_, ?_, batch, ?_, ?_⟩
    · intro hx
      have hx := hns.mpr (by simpa [State.emit] using hx)
      rw [hst] at hx
      exact absurd (hs.symm.trans hx) (by simp)
    · simp only [State.emit, mem_round_cons]
      intro hx
      rcases hx.2 with hx | hx
      · simp at hx
      · rcases hr1 _ hx with hx | hx
        · rcases hm4 _ hx with hx | hx
          · exact hq hx
          · simp at hx
        · simp [Retires] at hx
    · cases hcomp2
      constructor <;> simp only [State.emit, InService, Dead, Signaled, mem_round_cons] at * <;>
        grind
    · intro w hw
      have := (hact w).mp (by simpa [State.emit, InService, Dead] using hw)
      simpa [State.putInService] using this
  · rename_i hr
    have hr : s.ready = false := by simpa using hr
    have hempty : s.active = [] := by
      apply List.eq_nil_iff_forall_not_mem.mpr
      exact fun w hw => hp.first hr w ((hc.active w).mpr (Or.inl hw)).1
    rw [hempty] at h1
    have hl : s.reloading = false := hp.reloading.trans hr
    split
    · rename_i hs
      exact ⟨h1, hw1, .idle hm hl (by simp [State.putInService, hr])⟩
    · have h2 : Core cfg [] ({ s.putInService batch with ready := true }.emit .onReady) :=
        Core.emit (h1.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial
      have hw2 : Waits none ({ s.putInService batch with ready := true }.emit .onReady) :=
        hw1.harmless (P := fun _ => False) (Grow.refl.cons trivial) rfl (by simp)
      have ho : .startFailed ∉ ({ s.putInService batch with ready := true }.emit .onReady).log := by
        have := hm2 .startFailed
        have := hp.failed
        simp only [State.emit]
        grind
      split
      · exact Inv.beginReload h2 hw2 hm rfl ho
      · exact ⟨h2, hw2, .idle hm hl fun _ => ho⟩

theorem Inv.mainSettled {skip : Option Nat} {batch : List Nat} {w : Nat} {ok : Bool}
    (h : Inv cfg skip s) (hm : s.main = .starting batch w)
    (hskip : ∀ v, skip = some v → v = w ∧ ok = false)
    (hok : ok = true → .ev (.listening w) ∈ s.log) :
    Inv cfg none (s.mainSettled cfg batch w ok) := by
  have hmain := h.main
  unfold MainOk at hmain
  simp only [hm] at hmain
  obtain ⟨a, b, c, d, e, f, m⟩ := hmain
  have hw : Waits none { s with main := .idle } := by
    intro p hp
    have := h.waits p hp
    have := e p hp
    grind
  have hc : Core cfg [] { s with main := .idle } :=
    h.core.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
  have hp : Phase { s with main := .idle } := ⟨a.1, a.2, a.3, a.4, a.5, a.6, fun h => (a.7 h).congr rfl rfl⟩
  unfold State.mainSettled
  dsimp only
  split
  · rename_i hk
    have f := f (by grind)
    have hb : Batch { s with main := .idle } (batch ++ [w]) := by
      have := hok hk
      cases b
      constructor <;> grind
    split
    · rename_i hlt
      split
      · rename_i s' next hf
        obtain ⟨a', k, g, n, m', r⟩ := fork_some hc a.failed hf
        have g := g.mono fun _ => Forks.harmless
        refine ⟨a'.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl,
          hw.harmless g k.replacing (by simp), ?_⟩
        have hp' := hp.grow g k.ready k.reloading k.pending k.before (by simp [k.stopping])
        have hb' := hb.grow g (by simp) k.ready k.replacing
        refine ⟨⟨hp'.1, hp'.2, hp'.3, hp'.4, hp'.5, hp'.6, fun h => (hp'.7 h).congr rfl rfl⟩, ⟨hb'.1, hb'.2, hb'.3, hb'.4, hb'.5⟩, hlt, ?_, ?_,
          fun _ => m', fun _ => r⟩
        · exact fun hv => n (hb.new _ hv).forked
        · intro p hp' hpw
          have hp' : p ∈ s.replacing := by simpa [k.replacing] using hp'
          exact n (hpw ▸ ((hw p hp').1 (by simp)).forked)
      · rename_i s' hf
        obtain ⟨a', k, g⟩ := fork_none hc hf
        have g := g.mono fun _ => Forks.harmless
        exact Inv.startAllFailed a' (hw.harmless g k.replacing (by simp)) k.main
          (hp.grow g k.ready k.reloading k.pending k.before (by simp [k.stopping]))
          (hb.grow g (by simp) k.ready k.replacing)
    · rename_i hlt
      split
      · rename_i hall
        have hc' : Core cfg [] ({ s with main := .idle }.accept) :=
          Core.emit (hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) trivial trivial
        have g : Grow (Harmless fun _ => False) { s with main := .idle }.log
            { s with main := .idle }.accept.log := Grow.refl.cons trivial
        refine Inv.startAllDone hc' (hw.harmless g rfl (by simp)) rfl
          (hp.grow g rfl rfl rfl rfl id) (hb.grow g (by simp) rfl rfl) ?_ fun v hv => by
          show v ∈ s.alive
          simpa using List.all_eq_true.mp hall v hv
        simp only [List.length_append, List.length_singleton] at *
        omega
      · exact Inv.startAllFailed hc hw rfl hp hb
  · exact Inv.startAllFailed hc hw rfl hp ⟨b.1, b.2, b.3, b.4, b.5⟩

theorem lookup_some {l : List (Nat × Nat)} {w g : Nat} (h : l.lookup w = some g) :
    ∃ p ∈ l, p.1 = w := by
  induction l with
  | nil => simp at h
  | cons p l ih => grind [List.lookup]

theorem lookup_none {l : List (Nat × Nat)} {w : Nat} (h : l.lookup w = none) :
    ∀ p ∈ l, p.1 ≠ w := by
  induction l with
  | nil => simp
  | cons p l ih => grind [List.lookup]

theorem Inv.settle {skip : Option Nat} {w : Nat} {ok : Bool} (h : Inv cfg skip s)
    (hskip : ∀ v, skip = some v → v = w ∧ ok = false)
    (hok : ok = true → .ev (.listening w) ∈ s.log ∧ w ∈ s.alive) :
    Inv cfg none (s.settle cfg w ok) := by
  have key : (∀ batch, s.main ≠ .starting batch w) → Inv cfg none
      (match s.replacing.lookup w with
        | some generation => s.replacerSettled cfg w generation ok
        | none => s) := by
    intro hm
    split
    · rename_i hl
      exact h.replacerSettled (lookup_some hl) hskip hok
    · rename_i hl
      have hl := lookup_none hl
      refine ⟨h.core, fun p hp => ?_, ?_⟩
      · have := h.waits p hp
        have := hl p hp
        grind
      · have hmain := h.main
        unfold MainOk at *
        cases hmm : s.main with
        | idle => simpa only [hmm] using hmain
        | starting batch current =>
          have := hm batch
          simp only [hmm] at hmain ⊢
          grind
  unfold State.settle
  split
  · rename_i batch current hm
    split
    · rename_i hw
      subst hw
      exact h.mainSettled hm hskip fun hk => (hok hk).1
    · exact key (by grind)
  · exact key (by grind)

/-! ## The events -/

theorem Core.hears {w : Nat} (h : Core cfg [] s) (hw : w ∈ s.alive) :
    Core cfg [] ((s.emit (.ev (.listening w))).hears w) := by
  have hf := (h.alive w).mp hw
  cases h
  constructor <;>
    simp only [State.emit, State.hears, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;>
    grind

theorem Core.remove {w : Nat} {early : Bool} (h : Core cfg [] s) (hw : w ∈ s.alive) :
    Core cfg [] ((s.emit (.ev (.exit w early))).remove w) := by
  have hf := (h.alive w).mp hw
  cases h
  constructor <;>
    simp only [State.emit, State.remove, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;>
    grind

theorem Core.removeUnborn {w : Nat} (h : Core cfg [] s) (hw : w ∈ s.alive)
    (hl : w ∉ s.listened) : Core cfg [] ((s.emit (.ev (.spawnError w))).removeUnborn w) := by
  have hf := (h.alive w).mp hw
  cases h
  constructor <;>
    simp only [State.emit, State.removeUnborn, LogOk, Allowed, Dead, Left, Signaled,
      InService, Settled] at * <;>
    grind

theorem Core.disconnected {w : Nat} (h : Core cfg [] s) :
    Core cfg [] { s.emit (.ev (.disconnected w)) with
      connected := s.connected.filter (· ≠ w) } := by
  cases h
  constructor <;>
    simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind

/-- The end of the wait between SIGTERM and `disconnect()`. -/
theorem Core.leave {w : Nat} (h : Core cfg [] s)
    (ha : ∃ t rest, s.log = .ev (.fire t) :: rest ∧ .armed t (.channel w) ∈ rest) :
    Core cfg [] (s.leave w) := by
  unfold State.leave
  split
  · have ha : Allowed cfg (.disconnect w) s.log := Or.inr ha
    cases h
    constructor <;>
      simp only [State.emit, LogOk, Dead, Left, Signaled, InService, Settled] at * <;> grind
  · exact h

theorem leave_kept {w : Nat} : Kept s (s.leave w) := by
  unfold State.leave
  split <;> constructor <;> rfl

theorem leave_grow {w : Nat} : Grow (· = .disconnect w) s.log (s.leave w).log := by
  unfold State.leave
  split
  · exact Grow.refl.cons rfl
  · exact Grow.refl

theorem Core.fired {t : Nat} {p : Purpose} (h : Core cfg [] s) (hp : (t, p) ∈ s.timers) :
    Core cfg [] { s.emit (.ev (.fire t)) with timers := s.timers.filter (·.1 ≠ t) } := by
  have ha := h.timers t p hp
  cases h
  constructor <;>
    simp only [State.emit, LogOk, Allowed, Dead, Left, Signaled, InService, Settled] at * <;> grind

theorem Inv.finishWhenEmpty (h : Inv cfg none s) : Inv cfg none s.finishWhenEmpty := by
  obtain ⟨a, k, t, g⟩ := finishWhenEmpty_spec h.core
  exact h.grow (P := fun _ => False) a (g.mono (by grind [Ends, Harmless])) (by simp) k.main
    k.replacing k.ready k.reloading k.pending k.before (by simp [t])

theorem Inv.exited {w : Nat} {early : Bool} (h : Inv cfg none s) (hw : w ∈ s.alive) :
    Inv cfg none ((s.emit (.ev (.exit w early))).exited cfg w early) := by
  have h0 : Inv cfg none ((s.emit (.ev (.exit w early))).remove w) :=
    h.grow (P := fun _ => False) (h.core.remove hw) (Grow.refl.cons trivial) (by simp) rfl rfl rfl
      rfl rfl rfl id
  have h1 := h0.finishWhenEmpty
  obtain ⟨_, _, _, g⟩ := finishWhenEmpty_spec h0.core
  unfold State.exited
  dsimp only
  split
  · rename_i hact
    have hserve : ∃ v, .serve v ∈ ((s.emit (.ev (.exit w early))).remove w).finishWhenEmpty.log :=
      ⟨w, g.mem (by simp [State.emit, State.remove, ((h.core.active w).mpr (Or.inl hact.1)).1])⟩
    have h2 := h1.emit (o := .crashed w) trivial trivial trivial
    have hserve2 : ∃ v, .serve v ∈
        (((s.emit (.ev (.exit w early))).remove w).finishWhenEmpty.emit (.crashed w)).log := by
      simpa [State.emit] using hserve
    split
    · exact h2
    · split
      · exact h2.arm (h2.core.arm hserve2)
      · exact h2.replaceOne hserve2
  · exact h1.settle (by simp) (by simp)

theorem Inv.unborn {w : Nat} (h : Inv cfg none s) (hw : w ∈ s.alive) (hl : w ∉ s.listened) :
    Inv cfg none ((s.emit (.ev (.spawnError w))).handle cfg (.spawnError w)) := by
  have h1 : Inv cfg none ((s.emit (.ev (.spawnError w))).removeUnborn w) :=
    h.grow (P := fun _ => False) (h.core.removeUnborn hw hl) (Grow.refl.cons trivial) (by simp) rfl
      rfl rfl rfl rfl rfl id
  exact h1.finishWhenEmpty.settle (by simp) (by simp)

theorem Inv.fire {t : Nat} {p : Purpose} (h : Inv cfg none s) (hp : (t, p) ∈ s.timers) :
    Inv cfg none
      ({ s.emit (.ev (.fire t)) with timers := s.timers.filter (·.1 ≠ t) }.fire cfg p) := by
  have h1 : Inv cfg none { s.emit (.ev (.fire t)) with timers := s.timers.filter (·.1 ≠ t) } :=
    h.grow (P := fun _ => False) (h.core.fired hp) (Grow.refl.cons trivial) (by simp) rfl rfl rfl
      rfl rfl rfl id
  have ha := h.core.timers t p hp
  have hc := h1.core
  cases p with
  | start w =>
    obtain ⟨hl, hf⟩ := h.core.startTimer t w hp
    have hserve : .serve w ∉ s.log := fun hx => hl (h.core.served w hx).2
    have h2 : Inv cfg (some w) ({ s.emit (.ev (.fire t)) with
        timers := s.timers.filter (·.1 ≠ t)
        starting := s.starting.filter (· ≠ w) }.emit (.sigkill w)) := by
      refine h1.grow (P := (· = w)) (hc.sigkillStart (by simp [State.emit, hf]) ?_ ?_)
        (Grow.refl.cons rfl) ?_ rfl rfl rfl rfl rfl rfl id
      · exact ⟨t, s.log, rfl, Or.inr ⟨ha, by simp [State.emit, hl], by simp [State.emit, hserve]⟩⟩
      · simp [State.emit, hserve]
      · rintro v rfl _
        exact Or.inr ⟨rfl, by simp [State.emit, hl]⟩
    exact h2.settle (by simp) (by simp)
  | drain w =>
    have hr := h.core.drainTimer t w ha
    simp only [State.fire]
    obtain ⟨k, ht⟩ := terminate_same (w := w)
      (s := { s.emit (.ev (.fire t)) with timers := s.timers.filter (·.1 ≠ t) })
    refine h1.grow (P := (· = w)) (hc.terminate (by simp [State.emit, (h.core.retired w hr).1])
      (Or.inr ⟨t, s.log, rfl, ha⟩) ?_)
      (terminate_grow.mono (by grind [Signals, Harmless])) ?_ k.main k.replacing k.ready
      k.reloading k.pending k.before (fun hx => ht.symm.trans hx)
    · simp [State.emit, hr]
    · rintro v rfl hn
      exact (hn.retire (by simp [State.emit, hr])).elim
  | stop w =>
    have hs := h.core.stopTimer t w ha
    have hs1 : Signaled ({ s.emit (.ev (.fire t)) with
        timers := s.timers.filter (·.1 ≠ t) } : State).log w := Or.inl (by simp [State.emit, hs])
    refine h1.grow (P := (· = w))
      (hc.sigkill (hc.signaled w hs1) ⟨t, s.log, rfl, Or.inl ha⟩ fun a b => hc.signal w a b hs1)
      (Grow.refl.cons rfl) ?_ rfl rfl rfl rfl rfl rfl id
    rintro v rfl hn
    exact Or.inl (List.mem_cons_of_mem _ (hn.signal hs1))
  | channel w =>
    have k := leave_kept (w := w)
      (s := { s.emit (.ev (.fire t)) with timers := s.timers.filter (·.1 ≠ t) })
    exact h1.grow (P := fun _ => False) (hc.leave ⟨t, s.log, rfl, ha⟩)
      (leave_grow.mono (by grind [Harmless])) (by simp) k.main k.replacing k.ready k.reloading
      k.pending k.before (fun hx => k.stopping.symm.trans hx)
  | retry g =>
    obtain ⟨v, hv⟩ := h.core.retryTimer t g ha
    exact h1.replaceOne ⟨v, by simp [State.emit, hv]⟩

theorem Inv.reload (h : Inv cfg none s) :
    Inv cfg none ((s.emit (.ev .request)).reload cfg) := by
  have hc := h.core.emit (o := .ev .request) trivial trivial
  have hw : Waits none (s.emit (.ev .request)) := by
    refine h.waits.of rfl (fun o ho => by simp [State.emit, ho]) fun p _ hn => ?_
    cases hn
    constructor <;> simp only [State.emit, Signaled] at * <;> grind
  have hmain := h.main
  unfold State.reload
  dsimp only
  unfold MainOk at hmain
  cases hm : s.main with
  | idle =>
    simp only [hm] at hmain
    have ho : s.ready = true → .startFailed ∉ (s.emit (.ev .request)).log := by
      simpa [State.emit] using hmain.2
    split
    · exact ⟨hc, hw, .idle hm hmain.1 ho⟩
    · split
      · rename_i hs hr
        refine ⟨hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl, hw, .idle hm hmain.1 ho⟩
      · rename_i hr
        refine Inv.beginReload (hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) hw hm ?_ (ho ?_)
        all_goals
          simp only [State.emit] at hr ⊢
          grind
  | starting batch current =>
    simp only [hm] at hmain
    obtain ⟨a, b, c, d, e, f, k⟩ := hmain
    have hb : ∀ v ∈ batch, New (.ev .request :: s.log) v := by
      intro v hv
      have hn := b.new v hv
      cases hn
      constructor <;> simp only [Signaled] at * <;> grind
    have hcur : New (.ev .request :: s.log) current := by
      have hn := f (by simp)
      cases hn
      constructor <;> simp only [Signaled] at * <;> grind
    have hph : ∀ pending : Bool, (s.stopping = false → pending = true) →
        MainOk cfg none { s.emit (.ev .request) with pending := pending } := by
      intro pending hpe
      unfold MainOk
      simp only [State.emit, hm]
      refine ⟨?_, ⟨b.1, hb, ?_, b.4, ?_⟩, c, d, e, fun _ => hcur, ?_⟩
      · have hbe : s.ready = true → Before { s.emit (.ev .request) with pending := pending } :=
          fun h' => (a.before h').grow (K := (· = .ev .request)) (Grow.refl.cons rfl) (by simp)
            (by simp) rfl
        cases a
        refine ⟨?_, ?_, ?_, ?_, ?_, ?_,
              fun h' => (hbe h').congr rfl rfl⟩ <;> simp only [mem_round_cons] at * <;> grind
      · have := b.listening
        grind
      · have := b.round
        simp only [mem_round_cons]
        grind
      · simp only [mem_round_cons]
        grind
    split
    · rename_i hs
      exact ⟨hc, hw, hph s.pending fun hx => by
        have hs : s.stopping = true := hs
        simp [hs] at hx⟩
    · split
      · exact ⟨hc.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl, hw, hph true fun _ => rfl⟩
      · rename_i hr
        have := a.reloading
        simp only [State.emit] at hr
        grind

theorem Inv.step {e : Event} (h : Inv cfg none s) : Inv cfg none (s.step cfg e) := by
  unfold State.step
  split
  · rename_i hp
    cases e with
    | request => exact h.reload
    | stop => exact (h.emit (o := .ev .stop) trivial trivial trivial).stopAll (Or.inl ⟨_, rfl⟩)
    | listening w =>
      have hw : w ∈ s.alive := by simpa [State.isPossible] using hp
      have h1 : Inv cfg none ((s.emit (.ev (.listening w))).hears w) :=
        h.grow (P := fun _ => False) (h.core.hears hw) (Grow.refl.cons trivial) (by simp) rfl rfl
          rfl rfl rfl rfl id
      exact h1.settle (by simp) fun _ => ⟨by simp [State.emit, State.hears], hw⟩
    | exit w early => exact h.exited (by simpa [State.isPossible] using hp)
    | spawnError w =>
      have hp : w ∈ s.alive ∧ w ∉ s.listened := by simpa [State.isPossible] using hp
      exact h.unborn hp.1 hp.2
    | childError w =>
      exact (h.emit (o := .ev (.childError w)) trivial trivial trivial).emit trivial trivial trivial
    | disconnected w =>
      exact h.grow (P := fun _ => False) h.core.disconnected (Grow.refl.cons trivial) (by simp) rfl
        rfl rfl rfl rfl rfl id
    | fire t =>
      simp only [State.handle]
      split
      · rename_i x hx
        have h1 := List.mem_of_find?_eq_some hx
        have h2 : x.1 = t := by simpa using List.find?_some hx
        exact h.fire (p := x.2) (by rw [← h2]; exact h1)
      · rename_i hx
        simp only [State.isPossible, List.any_eq_true] at hp
        rw [List.find?_eq_none] at hx
        grind [State.emit]
  · exact h

theorem Core.empty : Core cfg [] {} := by
  constructor <;> simp [LogOk, InService, Signaled, Dead]

theorem Inv.init : Inv cfg none (State.init cfg) := by
  have hw : Waits none ({} : State) := by simp [Waits]
  have hp : Phase ({} : State) := by constructor <;> simp
  have hb : Batch ({} : State) [] := by constructor <;> simp
  unfold State.init
  split
  · rename_i s' w hf
    obtain ⟨a, k, g, n, m, r⟩ := startFirst_some .empty (by simp) hf
    have g := g.mono fun _ => Forks.harmless
    have hp' := hp.grow g k.ready k.reloading k.pending k.before (by simp [k.stopping])
    refine ⟨a.congr rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl, hw.harmless g k.replacing (by simp), ?_⟩
    refine ⟨⟨hp'.1, hp'.2, hp'.3, hp'.4, hp'.5, hp'.6, fun h => (hp'.7 h).congr rfl rfl⟩, ⟨by simp, by simp, by simp, by simp, by simp⟩, cfg.pos,
      by simp, ?_, fun _ => m, fun _ => r⟩
    simp [k.replacing]
  · rename_i s' hf
    obtain ⟨a, k, g⟩ := startFirst_none .empty hf
    have g := g.mono fun _ => Forks.harmless
    exact Inv.startAllFailed a (hw.harmless g k.replacing (by simp)) k.main
      (hp.grow g k.ready k.reloading k.pending k.before (by simp [k.stopping]))
      (hb.grow g (by simp) k.ready k.replacing)

/-! ## The stand-ins leave -/

/-- With more than `workers` processes in service, there is no stand-in. -/
structure Few (cfg : Config) (s : State) : Prop where
  active : ∀ w ∈ s.standIns, w ∈ s.active
  few : s.standIns = [] ∨ s.active.length ≤ cfg.workers

/-- The sets of the processes in service do not change. -/
def Keeps (s s' : State) : Prop := s'.active = s.active ∧ s'.standIns = s.standIns

theorem Keeps.trans {s'' : State} (h : Keeps s s') (h' : Keeps s' s'') : Keeps s s'' :=
  ⟨h'.1.trans h.1, h'.2.trans h.2⟩

theorem Few.keeps (h : Few cfg s) (k : Keeps s s') : Few cfg s' := by
  cases h
  constructor <;> rwa [k.1, k.2]

theorem Few.none (h : s.standIns = []) : Few cfg s := ⟨by simp [h], Or.inl h⟩

theorem terminate_keeps {w : Nat} : Keeps s (s.terminate w) := by
  unfold State.terminate
  split <;> exact ⟨rfl, rfl⟩

theorem leave_keeps {w : Nat} : Keeps s (s.leave w) := by
  unfold State.leave
  split <;> exact ⟨rfl, rfl⟩

theorem retire_keeps {w : Nat} : Keeps s (s.retire w) := by
  unfold State.retire State.leave
  dsimp only
  repeat' split
  all_goals exact ⟨rfl, rfl⟩

theorem foldl_keeps {f : State → Nat → State} (hf : ∀ s w, Keeps s (f s w)) (ws : List Nat) :
    ∀ s, Keeps s (ws.foldl f s) := by
  induction ws with
  | nil => exact fun _ => ⟨rfl, rfl⟩
  | cons w ws ih => exact fun s => (hf s w).trans (ih _)

theorem retireAll_keeps {ws : List Nat} : Keeps s (s.retireAll ws) :=
  foldl_keeps (fun _ _ => retire_keeps) ws s

theorem finishWhenEmpty_keeps : Keeps s s.finishWhenEmpty := by
  unfold State.finishWhenEmpty
  repeat' split
  all_goals exact ⟨rfl, rfl⟩

theorem stopAll_keeps {code : Nat} : Keeps s (s.stopAll code) := by
  unfold State.stopAll
  split
  · exact ⟨rfl, rfl⟩
  · refine Keeps.trans ?_ finishWhenEmpty_keeps
    exact Keeps.trans ⟨rfl, rfl⟩ (foldl_keeps (fun _ _ => terminate_keeps) _ _)

theorem fork_keeps {v : Nat} {o : Origin} : Keeps s (s.fork cfg v o).1 := by
  unfold State.fork
  dsimp only
  repeat' split
  all_goals exact ⟨rfl, rfl⟩

theorem startFirst_keeps : Keeps s (s.startFirst cfg).1 := by
  unfold State.startFirst
  dsimp only
  split
  · refine Keeps.trans ?_ fork_keeps
    exact ⟨rfl, rfl⟩
  · exact ⟨rfl, rfl⟩

theorem startReplacement_keeps : Keeps s (s.startReplacement cfg).1 := by
  unfold State.startReplacement
  dsimp only
  split
  · split
    · refine Keeps.trans ?_ fork_keeps
      exact ⟨rfl, rfl⟩
    · exact ⟨rfl, rfl⟩
  · refine Keeps.trans ?_ fork_keeps
    exact ⟨rfl, rfl⟩

theorem finishReload_keeps {ok replaced : Bool} : Keeps s (s.finishReload ok replaced) := by
  unfold State.finishReload
  dsimp only
  split <;> exact ⟨rfl, rfl⟩

theorem beginRound_keeps : Keeps s (s.beginRound cfg) := by
  have k := startFirst_keeps (cfg := cfg)
    (s := { s with pending := false, reloading := true }.emit .roundStart)
  unfold State.beginRound
  split
  · rename_i heq
    rw [heq] at k
    exact k
  · rename_i heq
    rw [heq] at k
    exact Keeps.trans (s' := State.emit _ _) k finishReload_keeps

theorem beginReload_keeps : Keeps s (s.beginReload cfg) := by
  unfold State.beginReload
  exact Keeps.trans ⟨rfl, rfl⟩ beginRound_keeps

theorem nextRound_keeps {ok replaced : Bool} : Keeps s (s.nextRound cfg ok replaced) := by
  unfold State.nextRound
  split
  · exact beginRound_keeps
  · exact finishReload_keeps

theorem startAllFailed_keeps {batch : List Nat} : Keeps s (s.startAllFailed cfg batch) := by
  unfold State.startAllFailed
  refine Keeps.trans (retireAll_keeps (ws := batch)) ?_
  generalize s.retireAll batch = s
  dsimp only
  repeat' split
  · exact Keeps.trans ⟨rfl, rfl⟩ nextRound_keeps
  · exact ⟨rfl, rfl⟩
  · exact Keeps.trans ⟨rfl, rfl⟩ finishWhenEmpty_keeps

theorem startAllDone_few {batch : List Nat} : Few cfg (s.startAllDone cfg batch) := by
  unfold State.startAllDone
  dsimp only
  split
  · refine Few.keeps (Few.keeps (Few.none ?_) retireAll_keeps)
      (Keeps.trans ⟨rfl, rfl⟩ nextRound_keeps)
    rfl
  · repeat' split
    · exact Few.none rfl
    · exact Few.keeps (Few.none rfl) beginReload_keeps
    · exact Few.none rfl

theorem mainSettled_few {batch : List Nat} {w : Nat} {ok : Bool} (h : Few cfg s) :
    Few cfg (s.mainSettled cfg batch w ok) := by
  have h : Few cfg { s with main := .idle } := h.keeps ⟨rfl, rfl⟩
  unfold State.mainSettled
  dsimp only
  repeat' split
  · rename_i heq
    have k := fork_keeps (cfg := cfg) (v := s.candidate) (o := .round) (s := { s with main := .idle })
    rw [heq] at k
    exact Few.keeps h k
  · rename_i heq
    have k := fork_keeps (cfg := cfg) (v := s.candidate) (o := .round) (s := { s with main := .idle })
    rw [heq] at k
    exact h.keeps (k.trans startAllFailed_keeps)
  · exact startAllDone_few
  · exact h.keeps startAllFailed_keeps
  · exact h.keeps startAllFailed_keeps

theorem replaceFailed_keeps {g : Nat} : Keeps s (s.replaceFailed g) := by
  unfold State.replaceFailed
  dsimp only
  repeat' split
  · exact ⟨rfl, rfl⟩
  · exact Keeps.trans ⟨rfl, rfl⟩ stopAll_keeps
  · exact ⟨rfl, rfl⟩

theorem replaceOne_keeps {g : Nat} : Keeps s (s.replaceOne cfg g) := by
  have k := startReplacement_keeps (cfg := cfg) (s := s)
  unfold State.replaceOne
  repeat' split
  · rename_i heq
    rw [heq] at k
    exact k
  · rename_i heq
    rw [heq] at k
    exact k.trans replaceFailed_keeps
  · exact ⟨rfl, rfl⟩

theorem relieve_few {w : Nat} (h : Few cfg s) : Few cfg ((s.serveOne w).relieve cfg) := by
  obtain ⟨ha, hf⟩ := h
  unfold State.relieve
  split
  · rename_i hst
    exact Few.none hst
  · rename_i v rest hst
    have hst : s.standIns = v :: rest := hst
    have hv : v ∈ s.active := ha v (by simp [hst])
    have hs : (s.serveOne w).active = s.active ++ [w] := rfl
    have ht : (s.serveOne w).standIns = s.standIns := rfl
    split
    · rename_i hle
      exact ⟨fun x hx => by rw [hs]; exact List.mem_append_left _ (ha x hx), Or.inr hle⟩
    · refine Few.keeps ⟨?_, Or.inr ?_⟩ retire_keeps
      · intro x hx
        dsimp only at hx ⊢
        rw [ht] at hx
        rw [hs]
        grind
      · have := hf.resolve_left (by simp [hst])
        have hl : (s.active.filter (· ≠ v)).length < s.active.length :=
          List.length_filter_lt_length_iff_exists.mpr ⟨v, hv, by simp⟩
        have hw := List.length_filter_le (fun x => decide (x ≠ v)) [w]
        dsimp only
        rw [hs, List.filter_append, List.length_append]
        simp only [List.length_singleton] at hw
        omega

theorem replacerSettled_few {w g : Nat} {ok : Bool} (h : Few cfg s) :
    Few cfg (s.replacerSettled cfg w g ok) := by
  have h : Few cfg { s with replacing := s.replacing.filter (·.1 ≠ w) } := h.keeps ⟨rfl, rfl⟩
  unfold State.replacerSettled
  dsimp only
  repeat' split
  · exact relieve_few h
  · rename_i hlt
    refine ⟨?_, Or.inr ?_⟩
    · have := h.active
      simp only [State.serveOne, State.emit] at *
      grind
    · simp only [State.serveOne, State.emit, List.length_append, List.length_singleton] at *
      omega
  · exact h.keeps retire_keeps
  · exact h.keeps replaceFailed_keeps

theorem Few.settle {w : Nat} {ok : Bool} (h : Few cfg s) : Few cfg (s.settle cfg w ok) := by
  unfold State.settle
  repeat' split
  · exact mainSettled_few h
  · exact replacerSettled_few h
  · exact h
  · exact replacerSettled_few h
  · exact h

theorem Few.remove {w : Nat} (h : Few cfg s) : Few cfg (s.remove w) := by
  obtain ⟨ha, hf⟩ := h
  constructor
  · simp only [State.remove]
    grind
  · rcases hf with h | h
    · exact Or.inl (by simp [State.remove, h])
    · exact Or.inr (Nat.le_trans (List.length_filter_le _ _) h)

theorem Few.step {e : Event} (h : Few cfg s) : Few cfg (s.step cfg e) := by
  unfold State.step
  split
  · have h : Few cfg (s.emit (.ev e)) := h.keeps ⟨rfl, rfl⟩
    generalize s.emit (.ev e) = s at *
    cases e with
    | request =>
      simp only [State.handle, State.reload]
      repeat' split
      · exact h
      · exact h.keeps ⟨rfl, rfl⟩
      · exact Few.keeps (h.keeps ⟨rfl, rfl⟩) beginReload_keeps
    | stop => exact h.keeps stopAll_keeps
    | listening w => exact Few.settle (h.keeps ⟨rfl, rfl⟩)
    | exit w early =>
      have h' := (h.remove (w := w)).keeps finishWhenEmpty_keeps
      simp only [State.handle, State.exited]
      split
      · have h' := h'.keeps (s' := State.emit (.crashed w) _) ⟨rfl, rfl⟩
        repeat' split
        · exact h'
        · exact h'.keeps ⟨rfl, rfl⟩
        · exact h'.keeps replaceOne_keeps
      · exact h'.settle
    | spawnError w =>
      exact Few.settle (Few.keeps (h.keeps ⟨rfl, rfl⟩) finishWhenEmpty_keeps)
    | childError w => exact h.keeps ⟨rfl, rfl⟩
    | disconnected w => exact h.keeps ⟨rfl, rfl⟩
    | fire t =>
      simp only [State.handle]
      split
      · rename_i x _
        have h : Few cfg { s with timers := s.timers.filter (·.1 ≠ t) } := h.keeps ⟨rfl, rfl⟩
        obtain ⟨_, p⟩ := x
        cases p with
        | start w => exact Few.settle (h.keeps ⟨rfl, rfl⟩)
        | drain w => exact h.keeps terminate_keeps
        | stop w => exact h.keeps ⟨rfl, rfl⟩
        | channel w => exact h.keeps leave_keeps
        | retry g => exact h.keeps replaceOne_keeps
      · exact h
  · exact h

theorem few_exec (cfg : Config) (events : List Event) : Few cfg (State.exec cfg events) := by
  have hi : Few cfg (State.init cfg) := by
    have k := startFirst_keeps (cfg := cfg) (s := {})
    unfold State.init
    split
    · rename_i heq
      rw [heq] at k
      exact (Few.none rfl).keeps k
    · rename_i heq
      rw [heq] at k
      exact (Few.none rfl).keeps (k.trans startAllFailed_keeps)
  unfold State.exec
  generalize State.init cfg = s at *
  induction events generalizing s with
  | nil => exact hi
  | cons e events ih => exact ih _ hi.step

/-- The invariant holds after every sequence of events. -/
theorem inv_exec (cfg : Config) (events : List Event) : Inv cfg none (State.exec cfg events) := by
  unfold State.exec
  suffices ∀ s, Inv cfg none s → Inv cfg none (events.foldl (State.step cfg) s) from this _ .init
  induction events with
  | nil => exact fun _ h => h
  | cons e events ih => exact fun s h => ih _ h.step

end Handover
