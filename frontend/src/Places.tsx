import { useState } from "react";
import { api, type ApiError } from "./api";
import { placesChanged, useStore } from "./store";
import { EQUIPMENT_NAMES, type Gear, type Place } from "./training";
import { ConfirmButton, Sheet } from "./ui";

const GEAR = Object.entries(EQUIPMENT_NAMES).filter(([id]) => id !== "body only");
const NO_WEIGHTS = new Set(["bands", "exercise ball", "foam roll"]);

/** Used when you add equipment; the same starting points as the server's Gym. */
const START: Record<string, [number, number, number | null]> = {
  barbell: [20, 2.5, null],
  dumbbell: [2, 2, 50],
  cable: [2.5, 2.5, null],
  machine: [5, 5, null],
  kettlebells: [4, 4, 32],
  "e-z curl bar": [10, 2.5, null],
  "medicine ball": [1, 1, 10],
};

export function PlacesSection() {
  const { places } = useStore();
  const [open, setOpen] = useState<Place | "new" | null>(null);
  return (
    <section>
      <h2>Places</h2>
      <p className="aside">What each place has, so you only see exercises you can do there.</p>
      <ul className="list">
        {places.map((p) => (
          <li key={p.id}>
            <button className="item" onClick={() => setOpen(p)}>
              <strong>{p.name}</strong>
              <span>
                {p.equipment.map((g) => EQUIPMENT_NAMES[g.name]).join(", ") || "Bodyweight only"}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button className="small" onClick={() => setOpen("new")}>
        Add place
      </button>
      {open && (
        <PlaceSheet
          place={open === "new" ? null : open}
          canDelete={places.length > 1}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  );
}

type Field = "min_kg" | "step_kg" | "max_kg";
const FIELDS: [Field, string][] = [
  ["min_kg", "Lightest"],
  ["step_kg", "Step"],
  ["max_kg", "Heaviest"],
];

function PlaceSheet(props: { place: Place | null; canDelete: boolean; onClose: () => void }) {
  const { place, onClose } = props;
  const [name, setName] = useState(place?.name ?? "");
  const [gear, setGear] = useState<Record<string, Gear>>(() =>
    Object.fromEntries((place?.equipment ?? []).map((g) => [g.name, g])),
  );
  const [problem, setProblem] = useState<string | null>(null);

  const toggle = (id: string, on: boolean) =>
    setGear(({ [id]: _, ...others }) => {
      if (!on) return others;
      const [min_kg, step_kg, max_kg] = START[id] ?? [null, null, null];
      return { ...others, [id]: { name: id, min_kg, step_kg, max_kg } };
    });

  const run = async (request: () => Promise<unknown>) => {
    try {
      await request();
      await placesChanged();
      onClose();
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };

  const save = () =>
    run(() =>
      api(place ? "PUT" : "POST", place ? `/locations/${place.id}` : "/locations", {
        name,
        equipment: Object.values(gear),
      }),
    );

  return (
    <Sheet title={place ? place.name : "New place"} onClose={onClose} tall>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          Name
          <input
            className="field"
            value={name}
            maxLength={40}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <ul className="list gear">
          {GEAR.map(([id, label]) => (
            <li key={id}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={id in gear}
                  onChange={(e) => toggle(id, e.target.checked)}
                />
                {label}
              </label>
              {gear[id] && !NO_WEIGHTS.has(id) && (
                <div className="weights">
                  {FIELDS.map(([field, text]) => (
                    <label key={field}>
                      {text}
                      <input
                        className="field"
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min={field === "step_kg" ? 0.25 : 0}
                        max={field === "step_kg" ? 100 : 1000}
                        placeholder={field === "max_kg" ? "No limit" : "kg"}
                        value={gear[id]![field] ?? ""}
                        onChange={(e) => {
                          const value = e.target.value === "" ? null : Number(e.target.value);
                          setGear((all) => ({ ...all, [id]: { ...all[id]!, [field]: value } }));
                        }}
                      />
                    </label>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <button className="primary" disabled={!name.trim()}>
          Save place
        </button>
      </form>
      {place && props.canDelete && (
        <ConfirmButton
          label="Delete place"
          confirm="Delete"
          onConfirm={() => void run(() => api("DELETE", `/locations/${place.id}`))}
        />
      )}
    </Sheet>
  );
}
