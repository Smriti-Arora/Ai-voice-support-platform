import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { CornerDownLeft, Search } from "lucide-react";

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: PaletteAction[];
  onAsk: (text: string) => void;
}

export function CommandPalette({ open, onClose, actions, onAsk }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const trimmed = query.trim();

  const matches = useMemo(() => {
    const q = trimmed.toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => `${a.group} ${a.label}`.toLowerCase().includes(q));
  }, [actions, trimmed]);

  // Typed text can always be sent to the assistant as a question.
  const items: PaletteAction[] = trimmed
    ? [
        ...matches,
        {
          id: "ask-query",
          group: "Ask assistant",
          label: `Ask: "${trimmed}"`,
          run: () => onAsk(trimmed),
        },
      ]
    : matches;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  if (!open) return null;

  const runAt = (index: number) => {
    const item = items[index];
    if (!item) return;
    onClose();
    item.run();
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runAt(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  let lastGroup = "";

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-search">
          <Search size={16} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a command, or ask a question..."
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[active] ? `pal-${items[active].id}` : undefined}
          />
          <kbd>Esc</kbd>
        </div>

        <div className="palette-list" id="palette-list" role="listbox">
          {matches.length === 0 && !trimmed && (
            <div className="palette-empty">No commands available.</div>
          )}
          {items.map((item, index) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            const isActive = index === active;
            return (
              <div key={item.id}>
                {header && <div className="palette-group">{header}</div>}
                <button
                  id={`pal-${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`palette-item ${isActive ? "active" : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => runAt(index)}
                >
                  <span>{item.label}</span>
                  {isActive && <CornerDownLeft size={13} />}
                </button>
              </div>
            );
          })}
        </div>

        <div className="palette-footer">
          <span>Up / Down to move</span>
          <span>Enter to run</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
