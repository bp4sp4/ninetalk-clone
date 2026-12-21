"use client";

const SHOWN = 40;

/**
 * People who are ticked but not in the list shown now (another search, filter or group). Ticks stay when the list
 * changes, so they are named here: nobody gets a message because of a tick that is out of sight.
 */
export function PickedOutside({ people, onRemove }: { people: { id: number; name: string }[]; onRemove: (ids: number[]) => void }) {
  if (people.length === 0) return null;
  return (
    <div className="my-2 rounded-2xl bg-accent-soft px-4 py-3" role="group" aria-label="이 목록에 안 보이는 고른 사람">
      <div className="flex items-center gap-2">
        <p className="mr-auto text-sm font-medium">지금 목록에 안 보이지만 골라 둔 사람 {people.length}명</p>
        <button type="button" className="shrink-0 text-sm text-muted underline-offset-2 hover:underline" onClick={() => onRemove(people.map(({ id }) => id))}>
          모두 빼기
        </button>
      </div>
      <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
        {people.slice(0, SHOWN).map(({ id, name }) => (
          <button key={id} type="button" className="chip min-h-8 bg-surface px-3" aria-label={`${name} 빼기`} onClick={() => onRemove([id])}>
            {name} <span className="ml-1.5 text-muted">×</span>
          </button>
        ))}
        {people.length > SHOWN && <span className="self-center text-sm text-muted">외 {people.length - SHOWN}명</span>}
      </div>
    </div>
  );
}
