export function SavedSearches({ searches, query, onPick, onChange }: {
  searches: string[]
  query: string
  onPick: (query: string) => void
  onChange: (searches: string[]) => void
}) {
  const current = query.trim().slice(0, 300)
  if (!searches.length && !current) return null
  return (
    <div className="saved-searches" aria-label="Сохранённые поиски">
      {searches.map(item => (
        <span key={item}>
          <button type="button" onClick={() => onPick(item)}>{item}</button>
          <button type="button" aria-label={"Удалить поиск " + item}
            onClick={() => onChange(searches.filter(s => s !== item))}>×</button>
        </span>
      ))}
      {current && !searches.includes(current) && searches.length < 30 && (
        <button type="button" onClick={() => onChange([...searches, current])}>
          Сохранить поиск
        </button>
      )}
    </div>
  )
}
