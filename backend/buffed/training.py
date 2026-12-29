"""Training maths: estimated 1RM, records, volume and the next weight to use.

Plain functions without a database, so every rule is easy to read and test.
Weights are in kilograms.
"""

from dataclasses import dataclass, field
from datetime import datetime
from math import floor

E1RM_MAX_REPS = 12
"""Above this, a one-rep-max estimate says little."""
STALE_DAYS = 21
DETRAINED_DAYS = 42
BACK_OFF = 0.9
DEFAULT_REPS = (8, 12)


@dataclass(frozen=True)
class SetResult:
    weight_kg: float | None = None
    reps: int | None = None
    seconds: int | None = None
    distance_m: int | None = None


@dataclass(frozen=True)
class Session:
    """The working sets of one exercise in one finished workout."""

    date: datetime
    sets: list[SetResult]
    target_sets: int = 1
    rep_min: int | None = None
    rep_max: int | None = None

    @property
    def rep_range(self) -> tuple[int, int]:
        low = self.rep_min or self.rep_max or DEFAULT_REPS[0]
        return low, max(self.rep_max or self.rep_min or DEFAULT_REPS[1], low)


@dataclass(frozen=True)
class Weights:
    """What can be loaded at a place."""

    min_kg: float | None = None
    step_kg: float | None = None
    max_kg: float | None = None

    @property
    def step(self) -> float:
        return self.step_kg or 2.5

    @property
    def lightest(self) -> float:
        return self.min_kg or 0

    def at_most(self, kg: float) -> float:
        """The heaviest available weight that isn't above `kg`."""
        if self.max_kg is not None:
            kg = min(kg, self.max_kg)
        steps = floor((kg - self.lightest) / self.step + 1e-6)
        return round(self.lightest + max(steps, 0) * self.step, 2)

    def next_above(self, kg: float) -> float | None:
        heavier = round(self.at_most(kg) + self.step, 2)
        if heavier <= kg:  # `kg` is above the heaviest available weight
            return None
        return heavier if self.max_kg is None or heavier <= self.max_kg else None


@dataclass(frozen=True)
class Suggestion:
    reason: str
    """repeat | more_weight | more_reps | less_weight | after_break | long_break"""
    weight_kg: float | None = None
    reps: int | None = None
    seconds: int | None = None
    distance_m: int | None = None


def estimate_1rm(weight_kg: float | None, reps: int | None) -> float | None:
    """Epley's formula."""
    if not weight_kg or not reps or reps > E1RM_MAX_REPS:
        return None
    return weight_kg if reps == 1 else round(weight_kg * (1 + reps / 30), 1)


def volume(sets: list[SetResult]) -> float:
    """Weight times reps. Dumbbells count as logged: the weight in one hand."""
    return round(sum((s.weight_kg or 0) * (s.reps or 0) for s in sets), 1)


def suggest(history: list[Session], today: datetime, weights: Weights) -> Suggestion | None:
    """What to do next time. `history` is newest first.

    Double progression: first add reps until every set reaches the top of the
    range, then add the smallest available weight and start again.
    """
    history = [s for s in history if s.sets]
    if not history:
        return None
    last = history[0]
    days = (today - last.date).days
    low, high = last.rep_range

    if not any(s.reps for s in last.sets):  # planks, runs
        return Suggestion(
            reason="repeat",
            weight_kg=last.sets[0].weight_kg,
            seconds=last.sets[0].seconds,
            distance_m=last.sets[0].distance_m,
        )

    weight = working_weight(last)
    reps = [s.reps or 0 for s in last.sets if (s.weight_kg or 0) >= (weight or 0)]
    if weight is None:  # bodyweight
        if days > DETRAINED_DAYS:
            return Suggestion(reason="long_break", reps=max(1, floor(min(reps) * BACK_OFF)))
        if days > STALE_DAYS:
            return Suggestion(reason="after_break", reps=min(reps))
        return Suggestion(reason="more_reps", reps=min(reps) + 1)

    if days > DETRAINED_DAYS:
        return Suggestion("long_break", weights.at_most(weight * BACK_OFF), low)
    if days > STALE_DAYS:
        return Suggestion("after_break", weight, low)

    if len(reps) >= last.target_sets and min(reps) >= high:
        heavier = weights.next_above(weight)
        if heavier:
            return Suggestion("more_weight", heavier, low)
        return Suggestion("more_reps", weight, min(reps) + 1)

    if min(reps) < low and len(history) > 1 and _missed(history[1], weight):
        return Suggestion("less_weight", weights.at_most(weight * BACK_OFF), low)
    return Suggestion("repeat", weight, min(max(min(reps) + 1, low), high))


def working_weight(session: Session) -> float | None:
    """The weight most sets were done with; the heavier one if it's a tie."""
    used = [s.weight_kg for s in session.sets if s.weight_kg]
    return max(used, key=lambda w: (used.count(w), w)) if used else None


def _missed(session: Session, weight: float) -> bool:
    return working_weight(session) == weight and any(
        (s.reps or 0) < session.rep_range[0] for s in session.sets if s.weight_kg == weight
    )


@dataclass(frozen=True)
class Record:
    kind: str
    """weight | e1rm | reps | seconds | distance"""
    value: float
    previous: float


@dataclass
class Bests:
    weight: float = 0
    e1rm: float = 0
    reps: int = 0
    seconds: int = 0
    distance: int = 0
    sessions: int = field(default=0, compare=False)


def bests(sets: list[SetResult], sessions: int = 0) -> Bests:
    def top(values):
        return max((v for v in values if v), default=0)

    return Bests(
        weight=top(s.weight_kg for s in sets if s.reps or s.seconds),
        e1rm=top(estimate_1rm(s.weight_kg, s.reps) for s in sets),
        reps=top(s.reps for s in sets if not s.weight_kg),
        seconds=top(s.seconds for s in sets),
        distance=top(s.distance_m for s in sets),
        sessions=sessions,
    )


def new_records(sets: list[SetResult], before: Bests) -> list[Record]:
    """Records in these sets. The first session ever sets the baseline, not records."""
    if not before.sessions:
        return []
    after = bests(sets)
    return [
        Record(kind, getattr(after, kind), getattr(before, kind))
        for kind in ("weight", "e1rm", "reps", "seconds", "distance")
        if getattr(after, kind) > getattr(before, kind) > 0
    ]


@dataclass(frozen=True)
class Planned:
    """One exercise of a plan, as far as time is concerned."""

    sets: int
    rest_seconds: int
    rep_min: int | None = None
    rep_max: int | None = None
    seconds: int | None = None
    block: int | None = None


SECONDS_PER_REP = 4
SETUP_SECONDS = 60
SETUP_IN_TURN_SECONDS = 15
"""For each further exercise of a superset or circuit: they are set up together."""


def plan_seconds(plan: list[Planned]) -> int:
    """How long a plan takes: work, rest and setup. The app's `secondsLeft` does the same."""
    total = 0.0
    blocks = set()
    for p in plan:
        low = p.rep_min or 10
        reps = (low + (p.rep_max or low)) / 2
        total += p.sets * ((p.seconds or reps * SECONDS_PER_REP) + p.rest_seconds)
        total += SETUP_IN_TURN_SECONDS if p.block in blocks else SETUP_SECONDS
        if p.block is not None:
            blocks.add(p.block)
    return round(total)
