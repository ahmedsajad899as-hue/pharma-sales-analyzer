/** قائمة منسدلة باختيار واحد تُكتب فيها للبحث. تفتح على كل الخيارات، وتتصفّى مع الكتابة. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';
import { areaKey } from '../lib/areaTree';

/** hint: سطر ثانوي يُبحث فيه أيضاً (محافظة المنطقة). group: عنوان يسبق أول خيار منه */
export interface PickOption { value: string; label: string; hint?: string; group?: string; count?: number;
  /** sub: فرعي تحت الخيار السابق (أصغر ومزاح). heading: عنوان ظاهر لا يُختار */
  sub?: boolean; heading?: boolean; main?: boolean }

const MAX = 400;
/** الاسم الذي يبدأ بالمكتوب أولاً، ثم ما يحتويه، ثم ما يطابقه سطره الثانوي */
export function searchOptions(options: PickOption[], query: string): PickOption[] {
  const q = areaKey(query);
  if (!q) return options;
  const rank = (o: PickOption) => {
    const l = areaKey(o.label);
    return l.startsWith(q) ? 0 : l.includes(q) ? 1 : o.hint && areaKey(o.hint).includes(q) ? 2 : 3;
  };
  return options.filter(o => !o.heading).map(o => ({ o, r: rank(o) })).filter(x => x.r < 3).sort((a, b) => a.r - b.r).map(x => x.o);
}

export default function SearchPicker({ label, options, value, valueLabel, allLabel, placeholder, onChange, className, disabled, blank }: {
  label: string; options: PickOption[]; value: string; valueLabel: string; allLabel: string; placeholder: string; onChange: (value: string) => void;
  className?: string; disabled?: boolean;
  /** حقل نموذج له عنوان فوقه: يبقى فارغاً حتى يُختار، بلا «اختر…» داخله ولا في القائمة */
  blank?: boolean;
}) {
  const [query, setQuery] = useState<string | null>(null); // null = مغلقة
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const id = useId();
  const open = query !== null;
  const typed = !!query?.trim();
  const found = open ? searchOptions(options, query) : [];
  // «الكل» أول خيار ما لم يكتب
  const rows: PickOption[] = open ? [...(typed || blank ? [] : [{ value: '', label: allLabel }]), ...found.slice(0, MAX)] : [];

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setQuery(null); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  usePopupBack(open, () => { setQuery(null); input.current?.blur(); }, box);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [at, query]);

  const show = () => {
    if (open) return;
    setQuery(''); setAt(0);
    // الهاتف: الحقل لأعلى الشاشة كي تبقى القائمة ظاهرة فوق لوحة المفاتيح
    if (window.innerWidth <= 640) requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const pick = (v: string) => { onChange(v); setQuery(null); input.current?.blur(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) show(); else setAt(i => Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open) { e.preventDefault(); if (rows[at] && !rows[at].heading) pick(rows[at].value); }
    else if (e.key === 'Escape' && open) { e.stopPropagation(); setQuery(null); }
    else if (e.key === 'Tab') setQuery(null);
  };

  return (
    <div ref={box} className={`spick${className ? ` ${className}` : ''}`}>
      <input ref={input} className="form-input" disabled={disabled} role="combobox" aria-label={label} aria-expanded={open} aria-controls={id} aria-autocomplete="list" autoComplete="off"
        aria-activedescendant={open && rows[at] ? `${id}-${at}` : undefined}
        value={open ? query : value ? valueLabel : blank ? '' : allLabel} placeholder={value ? valueLabel : blank && !open ? '' : placeholder}
        onFocus={show} onClick={show} onKeyDown={onKey} onChange={e => { setQuery(e.target.value); setAt(0); }} />
      {value && !open && !disabled ? <button type="button" className="spick-x" aria-label={`إلغاء ${valueLabel}`} onClick={() => pick('')}>✕</button> : <span className="spick-arrow" aria-hidden="true">▾</span>}
      {open && (
        <div ref={list} id={id} className="spick-list" role="listbox" aria-label={label} onMouseDown={e => e.preventDefault()}>
          {rows.map((o, i) => (
            <div key={o.value} role="presentation">
              {o.group && !typed && o.group !== rows[i - 1]?.group && <div className="spick-group" role="presentation">{o.group}</div>}
              <div id={`${id}-${i}`} role="option" aria-selected={i === at} aria-disabled={o.heading || undefined} className={`spick-row${o.value === value ? ' is-on' : ''}${o.sub && !typed ? ' is-sub' : ''}${o.heading ? ' is-heading' : ''}${o.main ? ' is-main' : ''}`} onClick={() => { if (!o.heading) pick(o.value); }} onMouseMove={() => { if (i !== at) setAt(i); }}>
                <span>{o.label}{((o.hint && (typed || !o.sub)) || (typed && o.group)) && <small> {o.hint || o.group}</small>}</span>
                {o.count != null && <small>{o.count}</small>}
              </div>
            </div>
          ))}
          {typed && !found.length && <div className="spick-none">لا توجد نتيجة لـ«{query.trim()}»</div>}
          {found.length > MAX && <div className="spick-none">يُعرض {MAX} من {found.length}، اكتب لتضييق البحث</div>}
        </div>
      )}
    </div>
  );
}
