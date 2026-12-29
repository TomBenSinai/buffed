# Where the trainer's rules come from

The trainer gets [training_rules.md](../backend/buffed/trainer/training_rules.md) with every chat. The
maths (records, estimated 1RM, next weight) isn't left to the AI: it is code in
[training.py](../backend/buffed/training.py).

| Rule | Source |
|---|---|
| Strength: about 80% of 1RM or more, 2-3 sets, early in the session, full range of motion | ACSM 2026 |
| Muscle growth: more weekly sets help, with 10 or more per muscle as a target | ACSM 2026 |
| Failure, equipment type and complicated periodization don't reliably matter | ACSM 2026 |
| At least 4 weekly sets per muscle still works when time is short | Iversen 2021 |
| Cover one leg, one pull and one push exercise; prefer multi-joint exercises | Iversen 2021 |
| 6-15 reps, or 15-40 taken to failure | Iversen 2021 |
| Rest 1-2 minutes for beginners, 2 minutes or more for trained people | Iversen 2021 |
| Rest over 60 seconds has a small benefit for growth, with no clear gain above 90 | Singer 2024 |
| Supersets of opposite muscles take about half the time | Iversen 2021 |
| Specific warm-up sets; stretching only for mobility | Iversen 2021 |
| AI plans often lack load and effort, and are too careful | Havers 2025 (two studies) |
| More detail about the person gives better AI plans | Havers 2025 |

ACSM also found that strength improves more with two or more sessions a week. The app plans for once
a week because it follows the person's schedule.

Our own judgement, not from a study: 1-3 reps left as the default effort, the time estimates, adding
the smallest weight step, and lowering the weight by 10% after two sessions below the range or six
weeks away.

Sources:

- [ACSM Position Stand 2026](https://doi.org/10.1249/mss.0000000000003897), an overview of 137 reviews
- [Iversen et al. 2021, No Time to Lift?](https://pmc.ncbi.nlm.nih.gov/articles/PMC8449772/)
- [Singer et al. 2024, rest between sets](https://doi.org/10.3389/fspor.2024.1429789)
- AI-made plans rated by coaches: [study 1](https://pmc.ncbi.nlm.nih.gov/articles/PMC11963122/) and
  [study 2](https://pmc.ncbi.nlm.nih.gov/articles/PMC12492345/)

This is general training information for healthy adults, not medical advice.
