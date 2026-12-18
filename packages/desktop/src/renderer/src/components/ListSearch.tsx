import { SearchIcon } from './icons'
import './list-search.css'

// The search above the Agents page's lists; each page names what it searches.
export function ListSearch({ label, hint, value, onChange }: {
  label: string
  hint: string
  value: string
  onChange(value: string): void
}) {
  return <label className="list-search">
    <SearchIcon />
    <input className="input" type="search" value={value} placeholder={hint} aria-label={label} spellCheck={false} autoComplete="off" onChange={(event) => onChange(event.target.value)} />
  </label>
}
