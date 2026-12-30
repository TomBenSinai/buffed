import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { numberSize } from "./Dial";
import { CloseIcon, MinusIcon, NewIcon } from "./icons";
import { number } from "./training";

/** A panel over the page. Closes with the button, Escape or a tap outside. */
export function Sheet(props: {
  title: string;
  onClose: () => void;
  tall?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    dialog.current?.showModal?.();
    dialog.current?.focus(); // not the close button, which would light up
  }, []);
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      className={props.tall ? "sheet tall" : "sheet"}
      aria-labelledby={title}
      onClose={(e) => e.target === dialog.current && props.onClose()}
      onClick={(e) => e.target === dialog.current && props.onClose()}
    >
      <div className="sheet-body">
        <header>
          <h2 id={title}>{props.title}</h2>
          <button className="bare" onClick={props.onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </header>
        {props.children}
      </div>
    </dialog>
  );
}

const parse = (text: string) => {
  const value = Number(text.replace(",", "."));
  return text.trim() === "" || !Number.isFinite(value) ? null : value;
};

interface StepperProps {
  label: string;
  value: number;
  step: number;
  min?: number;
  max?: number;
  whole?: boolean;
  small?: boolean;
  /** Drawn around the number. */
  ring?: ReactNode;
  /** Show and read the value in another form, such as 1:30. */
  show?: (value: number) => string;
  onChange: (value: number) => void;
}

/** A big number with minus and plus. Tap the number to type it. */
export function Stepper({ min = 0, max = Infinity, ...p }: StepperProps) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = (p.show ?? number)(p.value);
  const change = (value: number) => {
    const rounded = p.whole ? Math.round(value) : Math.round(value * 100) / 100;
    p.onChange(Math.min(max, Math.max(min, rounded)));
  };
  const type = (text: string) => {
    setTyped(text);
    const value = parse(text);
    if (value !== null) change(value);
  };
  return (
    <div
      className={p.ring ? "stepper dial" : p.small ? "stepper small-stepper" : "stepper"}
      role="group"
      aria-label={p.label}
    >
      <button onClick={() => change(p.value - p.step)} aria-label={`Less ${p.label}`}>
        <MinusIcon />
      </button>
      <label style={numberSize(typed ?? shown)}>
        {p.ring}
        {p.show ? (
          <output>{shown}</output>
        ) : (
          <input
            inputMode={p.whole ? "numeric" : "decimal"}
            value={typed ?? shown}
            aria-label={p.label}
            style={{ width: `${Math.max(2, (typed ?? shown).length) + 0.3}ch` }}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => type(e.target.value)}
            onBlur={() => setTyped(null)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        )}
        <span aria-hidden="true">{p.label}</span>
      </label>
      <button onClick={() => change(p.value + p.step)} aria-label={`More ${p.label}`}>
        <NewIcon />
      </button>
    </div>
  );
}

export function Choices<T extends string | number>(props: {
  label: string;
  options: { value: T; name: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div className="choices" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={o.value === props.value}
          onClick={() => props.onChange(o.value)}
        >
          {o.name}
        </button>
      ))}
    </div>
  );
}

/** A button that asks once before it does something you can't easily undo. */
export function ConfirmButton(props: { label: string; confirm: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button className="small danger" onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <div className="row-buttons">
      <button className="small" onClick={() => setAsking(false)}>
        Keep
      </button>
      <button className="small danger" onClick={props.onConfirm}>
        {props.confirm}
      </button>
    </div>
  );
}

/** The time now, updated while something on screen counts. */
export function useNow(every: number | null): number {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (every === null) return;
    const timer = setInterval(() => redraw((n) => n + 1), every);
    return () => clearInterval(timer);
  }, [every]);
  return Date.now(); // not from state, which would be behind when a timer has just started
}
