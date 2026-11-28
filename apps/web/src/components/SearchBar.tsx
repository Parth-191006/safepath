import { useEffect, useId, useRef, useState } from 'react';
import { searchPlaces } from '../api';
import type { GeocodeResult, Place } from '../types';

interface PlaceInputProps {
  label: string;
  placeholder: string;
  value: Place | null;
  onSelect: (place: Place) => void;
  onClear: () => void;
}

/** Type-ahead place search. Debounced, cancellable, and keyboard reachable. */
export function PlaceInput({ label, placeholder, value, onSelect, onClear }: PlaceInputProps) {
  const inputId = useId();
  const listId = `${inputId}-list`;
  const [text, setText] = useState(value?.label ?? '');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [dropUp, setDropUp] = useState(false);
  const blurTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setText(value?.label ?? '');
  }, [value?.label]);

  useEffect(() => {
    const query = text.trim();
    if (query.length < 2 || query === value?.label) {
      setResults([]);
      setNotice(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchPlaces(query, controller.signal)
        .then((places) => {
          if (controller.signal.aborted) return;
          setResults(places);
          // Silence is the worst answer here: say the search found nothing.
          setNotice(places.length === 0 ? `No places found for “${query}”. Try a landmark or street name.` : null);
          setOpen(true);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setResults([]);
          setNotice('Address search is unavailable right now.');
          setOpen(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, value?.label]);

  const hasPanel = open && (results.length > 0 || notice !== null);

  return (
    <div className="place-input">
      <label htmlFor={inputId}>{label}</label>
      <div className="input-row">
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={hasPanel}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          value={text}
          placeholder={placeholder}
          onChange={(event) => {
            setText(event.target.value);
            setNotice(null);
            if (value) onClear();
          }}
          onFocus={() => {
            // On a phone the sheet sits over the map: keep the field in view and
            // open the list upwards when there is no room below it.
            const rect = inputRef.current?.getBoundingClientRect();
            if (rect) setDropUp(window.innerHeight - rect.bottom < 300);
            inputRef.current?.scrollIntoView({ block: 'nearest' });
            setOpen(results.length > 0 || notice !== null);
          }}
          onBlur={() => {
            blurTimer.current = window.setTimeout(() => setOpen(false), 150);
          }}
        />
        {searching && (
          <span className="input-status" aria-hidden="true">
            …
          </span>
        )}
      </div>

      {hasPanel && (
        <ul
          id={listId}
          className={`suggestions${dropUp ? ' drop-up' : ''}`}
          role="listbox"
          onMouseDown={() => {
            if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
          }}
        >
          {results.map((result) => (
            <li key={`${result.lat},${result.lon},${result.label}`} role="option" aria-selected={false}>
              <button
                type="button"
                onClick={() => {
                  onSelect({ lat: result.lat, lon: result.lon, label: result.label });
                  setText(result.label);
                  setNotice(null);
                  setOpen(false);
                }}
              >
                {result.label}
              </button>
            </li>
          ))}
          {notice !== null && (
            <li role="presentation" className="no-results">
              {notice}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
