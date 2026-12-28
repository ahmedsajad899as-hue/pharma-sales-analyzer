// بحث «سجل الدخول». اسم محافظة (أو أوله) ⇒ مندوبوها وقادة فرقها فقط: لا مدراء ولا مسوّقين، وهؤلاء يُبحث عنهم بالاسم.
// اسم شركة رئيسية ⇒ مندوبوها وقادة فرقها في بغداد، أو في محافظة تُكتب مع اسمها. غير ذلك ⇒ بحث نصي عادي.
export interface SearchUser {
  name: string; username: string; phone: string | null; role: string; repKind: string | null;
  provinces: string[]; companies: string[]; mainCompany: string | null;
}
export interface ProvinceNames { name: string; aliases: string[] }
export interface SearchResult<T> { users: T[]; scope: string | null }

const FIELD_ROLES = new Set(['scientific_rep', 'commercial_rep', 'team_leader', 'commercial_team_leader']);
const isField = (u: SearchUser) => FIELD_ROLES.has(u.role) && u.repKind !== 'pharmacy';
const HOME = 'بغداد';

const norm = (s: string) => s.toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ـً-ٰٟ]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .split(' ').map(w => w.replace(/^ال(?=..)/, '')).join(' ');

/** أطول عبارة في الكلمات تطابق محافظة («ذي قار»)، وما بقي بعدها */
function takeProvince(words: string[], lookup: Map<string, string>) {
  for (let n = Math.min(3, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const hit = lookup.get(words.slice(i, i + n).join(' '));
      if (hit) return { province: hit, rest: [...words.slice(0, i), ...words.slice(i + n)] };
    }
  }
  return { province: null, rest: words };
}

export function searchUsers<T extends SearchUser>(users: T[], query: string, provinces: ProvinceNames[], roleLabel: (u: T) => string): SearchResult<T> {
  const typed = norm(query).split(' ').filter(Boolean);
  if (!typed.length) return { users, scope: null };
  const has = (hay: string, ws: string[]) => ws.every(w => hay.includes(w));
  const byName = (ws: string[]) => users.some(u => has(norm(`${u.name} ${u.username}`), ws));

  const lookup = new Map(provinces.flatMap(p => [p.name, ...p.aliases].map(a => [norm(a), p.name] as const)));
  const bare = typed.filter(w => w !== 'محافظه' && w !== 'شركه');
  let { province, rest } = takeProvince(bare, lookup);
  // كلمة لم تكتمل («البصر»): أول اسم محافظة واحدة، ما لم تكن اسم شخص
  const start = bare.join(' ');
  if (!province && start.length >= 3 && !byName(bare)) {
    const near = new Set([...lookup].filter(([k]) => k.startsWith(start)).map(([, p]) => p));
    if (near.size === 1) { province = [...near][0]; rest = []; }
  }
  const inProvince = (p: string) => users.filter(u => isField(u) && u.provinces.includes(p));

  if (province && !rest.length) return { users: inProvince(province), scope: `مندوبو وقادة فرق محافظة ${province}` };

  if (rest.length) {
    const text = rest.join(' ');
    const mains = [...new Set(users.map(u => u.mainCompany).filter((c): c is string => !!c))];
    const exact = mains.filter(c => norm(c) === text);
    // جزء من اسم الشركة يكفي، ما لم يكن اسم شخص
    const hits = exact.length ? exact : text.length >= 3 && !byName(rest) ? mains.filter(c => ` ${norm(c)}`.includes(` ${text}`)) : [];
    if (hits.length) {
      const where = province ?? HOME;
      return { users: inProvince(where).filter(u => u.mainCompany && hits.includes(u.mainCompany)), scope: `مندوبو وقادة فرق ${hits.join('، ')} في ${where}` };
    }
  }

  // المحافظة تُطابَق للمندوبين وقادة الفرق فقط، والشركة لغير المسوّقين
  const plain = (list: T[], ws: string[]) => list.filter(u => has(norm([u.name, u.username, u.phone, roleLabel(u), ...(isField(u) ? u.provinces : []), ...(u.repKind === 'pharmacy' ? [] : u.companies)].join(' ')), ws));
  // «حيدر بابل»: الاسم داخل المحافظة، ما لم تكن الكلمتان اسم شخص
  if (province && !byName(typed)) return { users: plain(inProvince(province), rest), scope: `مندوبو وقادة فرق محافظة ${province}` };
  return { users: plain(users, typed), scope: null };
}
