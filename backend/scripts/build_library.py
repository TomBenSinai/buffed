"""Builds buffed/data/exercises.json from free-exercise-db.

    python scripts/build_library.py path/to/free-exercise-db/dist/exercises.json

Only the text is used: that is public domain (Unlicense). The project's photos
are not covered by the same promise, so they are left out.
"""

import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).parent.parent / "buffed" / "data" / "exercises.json"

# Shown first in the exercise picker. Every name must exist in the source.
COMMON = """
Barbell Bench Press - Medium Grip; Barbell Incline Bench Press - Medium Grip; Barbell Squat
Front Squat (Clean Grip); Barbell Deadlift; Romanian Deadlift; Sumo Deadlift; Barbell Hip Thrust
Bent Over Barbell Row; Standing Military Press; Barbell Curl; Barbell Lunge; Trap Bar Deadlift
Close-Grip Barbell Bench Press; Dumbbell Bench Press; Incline Dumbbell Press; Dumbbell Flyes
Dumbbell Shoulder Press; Arnold Dumbbell Press; Side Lateral Raise; One-Arm Dumbbell Row
Bent Over Two-Dumbbell Row; Dumbbell Bicep Curl; Hammer Curls; Incline Dumbbell Curl
Dumbbell Lunges; Dumbbell Step Ups; Split Squat with Dumbbells; Stiff-Legged Dumbbell Deadlift
Dumbbell Shrug; Reverse Flyes; Goblet Squat; One-Arm Kettlebell Swings
Two-Arm Kettlebell Row; Wide-Grip Lat Pulldown; Close-Grip Front Lat Pulldown; Seated Cable Rows
Face Pull; Triceps Pushdown; Triceps Pushdown - Rope Attachment; Straight-Arm Pulldown
Cable Crunch; Flat Bench Cable Flyes; Standing Biceps Cable Curl; Pallof Press; Leg Press
Leg Extensions; Lying Leg Curls; Seated Leg Curl; Seated Calf Raise; Standing Calf Raises
Hack Squat; Leverage Chest Press; Machine Bench Press; Machine Shoulder (Military) Press
Butterfly; Reverse Machine Flyes; Smith Machine Squat; Smith Machine Bench Press; Pullups
Chin-Up; Pushups; Incline Push-Up; Dips - Chest Version; Dips - Triceps Version; Bench Dips
Inverted Row; Bodyweight Squat; Bodyweight Walking Lunge; Single Leg Glute Bridge; Crunches
Reverse Crunch; Plank; Side Bridge; Burpees; Jumping Jacks; Rope Jumping; Running, Treadmill
Running, Outdoor; Rowing, Stationary; Bicycling, Stationary; Elliptical Trainer; Stairmaster
"""

# Counted in seconds, not in distance.
TIMED_CARDIO = {
    "Burpees", "Butt Kicks", "High Knees", "Jumping Jacks", "Rope Jumping", "Shadow Boxing",
    "Aqua Jogging", "Stairmaster", "Step Mill",
}  # fmt: skip
TIMED = re.compile(r"walk$|carry|conan|battling|crucifix|plate pinch|plank|wall sit", re.I)

# Gear listed as "other" that still means bodyweight.
BODYWEIGHT = re.compile(
    r"pull-?up|chin|dips?\b|muscle up|inverted row|mid row|ab roller|hyperextension|parallel bar"
    r"|suspended|rope climb|calf raises|push-?up|platform|otis|london|box squat|push-off",
    re.I,
)


def log_type(e: dict) -> str:
    name, equipment, category = e["name"], e["equipment"], e["category"]
    if category == "cardio":
        return "time" if name in TIMED_CARDIO else "distance"
    if category == "stretching" or e["force"] == "static" or TIMED.search(name):
        if not re.search(r"walking lunge", name, re.I):
            return "time"
    if category == "plyometrics" or equipment in ("body only", "bands", "exercise ball"):
        return "reps"
    if equipment in ("other", None) and BODYWEIGHT.search(name):
        return "reps"
    return "weight_reps"


def main() -> None:
    source = json.loads(Path(sys.argv[1]).read_text())
    common = [n.strip() for n in COMMON.replace("\n", ";").split(";") if n.strip()]
    missing = set(common) - {e["name"] for e in source}
    if missing:
        sys.exit(f"Not in the source: {sorted(missing)}")
    rows = [
        {
            "id": e["id"],
            "name": e["name"],
            "log_type": log_type(e),
            "category": e["category"],
            "equipment": e["equipment"] or "other",
            "level": e["level"],
            "compound": e["mechanic"] == "compound",
            "primary_muscles": e["primaryMuscles"],
            "secondary_muscles": e["secondaryMuscles"],
            "instructions": [" ".join(i.split()) for i in e["instructions"] if i.strip()],
            "common": e["name"] in common,
        }
        for e in source
    ]
    rows.sort(key=lambda r: r["id"])
    lines = ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows)
    OUT.write_text(f"[\n{lines}\n]\n")
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["log_type"]] = counts.get(r["log_type"], 0) + 1
    print(f"{len(rows)} exercises, {len(common)} common, {counts}")


if __name__ == "__main__":
    main()
