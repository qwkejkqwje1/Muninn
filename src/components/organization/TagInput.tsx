import {
  useMemo,
  useState,
} from "react";

import {
  isValidTag,
  normalizeTag,
} from "../../core/organization/tags";

interface TagInputProps {
  value: string[];

  suggestions: string[];

  onChange: (
    tags: string[],
  ) => void;

  colors?: Record<string, string>;
}

export function TagInput({
  value,
  suggestions,
  onChange,
  colors = {},
}: TagInputProps) {
  const [query, setQuery] =
    useState("");

  const [error, setError] =
    useState("");

  const normalized = normalizeTag(query);

  const matches = useMemo(() => {
    const existing = new Set(
      value.map(normalizeTag),
    );

    return suggestions
      .filter(tag =>
        normalizeTag(tag)
          .includes(normalized),
      )
      .filter(tag =>
        !existing.has(normalizeTag(tag)),
      )
      .slice(0, 8);
  }, [
    suggestions,
    value,
    normalized,
  ]);

  function add(source: string) {
    const tag = normalizeTag(source);

    if (!isValidTag(tag)) {
      setError("Некорректный тег.");
      return;
    }

    const unique = new Set(
      value.map(normalizeTag),
    );

    unique.add(tag);

    onChange([...unique]);

    setQuery("");
    setError("");
  }

  function remove(tag: string) {
    onChange(
      value.filter(
        item =>
          normalizeTag(item) !==
          normalizeTag(tag),
      ),
    );
  }

  return (
    <div className="tag-input">
      <div className="tag-input__chips">
        {value.map(tag => (
          <button
            key={tag}
            type="button"
            className="tag-chip"
            onClick={() => remove(tag)}
            style={{
              borderColor:
                colors[normalizeTag(tag)] ??
                "#64748b",
            }}
          >
            #{tag} ×
          </button>
        ))}

        <input
          type="text"
          value={query}

          placeholder="Добавить тег…"

          data-disable-image-paste

          onChange={event =>
            setQuery(event.target.value)
          }

          onKeyDown={event => {
            if (
              event.key === "Enter" ||
              event.key === ","
            ) {
              event.preventDefault();

              if (query.trim()) {
                add(query);
              }
            }

            if (
              event.key === "Backspace" &&
              !query &&
              value.length
            ) {
              remove(value[value.length - 1]);
            }
          }}
        />
      </div>

      {query && (
        <div className="tag-input__suggestions">
          {matches.map(tag => (
            <button
              key={tag}
              type="button"
              onClick={() => add(tag)}
            >
              #{tag}
            </button>
          ))}

          {isValidTag(normalized) &&
            !suggestions
              .map(normalizeTag)
              .includes(normalized) && (
              <button
                type="button"
                onClick={() => add(query)}
              >
                + Создать #{normalized}
              </button>
            )}
        </div>
      )}

      {error && (
        <small role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
