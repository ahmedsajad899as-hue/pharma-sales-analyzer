/**
 * صف واحد من «سيرفي المندوب» (جدول على الحاسوب، بطاقة على الهاتف) مع تعديل الاسم من مكانه.
 * memo: القائمة آلاف السجلات، والتحديد أو الكتابة في اسم يجب ألا يعيد رسم غيره.
 */
import { memo, useState, type MutableRefObject } from 'react';
import type { Entry } from '../pages/RepFieldSurveyPage';
import { fmtShortDate, fmtShortTime, mapsUrl } from '../lib/surveyFormat';

export interface RowFlags { canMerge: boolean; canDelete: boolean; isRep: boolean; isMarketer: boolean; phone: boolean; userId?: number }
export interface RowActions {
  view: (e: Entry) => void; edit: (e: Entry) => void; remove: (e: Entry) => void; pick: (e: Entry) => void; rename: (e: Entry, name: string) => void;
}

/** الاختصاص / الكلاس / الصيدلية — فاصلة «/» حمراء بين الأجزاء */
export function SurveyDetail({ e }: { e: Entry }) {
  const parts = [e.specialty, e.className, e.nearPharmacies.length ? `ص: ${e.nearPharmacies.join('، ')}` : ''].filter(Boolean);
  return <>{parts.length ? parts.map((p, i) => <span key={i}>{i > 0 && <span className="rfs-sep"> / </span>}{p}</span>) : '—'}</>;
}

export function SurveyName({ e, onSave }: { e: Entry; onSave: (name: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  if (value === null) return <button type="button" className="rfs-name-edit" title="اضغط لتعديل الاسم" onClick={() => setValue(e.name)}>{e.name}</button>;
  const save = () => {
    const name = value.trim();
    setValue(null);
    if (name && name !== e.name) onSave(name);
  };
  return (
    <span className="rfs-name-form">
      <input className="form-input" autoFocus aria-label="الاسم الجديد" value={value} maxLength={200} onChange={x => setValue(x.target.value)}
        onKeyDown={x => { if (x.key === 'Enter') save(); if (x.key === 'Escape') setValue(null); }} />
      <button type="button" className="btn btn--primary btn--sm" onClick={save}>حفظ</button>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => setValue(null)}>إلغاء</button>
    </span>
  );
}

function SurveyListRow({ e, near, flags, actions, picked, pickOff, deleting, head, headCount }: {
  e: Entry; near: number; flags: RowFlags; actions: MutableRefObject<RowActions>;
  picked: boolean; pickOff: boolean; deleting: boolean; head: string | null; headCount?: number;
}) {
  const { canMerge, canDelete, isRep, isMarketer, phone, userId } = flags;
  const name = canMerge && e.canEdit ? <SurveyName e={e} onSave={n => actions.current.rename(e, n)} /> : e.name;
  const box = canMerge && (
    <input type="checkbox" className="rfs-pick" aria-label={`تحديد ${e.name}`} checked={picked} disabled={pickOff}
      title={pickOff ? 'لا يُدمج طبيب مع صيدلية' : undefined} onChange={() => actions.current.pick(e)} />
  );
  const badge = !isMarketer && <span className={`badge ${e.kind === 'doctor' ? 'badge--blue' : 'badge--gray'}`}>{e.kind === 'doctor' ? 'طبيب' : 'صيدلية'}</span>;
  const detail = isMarketer ? (e.notes || '—') : e.kind === 'doctor' ? <SurveyDetail e={e} /> : `${near} طبيب قريب${e.notes ? ` · ${e.notes}` : ''}`;
  const rep = e.userId === userId ? 'أنا' : (e.repName ?? '—');
  const confirmed = e.confirmedByNames?.length ?? 0;
  const when = <><span dir="ltr">{fmtShortDate(e.createdAt)}</span> <span className="rfs-time" dir="ltr">{fmtShortTime(e.createdAt)}</span></>;
  const buttons = <>
    <button className="btn btn--secondary btn--sm" onClick={() => actions.current.view(e)}>تفاصيل</button>
    {e.canEdit && <button className="btn btn--secondary btn--sm" onClick={() => actions.current.edit(e)}>تعديل</button>}
    {canDelete && <button className="btn btn--danger btn--sm" disabled={deleting} onClick={() => actions.current.remove(e)}>{deleting ? '…' : 'حذف'}</button>}
  </>;

  if (phone) return <>
    {head && <div className="rfs-area-head">{head} <small>{headCount}</small></div>}
    <div className={`rfs-card-item ${e.closedReason ? 'rfs-card-item--closed' : ''}`}>
      <div className="rfs-card-item-top">
        {box}{badge}
        <strong className="rfs-card-item-name">{name}</strong>
        {e.closedReason && <span className="badge badge--red">{e.closedReason}</span>}
        <span className="rfs-card-item-area">{e.areaName}</span>
      </div>
      <div className="rfs-muted rfs-card-item-detail">{detail}</div>
      <div className="rfs-card-item-foot">
        {/* اسم المندوب كاتب السجل لا يظهر هنا لحساب المندوب — موجود في «تفاصيل» */}
        <span className="rfs-muted">{!isRep && <>{rep} · </>}{confirmed > 0 && <>✔ {confirmed} · </>}{when}</span>
        <span className="rfs-card-item-actions"><a href={mapsUrl(e.latitude, e.longitude)} target="_blank" rel="noreferrer">🗺</a>{buttons}</span>
      </div>
    </div>
  </>;

  return <>
    {head && <tr className="rfs-area-head"><td colSpan={9}>{head} <small>{headCount}</small></td></tr>}
    <tr className={picked ? 'is-picked' : undefined}>
      {canMerge && <td>{box}</td>}
      {!isMarketer && <td>{badge}</td>}
      <td>
        {name}
        {e.closedReason && <span className="badge badge--red" style={{ marginInlineStart: 6 }}>{e.closedReason}</span>}
        {(e.phone || e.photoUrl) && <span className="rfs-muted" style={{ marginInlineStart: 6 }}>{e.phone ? '📞' : ''}{e.photoUrl ? '📷' : ''}</span>}
      </td>
      <td>{e.areaName}</td>
      <td className="rfs-muted">{detail}</td>
      {!isRep && <td>{rep}{confirmed > 0 && <div className="rfs-muted" title={`أكّده: ${e.confirmedByNames!.join('، ')}`}>✔ أكّده {confirmed}</div>}</td>}
      <td><a href={mapsUrl(e.latitude, e.longitude)} target="_blank" rel="noreferrer">عرض</a></td>
      <td className="rfs-muted">{when}{e.editedAt && <div>معدّل: <span dir="ltr">{fmtShortDate(e.editedAt)}</span></div>}</td>
      <td><div className="rfs-actions-cell">{buttons}</div></td>
    </tr>
  </>;
}
export default memo(SurveyListRow);
