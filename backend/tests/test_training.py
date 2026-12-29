from datetime import UTC, datetime, timedelta

import pytest

from buffed.training import (
    Bests,
    Session,
    SetResult,
    Weights,
    bests,
    estimate_1rm,
    new_records,
    suggest,
    volume,
)

TODAY = datetime(2026, 6, 15, tzinfo=UTC)
BARBELL = Weights(20, 2.5, None)


def session(days_ago, *sets, target=3, low=8, high=12):
    results = [SetResult(weight_kg=w, reps=r) for w, r in sets]
    return Session(TODAY - timedelta(days=days_ago), results, target, low, high)


def advice(*history, weights=BARBELL):
    result = suggest(list(history), TODAY, weights)
    return (result.reason, result.weight_kg, result.reps)


@pytest.mark.parametrize(
    ("weight", "reps", "expected"),
    [(100, 1, 100), (100, 10, 133.3), (60, 12, 84), (60, 13, None), (None, 5, None), (0, 5, None)],
)
def test_estimated_1rm(weight, reps, expected):
    assert estimate_1rm(weight, reps) == expected


def test_volume_ignores_sets_without_weight():
    assert volume([SetResult(60, 10), SetResult(None, 12), SetResult(62.5, 8)]) == 1100


def test_nothing_to_suggest_without_history():
    assert suggest([], TODAY, BARBELL) is None
    assert suggest([session(7)], TODAY, BARBELL) is None


def test_reps_go_up_before_weight():
    assert advice(session(7, (60, 10), (60, 9), (60, 8))) == ("repeat", 60, 9)


def test_weight_goes_up_when_every_set_reaches_the_top():
    done = session(7, (60, 12), (60, 12), (60, 12))
    assert advice(done) == ("more_weight", 62.5, 8)
    assert advice(done, weights=Weights(5, 5, None)) == ("more_weight", 65, 8)


def test_one_good_set_out_of_three_is_not_enough():
    assert advice(session(7, (60, 12))) == ("repeat", 60, 12)


def test_no_heavier_weight_available_means_more_reps():
    done = session(7, (20, 12), (20, 12), (20, 12))
    assert advice(done, weights=Weights(2, 2, 20)) == ("more_reps", 20, 13)


def test_one_bad_day_does_not_lower_the_weight_but_two_do():
    bad, good = session(7, (60, 6), (60, 5), (60, 5)), session(14, (60, 9), (60, 8), (60, 8))
    assert advice(bad, good) == ("repeat", 60, 8)
    assert advice(bad, session(14, (60, 7), (60, 7), (60, 7))) == ("less_weight", 52.5, 8)
    assert advice(bad, session(14, (57.5, 7), (57.5, 7), (57.5, 7))) == ("repeat", 60, 8)


def test_a_week_or_two_between_sessions_is_normal():
    done = [(60, 12)] * 3
    assert advice(session(14, *done))[0] == "more_weight"
    assert advice(session(21, *done))[0] == "more_weight"
    assert advice(session(22, *done)) == ("after_break", 60, 8)
    assert advice(session(43, *done)) == ("long_break", 52.5, 8)


def test_bodyweight_and_timed_exercises():
    assert advice(session(7, (None, 10), (None, 8))) == ("more_reps", None, 9)
    assert advice(session(50, (None, 10), (None, 10))) == ("long_break", None, 9)
    plank = Session(TODAY - timedelta(days=7), [SetResult(seconds=45)])
    assert suggest([plank], TODAY, BARBELL).seconds == 45


def test_the_main_weight_counts_not_a_single_heavier_set():
    assert advice(session(7, (70, 3), (60, 12), (60, 12), (60, 12))) == ("repeat", 60, 8)


@pytest.mark.parametrize(
    ("weights", "kg", "below", "above"),
    [
        (BARBELL, 61, 60, 62.5),
        (BARBELL, 10, 20, 22.5),
        (Weights(2, 2, 30), 40, 30, None),
        (Weights(), 33, 32.5, 35),
        (Weights(5, 1.25, None), 6.25, 6.25, 7.5),
    ],
)
def test_only_weights_that_exist(weights, kg, below, above):
    assert (weights.at_most(kg), weights.next_above(kg)) == (below, above)


def test_records():
    before = bests([SetResult(60, 10), SetResult(65, 5)], sessions=2)
    assert before == Bests(weight=65, e1rm=80, reps=0, seconds=0, distance=0)
    found = {r.kind: (r.value, r.previous) for r in new_records([SetResult(62.5, 10)], before)}
    assert found == {"e1rm": (83.3, 80)}
    assert new_records([SetResult(60, 10)], before) == []
    assert new_records([SetResult(200, 10)], Bests()) == []  # the first time is no record
